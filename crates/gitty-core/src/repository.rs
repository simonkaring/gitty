use crate::{
    dto::*,
    mutate::AmendOptions,
    process::{self, args},
};
use std::{
    cell::RefCell,
    collections::{hash_map::DefaultHasher, HashMap, HashSet},
    fs::{File, OpenOptions},
    hash::{Hash, Hasher},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, atomic::Ordering, Arc, Mutex, MutexGuard},
};

thread_local! {
    static ACTIVE_MUTATION_KEYS: RefCell<HashSet<String>> = RefCell::default();
}

#[cfg(test)]
thread_local! {
    pub(crate) static MUTATION_LOCK_CONTENTION_OBSERVER: RefCell<Option<std::sync::mpsc::Sender<()>>> =
        const { RefCell::new(None) };
}

struct MutationScope(String);

impl MutationScope {
    fn enter(key: String) -> Self {
        ACTIVE_MUTATION_KEYS.with(|keys| {
            keys.borrow_mut().insert(key.clone());
        });
        Self(key)
    }

    fn contains(key: &str) -> bool {
        ACTIVE_MUTATION_KEYS.with(|keys| keys.borrow().contains(key))
    }
}

impl Drop for MutationScope {
    fn drop(&mut self) {
        ACTIVE_MUTATION_KEYS.with(|keys| {
            keys.borrow_mut().remove(&self.0);
        });
    }
}

pub fn fingerprint(data: impl Hash) -> String {
    let mut h = DefaultHasher::new();
    data.hash(&mut h);
    format!("{:016x}", h.finish())
}
/// Path-list bytes per `hash-object --stdin-paths` launch, below the 8 MiB stdin cap.
const UNTRACKED_HASH_BATCH_BYTES: usize = 4 * 1024 * 1024;
const DISPLAY_UNTRACKED_LIMIT: usize = 4096;
const DISPLAY_UNTRACKED_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);
const INCOMPLETE_STATUS_PREFIX: &str = "incomplete:";

/// `staged` is `(path, index mode, index object)` for each path whose index entry
/// differs from HEAD, sorted; a path removed from the index has mode `000000`.
pub(crate) fn index_fingerprint(
    head: &Option<String>,
    head_ref: &Option<String>,
    staged: &[(String, String, String)],
) -> String {
    fingerprint((head, head_ref, staged))
}

pub(crate) fn require_complete_status(fingerprint: &str) -> Result<()> {
    if fingerprint.starts_with(INCOMPLETE_STATUS_PREFIX) {
        return Err(Error::new(
            "incompleteStatus",
            "This action needs a complete working-tree check. If the untracked files are generated, ignore their directory and refresh before retrying.",
        ));
    }
    Ok(())
}

fn status_error(phase: &str, mut error: Error) -> Error {
    error.message = format!("{phase}: {}", error.message);
    error
}
/// Splits paths into consecutive batches whose newline-joined size stays within `limit`.
fn path_batches<'a>(paths: &[&'a str], limit: usize) -> Vec<Vec<&'a str>> {
    let mut batches = vec![];
    let mut current: Vec<&str> = vec![];
    let mut size = 0;
    for &path in paths {
        if !current.is_empty() && size + path.len() + 1 > limit {
            batches.push(std::mem::take(&mut current));
            size = 0;
        }
        size += path.len() + 1;
        current.push(path);
    }
    if !current.is_empty() {
        batches.push(current);
    }
    batches
}
pub fn token() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn string(location: &RepositoryLocation, values: &[&str]) -> Result<String> {
    let text = process::text(process::checked(location, &args(values))?)?;
    Ok(text.strip_suffix('\n').unwrap_or(&text).to_string())
}
pub fn resolve(location: &RepositoryLocation, revision: &str) -> Result<String> {
    if revision.is_empty()
        || revision.starts_with('-')
        || revision.contains('\0')
        || revision.len() > 4096
    {
        return Err(Error::new("invalidRevision", "Invalid revision"));
    }
    string(
        location,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{revision}^{{commit}}"),
        ],
    )
}
fn optional(location: &RepositoryLocation, values: &[&str]) -> Result<Option<String>> {
    let o = process::git(location, &args(values))?;
    if o.success {
        Ok(Some(process::text(o.stdout)?.trim_end_matches('\n').into()))
    } else {
        Ok(None)
    }
}
pub struct Walk {
    stream: Option<crate::stream::GitStream>,
    cache: std::fs::File,
    pub cached_count: usize,
    oid_width: usize,
    pub shallow: bool,
    /// Second parents of stash records: Git's internal index commits, which are not history rows.
    stash_indexes: Vec<String>,
}
impl Walk {
    fn new(
        location: &RepositoryLocation,
        tips: Vec<String>,
        shallow: bool,
        stash_indexes: Vec<String>,
    ) -> Result<Self> {
        let cache = tempfile::tempfile()?;
        let stream = if tips.is_empty() {
            None
        } else {
            // Tips travel on stdin: hundreds of distinct ref tips overflow argv limits.
            let a = args(&["rev-list", "--date-order", "--stdin", "--"]);
            let input = crate::stream::revision_input(&tips)?;
            Some(crate::stream::GitStream::git_with_input(
                location, &a, &input, b'\n', 128,
            )?)
        };
        Ok(Self {
            stream,
            cache,
            cached_count: 0,
            oid_width: 0,
            shallow,
            stash_indexes,
        })
    }
    pub(crate) fn page(&mut self, start: usize, limit: usize) -> Result<(Vec<String>, bool)> {
        // Cache only requested IDs plus one lookahead; disk storage makes cursor replay cheap
        // without retaining the entire visited graph in application memory.
        let wanted = start
            .checked_add(limit + 1)
            .ok_or_else(|| Error::new("invalidCursor", "History offset overflow"))?;
        let mut skipped = false;
        let mut pending = Vec::new();
        let mut added = 0;
        while self.cached_count + added < wanted {
            let Some(stream) = self.stream.as_mut() else {
                break;
            };
            let Some(id) = stream.next()? else {
                self.stream.take();
                break;
            };
            if !matches!(id.len(), 40 | 64)
                || !id.iter().all(u8::is_ascii_hexdigit)
                || (self.oid_width != 0 && id.len() != self.oid_width)
            {
                return Err(Error::new(
                    "gitParse",
                    "Invalid object ID in pinned history stream",
                ));
            }
            // The stash record stays a row; only the index commit it points at is plumbing.
            if self
                .stash_indexes
                .iter()
                .any(|index| index.as_bytes() == id.as_slice())
            {
                skipped = true;
                continue;
            }
            self.oid_width = id.len();
            pending.extend_from_slice(&id);
            pending.push(b'\n');
            added += 1;
        }
        if added != 0 {
            self.cache.seek(SeekFrom::End(0))?;
            self.cache.write_all(&pending)?;
            self.cached_count += added;
        }
        // Skipped records never reach the spool, so a page still ends where the spool ends.
        let end = (start + limit).min(self.cached_count);
        self.cache
            .seek(SeekFrom::Start((start * (self.oid_width + 1)) as u64))?;
        let mut bytes = vec![0; (end - start) * (self.oid_width + 1)];
        self.cache.read_exact(&mut bytes)?;
        let ids = process::text(bytes)?.lines().map(String::from).collect();
        Ok((ids, skipped || end < self.cached_count))
    }
}
pub struct Repository {
    pub(crate) opening_state: Mutex<Option<RepositoryState>>,
    pub session: RepositorySession,
    native_ids: Option<[DirectoryId; 3]>,
    pub(crate) history: Mutex<History>,
    /// Cancel flag of the one in-flight search, if any. Held only to swap the flag,
    /// never across a Git subprocess.
    search: Mutex<Option<Arc<AtomicBool>>>,
}
#[derive(Default)]
pub(crate) struct History {
    pub walks: HashMap<String, Walk>,
    pub cursors: HashMap<String, (String, usize)>,
}
pub struct Service {
    repositories: Mutex<HashMap<String, Arc<Repository>>>,
    pub recent_path: PathBuf,
    recent_lock: Mutex<()>,
    /// One mutation lock per underlying repository, keyed by common directory so
    /// linked worktrees — which share refs and objects — serialize with the main
    /// worktree. The registry lock itself is only held while looking the key up;
    /// no global lock is ever held across a Git subprocess.
    mutation_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    pub(crate) clone_operations: Mutex<HashMap<String, Arc<crate::clone::CloneControl>>>,
    pub(crate) commit_graph_jobs: Mutex<crate::commit_graph::Jobs>,
}
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex
        .lock()
        .map_err(|_| Error::new("worker", "Repository lock poisoned"))
}
/// Replaces `path` with `bytes` through a synced temporary file in the same folder
/// and a rename, so a crash never leaves a half-written file.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("io", "Invalid storage path"))?;
    std::fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| Error::from(e.error))?;
    Ok(())
}

type DirectoryId = (u64, u64);

#[cfg(unix)]
fn directory_id(path: &str) -> Option<DirectoryId> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(path).ok()?;
    meta.is_dir().then(|| (meta.dev(), meta.ino()))
}

#[cfg(windows)]
fn directory_id(path: &str) -> Option<DirectoryId> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_DIRECTORY,
        FILE_FLAG_BACKUP_SEMANTICS,
    };
    let dir = OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .ok()?;
    // SAFETY: the structure contains only integer fields and FILETIMEs.
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: dir owns the live handle and info is writable for the call.
    if unsafe { GetFileInformationByHandle(dir.as_raw_handle(), &mut info) } == 0
        || info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0
    {
        return None;
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    (index != 0).then_some((info.dwVolumeSerialNumber.into(), index))
}

fn native_ids(session: &RepositorySession) -> Option<[DirectoryId; 3]> {
    if !matches!(session.location, RepositoryLocation::Native { .. }) {
        return None;
    }
    Some([
        directory_id(&session.root)?,
        directory_id(&session.git_dir)?,
        directory_id(&session.common_dir)?,
    ])
}

fn stale_repository() -> Error {
    Error::new(
        "staleOperation",
        "Repository identity changed or could not be verified; reopen the repository before writing.",
    )
}

const DISCOVERY: &[&str] = &[
    "rev-parse",
    "--path-format=absolute",
    "--is-bare-repository",
    "--absolute-git-dir",
    "--git-common-dir",
];

struct NativeMutationLock(File);

impl Drop for NativeMutationLock {
    fn drop(&mut self) {
        // A concurrent fork can briefly hold a copy of the descriptor until exec.
        let _ = self.0.unlock();
    }
}

fn lock_native_common_dir(common_dir: &Path) -> Result<NativeMutationLock> {
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(common_dir.join(".gitty-mutation.lock"))?;
    match file.try_lock() {
        Ok(()) => {}
        Err(std::fs::TryLockError::WouldBlock) => {
            return Err(Error::new(
                "repositoryBusy",
                "Another Gitty process is mutating this repository",
            ))
        }
        Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
    }
    Ok(NativeMutationLock(file))
}

impl Service {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            repositories: Mutex::new(HashMap::new()),
            recent_path: data_dir.join("recent-repositories.json"),
            recent_lock: Mutex::new(()),
            mutation_locks: Mutex::new(HashMap::new()),
            clone_operations: Mutex::new(HashMap::new()),
            commit_graph_jobs: Mutex::new(crate::commit_graph::Jobs::default()),
        }
    }
    pub fn recent(&self) -> Result<Vec<RepositoryLocation>> {
        let _guard = lock(&self.recent_lock)?;
        self.read_recent()
    }
    fn read_recent(&self) -> Result<Vec<RepositoryLocation>> {
        match std::fs::File::open(&self.recent_path) {
            Ok(file) => {
                let mut v = Vec::new();
                file.take(128 * 1024 + 1).read_to_end(&mut v)?;
                if v.len() > 128 * 1024 {
                    return Err(Error::new(
                        "recentData",
                        "Recent repository data exceeds 128 KiB",
                    ));
                }
                serde_json::from_slice(&v).map_err(|e| Error::new("recentData", e.to_string()))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(e) => Err(e.into()),
        }
    }
    pub fn open(&self, mut location: RepositoryLocation) -> Result<RepositoryState> {
        if let RepositoryLocation::Wsl { path, .. } = &location {
            if !path.starts_with('/') || path.contains('\0') {
                return Err(Error::new(
                    "invalidPath",
                    "WSL repository paths must be absolute Linux paths",
                ));
            }
        }
        if let RepositoryLocation::Ssh {
            host,
            port,
            user,
            path,
        } = &location
        {
            validate_ssh_destination(host, user.as_deref(), *port)?;
            validate_ssh_path(path)?;
        }
        if let RepositoryLocation::Native { path } = &mut location {
            if path.to_ascii_lowercase().starts_with("\\\\wsl") {
                return Err(Error::new(
                    "wslLocationRequired",
                    "Select a WSL distribution instead of opening a WSL UNC path",
                ));
            }
            *path = std::fs::canonicalize(&*path)?
                .to_str()
                .ok_or_else(|| Error::new("unsupportedEncoding", "Repository path is not UTF-8"))?
                .into();
        }
        if lock(&self.repositories)?.len() >= 32 {
            return Err(Error::new(
                "sessionLimit",
                "Close a repository before opening more than 32 sessions",
            ));
        }
        // These fixed outputs share one discovery launch, especially important on WSL.
        let discovery = string(&location, DISCOVERY)?;
        let fields: Vec<_> = discovery.split('\n').collect();
        if !matches!(fields.first(), Some(&"true" | &"false")) {
            return Err(Error::new(
                "gitParse",
                "Malformed repository discovery response",
            ));
        }
        let bare = fields[0] == "true";
        let (git_dir, common_dir) = if fields.len() == 3 {
            (fields[1].to_string(), fields[2].to_string())
        } else {
            // Linux paths may contain newlines, making the combined output ambiguous.
            (
                string(&location, &["rev-parse", "--absolute-git-dir"])?,
                string(
                    &location,
                    &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                )?,
            )
        };
        let root = if bare {
            git_dir.clone()
        } else {
            string(&location, &["rev-parse", "--show-toplevel"])?
        };
        // The remote's own answer becomes a later `-C` argument, so it is subject
        // to the same validation as a path the user typed.
        if matches!(location, RepositoryLocation::Ssh { .. }) {
            validate_ssh_path(&root)?;
        }
        match &mut location {
            RepositoryLocation::Native { path }
            | RepositoryLocation::Wsl { path, .. }
            | RepositoryLocation::Ssh { path, .. } => *path = root.clone(),
        }
        // Reject promisor repositories rather than letting older Git versions implicitly fetch missing objects.
        let partial = process::git(
            &location,
            &args(&[
                "config",
                "--includes",
                "--get-regexp",
                "^(extensions\\.partialclone|remote\\..*\\.promisor)$",
            ]),
        )?;
        if partial.success && !partial.stdout.is_empty() {
            return Err(Error::new(
                "unsupportedPartialClone",
                "Partial/promisor clones are unsupported for guaranteed offline reads",
            ));
        }
        let session = RepositorySession {
            handle: token(),
            location,
            name: root.rsplit(['/', '\\']).next().unwrap_or(&root).to_string(),
            root,
            linked_worktree: git_dir != common_dir,
            git_dir,
            common_dir,
            shallow: false,
            bare,
            head: None,
            head_ref: None,
        };
        let repo = Repository {
            opening_state: Mutex::new(None),
            native_ids: native_ids(&session),
            session,
            history: Mutex::new(History::default()),
            search: Mutex::new(None),
        };
        // Opening and publishing a session must not race worktree move/removal.
        let mutation = self.mutation_lock(&repo)?;
        let _mutation_guard = lock(&mutation)?;
        let state = repo.state()?;
        *lock(&repo.opening_state)? = Some(state.clone());
        // Only recent-file updates serialize with one another; discovery and every
        // Git subprocess above run without holding the session registry lock.
        let _recent_guard = lock(&self.recent_lock)?;
        // Concurrent opens may have filled the registry during discovery.
        if lock(&self.repositories)?.len() >= 32 {
            return Err(Error::new(
                "sessionLimit",
                "Close a repository before opening more than 32 sessions",
            ));
        }
        // The recent list is a convenience: it must never stop a repository from
        // opening. A damaged file is replaced; one that cannot be read at all, or
        // written, is left alone.
        let recent = match self.read_recent() {
            Ok(recent) => Some(recent),
            Err(e) if e.code == "recentData" => Some(vec![]),
            Err(_) => None,
        };
        if let Some(mut recent) = recent {
            recent.retain(|x| x != &repo.session.location);
            recent.insert(0, repo.session.location.clone());
            recent.truncate(20);
            let _ = self.write_recent(&recent);
        }
        lock(&self.repositories)?.insert(repo.session.handle.clone(), Arc::new(repo));
        Ok(state)
    }
    fn write_recent(&self, recent: &[RepositoryLocation]) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(recent)
            .map_err(|e| Error::new("recentData", e.to_string()))?;
        write_atomic(&self.recent_path, &bytes)
    }
    pub fn repo(&self, handle: &str) -> Result<Arc<Repository>> {
        lock(&self.repositories)?
            .get(handle)
            .cloned()
            .ok_or_else(|| Error::new("invalidHandle", "Repository session is closed or unknown"))
    }
    /// Refuse invalidating a worktree still owned by an open session.
    pub(crate) fn require_closed_worktree(&self, repo: &Repository, path: &str) -> Result<()> {
        let mut location = repo.session.location.clone();
        match &mut location {
            RepositoryLocation::Native { path: p }
            | RepositoryLocation::Wsl { path: p, .. }
            | RepositoryLocation::Ssh { path: p, .. } => *p = path.into(),
        }
        let locations: Vec<_> = lock(&self.repositories)?
            .values()
            .map(|other| other.session.location.clone())
            .collect();
        if locations
            .iter()
            .any(|other| crate::worktrees::same_location(other, &location))
        {
            return Err(Error::new(
                "worktreeOpen",
                "Close this worktree’s tab before moving or removing it",
            ));
        }
        Ok(())
    }
    pub(crate) fn relocate_recent_worktree(
        &self,
        from: &RepositoryLocation,
        to: Option<RepositoryLocation>,
    ) -> Result<()> {
        let _guard = lock(&self.recent_lock)?;
        let mut recent = self.read_recent()?;
        for entry in &mut recent {
            if crate::worktrees::same_location(entry, from) {
                if let Some(to) = &to {
                    *entry = to.clone();
                }
            }
        }
        if to.is_none() {
            recent.retain(|entry| !crate::worktrees::same_location(entry, from));
        }
        let mut seen = Vec::new();
        recent.retain(|entry| {
            if seen.contains(entry) {
                false
            } else {
                seen.push(entry.clone());
                true
            }
        });
        self.write_recent(&recent)
    }
    /// Distinct repositories must not share a lock; linked worktrees must.
    pub(crate) fn repository_key(repo: &Repository) -> String {
        match &repo.session.location {
            RepositoryLocation::Native { .. } => format!("native\0{}", repo.session.common_dir),
            RepositoryLocation::Wsl { distribution, .. } => {
                format!("wsl\0{distribution}\0{}", repo.session.common_dir)
            }
            // The same path on two hosts is two repositories, even when the
            // common Git dir happens to read identically.
            RepositoryLocation::Ssh {
                host, port, user, ..
            } => format!(
                "ssh\0{}@{host}:{}\0{}",
                user.as_deref().unwrap_or(""),
                port.map(|p| p.to_string()).unwrap_or_default(),
                repo.session.common_dir
            ),
        }
    }
    fn mutation_lock(&self, repo: &Repository) -> Result<Arc<Mutex<()>>> {
        let key = Self::repository_key(repo);
        let mut locks = lock(&self.mutation_locks)?;
        if locks.len() > 64 {
            // Only locks nobody is waiting on or holding can be forgotten.
            locks.retain(|_, l| Arc::strong_count(l) > 1);
        }
        Ok(locks.entry(key).or_default().clone())
    }
    fn process_mutation_lock(repo: &Repository) -> Result<Option<NativeMutationLock>> {
        let RepositoryLocation::Native { .. } = repo.session.location else {
            return Ok(None);
        };
        repo.check_native_ids()?;
        lock_native_common_dir(Path::new(&repo.session.common_dir)).map(Some)
    }
    /// Serializes a write against every Gitty session for the same repository.
    /// Validation runs inside this lock, but external Git can still race before
    /// the subprocess acquires Git's own index and ref locks.
    pub(crate) fn mutate<T>(
        &self,
        handle: &str,
        f: impl FnOnce(&Repository) -> Result<T>,
    ) -> Result<T> {
        self.mutate_inner(handle, true, f)
    }

    /// Holds the repository mutation lock while a reviewed precondition and its
    /// action run. Nested service mutations on this thread reuse that lock.
    pub(crate) fn mutate_reviewed<T>(
        &self,
        handle: &str,
        f: impl FnOnce(&Repository) -> Result<T>,
    ) -> Result<T> {
        self.mutate_inner(handle, false, f)
    }

    fn mutate_inner<T>(
        &self,
        handle: &str,
        without_read_deadline: bool,
        f: impl FnOnce(&Repository) -> Result<T>,
    ) -> Result<T> {
        let repo = self.repo(handle)?;
        let key = format!("{:p}\0{}", self, Self::repository_key(&repo));
        if MutationScope::contains(&key) {
            repo.verify_mutation_target()?;
            self.repo(handle)?;
            return process::without_read_deadline(|| f(&repo));
        }
        let mutation = self.mutation_lock(&repo)?;
        let waiting = std::time::Instant::now();
        #[cfg(test)]
        if let Some(observer) =
            MUTATION_LOCK_CONTENTION_OBSERVER.with(|slot| slot.borrow_mut().take())
        {
            if matches!(
                mutation.try_lock(),
                Err(std::sync::TryLockError::WouldBlock)
            ) {
                let _ = observer.send(());
            }
        }
        let _guard = lock(&mutation)?;
        // Cross-process coordination is local-native only. External Git remains
        // an independent actor protected by Git's own index/ref locks.
        let _process_guard = Self::process_mutation_lock(&repo)?;
        repo.verify_mutation_target()?;
        self.repo(handle)?;
        let _scope = MutationScope::enter(key);
        if std::env::var_os("GITTY_TRACE_PROCESS").is_some() {
            eprintln!("Gitty mutation lock wait: {:?}", waiting.elapsed());
        }
        if without_read_deadline {
            process::without_read_deadline(|| f(&repo))
        } else {
            f(&repo)
        }
    }
    pub fn stage(&self, handle: &str, paths: &[String]) -> Result<()> {
        self.mutate(handle, |repo| repo.stage(paths))
    }
    pub fn unstage(&self, handle: &str, paths: &[String]) -> Result<()> {
        self.mutate(handle, |repo| repo.unstage(paths))
    }
    pub fn discard(
        &self,
        handle: &str,
        paths: &[String],
        expected_status_fingerprint: &str,
    ) -> Result<()> {
        self.mutate(handle, |repo| {
            repo.discard(paths, expected_status_fingerprint)
        })
    }
    #[cfg(test)]
    pub fn create_commit(&self, handle: &str, message: &str) -> Result<CreatedCommit> {
        self.create_commit_with_identity(handle, message, None, None)
    }
    pub fn create_commit_with_identity(
        &self,
        handle: &str,
        message: &str,
        identity: Option<&CommitIdentity>,
        expected_index: Option<&str>,
    ) -> Result<CreatedCommit> {
        self.mutate(handle, |repo| {
            repo.create_commit(message, identity, expected_index)
        })
    }
    #[cfg(test)]
    pub fn amend_commit(
        &self,
        handle: &str,
        message: &str,
        expected_head: &str,
        expected_head_ref: Option<&str>,
        expected_status_fingerprint: &str,
    ) -> Result<CreatedCommit> {
        self.amend_commit_with_identity(
            handle,
            message,
            None,
            expected_head,
            expected_head_ref,
            expected_status_fingerprint,
            AmendOptions::default(),
        )
    }
    pub fn amend_commit_with_identity(
        &self,
        handle: &str,
        message: &str,
        identity: Option<&CommitIdentity>,
        expected_head: &str,
        expected_head_ref: Option<&str>,
        expected_status_fingerprint: &str,
        options: AmendOptions,
    ) -> Result<CreatedCommit> {
        self.mutate(handle, |repo| {
            repo.amend_commit(
                message,
                identity,
                expected_head,
                expected_head_ref,
                expected_status_fingerprint,
                options,
            )
        })
    }
    pub fn stage_hunk(
        &self,
        handle: &str,
        path: &str,
        hunk_index: usize,
        fingerprint: &str,
        line_indices: Option<Vec<usize>>,
    ) -> Result<()> {
        self.mutate(handle, |repo| {
            repo.change_hunk(
                path,
                hunk_index,
                fingerprint,
                false,
                line_indices.as_deref(),
                false,
            )
        })
    }
    pub fn unstage_hunk(
        &self,
        handle: &str,
        path: &str,
        hunk_index: usize,
        fingerprint: &str,
        line_indices: Option<Vec<usize>>,
    ) -> Result<()> {
        self.mutate(handle, |repo| {
            repo.change_hunk(
                path,
                hunk_index,
                fingerprint,
                true,
                line_indices.as_deref(),
                false,
            )
        })
    }
    pub fn discard_hunk(
        &self,
        handle: &str,
        path: &str,
        hunk_index: usize,
        fingerprint: &str,
    ) -> Result<()> {
        self.mutate(handle, |repo| {
            repo.change_hunk(path, hunk_index, fingerprint, true, None, true)
        })
    }
    /// Cancels the session's in-flight search. Idle or already-closed sessions are
    /// a no-op: a cancel racing with close or completion is not an error.
    pub fn cancel_search(&self, handle: &str) -> Result<()> {
        let repo = lock(&self.repositories)?.get(handle).cloned();
        if let Some(repo) = repo {
            repo.cancel_search();
        }
        Ok(())
    }
    pub fn close(&self, handle: &str) -> Result<()> {
        let removed = lock(&self.repositories)?.remove(handle);
        self.cancel_commit_graph(handle);
        // Reaping pinned streams must never hold the registry lock. In-flight
        // requests retain their Arc and may finish; subsequent lookups fail. A
        // search would otherwise keep scanning for a session nobody can read.
        if let Some(repo) = &removed {
            repo.cancel_search();
        }
        drop(removed);
        Ok(())
    }
    pub fn close_all(&self) {
        let handles = lock(&self.repositories)
            .map(|repositories| repositories.keys().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for handle in handles {
            let _ = self.close(&handle);
        }
    }
}
/// Unregisters a finished search, unless a newer one has already replaced it.
struct SearchSlot<'a> {
    repo: &'a Repository,
    flag: Arc<AtomicBool>,
}
impl Drop for SearchSlot<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.repo.search.lock() {
            if slot.as_ref().is_some_and(|f| Arc::ptr_eq(f, &self.flag)) {
                *slot = None;
            }
        }
    }
}
// Test seam: runs on the searching thread after each scanned record, so a test
// can hold a search mid-scan deterministically instead of racing a fast Git.
#[cfg(test)]
thread_local! {
    pub(crate) static SEARCH_HOOK: std::cell::RefCell<Option<Box<dyn FnMut()>>> =
        const { std::cell::RefCell::new(None) };
}
fn search_superseded() -> Error {
    Error::new("cancelled", "Search superseded")
}
impl Repository {
    fn check_native_ids(&self) -> Result<()> {
        if self.native_ids.is_none() || self.native_ids != native_ids(&self.session) {
            return Err(stale_repository());
        }
        Ok(())
    }

    pub(crate) fn verify_mutation_target(&self) -> Result<()> {
        let s = &self.session;
        if !matches!(s.location, RepositoryLocation::Native { .. }) {
            return Ok(());
        }
        self.check_native_ids()?;
        let mut command = DISCOVERY.to_vec();
        let mut expected = vec![
            if s.bare { "true" } else { "false" },
            &s.git_dir,
            &s.common_dir,
        ];
        if !s.bare {
            command.push("--show-toplevel");
            expected.push(&s.root);
        }
        let probe = |args: &[&str]| string(&s.location, args).map_err(|_| stale_repository());
        // A newline in a path makes Git's combined response ambiguous.
        if expected.iter().any(|field| field.contains('\n')) {
            for (option, value) in command[2..].iter().zip(expected) {
                if probe(&["rev-parse", "--path-format=absolute", option])? != value {
                    return Err(stale_repository());
                }
            }
        } else if probe(&command)? != expected.join("\n") {
            return Err(stale_repository());
        }
        self.check_native_ids()
    }

    /// Unregistered read-only view for reviewing a sibling worktree's status.
    pub(crate) fn worktree_view(&self, root: &str) -> Self {
        let mut session = self.session.clone();
        session.root = root.into();
        session.bare = false;
        match &mut session.location {
            RepositoryLocation::Native { path }
            | RepositoryLocation::Wsl { path, .. }
            | RepositoryLocation::Ssh { path, .. } => *path = root.into(),
        }
        Self {
            native_ids: None,
            session,
            opening_state: Mutex::new(None),
            history: Mutex::new(History::default()),
            search: Mutex::new(None),
        }
    }
    /// Cancels the in-flight search of this session, if any.
    pub fn cancel_search(&self) {
        let flag = self.search.lock().ok().and_then(|mut slot| slot.take());
        if let Some(flag) = flag {
            flag.store(true, Ordering::Relaxed);
        }
    }
    pub fn location(&self) -> &RepositoryLocation {
        &self.session.location
    }
    pub fn state(&self) -> Result<RepositoryState> {
        let mut session = self.session.clone();
        let location = self.location();
        let required = |values: &'static [&'static str]| {
            Box::new(move || string(location, values).map(Some))
                as Box<dyn FnOnce() -> Result<Option<String>> + Send + '_>
        };
        let [shallow, raw, remotes]: [Result<Option<String>>; 3] =
            process::parallel(vec![
                required(&["rev-parse", "--is-shallow-repository"]),
                required(&["for-each-ref", "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)%00%(HEAD)", "refs/heads", "refs/remotes", "refs/tags", "refs/stash"]),
                required(&["remote"]),
            ])
            .try_into()
            .unwrap_or_else(|_| unreachable!());
        session.shallow = shallow?.unwrap_or_default() == "true";
        let raw = raw?.unwrap_or_default();
        let remotes: Vec<String> = remotes?
            .unwrap_or_default()
            .lines()
            .map(String::from)
            .collect();
        // Deepening a shallow clone can change the graph without moving any ref
        // or changing the boolean shallow flag. Hash the actual boundary file
        // through Git so WSL uses Linux paths and no objects are written.
        let shallow_boundary = if session.shallow {
            let path = string(
                self.location(),
                &[
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-path",
                    "shallow",
                ],
            )?;
            Some(string(
                self.location(),
                &["hash-object", "--no-filters", "--", &path],
            )?)
        } else {
            None
        };
        let mut refs = vec![];
        // `%(HEAD)` marks the checked-out branch, so one listing supplies the
        // reference set and HEAD instead of separate symbolic-ref/rev-parse probes.
        let mut attached: Option<(String, String)> = None;
        for line in raw.lines().filter(|s| !s.is_empty()) {
            let f: Vec<_> = line.split('\0').collect();
            if f.len() != 6 {
                return Err(Error::new("gitParse", "Malformed reference record"));
            }
            let id = if f[1] == "commit" {
                f[2].to_string()
            } else if f[3] == "commit" {
                f[4].to_string()
            } else {
                // Not a commit and not a tag that peels to one: it cannot be a
                // history row, so it is skipped without a per-ref `rev-parse`.
                continue;
            };
            let (prefix, kind) = if f[0].starts_with("refs/heads/") {
                ("refs/heads/", "local")
            } else if f[0].starts_with("refs/remotes/") {
                ("refs/remotes/", "remote")
            } else if f[0] == "refs/stash" {
                // The stash reflog's tip; the sidebar and graph show it apart from branches.
                ("refs/", "stash")
            } else {
                ("refs/tags/", "tag")
            };
            if f[5] == "*" {
                attached = Some((f[0].to_string(), id.clone()));
            }
            refs.push(RepositoryRef {
                name: f[0].trim_start_matches(prefix).into(),
                full_name: f[0].into(),
                commit_id: id,
                kind: kind.into(),
            });
        }
        match attached {
            Some((head_ref, head)) => {
                session.head_ref = Some(head_ref);
                session.head = Some(head);
            }
            None => {
                // Detached HEAD, an unborn branch, or a symbolic HEAD outside the
                // listed namespaces: ask Git for the pair directly.
                session.head_ref = optional(self.location(), &["symbolic-ref", "-q", "HEAD"])?;
                session.head =
                    optional(self.location(), &["rev-parse", "--verify", "HEAD^{commit}"])?;
            }
        }
        let fingerprint = fingerprint((
            &raw,
            &session.head,
            &session.head_ref,
            session.shallow,
            &shallow_boundary,
            &remotes,
        ));
        Ok(RepositoryState {
            session,
            refs,
            remotes,
            fingerprint,
        })
    }
    pub fn tips(&self, branch: Option<&str>) -> Result<(Vec<String>, bool)> {
        let state = self.state()?;
        if let Some(branch) = branch.filter(|s| !s.is_empty()) {
            return Ok((
                vec![resolve(self.location(), branch)?],
                state.session.shallow,
            ));
        }
        let mut tips: Vec<_> = state.refs.into_iter().map(|r| r.commit_id).collect();
        tips.extend(state.session.head);
        tips.sort();
        tips.dedup();
        Ok((tips, state.session.shallow))
    }
    pub fn history(
        &self,
        cursor: Option<String>,
        limit: usize,
        query: HistoryQuery,
    ) -> Result<HistoryPage> {
        self.history_with_state(cursor, limit, query, None)
    }
    pub(crate) fn history_with_state(
        &self,
        cursor: Option<String>,
        limit: usize,
        query: HistoryQuery,
        state: Option<&RepositoryState>,
    ) -> Result<HistoryPage> {
        let limit = limit.clamp(1, 200);
        let mut history = lock(&self.history)?;
        let (generation, start) = if let Some(cursor) = cursor {
            history.cursors.get(&cursor).cloned().ok_or_else(|| {
                Error::new("staleCursor", "History cursor expired; reload history")
            })?
        } else {
            // A new generation expires old cursors explicitly. Retaining eight
            // paused rev-list processes per tab consumes remote SSH sessions even
            // though only the latest walk is normally used. Never restart an old
            // cursor against current refs: it must report staleCursor instead.
            history.walks.clear();
            history.cursors.clear();
            let (tips, shallow) = if let Some(state) = state {
                let mut tips: Vec<_> = state.refs.iter().map(|r| r.commit_id.clone()).collect();
                tips.extend(state.session.head.clone());
                tips.sort();
                tips.dedup();
                (tips, state.session.shallow)
            } else {
                self.tips(query.branch.as_deref())?
            };
            let fetched = if state.is_none() {
                Some(self.state()?)
            } else {
                None
            };
            let stash_tips: Vec<_> = state
                .or(fetched.as_ref())
                .into_iter()
                .flat_map(|state| state.refs.iter())
                .filter(|r| r.kind == "stash")
                .map(|r| r.commit_id.clone())
                .collect();
            let stash_indexes = stash_tips
                .iter()
                .filter_map(|tip| {
                    optional(
                        self.location(),
                        &["rev-parse", "-q", "--verify", &format!("{tip}^2")],
                    )
                    .ok()
                    .flatten()
                })
                .collect();
            let generation = token();
            let walk = Walk::new(self.location(), tips, shallow, stash_indexes)?;
            history.walks.insert(generation.clone(), walk);
            (generation, 0)
        };
        let walk = history
            .walks
            .get_mut(&generation)
            .ok_or_else(|| Error::new("staleCursor", "History generation expired"))?;
        let shallow = walk.shallow;
        let (ids, more) = match walk.page(start, limit) {
            Ok(page) => page,
            Err(e) => {
                history.walks.remove(&generation);
                history.cursors.retain(|_, (g, _)| g != &generation);
                return Err(e);
            }
        };
        let end = start + ids.len();
        let cursor = if more {
            if let Some((cursor, _)) = history
                .cursors
                .iter()
                .find(|(_, value)| value.0 == generation && value.1 == end)
            {
                Some(cursor.clone())
            } else {
                let c = token();
                history.cursors.insert(c.clone(), (generation.clone(), end));
                Some(c)
            }
        } else {
            None
        };
        drop(history);
        let commits = crate::commit::batch(self.location(), &ids)?;
        Ok(HistoryPage {
            commits,
            cursor,
            generation,
            shallow,
            first_page_millis: None,
        })
    }
    pub fn commit(&self, revision: &str) -> Result<CommitDetail> {
        let id = resolve(self.location(), revision)?;
        let raw = process::checked(self.location(), &args(&["cat-file", "commit", &id]))?;
        crate::commit::parse(&id, &raw)
    }
    pub fn commit_edit_eligibility(&self, revision: &str) -> Result<CommitEditEligibility> {
        let id = resolve(self.location(), revision)?;
        let mut detail = CommitEditEligibility {
            can_edit_message: false,
            edit_disabled_reason: None,
        };
        match self.message_edit_block(&id) {
            Ok(None) => detail.can_edit_message = true,
            Ok(Some(reason)) => detail.edit_disabled_reason = Some(reason),
            Err(error) => {
                detail.edit_disabled_reason = Some(format!(
                    "Editing is unavailable because eligibility could not be checked: {}",
                    error.message
                ))
            }
        }
        Ok(detail)
    }
    pub fn require_worktree(&self) -> Result<()> {
        if self.session.bare {
            Err(Error::new(
                "bareRepository",
                "This operation requires a working tree",
            ))
        } else {
            Ok(())
        }
    }
    pub fn status(&self) -> Result<RepositoryStatus> {
        self.read_status(false)
    }

    /// Display reads keep the file list usable even when checking every untracked
    /// byte is too expensive. Writes that need a reviewed fingerprint use `status`.
    pub fn display_status(&self) -> Result<RepositoryStatus> {
        self.read_status(true)
    }

    fn read_status(&self, for_display: bool) -> Result<RepositoryStatus> {
        let mut status = self
            .status_entries()
            .map_err(|e| status_error("Listing working-tree changes", e))?;
        let untracked: Vec<&str> = status
            .entries
            .iter()
            .filter(|e| e.untracked)
            .map(|e| e.path.as_str())
            .collect();
        let tracked_changes = status
            .entries
            .iter()
            .any(|e| !e.untracked && e.worktree_status != ".");
        let [tracked, content]: [Result<u64>; 2] = process::parallel(vec![
            Box::new(|| {
                if tracked_changes {
                    self.tracked_content_hash()
                } else {
                    Ok(0)
                }
            }),
            Box::new(|| {
                if !for_display {
                    return self.untracked_content_hash(&untracked);
                }
                // ponytail: fixed path-count ceiling; use per-action review if
                // large trees need safe writes without a full content scan.
                if untracked.len() > DISPLAY_UNTRACKED_LIMIT {
                    return Err(Error::new(
                        "scanLimit",
                        format!("more than {DISPLAY_UNTRACKED_LIMIT} untracked paths"),
                    ));
                }
                process::with_read_timeout(DISPLAY_UNTRACKED_TIMEOUT, || {
                    self.untracked_content_hash(&untracked)
                })
            }),
        ])
        .try_into()
        .unwrap_or_else(|_| unreachable!());
        let tracked = tracked.map_err(|e| status_error("Checking tracked file contents", e))?;
        let phase = format!("Checking contents of {} untracked paths", untracked.len());
        match content {
            Ok(content) => {
                status.fingerprint = fingerprint((&status.fingerprint, tracked, content));
            }
            Err(error) if for_display && matches!(error.code.as_str(), "scanLimit" | "timeout") => {
                let path_state = fingerprint((&status.fingerprint, tracked));
                status.fingerprint = format!("{INCOMPLETE_STATUS_PREFIX}{path_state}");
                status.warning = Some(format!(
                    "{phase} was cut short ({}). The file list is available, but some actions require a full check. If these are generated files, ignore their directory and refresh.",
                    error.message
                ));
            }
            Err(error) => return Err(status_error(&phase, error)),
        }
        Ok(status)
    }
    /// Porcelain includes index object IDs, but only status letters for working
    /// files. Hash actual binary-capable patches so repeated same-size edits
    /// invalidate the inspector, including files with restored mtimes.
    fn tracked_content_hash(&self) -> Result<u64> {
        self.tracked_content_hash_at(&[])
    }

    pub(crate) fn tracked_content_hash_at(&self, paths: &[String]) -> Result<u64> {
        let mut hash = DefaultHasher::new();
        let mut a = args(&[
            "diff",
            "--ours",
            "--binary",
            "--full-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "--ignore-submodules=none",
            "--",
        ]);
        a.extend_from_slice(paths);
        if matches!(self.location(), RepositoryLocation::Ssh { .. }) {
            let output = process::run(process::git_digest_command(self.location(), &a)?)?;
            if !output.success {
                return Err(self.failed(&output));
            }
            let digest = process::text_ref(&output.stdout)?.trim_end_matches('\n');
            if !matches!(digest.len(), 40 | 64)
                || !digest.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return Err(Error::new("gitParse", "Invalid remote content digest"));
            }
            digest.hash(&mut hash);
            return Ok(hash.finish());
        }
        let mut stream = crate::stream::GitStream::diff(self.location(), &a)?;
        while let Some(record) = stream.next()? {
            record.hash(&mut hash);
        }
        Ok(hash.finish())
    }
    /// Hashes untracked content with `hash-object --stdin-paths` batches (one
    /// process unless the path list exceeds a batch) rather than a process per file.
    /// A name the line protocol cannot carry verbatim, or a file Git refuses to hash
    /// (a dangling symlink, a symlink to a folder, a file that vanished), gets one
    /// no-index patch of its own; the files around it stay batched.
    pub(crate) fn untracked_content_hash(&self, paths: &[&str]) -> Result<u64> {
        let mut hash = DefaultHasher::new();
        // Git reports untracked embedded repositories as a single directory even
        // with -uall; neither a blob hash nor a file patch can represent one.
        let files: Vec<&str> = paths
            .iter()
            .copied()
            .filter(|p| !p.ends_with('/'))
            .collect();
        paths.hash(&mut hash);
        let mut run: Vec<&str> = vec![];
        for path in files {
            if path.contains(['\n', '\r']) || path.starts_with('"') {
                self.hash_untracked_run(&mut hash, &run)?;
                run.clear();
                self.hash_untracked_patch(&mut hash, path)?;
            } else {
                run.push(path);
            }
        }
        self.hash_untracked_run(&mut hash, &run)?;
        Ok(hash.finish())
    }
    /// Batches stay under the 8 MiB stdin limit. When Git stops at a file it cannot
    /// hash, the hashes it already printed cover the files before it, so only that
    /// file leaves the batch and the rest are submitted again.
    fn hash_untracked_run(&self, hash: &mut DefaultHasher, files: &[&str]) -> Result<()> {
        for chunk in path_batches(files, UNTRACKED_HASH_BATCH_BYTES) {
            let mut rest: &[&str] = &chunk;
            while !rest.is_empty() {
                let command = process::git_command(
                    self.location(),
                    &args(&["hash-object", "--no-filters", "--stdin-paths"]),
                )?;
                let input = rest.join("\n") + "\n";
                let o = process::run_with_input_for(
                    command,
                    input.as_bytes(),
                    process::remaining_timeout()?,
                    8 * 1024 * 1024,
                )?;
                let lines: Vec<&[u8]> = o
                    .stdout
                    .split(|b| *b == b'\n')
                    .filter(|l| !l.is_empty())
                    .collect();
                if o.success && lines.len() == rest.len() {
                    lines.hash(hash);
                    break;
                }
                // At least one file always leaves the batch, so this terminates.
                let hashed = lines.len().min(rest.len() - 1);
                lines[..hashed].hash(hash);
                self.hash_untracked_patch(hash, rest[hashed])?;
                rest = &rest[hashed + 1..];
            }
        }
        Ok(())
    }
    pub(crate) fn hash_untracked_patch(&self, hash: &mut DefaultHasher, path: &str) -> Result<()> {
        let a = args(&[
            "diff",
            "--no-index",
            "--binary",
            "--full-index",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--",
            "/dev/null",
            path,
        ]);
        let mut stream = crate::stream::GitStream::diff(self.location(), &a)?;
        while let Some(record) = stream.next()? {
            record.hash(hash);
        }
        Ok(())
    }
    // Internal diff validation needs paths/status only, not refresh fingerprints.
    pub fn status_entries(&self) -> Result<RepositoryStatus> {
        self.status_entries_at(None)
    }
    /// Preview validation may inspect just one literal path; refreshes and writes
    /// continue to use the complete working status above.
    pub(crate) fn status_entries_at(&self, path: Option<&str>) -> Result<RepositoryStatus> {
        self.require_worktree()?;
        let mut a = args(&[
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ]);
        if let Some(path) = path {
            validate_path(path)?;
            a.extend(args(&["--", path]));
        }
        let bytes = process::checked(self.location(), &a)?;
        let fingerprint = fingerprint(&bytes);
        let raw = process::text(bytes)?;
        let mut fields = raw.split('\0').filter(|s| !s.is_empty());
        let mut entries = vec![];
        let mut staged = vec![];
        let mut head = None;
        let mut head_ref = None;
        while let Some(record) = fields.next() {
            if let Some(v) = record.strip_prefix("# branch.oid ") {
                if v != "(initial)" {
                    head = Some(v.into());
                }
                continue;
            }
            if let Some(v) = record.strip_prefix("# branch.head ") {
                if v != "(detached)" {
                    head_ref = Some(format!("refs/heads/{v}"));
                }
                continue;
            }
            if record.starts_with('#') || record.starts_with('!') {
                continue;
            }
            let kind = record.as_bytes()[0];
            let (path, xy, old_path) = match kind {
                b'?' => (&record[2..], "??", None),
                b'1' | b'2' | b'u' => {
                    let n = if kind == b'1' {
                        9
                    } else if kind == b'2' {
                        10
                    } else {
                        11
                    };
                    let f: Vec<_> = record.splitn(n, ' ').collect();
                    if f.len() != n {
                        return Err(Error::new("gitParse", "Malformed porcelain status"));
                    }
                    let old = if kind == b'2' {
                        Some(
                            fields
                                .next()
                                .ok_or_else(|| Error::new("gitParse", "Missing rename source"))?
                                .into(),
                        )
                    } else {
                        None
                    };
                    // X != '.': the index entry differs from HEAD. Record what the
                    // index holds there (mode, object), so HEAD plus these is the index.
                    let x = f[1].as_bytes().first().copied();
                    if kind != b'u' && x != Some(b'.') {
                        staged.push((f[n - 1].to_owned(), f[4].to_owned(), f[7].to_owned()));
                        if x == Some(b'R') {
                            let source = old.clone().unwrap_or_default();
                            staged.push((source, "000000".into(), "0".repeat(f[7].len())));
                        }
                    }
                    (f[n - 1], f[1], old)
                }
                _ => return Err(Error::new("gitParse", "Unknown porcelain status record")),
            };
            if xy.len() != 2 {
                return Err(Error::new("gitParse", "Invalid status code"));
            }
            entries.push(StatusEntry {
                path: path.into(),
                old_path,
                index_status: xy[0..1].into(),
                worktree_status: xy[1..2].into(),
                conflicted: kind == b'u',
                untracked: kind == b'?',
            });
        }
        staged.sort();
        Ok(RepositoryStatus {
            index_fingerprint: index_fingerprint(&head, &head_ref, &staged),
            entries,
            head,
            head_ref,
            fingerprint,
            warning: None,
        })
    }
    /// At most one search runs per session: starting one cancels the previous, which
    /// fails with the `cancelled` code (as does closing the session).
    pub fn search(&self, query: SearchQuery) -> Result<SearchResult> {
        self.search_cancellable(query, Arc::new(AtomicBool::new(false)))
    }

    /// The caller can cancel before registration as well as during the Git walk.
    pub fn search_cancellable(
        &self,
        query: SearchQuery,
        flag: Arc<AtomicBool>,
    ) -> Result<SearchResult> {
        if query.text.len() > 4096 {
            return Err(Error::new("invalidQuery", "Search text is too long"));
        }
        let previous = lock(&self.search)?.replace(flag.clone());
        if let Some(previous) = previous {
            previous.store(true, Ordering::Relaxed);
        }
        let _slot = SearchSlot {
            repo: self,
            flag: flag.clone(),
        };
        self.search_with(query, &flag).map_err(|e| {
            if e.code == "cancelled" {
                search_superseded()
            } else {
                e
            }
        })
    }
    fn search_with(&self, query: SearchQuery, cancel: &Arc<AtomicBool>) -> Result<SearchResult> {
        let cancelled = || cancel.load(Ordering::Relaxed);
        let state = self.state()?;
        if cancelled() {
            return Err(search_superseded());
        }
        let needle = query.text.to_lowercase();
        let mut ref_matches: HashSet<String> = state
            .refs
            .iter()
            .filter(|r| {
                (needle.starts_with("refs/") && r.full_name.to_lowercase().contains(&needle))
                    || r.name.to_lowercase().contains(&needle)
            })
            .map(|r| r.commit_id.clone())
            .collect();
        if "head".contains(&needle) {
            ref_matches.extend(state.session.head.clone());
        }
        let mut tips = if let Some(branch) = query.branch.as_deref().filter(|b| !b.is_empty()) {
            vec![resolve(self.location(), branch)?]
        } else {
            let mut ids: Vec<_> = state.refs.into_iter().map(|r| r.commit_id).collect();
            ids.extend(state.session.head);
            ids
        };
        tips.sort();
        tips.dedup();
        if tips.is_empty() {
            return Ok(SearchResult {
                commits: vec![],
                truncated: false,
            });
        }
        let mut a = args(&[
            "log",
            "--topo-order",
            "--no-show-signature",
            // Author identity fields are single-line commit headers. Keep each
            // commit in one NUL-framed record instead of four cross-thread sends.
            "--format=%H%n%an%n%ae%n%B%x00",
        ]);
        if let Some(since) = query.since {
            a.push(format!("--since-as-filter={since}"));
        }
        if let Some(until) = query.until {
            a.push(format!("--until={until}"));
        }
        // Tips travel on stdin; the pathspec after `--` stays on argv.
        a.extend(args(&["--stdin", "--"]));
        if let Some(path) = query.path {
            validate_path(&path)?;
            a.push(path);
        }
        let input = crate::stream::revision_input(&tips)?;
        // Apply structural filters in Git once, then OR textual fields on that same
        // topological stream. --grep plus --author would incorrectly be an AND.
        let mut stream = crate::stream::GitStream::git_with_input(
            self.location(),
            &a,
            &input,
            0,
            32 * 1024 * 1024,
        )?
        .with_cancel(cancel.clone());
        let mut ids = Vec::new();
        while let Some(raw) = stream.next()? {
            let Some(start) = raw.iter().position(|&byte| byte != b'\n') else {
                continue;
            };
            let mut fields = raw[start..].splitn(4, |&byte| byte == b'\n');
            let id = fields.next().unwrap();
            if !matches!(id.len(), 40 | 64) || !id.iter().all(u8::is_ascii_hexdigit) {
                return Err(Error::new("gitParse", "Malformed search commit ID"));
            }
            let id = process::text_ref(id)?;
            let mut field = || -> Result<&[u8]> {
                fields
                    .next()
                    .ok_or_else(|| Error::new("gitParse", "Incomplete search record"))
            };
            let author = field()?;
            let email = field()?;
            let message = field()?;
            #[cfg(test)]
            SEARCH_HOOK.with(|hook| {
                if let Some(hook) = hook.borrow_mut().as_mut() {
                    hook();
                }
            });
            // Undeclared legacy encodings can survive Git's log formatting.
            let matches_text = |bytes: &[u8]| {
                String::from_utf8_lossy(bytes)
                    .to_lowercase()
                    .contains(&needle)
            };
            if needle.is_empty()
                || id.starts_with(&needle)
                || matches_text(author)
                || matches_text(email)
                || matches_text(message)
                || ref_matches.contains(id)
            {
                ids.push(id.to_string());
                if ids.len() == 501 {
                    break;
                }
            }
        }
        drop(stream);
        // Results need only summaries: one `cat-file --batch` per chunk of IDs
        // instead of rev-parse + cat-file + an eligibility check per result.
        let mut commits = Vec::with_capacity(ids.len().min(500));
        for chunk in ids[..ids.len().min(500)].chunks(200) {
            if cancelled() {
                return Err(search_superseded());
            }
            commits.extend(crate::commit::batch(self.location(), chunk)?);
        }
        if cancelled() {
            return Err(search_superseded());
        }
        Ok(SearchResult {
            commits,
            truncated: ids.len() > 500,
        })
    }
}
pub fn validate_path(path: &str) -> Result<()> {
    if path.is_empty()
        || path.contains('\0')
        || path.starts_with('/')
        || path.split('/').any(|p| p == "..")
        || Path::new(path).is_absolute()
        || Path::new(path).components().any(|c| {
            matches!(
                c,
                std::path::Component::ParentDir | std::path::Component::Prefix(_)
            )
        })
    {
        return Err(Error::new(
            "invalidPath",
            "Expected a repository-relative file path",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod mutation_lock_tests {
    use super::*;
    use std::{
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    #[test]
    fn child_process_holds_lock_for_parent_test() {
        let Ok(directory) = std::env::var("GITTY_LOCK_CHILD_DIR") else {
            return;
        };
        let directory = Path::new(&directory);
        let _lock = lock_native_common_dir(directory).unwrap();
        std::fs::write(directory.join("ready"), b"ready").unwrap();
        let release = directory.join("release");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !release.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        assert!(release.exists(), "parent did not release lock test child");
    }

    #[test]
    fn native_common_directory_lock_is_shared_across_processes_and_released() {
        let directory = tempfile::tempdir().unwrap();
        let executable = std::env::current_exe().unwrap();
        let mut child = Command::new(executable)
            .args([
                "--exact",
                "repository::mutation_lock_tests::child_process_holds_lock_for_parent_test",
                "--nocapture",
            ])
            .env("GITTY_LOCK_CHILD_DIR", directory.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let ready = directory.path().join("ready");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !ready.exists() && Instant::now() < deadline {
            assert!(
                child.try_wait().unwrap().is_none(),
                "lock child exited before acquiring lock"
            );
            thread::sleep(Duration::from_millis(5));
        }
        assert!(ready.exists(), "lock child did not acquire lock");

        let second = OpenOptions::new()
            .read(true)
            .write(true)
            .open(directory.path().join(".gitty-mutation.lock"))
            .unwrap();
        assert!(second.try_lock().is_err());
        std::fs::write(directory.path().join("release"), b"release").unwrap();
        assert!(child.wait().unwrap().success());
        second.try_lock().unwrap();
    }

    #[test]
    fn nested_write_rechecks_target_after_review() {
        let root = crate::tests::init();
        let data = tempfile::tempdir().unwrap();
        let mut service = Service::new(data.path().into());
        let handle = crate::tests::open(&mut service, root.path()).session.handle;
        let error = service
            .mutate_reviewed(&handle, |_| {
                crate::tests::git(root.path(), &["config", "core.bare", "true"]);
                service.mutate::<()>(&handle, |_| panic!("nested write reached a changed target"))
            })
            .unwrap_err();
        assert_eq!(error.code, "staleOperation");
    }

    #[test]
    fn mutation_returns_repository_busy_without_running_write_when_lock_is_held() {
        let root = tempfile::tempdir().unwrap();
        assert!(Command::new("git")
            .args(["init", root.path().to_str().unwrap()])
            .status()
            .unwrap()
            .success());
        let service = Service::new(root.path().join("app-data"));
        let state = service
            .open(RepositoryLocation::Native {
                path: root.path().to_string_lossy().into_owned(),
            })
            .unwrap();
        let repo = service.repo(&state.session.handle).unwrap();
        let _held = lock_native_common_dir(Path::new(&repo.session.common_dir)).unwrap();
        let mut wrote = false;
        let error = service
            .mutate(&state.session.handle, |_| {
                wrote = true;
                Ok(())
            })
            .unwrap_err();
        assert_eq!(error.code, "repositoryBusy", "{error:?}");
        assert!(!wrote);
    }
}
