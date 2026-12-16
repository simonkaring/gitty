//! Backend timing harness for real repositories. Ignored by default; driven by
//! `npm run bench:backend`, which builds it in release mode and passes:
//!
//! - `GITTY_BENCH_REPOS`: repository paths separated by the platform path separator
//! - `GITTY_BENCH_ITERATIONS`: warm iterations per scenario (default 5)
//! - `GITTY_BENCH_FULL_HISTORY=1`: also page history to cursor exhaustion
//! - `GITTY_BENCH_OUT`: JSON file to write (one object per repository)
//!
//! Each scenario calls the same `Service`/`Repository` methods as the Tauri
//! commands, inside the same per-request deadline, and reports wall time and
//! the number of Git processes launched. The first sample is recorded separately
//! from warm samples; earlier scenarios can already have warmed the repository.
use crate::dto::*;
use crate::process;
use crate::repository::{string, Repository, Service};
use crate::stream::{revision_input, GitStream};
use std::collections::HashSet;
use std::num::NonZeroUsize;
use std::process::Stdio;
use std::time::Instant;

struct Sample {
    first_millis: f64,
    first_spawns: usize,
    millis: Vec<f64>,
    warm_spawns: Vec<usize>,
    rows: Option<usize>,
}

fn measure(iterations: usize, mut f: impl FnMut() -> Result<()>) -> Result<Sample> {
    measure_samples(iterations, || process::request(&mut f))
}

fn measure_samples(iterations: usize, mut f: impl FnMut() -> Result<()>) -> Result<Sample> {
    let mut run = || {
        let start = Instant::now();
        let (result, spawns) = process::count_spawns(&mut f);
        let millis = start.elapsed().as_secs_f64() * 1000.0;
        result.map(|()| (millis, spawns))
    };
    let (first_millis, first_spawns) = run()?;
    let mut sample = Sample {
        first_millis,
        first_spawns,
        millis: Vec::with_capacity(iterations),
        warm_spawns: Vec::with_capacity(iterations),
        rows: None,
    };
    for _ in 0..iterations {
        let (millis, spawns) = run()?;
        sample.millis.push(millis);
        sample.warm_spawns.push(spawns);
    }
    Ok(sample)
}

fn complete_history(repo: &Repository) -> Result<usize> {
    let mut rows = 0;
    let mut cursor = None;
    let mut seen = HashSet::new();
    loop {
        // Desktop paging starts a separate request deadline for each page.
        let page = process::request(|| repo.history(cursor, 200, HistoryQuery::default()))?;
        rows += page.commits.len();
        let Some(next) = page.cursor else {
            return Ok(rows);
        };
        if !seen.insert(next.clone()) {
            return Err(Error::new(
                "benchmark",
                "Complete history repeated a cursor",
            ));
        }
        cursor = Some(next);
    }
}

fn expected_history_rows(repo: &Repository) -> Result<usize> {
    // History walks the visible ref tips and HEAD, omitting only the stash index.
    let state = process::request(|| repo.state())?;
    let location = repo.location();
    let stash_index = if let Some(stash) = state.refs.iter().find(|r| r.kind == "stash") {
        let parent = format!("{}^2", stash.commit_id);
        let output = process::git(
            location,
            &process::args(&["rev-parse", "-q", "--verify", &parent]),
        )?;
        if output.success {
            Some(
                process::text(output.stdout)?
                    .trim_end_matches('\n')
                    .to_owned(),
            )
        } else {
            None
        }
    } else {
        None
    };
    let mut tips: Vec<_> = state.refs.into_iter().map(|r| r.commit_id).collect();
    tips.extend(state.session.head);
    tips.sort_unstable();
    tips.dedup();
    if tips.is_empty() {
        return Ok(0);
    }
    let mut walk = GitStream::git_with_input(
        location,
        &process::args(&["rev-list", "--date-order", "--stdin", "--"]),
        &revision_input(&tips)?,
        b'\n',
        128,
    )?;
    let stash_index = stash_index.as_deref().map(str::as_bytes);
    let mut rows = 0;
    while let Some(oid) = walk.next()? {
        if stash_index != Some(oid.as_slice()) {
            rows += 1;
        }
    }
    Ok(rows)
}

fn raw_git(location: &RepositoryLocation, argv: &[&str]) -> Result<()> {
    let child = process::git_command(location, &process::args(argv))?
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    process::note_spawn();
    let output = child.wait_with_output()?;
    if !output.status.success() {
        return Err(Error::new("git", String::from_utf8_lossy(&output.stderr)));
    }
    Ok(())
}

fn bench_repository(
    path: &str,
    iterations: usize,
    full_history: bool,
) -> Result<serde_json::Value> {
    let data = tempfile::tempdir()?;
    let service = Service::new(data.path().into());
    let location = || RepositoryLocation::Native { path: path.into() };
    let mut results = serde_json::Map::new();
    let mut record = |name: &str, sample: Result<Sample>| match sample {
        Ok(sample) => {
            let last_spawns = sample.warm_spawns.last().expect("at least one warm sample");
            eprintln!(
                "  {name:<22} first {:.1} ms ({} git), warm median {:.1} ms ({} git last)",
                sample.first_millis,
                sample.first_spawns,
                median(&sample.millis),
                last_spawns,
            );
            let mut result = serde_json::json!({
                "first": { "millis": sample.first_millis, "spawns": sample.first_spawns },
                "millis": sample.millis,
                "spawns": last_spawns,
                "warmSpawns": sample.warm_spawns,
            });
            if let Some(rows) = sample.rows {
                result["rows"] = serde_json::json!(rows);
            }
            results.insert(name.into(), result);
        }
        Err(error) => {
            eprintln!("  {name:<22} failed: {}", error.message);
            results.insert(name.into(), serde_json::json!({ "error": error.message }));
        }
    };

    record(
        "open",
        measure(iterations, || {
            let handle = service.open(location())?.session.handle;
            service.close(&handle)
        }),
    );
    let handle = process::request(|| service.open(location()))?
        .session
        .handle;
    let repo = service.repo(&handle)?;
    let head = repo.state()?.session.head;
    let bare = repo.session.bare;

    record(
        "tabOpenTotal",
        measure(iterations, || {
            let handle = service.open(location())?.session.handle;
            let repo = service.repo(&handle)?;
            repo.snapshot_with_history(Some(crate::operation_dto::SnapshotHistory::default()))?;
            service.close(&handle)
        }),
    );
    record(
        "snapshotRefresh",
        measure(iterations, || repo.snapshot().map(drop)),
    );
    record(
        "snapshotHistoryRefresh",
        measure(iterations, || {
            // Changed refs with a near-top selection/viewport, even if the user
            // previously loaded 5,000 rows: retention is target-driven now.
            repo.snapshot_with_history(Some(crate::operation_dto::SnapshotHistory {
                previous_head: head.clone(),
                preserve: head.iter().cloned().collect(),
                preserve_limit: Some(400),
                ..Default::default()
            }))
            .map(drop)
        }),
    );
    record("state", measure(iterations, || repo.state().map(drop)));
    if !bare {
        record("status", measure(iterations, || repo.status().map(drop)));
    }
    record(
        "historyFirstPage",
        measure(iterations, || {
            repo.history(None, 200, HistoryQuery::default()).map(drop)
        }),
    );
    record(
        "history5000",
        measure(iterations.min(3), || {
            let mut page = repo.history(None, 200, HistoryQuery::default())?;
            let mut loaded = page.commits.len();
            while let (Some(cursor), true) = (page.cursor.clone(), loaded < 5000) {
                page = repo.history(Some(cursor), 200, HistoryQuery::default())?;
                loaded += page.commits.len();
            }
            Ok(())
        }),
    );
    if let Some(head) = &head {
        record(
            "commitDetail",
            measure(iterations, || repo.commit(head).map(drop)),
        );
        record(
            "commitEditEligibility",
            measure(iterations, || repo.commit_edit_eligibility(head).map(drop)),
        );
        record(
            "commitFiles",
            measure(iterations, || {
                repo.diff_files(&DiffSpec::Commit {
                    oid: head.clone(),
                    parent: None,
                })
                .map(drop)
            }),
        );
    }
    record(
        "search",
        measure(iterations.min(3), || {
            repo.search(SearchQuery {
                text: "merge".into(),
                branch: None,
                since: None,
                until: None,
                path: None,
            })
            .map(drop)
        }),
    );
    // Floors: the cheapest Git invocations that produce the same information.
    if !bare {
        record(
            "rawGitStatus",
            measure(iterations, || {
                raw_git(
                    repo.location(),
                    &["status", "--porcelain=v2", "-z", "--untracked-files=all"],
                )
            }),
        );
    }
    record(
        "rawGitFirst200",
        measure(iterations, || {
            raw_git(
                repo.location(),
                &["rev-list", "--date-order", "--max-count=200", "--all"],
            )
        }),
    );
    if full_history {
        record("historyFull", measure_full_history(&repo, path, iterations));
    }
    let metadata = process::request(|| {
        Ok(serde_json::json!({
            "gitVersion": string(repo.location(), &["--version"])?.trim(),
            "commitGraphStatus": repo.commit_graph_status()?,
        }))
    });
    let close = service.close(&handle);
    let mut report = serde_json::json!({ "path": path, "results": results });
    match metadata.and_then(|metadata| close.map(|()| metadata)) {
        Ok(metadata) => report["metadata"] = metadata,
        Err(error) => {
            eprintln!("  repository failed: {}", error.message);
            report["error"] = serde_json::json!(error.message);
        }
    }
    Ok(report)
}

fn measure_full_history(repo: &Repository, path: &str, iterations: usize) -> Result<Sample> {
    let mut counts = Vec::new();
    let mut sample = measure_samples(iterations, || {
        counts.push(complete_history(repo)?);
        Ok(())
    })?;
    // Verify after the last sample so the reference walk can't prime it.
    let expected = expected_history_rows(repo)?;
    for (index, &rows) in counts.iter().enumerate() {
        if rows != expected {
            return Err(Error::new(
                "benchmark",
                format!(
                    "{path}: historyFull sample {index} returned {rows} rows, expected {expected}"
                ),
            ));
        }
    }
    sample.rows = counts.first().copied();
    Ok(sample)
}

fn median(values: &[f64]) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    match sorted.len() {
        0 => f64::NAN,
        n if n % 2 == 1 => sorted[n / 2],
        n => (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0,
    }
}

#[test]
#[ignore = "benchmark; run through `npm run bench:backend`"]
fn backend_benchmark() {
    let repos = std::env::var_os("GITTY_BENCH_REPOS").expect("set GITTY_BENCH_REPOS");
    let iterations = match std::env::var("GITTY_BENCH_ITERATIONS") {
        Err(std::env::VarError::NotPresent) => 5,
        value => value
            .ok()
            .and_then(|value| value.parse::<NonZeroUsize>().ok())
            .expect("GITTY_BENCH_ITERATIONS must be a positive integer")
            .get(),
    };
    let full_history = matches!(
        std::env::var("GITTY_BENCH_FULL_HISTORY").as_deref(),
        Ok("1")
    );
    let mut report = vec![];
    for path in std::env::split_paths(&repos) {
        let path = path.to_str().expect("UTF-8 repository path").to_string();
        eprintln!("{path}");
        report.push(
            bench_repository(&path, iterations, full_history).unwrap_or_else(|error| {
                eprintln!("  repository failed: {}", error.message);
                serde_json::json!({ "path": path, "error": error.message })
            }),
        );
    }
    let json = serde_json::to_string_pretty(&report).unwrap();
    match std::env::var_os("GITTY_BENCH_OUT") {
        Some(out) => std::fs::write(out, json).unwrap(),
        None => println!("{json}"),
    }
    assert!(
        report.iter().all(|repo| {
            repo["error"].is_null()
                && repo["results"]
                    .as_object()
                    .is_some_and(|results| results.values().all(|result| result["error"].is_null()))
        }),
        "Backend benchmark encountered repository or scenario errors"
    );
}
