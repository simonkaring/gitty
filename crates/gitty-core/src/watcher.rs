//! Filesystem watching for native sessions, so the frontend refreshes when the
//! repository changes instead of re-running the full status read on a short timer.
//!
//! Events are classified on the notifier's thread, coalesced on one worker thread
//! per session, and reported as `repository_changed`. Classification only drops
//! events that cannot change what Gitty shows: object-store writes, Git's transient
//! `*.lock` files inside Git directories, access-only notifications, and working
//! paths Git itself reports as ignored. Anything uncertain is a change.

use crate::{
    dto::{Error, RepositoryLocation, RepositorySession, Result},
    process,
    repository::{lock, Service},
};
use notify::{
    event::{AccessKind, AccessMode, MetadataKind, ModifyKind},
    Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher,
};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

/// A burst ends after this much silence.
const QUIET: Duration = Duration::from_millis(300);
/// Continuous churn (a build, a long checkout) still reports at this cadence.
const MAX_DELAY: Duration = Duration::from_secs(2);
/// Events queued between batches; beyond this the batch is simply a change.
const QUEUE: usize = 8192;
/// Working paths checked against ignore rules per batch; beyond this, a change.
const MAX_PATHS: usize = 4096;
const CHECK_IGNORE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WatchStatus {
    /// True while change events are delivered for this session.
    pub active: bool,
    /// Why watching is off: `unsupportedLocation` (WSL/SSH) or `unavailable`
    /// (the platform watcher could not be created, such as an inotify limit).
    pub reason: Option<String>,
    pub message: Option<String>,
}

impl WatchStatus {
    fn active() -> Self {
        Self {
            active: true,
            reason: None,
            message: None,
        }
    }
    fn off(reason: &str, message: impl Into<String>) -> Self {
        Self {
            active: false,
            reason: Some(reason.into()),
            message: Some(message.into()),
        }
    }
}

#[derive(Debug, Clone, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryChanged {
    pub handle: String,
}

type Emit = Arc<dyn Fn(&str) + Send + Sync>;

struct Session {
    // Dropping the watcher drops the event sender, which ends the worker.
    _watcher: Arc<Mutex<RecommendedWatcher>>,
    stop: Arc<AtomicBool>,
}
impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// One watcher per open native session. The registry lock only guards map
/// updates: watcher setup and teardown (which can walk a large tree on inotify or
/// join a run loop on FSEvents) never run under it or under the session registry.
pub struct Watchers {
    emit: Emit,
    sessions: Mutex<HashMap<String, Session>>,
}

impl Watchers {
    pub fn new(emit: impl Fn(&str) + Send + Sync + 'static) -> Self {
        Self {
            emit: Arc::new(emit),
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn start(&self, service: &Service, handle: &str) -> Result<WatchStatus> {
        if lock(&self.sessions)?.contains_key(handle) {
            return Ok(WatchStatus::active());
        }
        let repo = service.repo(handle)?;
        if !matches!(repo.session.location, RepositoryLocation::Native { .. }) {
            return Ok(WatchStatus::off(
                "unsupportedLocation",
                "Filesystem events are only watched for local repositories",
            ));
        }
        let roots = Roots::new(&repo.session);
        let location = repo.session.location.clone();
        drop(repo);
        let session = match self.spawn(handle, roots, location) {
            Ok(session) => session,
            Err(e) => return Ok(WatchStatus::off("unavailable", e.message)),
        };
        let replaced = lock(&self.sessions)?.insert(handle.to_string(), session);
        drop(replaced);
        // A close that raced setup has already tried to stop this handle.
        if service.repo(handle).is_err() {
            self.stop(handle);
            return Err(Error::new(
                "invalidHandle",
                "Repository session is closed or unknown",
            ));
        }
        Ok(WatchStatus::active())
    }

    pub fn stop(&self, handle: &str) {
        // A poisoned registry still has to release its watchers: silently keeping
        // one alive would leave a thread reporting for a closed handle.
        let removed = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(handle);
        drop(removed);
    }

    pub fn stop_all(&self) {
        let removed: Vec<_> = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
            .map(|(_, v)| v)
            .collect();
        drop(removed);
    }

    #[cfg(test)]
    pub fn is_watching(&self, handle: &str) -> bool {
        self.sessions.lock().unwrap().contains_key(handle)
    }

    fn spawn(&self, handle: &str, roots: Roots, location: RepositoryLocation) -> Result<Session> {
        let unavailable = |e: notify::Error| {
            Error::new(
                "watcherUnavailable",
                format!("Filesystem watcher unavailable: {e}"),
            )
        };
        let (tx, rx) = mpsc::sync_channel::<Change>(QUEUE);
        let overflow = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let classify = roots.clone();
        let full = overflow.clone();
        // Linux inotify watches one directory at a time, so the work tree is
        // watched without ignored directories; other backends watch recursively.
        let selective = cfg!(target_os = "linux");
        let (watch_tx, watch_rx) = mpsc::channel::<PathBuf>();
        let watch_tx = selective.then_some(watch_tx);
        let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            if let Some(sender) = &watch_tx {
                if let Ok(event) = &event {
                    if matches!(
                        event.kind,
                        EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_))
                    ) {
                        for path in &event.paths {
                            if path.is_dir() {
                                let _ = sender.send(path.clone());
                            }
                        }
                    }
                }
            }
            let changes = classify.event(event);
            for change in changes {
                if let Err(mpsc::TrySendError::Full(_)) = tx.try_send(change) {
                    full.store(true, Ordering::Relaxed);
                }
            }
        })
        .map_err(unavailable)?;
        let watcher = Arc::new(Mutex::new(watcher));
        let mut work_watched: HashSet<PathBuf> = HashSet::new();
        if selective {
            let mut guard = watcher.lock().unwrap_or_else(|e| e.into_inner());
            for path in roots.git_dirs.clone() {
                guard
                    .watch(&path, RecursiveMode::Recursive)
                    .map_err(unavailable)?;
            }
            if let Some(root) = &roots.work_root {
                for path in watchable_directories(&location, &roots, root) {
                    guard
                        .watch(&path, RecursiveMode::NonRecursive)
                        .map_err(unavailable)?;
                    work_watched.insert(path);
                }
            }
            drop(guard);
            let manager_watcher = watcher.clone();
            let manager_stop = stop.clone();
            let manager_location = location.clone();
            let manager_roots = roots.clone();
            thread::Builder::new()
                .name("gitty-watch-dirs".into())
                .spawn(move || {
                    watch_new_directories(
                        watch_rx,
                        manager_watcher,
                        manager_stop,
                        &manager_location,
                        &manager_roots,
                        work_watched,
                    )
                })
                .map_err(|e| Error::new("watcherUnavailable", e.to_string()))?;
        } else {
            let mut guard = watcher.lock().unwrap_or_else(|e| e.into_inner());
            for path in roots.watch_paths() {
                guard
                    .watch(&path, RecursiveMode::Recursive)
                    .map_err(unavailable)?;
            }
        }
        let emit = self.emit.clone();
        let handle = handle.to_string();
        let worker_stop = stop.clone();
        thread::Builder::new()
            .name("gitty-watch".into())
            .spawn(move || worker(rx, overflow, worker_stop, &location, &handle, &*emit))
            .map_err(|e| Error::new("watcherUnavailable", e.to_string()))?;
        Ok(Session {
            _watcher: watcher,
            stop,
        })
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Change {
    /// Something Gitty shows may have changed.
    Refresh,
    /// A working-tree path, relative to the root with `/` separators, that is a
    /// change unless Git reports it as ignored.
    Working(String),
}

#[derive(Clone)]
struct Roots {
    /// Git and common directories, including canonical aliases.
    git: Vec<PathBuf>,
    /// The working tree, absent for bare repositories.
    work: Vec<PathBuf>,
    watch: Vec<PathBuf>,
    /// Working-tree root and Git metadata watch targets without aliases.
    work_root: Option<PathBuf>,
    /// Git directories watched recursively on Linux, nested ones collapsed.
    git_dirs: Vec<PathBuf>,
}

fn aliases(path: &str) -> Vec<PathBuf> {
    let mut out = vec![PathBuf::from(path)];
    if let Ok(real) = std::fs::canonicalize(path) {
        if !out.contains(&real) {
            out.push(real);
        }
    }
    out
}

fn normalized_path(path: &Path) -> String {
    let mut value = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) {
        if let Some(unc) = value.strip_prefix("//?/UNC/") {
            value = format!("//{unc}");
        } else if let Some(local) = value.strip_prefix("//?/") {
            value = local.to_owned();
        }
        value.make_ascii_lowercase();
    }
    value.trim_end_matches('/').to_owned()
}

fn strip_path_prefix(path: &Path, root: &Path) -> Option<PathBuf> {
    if let Ok(relative) = path.strip_prefix(root) {
        return Some(relative.to_owned());
    }
    if !cfg!(windows) {
        return None;
    }
    let path_text = normalized_path(path);
    let root_text = normalized_path(root);
    path_text
        .strip_prefix(&root_text)
        .filter(|rest| rest.starts_with('/'))?;
    // Preserve original casing from the notification path for Git path arguments.
    let original = path.to_string_lossy().replace('\\', "/");
    let prefix_len = root_text.len();
    Some(PathBuf::from(
        original.get(prefix_len..)?.trim_start_matches('/'),
    ))
}

impl Roots {
    fn new(session: &RepositorySession) -> Self {
        let mut git = aliases(&session.git_dir);
        for alias in aliases(&session.common_dir) {
            if !git.contains(&alias) {
                git.push(alias);
            }
        }
        let work = if session.bare {
            vec![]
        } else {
            aliases(&session.root)
        };
        let mut watch: Vec<PathBuf> = Vec::new();
        let candidates = (!session.bare)
            .then(|| PathBuf::from(&session.root))
            .into_iter()
            .chain([
                PathBuf::from(&session.git_dir),
                PathBuf::from(&session.common_dir),
            ]);
        for path in candidates {
            if !watch.iter().any(|w| path.starts_with(w)) {
                watch.retain(|w| !w.starts_with(&path));
                watch.push(path);
            }
        }
        let mut git_dirs: Vec<PathBuf> = Vec::new();
        for path in [
            PathBuf::from(&session.git_dir),
            PathBuf::from(&session.common_dir),
        ] {
            if !git_dirs.iter().any(|w| path.starts_with(w)) {
                git_dirs.retain(|w| !w.starts_with(&path));
                git_dirs.push(path);
            }
        }
        let work_root = (!session.bare).then(|| PathBuf::from(&session.root));
        Self {
            git,
            work,
            watch,
            work_root,
            git_dirs,
        }
    }

    fn watch_paths(&self) -> Vec<PathBuf> {
        self.watch.clone()
    }

    fn event(&self, event: notify::Result<Event>) -> Vec<Change> {
        let event = match event {
            Ok(event) => event,
            Err(_) => return vec![Change::Refresh],
        };
        if event.need_rescan() {
            return vec![Change::Refresh];
        }
        match event.kind {
            EventKind::Access(AccessKind::Close(AccessMode::Write)) => {}
            EventKind::Access(_) => return vec![],
            EventKind::Modify(ModifyKind::Metadata(MetadataKind::AccessTime)) => return vec![],
            _ => {}
        }
        if event.paths.is_empty() {
            return vec![Change::Refresh];
        }
        #[cfg(windows)]
        let kind = event.kind;
        event
            .paths
            .iter()
            .filter_map(|path| {
                #[cfg(windows)]
                if kind == EventKind::Modify(ModifyKind::Any)
                    && self.is_known_git_metadata_directory(path)
                {
                    // ReadDirectoryChangesW reports FILE_ACTION_MODIFIED for a
                    // known metadata directory without identifying the field.
                    // Child entry changes also report their own filename event.
                    return None;
                }
                self.path(path)
            })
            .collect()
    }

    #[cfg(windows)]
    fn is_known_git_metadata_directory(&self, path: &Path) -> bool {
        if !path.is_dir() {
            return false;
        }
        self.git.iter().any(|root| {
            let Some(relative) = strip_path_prefix(path, root) else {
                return false;
            };
            match relative.components().next() {
                None => true,
                Some(Component::Normal(name)) => {
                    matches!(name.to_str(), Some("hooks" | "info" | "logs"))
                }
                _ => false,
            }
        })
    }

    fn path(&self, path: &Path) -> Option<Change> {
        for git in &self.git {
            if let Some(rel) = strip_path_prefix(path, git) {
                let first = rel.components().next();
                if matches!(first, Some(Component::Normal(name)) if name == "objects") {
                    return None;
                }
                // Git's lock files are renamed onto their target (which reports
                // its own event) or deleted without effect.
                if rel
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.ends_with(".lock"))
                {
                    return None;
                }
                return Some(Change::Refresh);
            }
        }
        for work in &self.work {
            if let Some(rel) = strip_path_prefix(path, work) {
                let mut parts = Vec::new();
                for component in rel.components() {
                    match component {
                        // A non-UTF-8 name cannot be matched against ignore rules,
                        // so it counts as a change rather than disappearing.
                        Component::Normal(name) => match name.to_str() {
                            Some(name) => parts.push(name.to_string()),
                            None => return Some(Change::Refresh),
                        },
                        _ => return Some(Change::Refresh),
                    }
                }
                // The root itself, or a linked worktree's `.git` file.
                if parts.is_empty() || parts[0] == ".git" {
                    return Some(Change::Refresh);
                }
                return Some(Change::Working(parts.join("/")));
            }
        }
        Some(Change::Refresh)
    }
}

/// Direct child directories, without following symbolic links or entering
/// `.git` trees (Git metadata is watched separately).
fn child_directories(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter(|entry| entry.file_name() != ".git")
        .map(|entry| dir.join(entry.file_name()))
        .collect()
}

/// Directories to watch under `root` on Linux, where inotify uses one watch
/// per directory: `root` and every descendant Git does not ignore. Ignored
/// subtrees such as `node_modules` or `target` are pruned before descending.
/// Names that are not valid UTF-8 cannot be matched against ignore rules, so
/// they stay watched.
fn watchable_directories(
    location: &RepositoryLocation,
    roots: &Roots,
    root: &Path,
) -> Vec<PathBuf> {
    let mut watched = vec![root.to_path_buf()];
    let mut level: Vec<(PathBuf, Option<String>)> = child_directories(root)
        .into_iter()
        .map(|path| {
            let rel = match roots.path(&path) {
                Some(Change::Working(rel)) => Some(rel),
                _ => None,
            };
            (path, rel)
        })
        .collect();
    while !level.is_empty() {
        let mut next = Vec::new();
        let mut keep = Vec::new();
        let mut named = Vec::new();
        for (path, rel) in level {
            match rel {
                Some(rel) => named.push((path, rel)),
                None => keep.push(path),
            }
        }
        for chunk in named.chunks(MAX_PATHS) {
            let set: HashSet<String> = chunk.iter().map(|(_, rel)| rel.clone()).collect();
            let ignored = ignored(location, &set).unwrap_or_default();
            for (path, rel) in chunk {
                if !ignored.contains(rel) {
                    keep.push(path.clone());
                }
            }
        }
        for path in keep {
            watched.push(path.clone());
            for child in child_directories(&path) {
                let rel = match roots.path(&child) {
                    Some(Change::Working(rel)) => Some(rel),
                    _ => None,
                };
                next.push((child, rel));
            }
        }
        level = next;
    }
    watched
}

/// Adds watches for working directories created or moved into the tree after
/// startup. The parent's watch reports the new directory; ignored directories
/// are skipped, and an unignored directory's existing descendants are filtered
/// the same way as at startup.
fn watch_new_directories(
    rx: mpsc::Receiver<PathBuf>,
    watcher: Arc<Mutex<RecommendedWatcher>>,
    stop: Arc<AtomicBool>,
    location: &RepositoryLocation,
    roots: &Roots,
    mut watched: HashSet<PathBuf>,
) {
    while !stop.load(Ordering::Relaxed) {
        let path = match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(path) => path,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        if watched.contains(&path) || !roots.work.iter().any(|root| path.starts_with(root)) {
            continue;
        }
        let rel = match roots.path(&path) {
            Some(Change::Working(rel)) => rel,
            _ => continue,
        };
        let ignored = ignored(location, &HashSet::from([rel.clone()]))
            .map(|ignored| ignored.contains(&rel))
            .unwrap_or(false);
        if ignored {
            continue;
        }
        for dir in watchable_directories(location, roots, &path) {
            if watched.contains(&dir) {
                continue;
            }
            let mut guard = watcher.lock().unwrap_or_else(|e| e.into_inner());
            if guard.watch(&dir, RecursiveMode::NonRecursive).is_ok() {
                watched.insert(dir);
            }
        }
    }
}

#[derive(Default)]
struct Batch {
    refresh: bool,
    paths: HashSet<String>,
}
impl Batch {
    fn add(&mut self, change: Change) {
        match change {
            Change::Refresh => self.refresh = true,
            Change::Working(_) if self.refresh => {}
            Change::Working(path) => {
                if self.paths.len() >= MAX_PATHS {
                    self.refresh = true;
                    self.paths.clear();
                } else {
                    self.paths.insert(path);
                }
            }
        }
    }
    fn relevant(&self, location: &RepositoryLocation) -> bool {
        if self.refresh {
            return true;
        }
        if self.paths.is_empty() {
            return false;
        }
        match ignored(location, &self.paths) {
            Ok(ignored) => self.paths.iter().any(|p| !ignored.contains(p)),
            Err(_) => true,
        }
    }
}

/// Working paths Git would leave out of status. Tracked files are never reported
/// as ignored, even when an ignore pattern matches them.
fn ignored(location: &RepositoryLocation, paths: &HashSet<String>) -> Result<HashSet<String>> {
    let mut input = Vec::new();
    for path in paths {
        input.extend_from_slice(path.as_bytes());
        input.push(0);
    }
    let mut command =
        process::git_command(location, &process::args(&["check-ignore", "-z", "--stdin"]))?;
    // check-ignore refuses literal pathspec magic. Its stdin paths are matched
    // against ignore rules, not expanded; a path it misreads counts as a change.
    command.env_remove("GIT_LITERAL_PATHSPECS");
    let output =
        process::run_with_input_for(command, &input, CHECK_IGNORE_TIMEOUT, input.len().max(1))?;
    // Exit 1 means none matched; anything else is a failure.
    if !output.success && output.code != Some(1) {
        return Err(Error::new(
            "git",
            String::from_utf8_lossy(&output.stderr).trim().to_string(),
        ));
    }
    Ok(output
        .stdout
        .split(|b| *b == 0)
        .filter(|p| !p.is_empty())
        .map(|p| String::from_utf8_lossy(p).into_owned())
        .collect())
}

fn worker(
    rx: mpsc::Receiver<Change>,
    overflow: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    location: &RepositoryLocation,
    handle: &str,
    emit: &(dyn Fn(&str) + Send + Sync),
) {
    loop {
        let Ok(first) = rx.recv() else { return };
        let start = Instant::now();
        let mut last = start;
        let mut batch = Batch::default();
        batch.add(first);
        loop {
            let deadline = (last + QUIET).min(start + MAX_DELAY);
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            match rx.recv_timeout(deadline - now) {
                Ok(change) => {
                    batch.add(change);
                    last = Instant::now();
                }
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
        if overflow.swap(false, Ordering::Relaxed) {
            batch.refresh = true;
        }
        if stop.load(Ordering::Relaxed) {
            return;
        }
        if batch.relevant(location) && !stop.load(Ordering::Relaxed) {
            emit(handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{commit, git, init};
    use std::sync::mpsc::Receiver;

    fn service() -> (Service, tempfile::TempDir) {
        let data = tempfile::tempdir().unwrap();
        (Service::new(data.path().into()), data)
    }

    fn watchers() -> (Arc<Watchers>, Receiver<String>) {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let watchers = Arc::new(Watchers::new(move |handle| {
            let _ = tx.lock().unwrap().send(handle.to_string());
        }));
        (watchers, rx)
    }

    fn open(service: &Service, path: &Path) -> String {
        service
            .open(RepositoryLocation::Native {
                path: path.to_str().unwrap().into(),
            })
            .unwrap()
            .session
            .handle
    }

    /// Waits for a quiet window so delayed native watcher events do not leak into
    /// the assertion phase (Windows notifications can arrive after the first drain).
    fn settle(rx: &Receiver<String>) {
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut quiet_since = Instant::now();
        while Instant::now() < deadline {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(_) => quiet_since = Instant::now(),
                Err(_) if quiet_since.elapsed() >= Duration::from_millis(1200) => return,
                Err(_) => {}
            }
        }
    }

    fn expect_event(rx: &Receiver<String>, handle: &str) {
        let got = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("change event");
        assert_eq!(got, handle);
    }

    fn expect_quiet(rx: &Receiver<String>, wait: Duration) {
        if let Ok(handle) = rx.recv_timeout(wait) {
            panic!("unexpected change event for {handle}");
        }
    }

    fn count(rx: &Receiver<String>, wait: Duration) -> usize {
        let end = Instant::now() + wait;
        let mut n = 0;
        while let Some(left) = end.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(_) => n += 1,
                Err(_) => break,
            }
        }
        n
    }

    fn repository() -> tempfile::TempDir {
        let d = init();
        std::fs::write(d.path().join("tracked.txt"), "one\n").unwrap();
        std::fs::write(d.path().join(".gitignore"), "build/\n").unwrap();
        commit(d.path(), "initial");
        d
    }

    #[test]
    fn working_file_edit_reports_a_change() {
        let d = repository();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        assert_eq!(
            watchers.start(&service, &handle).unwrap(),
            WatchStatus::active()
        );
        settle(&rx);
        std::fs::write(d.path().join("tracked.txt"), "two\n").unwrap();
        expect_event(&rx, &handle);
        std::fs::write(d.path().join("new.txt"), "untracked\n").unwrap();
        expect_event(&rx, &handle);
    }

    #[test]
    fn commits_and_branches_report_a_change() {
        let d = repository();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        settle(&rx);
        git(d.path(), &["branch", "topic"]);
        expect_event(&rx, &handle);
        settle(&rx);
        git(d.path(), &["commit", "--allow-empty", "-m", "empty"]);
        expect_event(&rx, &handle);
    }

    #[test]
    fn ignored_paths_and_object_writes_are_quiet() {
        let d = repository();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        settle(&rx);
        std::fs::create_dir_all(d.path().join("build/out")).unwrap();
        std::fs::write(d.path().join("build/out/artifact.o"), "bin").unwrap();
        // Writes an object without moving any ref or the index.
        std::fs::write(d.path().join("build/blob"), "blob").unwrap();
        git(d.path(), &["hash-object", "-w", "build/blob"]);
        expect_quiet(&rx, Duration::from_secs(2));
    }

    #[test]
    fn bursts_are_coalesced() {
        let d = repository();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        settle(&rx);
        for i in 0..20 {
            std::fs::write(d.path().join("tracked.txt"), format!("{i}\n")).unwrap();
            thread::sleep(Duration::from_millis(30));
        }
        let n = count(&rx, Duration::from_secs(3));
        assert!((1..=2).contains(&n), "{n} events for one burst");
    }

    #[test]
    fn continuous_churn_still_reports_within_max_delay() {
        let d = repository();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        settle(&rx);
        let started = Instant::now();
        let path = d.path().join("tracked.txt");
        let writer = thread::spawn(move || {
            for i in 0..60 {
                std::fs::write(&path, format!("{i}\n")).unwrap();
                thread::sleep(Duration::from_millis(100));
            }
        });
        rx.recv_timeout(Duration::from_secs(5))
            .expect("event during churn");
        assert!(started.elapsed() < Duration::from_secs(5));
        writer.join().unwrap();
    }

    #[test]
    fn snapshot_reads_do_not_report_changes() {
        let d = repository();
        // Dirty and untracked entries make status hash content and refresh stat data.
        std::fs::write(d.path().join("tracked.txt"), "changed\n").unwrap();
        std::fs::write(d.path().join("untracked.txt"), "new\n").unwrap();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        settle(&rx);
        let repo = service.repo(&handle).unwrap();
        for _ in 0..3 {
            process::request(|| repo.snapshot()).unwrap();
            process::request(|| repo.status()).unwrap();
        }
        // Windows may report Git's conservative metadata probe on `.git/info`;
        // repeated self-triggered refreshes, rather than one notification, are
        // the failure this read-only path must prevent.
        let notifications = count(&rx, Duration::from_secs(2));
        assert!(
            notifications <= 1,
            "{notifications} notifications for read-only snapshots"
        );
    }

    #[test]
    fn close_stops_watching() {
        let d = repository();
        let (service, _data) = service();
        let handle = open(&service, d.path());
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        assert!(watchers.is_watching(&handle));
        service.close(&handle).unwrap();
        watchers.stop(&handle);
        assert!(!watchers.is_watching(&handle));
        settle(&rx);
        std::fs::write(d.path().join("tracked.txt"), "after close\n").unwrap();
        expect_quiet(&rx, Duration::from_secs(2));
        assert!(watchers.start(&service, &handle).is_err());
    }

    #[test]
    fn linked_worktree_watches_its_git_dir_and_common_refs() {
        let d = repository();
        let parent = tempfile::tempdir().unwrap();
        let linked = parent.path().join("linked");
        git(
            d.path(),
            &["worktree", "add", "-b", "linked", linked.to_str().unwrap()],
        );
        let (service, _data) = service();
        let handle = open(&service, &linked);
        let (watchers, rx) = watchers();
        watchers.start(&service, &handle).unwrap();
        settle(&rx);
        // Refs live in the common directory, outside this worktree.
        git(d.path(), &["branch", "from-main"]);
        expect_event(&rx, &handle);
        settle(&rx);
        std::fs::write(linked.join("tracked.txt"), "linked edit\n").unwrap();
        expect_event(&rx, &handle);
    }

    #[test]
    fn classification_is_conservative() {
        let session = RepositorySession {
            handle: "h".into(),
            location: RepositoryLocation::Native {
                path: "/w/repo".into(),
            },
            name: "repo".into(),
            root: "/w/repo".into(),
            git_dir: "/w/repo/.git".into(),
            common_dir: "/w/repo/.git".into(),
            linked_worktree: false,
            shallow: false,
            bare: false,
            head: None,
            head_ref: None,
        };
        let roots = Roots::new(&session);
        assert_eq!(roots.watch_paths(), vec![PathBuf::from("/w/repo")]);
        let at = |p: &str| roots.path(Path::new(p));
        assert_eq!(at("/w/repo/.git/objects/ab/cdef"), None);
        assert_eq!(at("/w/repo/.git/objects"), None);
        assert_eq!(at("/w/repo/.git/index.lock"), None);
        assert_eq!(at("/w/repo/.git/refs/heads/main.lock"), None);
        assert_eq!(at("/w/repo/.git/index"), Some(Change::Refresh));
        assert_eq!(at("/w/repo/.git/refs/heads/main"), Some(Change::Refresh));
        assert_eq!(at("/w/repo/.git/MERGE_HEAD"), Some(Change::Refresh));
        assert_eq!(at("/w/repo/.git/logs/refs/stash"), Some(Change::Refresh));
        // Tracked lock files in the working tree are ordinary content.
        assert_eq!(
            at("/w/repo/Cargo.lock"),
            Some(Change::Working("Cargo.lock".into()))
        );
        assert_eq!(
            at("/w/repo/src/a b.rs"),
            Some(Change::Working("src/a b.rs".into()))
        );
        assert_eq!(at("/w/repo"), Some(Change::Refresh));
        assert_eq!(at("/elsewhere"), Some(Change::Refresh));
        let access =
            Event::new(EventKind::Access(AccessKind::Read)).add_path("/w/repo/.git/index".into());
        assert!(roots.event(Ok(access)).is_empty());
        let close_write = Event::new(EventKind::Access(AccessKind::Close(AccessMode::Write)))
            .add_path("/w/repo/.git/index".into());
        assert_eq!(roots.event(Ok(close_write)), vec![Change::Refresh]);
        assert_eq!(
            roots.event(Err(notify::Error::generic("lost"))),
            vec![Change::Refresh]
        );

        // A name that is not valid UTF-8 must still report a change.
        #[cfg(unix)]
        {
            use std::os::unix::ffi::OsStrExt;
            let odd = Path::new("/w/repo").join(std::ffi::OsStr::from_bytes(b"caf\xe9.txt"));
            assert_eq!(roots.path(&odd), Some(Change::Refresh));
        }

        let mut bare = session.clone();
        bare.bare = true;
        bare.root = "/w/bare.git".into();
        bare.git_dir = "/w/bare.git".into();
        bare.common_dir = "/w/bare.git".into();
        let roots = Roots::new(&bare);
        assert_eq!(roots.watch_paths(), vec![PathBuf::from("/w/bare.git")]);
        assert_eq!(
            roots.path(Path::new("/w/bare.git/HEAD")),
            Some(Change::Refresh)
        );

        let mut linked = session;
        linked.root = "/w/linked".into();
        linked.git_dir = "/w/repo/.git/worktrees/linked".into();
        let roots = Roots::new(&linked);
        assert_eq!(
            roots.watch_paths(),
            vec![PathBuf::from("/w/linked"), PathBuf::from("/w/repo/.git")]
        );
        assert_eq!(
            roots.path(Path::new("/w/linked/.git")),
            Some(Change::Refresh)
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_git_directory_metadata_is_quiet_but_git_file_changes_refresh() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let git = root.join(".git");
        let metadata_dirs = [
            git.clone(),
            git.join("hooks"),
            git.join("info"),
            git.join("logs/refs/heads"),
            git.join("objects/ab"),
        ];
        let mut setup_dirs = metadata_dirs.to_vec();
        setup_dirs.push(git.join("refs/heads"));
        for directory in setup_dirs {
            std::fs::create_dir_all(directory).unwrap();
        }
        let session = RepositorySession {
            handle: "h".into(),
            location: RepositoryLocation::Native {
                path: root.to_string_lossy().into_owned(),
            },
            name: "repo".into(),
            root: root.to_string_lossy().into_owned(),
            git_dir: git.to_string_lossy().into_owned(),
            common_dir: git.to_string_lossy().into_owned(),
            linked_worktree: false,
            shallow: false,
            bare: false,
            head: None,
            head_ref: None,
        };
        let roots = Roots::new(&session);
        for directory in metadata_dirs {
            assert!(
                roots
                    .event(Ok(
                        Event::new(EventKind::Modify(ModifyKind::Any)).add_path(directory.clone())
                    ))
                    .is_empty(),
                "directory metadata alone should be quiet: {}",
                directory.display()
            );
        }
        for file in [
            git.join("refs/heads/main"),
            git.join("index"),
            git.join("config"),
            git.join("agent-state"),
        ] {
            assert_eq!(
                roots.event(Ok(
                    Event::new(EventKind::Modify(ModifyKind::Any)).add_path(file.clone())
                )),
                vec![Change::Refresh],
                "Git file changes stay conservative: {}",
                file.display()
            );
        }
        assert_eq!(
            roots.path(&git.join(".gitty-mutation.lock")),
            None,
            "the advisory lock file itself is transient metadata"
        );
        assert_eq!(
            roots.event(Ok(Event::new(EventKind::Create(
                notify::event::CreateKind::Any
            ))
            .add_path(git.join("refs/heads/topic")))),
            vec![Change::Refresh],
            "ref entry creation still refreshes"
        );
        assert_eq!(
            roots.event(Ok(
                Event::new(EventKind::Modify(ModifyKind::Any)).add_path(git.join("refs/heads"))
            )),
            vec![Change::Refresh],
            "unknown Git metadata directories remain conservative"
        );
        assert_eq!(
            roots
                .event(Ok(Event::new(EventKind::Modify(ModifyKind::Any))
                    .add_path(root.join("tracked.txt")))),
            vec![Change::Working("tracked.txt".into())],
            "working-file changes still reach ignore-rule validation"
        );
    }

    #[cfg(windows)]
    #[test]
    fn notification_paths_match_verbatim_and_non_verbatim_aliases() {
        let event = Path::new(r"C:/Users/test/Repo\.git\info");
        let root = Path::new(r"\\?\c:\users\test\repo\.git");
        assert_eq!(
            strip_path_prefix(event, root).unwrap(),
            PathBuf::from("info")
        );
    }

    #[test]
    fn linux_watch_directories_skip_git_and_ignored_trees() {
        let d = repository();
        std::fs::create_dir_all(d.path().join("src/deep")).unwrap();
        std::fs::create_dir_all(d.path().join("build/out")).unwrap();
        let root = d.path().to_path_buf();
        let location = RepositoryLocation::Native {
            path: root.to_string_lossy().into_owned(),
        };
        let session = RepositorySession {
            handle: "h".into(),
            location: location.clone(),
            name: "repo".into(),
            root: root.to_string_lossy().into_owned(),
            git_dir: root.join(".git").to_string_lossy().into_owned(),
            common_dir: root.join(".git").to_string_lossy().into_owned(),
            linked_worktree: false,
            shallow: false,
            bare: false,
            head: None,
            head_ref: None,
        };
        let roots = Roots::new(&session);
        let dirs = watchable_directories(&location, &roots, &root);
        let names: Vec<String> = dirs
            .iter()
            .map(|path| {
                path.strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert!(names.iter().any(|name| name.is_empty()), "root is watched");
        assert!(names.iter().any(|name| name == "src/deep"));
        assert!(!names.iter().any(|name| name.contains(".git")));
        assert!(!names
            .iter()
            .any(|name| name == "build" || name.starts_with("build/")));
    }

    #[test]
    fn unknown_handles_are_refused() {
        let (watchers, _rx) = watchers();
        let (service, _data) = service();
        assert!(watchers.start(&service, "missing").is_err());
    }
}
