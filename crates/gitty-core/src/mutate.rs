//! File-level staging, unstaging and ordinary commits.
//!
//! Every mutation names its files explicitly: there is no "all changes" form, so
//! an empty request is rejected rather than silently widened. Writes run under the
//! mutation command contract (see `process::Contract`), which keeps Git's locks,
//! hooks, signing and configuration intact, and they are serialized per underlying
//! repository by `Service` so two sessions cannot race for the index lock.
use crate::{
    dto::*,
    process::{self, args, Output, CHECK_TIMEOUT, MUTATION_TIMEOUT},
    repository::{index_fingerprint, validate_path, Repository},
};
use std::{collections::HashSet, process::Command};

/// Paths and messages are fed to Git on stdin, never as command-line arguments:
/// Windows caps a whole command line at ~32767 UTF-16 units and Unix caps both
/// the total and a single argument, so an argv-shaped request could not honor
/// these limits on every platform. These bounds are policy for one user action.
/// Paths are bounded by their total size, not their count: "Stage all" sends every
/// file of a large change in one request.
const MAX_PATHSPEC_BYTES: usize = 1024 * 1024;
const MAX_MESSAGE_BYTES: usize = 64 * 1024;
/// Argument bytes per `git clean` process, far below every platform's limit.
const CLEAN_BATCH_BYTES: usize = 16 * 1024;
/// Git output kept in an error message; hook output can be arbitrarily long.
const MAX_REPORTED: usize = 4000;
/// Retry advice for any failure that leaves the outcome genuinely unknown.
const UNVERIFIED: &str =
    "The repository may already have changed. Refresh and check the status before retrying.";

/// Independent switches for `amend_commit`; both default to off, which is the
/// composer's behavior: the current index is folded into the rewritten commit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AmendOptions {
    /// Rewrite the message only: `--only` with no paths ignores the index, so
    /// staged, partially staged and working-tree changes all stay exactly as they
    /// are and the new commit keeps the old tree.
    pub message_only: bool,
    /// Refuse when a known remote-tracking ref already contains the commit.
    pub require_unpushed: bool,
}

pub(crate) fn validate_message(message: &str) -> Result<()> {
    if message.trim().is_empty() {
        return Err(Error::new(
            "invalidRequest",
            "Enter a commit message; blank messages are rejected.",
        ));
    }
    if message.len() > MAX_MESSAGE_BYTES {
        return Err(Error::new(
            "invalidRequest",
            "Commit messages are limited to 64 KiB.",
        ));
    }
    if message.contains('\0') {
        return Err(Error::new(
            "invalidRequest",
            "Commit messages cannot contain NUL bytes.",
        ));
    }
    Ok(())
}

impl CommitIdentity {
    pub fn validate(&self) -> Result<()> {
        validate_identity(Some(self))
    }
}

pub(crate) fn validate_identity(identity: Option<&CommitIdentity>) -> Result<()> {
    let Some(identity) = identity else {
        return Ok(());
    };
    let invalid = |s: &str| s.chars().any(|c| c.is_control() || matches!(c, '<' | '>'));
    if identity.name.trim() != identity.name
        || identity.name.is_empty()
        || identity.name.len() > 120
        || invalid(&identity.name)
        || identity.email.trim() != identity.email
        || identity.email.is_empty()
        || identity.email.len() > 254
        || invalid(&identity.email)
        || identity.email.chars().any(char::is_whitespace)
        || identity.email.split('@').count() != 2
        || identity.email.starts_with('@')
        || identity.email.ends_with('@')
    {
        return Err(Error::new(
            "invalidRequest",
            "Enter a valid commit profile name and email.",
        ));
    }
    Ok(())
}

/// Operations the ordinary staging/commit API must not modify. Mutating underneath them
/// would silently change their meaning (a commit during a merge is a merge
/// commit), so every write is refused while one is in progress.
/// State directories and plain files live in this worktree's Git directory.
const IN_PROGRESS_PATHS: [(&str, &str); 4] = [
    ("rebase-merge", "a rebase"),
    ("rebase-apply", "a rebase or patch application"),
    ("sequencer", "a sequenced cherry-pick or revert"),
    ("BISECT_LOG", "a bisect"),
];
/// Pseudo-refs are resolved through Git: the reftable backend keeps some of them
/// inside the ref store rather than as files in the Git directory.
const IN_PROGRESS_REFS: [(&str, &str); 3] = [
    ("MERGE_HEAD", "a merge"),
    ("CHERRY_PICK_HEAD", "a cherry-pick"),
    ("REVERT_HEAD", "a revert"),
];
const INDEX_LOCK: &str = "index.lock";

/// Repository-relative file paths only: no absolute paths, no escapes, no `.`/`..`
/// components, and no implicit whole-tree pathspec. Literal pathspecs (set by the
/// command contract) keep `*`, `[`, `?`, `:` and a leading `-` as plain characters;
/// paths travel on stdin as NUL-separated pathspecs, so they are never parsed as
/// options, never unquoted, and never bounded by a command line.
pub fn validate_mutation_path(path: &str) -> Result<String> {
    // Directory entries (untracked directories and embedded repositories) arrive
    // from status with a trailing slash; a file can never be named that way.
    let trimmed = path.strip_suffix('/').unwrap_or(path);
    validate_path(trimmed)?;
    if trimmed.len() > 4096 || trimmed.split('/').any(|c| c.is_empty() || c == ".") {
        return Err(Error::new(
            "invalidPath",
            "Expected a repository-relative file path without empty or '.' segments",
        ));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn report(output: &Output) -> String {
    // Git writes refusal reasons to stdout as often as stderr, and hooks write
    // wherever they like. Surface both, verbatim apart from a length cap.
    let mut text = String::new();
    for stream in [&output.stderr, &output.stdout] {
        let part = String::from_utf8_lossy(stream);
        let part = part.trim();
        if !part.is_empty() {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(part);
        }
    }
    if text.chars().count() > MAX_REPORTED {
        text = text.chars().take(MAX_REPORTED).collect::<String>() + "\n… output truncated";
    }
    if text.is_empty() {
        text = match output.code {
            Some(code) => format!("Git exited with status {code}"),
            None => "Git was terminated by a signal".into(),
        };
    }
    text
}

/// A write that was abandoned rather than refused may already have finished: a
/// timeout kills the Git process, but Git may have written the index or the
/// commit first, and a hook may already have run. The frontend is told to
/// reconcile instead of retrying blindly. Failures that happen before the process
/// exists cannot have changed anything and keep their own code.
fn unverified(e: Error) -> Error {
    match e.code.as_str() {
        "processStart"
        | "wslLocationRequired"
        | "unsupportedPlatform"
        | "invalidDistribution"
        | "invalidHost"
        | "invalidUser"
        | "invalidPort"
        | "invalidPath"
        | "internalLocation"
        | "internalEnv" => e,
        _ => Error::new("mutationUnverified", format!("{} {UNVERIFIED}", e.message)),
    }
}

fn run_write(
    mut command: Command,
    args: &[String],
    input: &[u8],
    max_input: usize,
) -> Result<Output> {
    process::logged(args, input, || {
        let stdin = process::input_stdio(input, max_input)?;
        let output =
            process::run_with_stdin(&mut command, MUTATION_TIMEOUT, stdin).map_err(unverified)?;
        if output.code.is_none() {
            return Err(Error::new(
                "mutationUnverified",
                format!("Git was terminated by a signal. {UNVERIFIED}"),
            ));
        }
        Ok(output)
    })
}

fn git_dir_names(stdout: &[u8]) -> Result<HashSet<String>> {
    Ok(process::text(stdout.to_vec())?
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(|p| p.rsplit('/').next().unwrap_or(p).to_string())
        .collect())
}

impl Repository {
    /// A read that belongs to a mutation: it runs inside the mutation lock and
    /// must not inherit the read request budget, which a slow hook can exhaust.
    pub(crate) fn check(&self, values: &[&str]) -> Result<Output> {
        self.check_args(&args(values))
    }
    fn check_args(&self, a: &[String]) -> Result<Output> {
        let command = process::git_command(self.location(), a)?;
        process::run_for(command, CHECK_TIMEOUT)
    }
    pub(crate) fn check_text(&self, values: &[&str]) -> Result<String> {
        let o = self.check(values)?;
        if !o.success {
            return Err(Error::new("git", report(&o)));
        }
        Ok(process::text(o.stdout)?.trim_end_matches('\n').to_string())
    }
    /// Entry names directly inside this worktree's Git directory. One listing
    /// answers every in-progress and lock question without a process per name.
    pub(crate) fn git_dir_entries(&self) -> Result<HashSet<String>> {
        match self.location() {
            RepositoryLocation::Native { .. } => {
                let mut names = HashSet::new();
                for entry in std::fs::read_dir(&self.session.git_dir)? {
                    names.insert(entry?.file_name().to_string_lossy().into_owned());
                }
                Ok(names)
            }
            RepositoryLocation::Wsl { .. } | RepositoryLocation::Ssh { .. } => {
                // One listing per call: a `test -e` per name would be a process or
                // round trip per file. Entries vanishing mid-scan are tolerated.
                let command = process::host_command(
                    self.location(),
                    &args(&[
                        "find",
                        &self.session.git_dir,
                        "-mindepth",
                        "1",
                        "-maxdepth",
                        "1",
                        "-print0",
                    ]),
                )?;
                let o = process::run_for(command, CHECK_TIMEOUT)?;
                if !crate::operations::find_outcome_acceptable(o.success, o.code, &o.stdout) {
                    return Err(Error::new("git", report(&o)));
                }
                git_dir_names(&o.stdout)
            }
        }
    }
    /// Resolves the unsupported-operation pseudo-refs in one process, whatever
    /// reference backend the repository uses. `cat-file --batch-check` reports
    /// `<name> missing` instead of failing when a name does not resolve.
    fn operation_refs(&self) -> Result<Option<&'static str>> {
        let names: Vec<&str> = IN_PROGRESS_REFS.iter().map(|(name, _)| *name).collect();
        let input = format!("{}\n", names.join("\n"));
        let command = process::git_command(self.location(), &args(&["cat-file", "--batch-check"]))?;
        let o = process::run_with_input_for(command, input.as_bytes(), CHECK_TIMEOUT, 1024)?;
        if !o.success {
            return Err(Error::new("git", report(&o)));
        }
        let text = process::text(o.stdout)?;
        let lines: Vec<&str> = text.lines().collect();
        if lines.len() != IN_PROGRESS_REFS.len() {
            return Err(Error::new(
                "gitParse",
                "Unexpected reference-state response while checking for operations in progress",
            ));
        }
        Ok(IN_PROGRESS_REFS
            .iter()
            .zip(lines)
            .find(|((name, _), line)| *line != format!("{name} missing"))
            .map(|((_, what), _)| *what))
    }
    /// Refuses while an unsupported operation is half-finished. Read-only: this
    /// is also the eligibility check for in-place message editing, which must not
    /// be disabled by a transient `index.lock`. Returns the Git directory listing
    /// so a writer can answer the lock question without a second read.
    pub(crate) fn require_no_operation(&self) -> Result<HashSet<String>> {
        self.require_worktree()?;
        let entries = self.git_dir_entries()?;
        let in_progress = IN_PROGRESS_PATHS
            .iter()
            .find(|(name, _)| entries.contains(*name))
            .map(|(_, what)| *what);
        if let Some(what) = in_progress.or(self.operation_refs()?) {
            return Err(Error::new(
                "operationInProgress",
                format!(
                    "{what} is in progress in this worktree. Use the operation controls or Git to finish or abort it before ordinary staging or committing."
                ),
            ));
        }
        Ok(entries)
    }
    /// Refuses to write while Git owns the index or an unsupported operation is
    /// half-finished. Nothing here removes or repairs Git state.
    pub(crate) fn require_writable(&self) -> Result<()> {
        let entries = self.require_no_operation()?;
        if entries.contains(INDEX_LOCK) {
            return Err(Error::new(
                "indexLocked",
                "Another Git process holds the index lock. Wait for it to finish; Gitty never removes index.lock.",
            ));
        }
        Ok(())
    }
    /// Every unmerged index entry. The query is deliberately repository-wide:
    /// conflicts are rare and few, while a pathspec would put the whole request
    /// back onto a length-limited command line.
    pub(crate) fn unmerged(&self) -> Result<Vec<String>> {
        let o = self.check(&["ls-files", "--unmerged", "-z"])?;
        if !o.success {
            return Err(Error::new("git", report(&o)));
        }
        let mut conflicted: Vec<String> = process::text(o.stdout)?
            .split('\0')
            .filter(|s| !s.is_empty())
            .filter_map(|record| record.split_once('\t').map(|(_, path)| path.to_string()))
            .collect();
        conflicted.sort();
        conflicted.dedup();
        Ok(conflicted)
    }
    /// Conflicts covered by the request: the path itself, or anything inside it
    /// when a directory entry was selected.
    fn conflicted_among(&self, paths: &[String]) -> Result<Vec<String>> {
        let requested: HashSet<&String> = paths.iter().collect();
        Ok(self
            .unmerged()?
            .into_iter()
            .filter(|c| {
                requested.contains(c)
                    || paths.iter().any(|p| {
                        c.len() > p.len() && c.starts_with(p) && c[p.len()..].starts_with('/')
                    })
            })
            .collect())
    }
    /// `None` means an unborn branch — and only that. Exit 1 from `rev-parse` says
    /// no more than "did not resolve": a detached HEAD at a missing object looks
    /// identical. Confirm with `symbolic-ref` so a broken or corrupt HEAD is
    /// reported instead of being silently committed on top of as a root commit.
    pub(crate) fn head_commit(&self) -> Result<Option<String>> {
        let o = self.check(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])?;
        if o.success {
            return Ok(Some(
                process::text(o.stdout)?.trim_end_matches('\n').to_string(),
            ));
        }
        if o.code != Some(1) {
            return Err(self.failed(&o));
        }
        let symbolic = self.check(&["symbolic-ref", "--quiet", "HEAD"])?;
        match symbolic.code {
            Some(0) => Ok(None),
            Some(1) => Err(Error::new(
                "unresolvedHead",
                "HEAD does not point at a commit and is not an unborn branch; it may be detached at a missing object. Repair the repository in Git.",
            )),
            _ => Err(self.failed(&symbolic)),
        }
    }
    /// Validates the request and the repository, then returns deduplicated paths.
    fn prepare(&self, paths: &[String], verb: &str) -> Result<Vec<String>> {
        if paths.is_empty() {
            return Err(Error::new(
                "invalidRequest",
                format!(
                    "Select at least one file to {verb}; an empty request never means every file."
                ),
            ));
        }
        let mut validated = Vec::with_capacity(paths.len());
        let mut seen = HashSet::new();
        let mut bytes = 0;
        for path in paths {
            let path = validate_mutation_path(path)?;
            bytes += path.len() + 1;
            if bytes > MAX_PATHSPEC_BYTES {
                return Err(Error::new(
                    "tooManyPaths",
                    "The selected paths exceed the request size limit; work in smaller batches.",
                ));
            }
            if seen.insert(path.clone()) {
                validated.push(path);
            }
        }
        self.require_writable()?;
        let conflicted = self.conflicted_among(&validated)?;
        if !conflicted.is_empty() {
            return Err(Error::new(
                "unresolvedConflict",
                format!(
                    "{} has unresolved conflicts. Resolve them with the conflict editor or Git first.",
                    conflicted.join(", ")
                ),
            ));
        }
        Ok(validated)
    }
    /// Runs the write itself, with its payload on stdin. Anything that ends without
    /// an exit status leaves the outcome unknown, so it is reported as such instead
    /// of inviting a blind retry.
    pub(crate) fn write(
        &self,
        a: &[String],
        env: &[(String, String)],
        input: &[u8],
        max_input: usize,
    ) -> Result<Output> {
        let mut vars = env.to_vec();
        if matches!(self.location(), RepositoryLocation::Wsl { .. })
            && vars.iter().any(|(k, _)| k == "GITTY_ASKPASS_TOKEN")
        {
            vars.push((
                "WSLENV".into(),
                crate::askpass::wsl_env_mapping(std::env::var("WSLENV").ok().as_deref()),
            ));
        }
        if matches!(self.location(), RepositoryLocation::Ssh { .. })
            && vars.iter().any(|(key, _)| {
                key.starts_with("GITTY_")
                    || matches!(
                        key.as_str(),
                        "GIT_ASKPASS" | "SSH_ASKPASS" | "SSH_ASKPASS_REQUIRE"
                    )
            })
        {
            return Err(Error::new(
                "unsupportedOperation",
                "Credential and editor prompts cannot be forwarded over SSH. Configure the prompt on the remote host, or use a key there.",
            ));
        }
        let command = process::git_mutation_command_with_env(self.location(), a, &vars)?;
        run_write(command, a, input, max_input)
    }
    fn write_commit(
        &self,
        args: &[String],
        message: &str,
        identity: Option<&CommitIdentity>,
        amend: bool,
    ) -> Result<Output> {
        let mut vars = Vec::new();
        if let Some(identity) = identity {
            if !amend {
                vars.extend([
                    ("GIT_AUTHOR_NAME", identity.name.as_str()),
                    ("GIT_AUTHOR_EMAIL", identity.email.as_str()),
                ]);
            }
            vars.extend([
                ("GIT_COMMITTER_NAME", identity.name.as_str()),
                ("GIT_COMMITTER_EMAIL", identity.email.as_str()),
            ]);
        }
        let command = process::git_commit_command(self.location(), args, &vars)?;
        run_write(command, args, message.as_bytes(), MAX_MESSAGE_BYTES)
    }
    /// `--pathspec-from-file=-` with **empty** input means every file to Git, which
    /// is exactly what this backend must never do. `prepare` already guarantees a
    /// non-empty list; this is the last checkpoint before the process starts.
    fn pathspec_input(paths: &[String]) -> Result<Vec<u8>> {
        if paths.is_empty() {
            return Err(Error::new(
                "invalidRequest",
                "Refusing to run a write with an empty pathspec, which Git would read as every file.",
            ));
        }
        // Separators only: a trailing NUL would add an empty pathspec element.
        Ok(paths.join("\0").into_bytes())
    }
    pub(crate) fn failed(&self, output: &Output) -> Error {
        let text = report(output);
        if text.contains(INDEX_LOCK) {
            return Error::new(
                "indexLocked",
                format!("{text}\nGitty never removes index.lock; let the other process finish."),
            );
        }
        Error::new("git", text)
    }
    /// Stages the exact paths given, including deletions, so a rename staged as
    /// its old and new path becomes a rename in the index.
    pub(crate) fn stage(&self, paths: &[String]) -> Result<()> {
        let paths = self.prepare(paths, "stage")?;
        let input = Self::pathspec_input(&paths)?;
        let a = args(&[
            "add",
            "--all",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ]);
        let output = self.write(&a, &[], &input, MAX_PATHSPEC_BYTES)?;
        if !output.success {
            return Err(self.failed(&output));
        }
        Ok(())
    }
    /// Restores the index entries for the given paths from HEAD (or empties them
    /// on an unborn branch). The working tree is never read or written.
    pub(crate) fn unstage(&self, paths: &[String]) -> Result<()> {
        let paths = self.prepare(paths, "unstage")?;
        let input = Self::pathspec_input(&paths)?;
        let a = args(&[
            "reset",
            "--quiet",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ]);
        let output = self.write(&a, &[], &input, MAX_PATHSPEC_BYTES)?;
        if !output.success {
            return Err(self.failed(&output));
        }
        Ok(())
    }
    /// Throws away working-tree changes for exactly the named paths: tracked files
    /// are restored from the index (so staged content survives, including the
    /// staged half of a partially staged file) and untracked files are deleted.
    /// Staged-only paths are refused. Deleting is permanent, so the caller must
    /// pass the status fingerprint it showed the user; any change since is refused.
    pub(crate) fn discard(&self, paths: &[String], expected_status: &str) -> Result<()> {
        let paths = self.prepare(paths, "discard")?;
        crate::repository::require_complete_status(expected_status)?;
        let status = self.status()?;
        if status.fingerprint != expected_status {
            return Err(Error::new(
                "staleOperation",
                "The working tree changed since these changes were reviewed. Review them again before discarding.",
            ));
        }
        let (restore, delete) = classify_discard(&paths, &status.entries)?;
        if !restore.is_empty() {
            let requested: HashSet<&str> = restore.iter().map(String::as_str).collect();
            let raw = self.check_text(&[
                "diff",
                "--raw",
                "-z",
                "--no-renames",
                "--ignore-submodules=none",
                "--",
            ])?;
            let mut records = raw.split_terminator('\0');
            while let Some(header) = records.next() {
                let path = records
                    .next()
                    .ok_or_else(|| Error::new("gitParse", "Missing discard diff path"))?;
                if header
                    .split_whitespace()
                    .take(2)
                    .any(|mode| mode.trim_start_matches(':') == "160000")
                    && requested.contains(path)
                {
                    return Err(Error::new("invalidRequest", "Submodule contents cannot be reviewed for discard. Preserve or discard nested changes in Git."));
                }
            }
            let a = args(&[
                "restore",
                "--worktree",
                "--no-recurse-submodules",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
            ]);
            let output = self.write(
                &a,
                &[],
                &Self::pathspec_input(&restore)?,
                MAX_PATHSPEC_BYTES,
            )?;
            if !output.success {
                return Err(self.failed(&output));
            }
        }
        // `git clean` has no pathspec-from-file form, so these are the one place
        // paths travel as arguments: in bounded batches, after `--`, and literal
        // (GIT_LITERAL_PATHSPECS). With a pathspec `clean` only removes untracked
        // files, so a path that became tracked in the meantime is untouched.
        let mut batch: Vec<&String> = Vec::new();
        let mut bytes = 0;
        for (index, path) in delete.iter().enumerate() {
            batch.push(path);
            bytes += path.len() + 1;
            if bytes >= CLEAN_BATCH_BYTES || index + 1 == delete.len() {
                let mut a = args(&["clean", "--force", "--quiet", "--"]);
                a.extend(batch.drain(..).cloned());
                bytes = 0;
                let output = self.write(&a, &[], &[], 1)?;
                if !output.success {
                    return Err(self.failed(&output));
                }
            }
        }
        Ok(())
    }
    /// Commits exactly what is staged, with the configured identity, hooks and
    /// signing. No `--no-verify`, `--no-gpg-sign`, `--amend` or `--all`.
    /// With `expected_index` (a status `indexFingerprint`), a changed HEAD, ref or
    /// staged set refuses before committing. Another process can still change the
    /// index between that check and Git's own index lock, and hooks may restage,
    /// so the commit is compared afterwards and a difference is `mutationUnverified`.
    pub(crate) fn create_commit(
        &self,
        message: &str,
        identity: Option<&CommitIdentity>,
        expected_index: Option<&str>,
    ) -> Result<CreatedCommit> {
        validate_message(message)?;
        validate_identity(identity)?;
        self.require_writable()?;
        let reviewed = match expected_index {
            Some(expected) => {
                let status = self.status_entries()?;
                if status.index_fingerprint != expected {
                    return Err(Error::new(
                        "staleOperation",
                        "The staged changes, HEAD or branch changed since they were reviewed. Review them again before committing.",
                    ));
                }
                Some(expected)
            }
            None => None,
        };
        let conflicted = self.unmerged()?;
        if !conflicted.is_empty() {
            return Err(Error::new(
                "unresolvedConflict",
                format!(
                    "{} still has unresolved conflicts. Resolve them in Git before committing.",
                    conflicted.join(", ")
                ),
            ));
        }
        let before = self.head_commit()?;
        // An unborn branch has no HEAD tree; compare the index with the empty tree
        // instead. `hash-object` without `-w` computes the ID without writing.
        let base = match &before {
            Some(id) => id.clone(),
            None => self.check_text(&["hash-object", "-t", "tree", "--stdin"])?,
        };
        let staged = self.check(&["diff-index", "--cached", "--quiet", &base, "--"])?;
        match staged.code {
            Some(0) => {
                return Err(Error::new(
                    "nothingStaged",
                    "Nothing is staged. Stage the files you want to commit first; Gitty never commits unstaged changes.",
                ))
            }
            Some(1) => {}
            _ => return Err(self.failed(&staged)),
        }
        // The message goes in on stdin: no command-line length limit, and no
        // argument encoding to round-trip. Git reads it before running any hook,
        // so hooks still see an immediately closed stdin.
        let a = args(&["commit", "--quiet", "--file=-"]);
        let output = self.write_commit(&a, message, identity, false)?;
        // Read HEAD once, after hooks have run, and report what Git actually left.
        // A commit that cannot be confirmed must not be reported as a failure.
        let after = self.head_commit().map_err(unverified)?;
        if !output.success {
            let text = report(&output);
            if after != before {
                return Err(Error::new(
                    "mutationUnverified",
                    format!(
                        "Git reported a failure but HEAD moved to {}. {UNVERIFIED}\n{text}",
                        after.unwrap_or_else(|| "an unresolved state".into())
                    ),
                ));
            }
            return Err(self.failed(&output));
        }
        match after {
            Some(oid) if Some(&oid) != before.as_ref() => {
                if let Some(expected) = reviewed {
                    // The ref is read again: a branch switch mid-commit must not pass.
                    let committed = self.terminal_head().and_then(|(_, head_ref)| {
                        let changes = self.committed_changes(&base, &oid)?;
                        Ok(index_fingerprint(&before, &head_ref, &changes))
                    });
                    if committed.as_deref().ok() != Some(expected) {
                        return Err(Error::new(
                            "mutationUnverified",
                            format!("Committed {oid}, but it differs from the reviewed staged changes: another process or a hook changed the index while committing. Review the commit before continuing."),
                        ));
                    }
                }
                Ok(CreatedCommit { oid })
            }
            Some(oid) => Err(Error::new(
                "mutationUnverified",
                format!("Git reported success but HEAD still points at {oid}. {UNVERIFIED}"),
            )),
            None => Err(Error::new(
                "mutationUnverified",
                format!("Git reported success but HEAD cannot be resolved. {UNVERIFIED}"),
            )),
        }
    }

    /// `(path, new mode, new object)` for every path `commit` changed from `base`
    /// (a commit or the empty tree), in the shape `index_fingerprint` hashes.
    fn committed_changes(&self, base: &str, commit: &str) -> Result<Vec<(String, String, String)>> {
        let output = self.check(&["diff-tree", "-r", "-z", "--no-renames", base, commit, "--"])?;
        if !output.success {
            return Err(self.failed(&output));
        }
        let raw = process::text(output.stdout)?;
        let mut fields = raw.split('\0').filter(|field| !field.is_empty());
        let mut changes = vec![];
        while let Some(meta) = fields.next() {
            let parts: Vec<&str> = meta.trim_start_matches(':').split(' ').collect();
            let path = fields.next();
            match (parts.as_slice(), path) {
                ([_, mode, _, object, _], Some(path)) => {
                    changes.push((path.to_owned(), (*mode).to_owned(), (*object).to_owned()))
                }
                _ => return Err(Error::new("gitParse", "Malformed diff-tree output")),
            }
        }
        changes.sort();
        Ok(changes)
    }

    /// Remote-tracking refs that contain `id`, as short names such as
    /// `origin/main`. Checked: a failed query is an error, never "not pushed".
    /// This reads local refs only; it is not proof about the remote itself.
    pub(crate) fn remote_branches_containing(&self, id: &str) -> Result<Vec<String>> {
        let o = self.check(&[
            "for-each-ref",
            "--contains",
            id,
            "--format=%(refname)",
            "refs/remotes",
        ])?;
        if !o.success {
            return Err(self.failed(&o));
        }
        Ok(process::text(o.stdout)?
            .lines()
            .map(|line| {
                line.strip_prefix("refs/remotes/")
                    .unwrap_or(line)
                    .to_string()
            })
            .filter(|line| !line.is_empty())
            .collect())
    }
    fn pushed_error(branches: &[String]) -> Error {
        let shown = branches
            .iter()
            .take(3)
            .cloned()
            .collect::<Vec<_>>()
            .join(", ");
        let more = branches.len().saturating_sub(3);
        Error::new(
            "pushedCommit",
            format!(
                "This commit is already contained in the remote-tracking ref{} {shown}{}. Gitty only reads local remote-tracking refs, which are not proof of what the remote has; fetch to refresh them. Rewriting a published commit would diverge from it.",
                if branches.len() == 1 { "" } else { "s" },
                if more > 0 { format!(" and {more} more") } else { String::new() }
            ),
        )
    }
    /// Why the message of commit `id` cannot be edited in place, or `None` when
    /// it can. Read-only, and it never fails open: any error while checking is the
    /// caller's reason to disable editing. Cheap checks come first so that the
    /// common case, a commit that is not HEAD, costs one Git process.
    pub(crate) fn message_edit_block(&self, id: &str) -> Result<Option<String>> {
        if self.session.bare {
            return Ok(Some(
                "Editing commit messages requires a working tree; this repository is bare.".into(),
            ));
        }
        if self.head_commit()?.as_deref() != Some(id) {
            return Ok(Some(
                "Only the commit HEAD points at can be edited here. Use Interactive rebase from the commit's actions to reword older commits.".into(),
            ));
        }
        let symbolic = self.check(&["symbolic-ref", "--quiet", "HEAD"])?;
        match symbolic.code {
            Some(0) => {}
            Some(1) => {
                return Ok(Some(
                    "HEAD is detached. Check out a branch before editing its commit message."
                        .into(),
                ))
            }
            _ => return Err(self.failed(&symbolic)),
        }
        // A transient index.lock is deliberately not checked: it says nothing about
        // whether this commit may be edited, and the write itself still refuses it.
        self.require_no_operation()?;
        let conflicted = self.unmerged()?;
        if !conflicted.is_empty() {
            return Ok(Some(format!(
                "{} has unresolved conflicts. Resolve them in Git before editing the commit message.",
                conflicted.join(", ")
            )));
        }
        let remotes = self.remote_branches_containing(id)?;
        if !remotes.is_empty() {
            return Ok(Some(Self::pushed_error(&remotes).message));
        }
        Ok(None)
    }

    /// Replaces the current commit with the supplied message. By default the
    /// current index is folded into the new commit; with `message_only` it is not
    /// read at all. The snapshot expectations are checked under Gitty's mutation
    /// lock by the caller immediately before Git runs. This closes races between
    /// app sessions, not the final window before Git acquires its own locks from
    /// external tools. No staged changes are required, so a message-only amend
    /// remains possible; unstaged changes are never included.
    pub(crate) fn amend_commit(
        &self,
        message: &str,
        identity: Option<&CommitIdentity>,
        expected_head: &str,
        expected_head_ref: Option<&str>,
        expected_status_fingerprint: &str,
        options: AmendOptions,
    ) -> Result<CreatedCommit> {
        validate_message(message)?;
        validate_identity(identity)?;
        self.require_writable()?;
        crate::repository::require_complete_status(expected_status_fingerprint)?;
        let conflicted = self.unmerged()?;
        if !conflicted.is_empty() {
            return Err(Error::new(
                "unresolvedConflict",
                format!(
                    "{} still has unresolved conflicts. Resolve them in Git before amending.",
                    conflicted.join(", ")
                ),
            ));
        }
        let status = self.status()?;
        let before = self.head_commit()?.ok_or_else(|| {
            Error::new(
                "unresolvedHead",
                "There is no current commit to amend. Create the initial commit first.",
            )
        })?;
        if before != expected_head
            || status.head.as_deref() != Some(expected_head)
            || status.head_ref.as_deref() != expected_head_ref
            || status.fingerprint != expected_status_fingerprint
        {
            return Err(Error::new(
                "staleOperation",
                "HEAD or the working changes have changed since this amendment was prepared. Refresh and review the last commit before trying again.",
            ));
        }
        if options.require_unpushed {
            let remotes = self.remote_branches_containing(&before)?;
            if !remotes.is_empty() {
                return Err(Self::pushed_error(&remotes));
            }
        }
        let mut a = args(&["commit", "--quiet", "--amend"]);
        if options.message_only {
            a.push("--only".into());
        }
        a.push("--file=-".into());
        let output = self.write_commit(&a, message, identity, true)?;
        let after = self.head_commit().map_err(unverified)?;
        if !output.success {
            let text = report(&output);
            if after.as_deref() != Some(before.as_str()) {
                return Err(Error::new(
                    "mutationUnverified",
                    format!(
                        "Git reported a failure but HEAD moved to {}. {UNVERIFIED}\n{text}",
                        after.unwrap_or_else(|| "an unresolved state".into())
                    ),
                ));
            }
            return Err(self.failed(&output));
        }
        after.map(|oid| CreatedCommit { oid }).ok_or_else(|| {
            Error::new(
                "mutationUnverified",
                format!("Git reported success but HEAD cannot be resolved. {UNVERIFIED}"),
            )
        })
    }
}

/// Splits requested paths into those to restore from the index and those to
/// delete, refusing everything else. Pure: it only reads the fresh status.
fn classify_discard(
    paths: &[String],
    entries: &[StatusEntry],
) -> Result<(Vec<String>, Vec<String>)> {
    let by_path: std::collections::HashMap<&str, &StatusEntry> = entries
        .iter()
        .map(|e| (e.path.strip_suffix('/').unwrap_or(&e.path), e))
        .collect();
    let (mut restore, mut delete) = (Vec::new(), Vec::new());
    for path in paths {
        let refuse = |why: &str| Err(Error::new("invalidRequest", format!("{path} {why}")));
        let Some(entry) = by_path.get(path.as_str()) else {
            return refuse("has no changes to discard.");
        };
        if entry.path.ends_with('/') {
            return refuse("is a directory or nested repository; Gitty never deletes those.");
        }
        if entry.untracked {
            delete.push(path.clone());
            continue;
        }
        match entry.worktree_status.as_str() {
            "M" | "D" | "T" => restore.push(path.clone()),
            "." | " " => return refuse(
                "has only staged changes. Unstage it first; Gitty discards unstaged changes only.",
            ),
            _ => {
                return refuse(
                    "is marked intent-to-add, renamed or copied in the index; resolve it in Git.",
                )
            }
        }
    }
    Ok((restore, delete))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_directory_listing_rejects_malformed_encoding_even_after_valid_entries() {
        let valid = b"/work/.git/HEAD\0/work/.git/index.lock\0";
        assert_eq!(
            git_dir_names(valid).unwrap(),
            HashSet::from(["HEAD".into(), "index.lock".into()])
        );
        for malformed in [
            b"/work/.git/\xff\0".as_slice(),
            b"/work/.git/\xc0\x80\0",
            b"/work/.git/\xed\xa0\x80\0",
            b"/work/.git/\xe2\x82",
        ] {
            let mut listing = valid.to_vec();
            listing.extend_from_slice(malformed);
            assert_eq!(
                git_dir_names(&listing).unwrap_err().code,
                "unsupportedEncoding",
                "{listing:?}"
            );
        }
    }

    #[test]
    fn mutation_paths_reject_escapes_and_implicit_whole_tree_requests() {
        for rejected in [
            "",
            ".",
            "..",
            "../outside",
            "a/../b",
            "a//b",
            "a/./b",
            "/absolute",
        ] {
            assert_eq!(
                validate_mutation_path(rejected).unwrap_err().code,
                "invalidPath",
                "{rejected:?} must be rejected"
            );
        }
        // Unusual but literal file names stay exactly as the user has them.
        for accepted in [
            "-dash file.txt",
            "star*[a-b]?.txt",
            ":(exclude)literal",
            "工作/файл.txt",
            "trailing space ",
            "a\tb\nc",
        ] {
            assert_eq!(validate_mutation_path(accepted).unwrap(), accepted);
        }
        assert_eq!(validate_mutation_path("nested/").unwrap(), "nested");
    }
    #[test]
    fn pathspec_input_is_never_empty_and_never_gains_an_empty_element() {
        // Git reads an empty `--pathspec-from-file` payload as every file, and a
        // trailing NUL as an empty pathspec element.
        assert_eq!(
            Repository::pathspec_input(&[]).unwrap_err().code,
            "invalidRequest"
        );
        assert_eq!(
            Repository::pathspec_input(&["only".into()]).unwrap(),
            b"only".to_vec()
        );
        let many = Repository::pathspec_input(&[
            "-dash file".into(),
            "工作/文件".into(),
            "star*[a-b]?.txt".into(),
        ])
        .unwrap();
        assert_eq!(many, "-dash file\0工作/文件\0star*[a-b]?.txt".as_bytes());
        assert_ne!(many.last(), Some(&0));
    }
    #[test]
    fn abandoned_writes_ask_for_reconciliation_instead_of_a_blind_retry() {
        let timed_out = unverified(Error::new("timeout", "Command exceeded its deadline"));
        assert_eq!(timed_out.code, "mutationUnverified");
        assert!(timed_out.message.contains("Refresh and check the status"));
        assert_eq!(
            unverified(Error::new("outputLimit", "too much")).code,
            "mutationUnverified"
        );
        // Nothing ran, so nothing can have changed.
        assert_eq!(
            unverified(Error::new("processStart", "git not found")).code,
            "processStart"
        );
    }

    #[test]
    fn write_input_and_launch_failures_keep_their_original_codes() {
        let dir = tempfile::tempdir().unwrap();
        let missing = || Command::new(dir.path().join("missing-executable"));
        let input_error = run_write(missing(), &[], b"too much", 0).err().unwrap();
        assert_eq!(input_error.code, "inputLimit");
        assert_eq!(
            run_write(missing(), &[], &[], 0).err().unwrap().code,
            "processStart"
        );
    }

    #[cfg(unix)]
    #[test]
    fn write_terminated_by_signal_requires_reconciliation() {
        let mut command = Command::new("sh");
        command.args(["-c", "kill -TERM $$"]);
        let error = run_write(command, &[], &[], 0).err().unwrap();
        assert_eq!(error.code, "mutationUnverified");
        assert!(error.message.contains("Refresh and check the status"));
    }
    #[test]
    fn reported_output_prefers_git_text_and_is_bounded() {
        let output = |out: &str, err: &str| Output {
            stdout: out.as_bytes().into(),
            stderr: err.as_bytes().into(),
            success: false,
            code: Some(1),
        };
        assert_eq!(
            report(&output("nothing to commit\n", "")),
            "nothing to commit"
        );
        assert_eq!(report(&output("out", "err")), "err\nout");
        assert_eq!(report(&output("", "")), "Git exited with status 1");
        assert!(report(&output("", &"x".repeat(MAX_REPORTED * 2))).ends_with("truncated"));
    }
    fn entry(path: &str, index: &str, worktree: &str, untracked: bool) -> StatusEntry {
        StatusEntry {
            path: path.into(),
            old_path: None,
            index_status: index.into(),
            worktree_status: worktree.into(),
            conflicted: false,
            untracked,
        }
    }
    #[test]
    fn discard_classifies_by_fresh_status_and_refuses_everything_else() {
        let entries = vec![
            entry("edited", ".", "M", false),
            entry("partial", "M", "M", false),
            entry("gone", ".", "D", false),
            entry("fresh", "?", "?", true),
            entry("staged-only", "M", ".", false),
            entry("intent", ".", "A", false),
            entry("nested/", "?", "?", true),
        ];
        let paths = |p: &[&str]| p.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let (restore, delete) =
            classify_discard(&paths(&["edited", "partial", "gone", "fresh"]), &entries).unwrap();
        assert_eq!(restore, paths(&["edited", "partial", "gone"]));
        assert_eq!(delete, paths(&["fresh"]));
        for refused in ["staged-only", "intent", "nested", "unknown"] {
            assert_eq!(
                classify_discard(&paths(&[refused]), &entries)
                    .unwrap_err()
                    .code,
                "invalidRequest",
                "{refused}"
            );
        }
    }
}
