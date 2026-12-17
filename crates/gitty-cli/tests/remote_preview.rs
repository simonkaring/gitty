use serde_json::{json, Value};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read, Seek, Write},
    path::Path,
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

const TIMEOUT: Duration = Duration::from_secs(15);
const HELPER_VERSION: &str = env!("CARGO_PKG_VERSION");
const PROFILE: &str = "remoteReadOnly";

fn repo_command(program: &str, repo: &Path) -> Command {
    let mut command = Command::new(program);
    for (key, _) in std::env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            command.env_remove(key);
        }
    }
    command
        .current_dir(repo)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env(
            "GIT_CONFIG_GLOBAL",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
        );
    command
}

struct Process(Child);

impl Process {
    fn wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            if let Some(status) = self.0.try_wait()? {
                return Ok(Some(status));
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if self.0.kill().is_ok() {
            let _ = self.wait();
        }
    }
}

fn git(repo: &Path, args: &[&str]) -> Vec<u8> {
    // Files avoid waiting on a pipe while the child is trying to write to it.
    let mut stdout = tempfile::tempfile().unwrap();
    let mut child = Process(
        repo_command("git", repo)
            .args(args)
            .stdin(Stdio::null())
            .stdout(stdout.try_clone().unwrap())
            .spawn()
            .unwrap(),
    );
    let status = child
        .wait()
        .unwrap()
        .unwrap_or_else(|| panic!("git {args:?} timed out"));
    assert!(status.success(), "git {args:?} failed: {status}");
    stdout.rewind().unwrap();
    let mut bytes = Vec::new();
    stdout.read_to_end(&mut bytes).unwrap();
    bytes
}

fn head(repo: &Path) -> String {
    String::from_utf8(git(repo, &["rev-parse", "HEAD"]))
        .unwrap()
        .trim_end()
        .to_owned()
}

struct Client {
    child: Process,
    input: Option<ChildStdin>,
    output: Receiver<String>,
    next_id: u64,
}

impl Client {
    fn spawn(repo: &Path) -> Self {
        let mut child = Process(
            repo_command(env!("CARGO_BIN_EXE_gitty-cli"), repo)
                .args(["serve", "--stdio", "--remote-read-only"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let input = child.0.stdin.take().unwrap();
        let stdout = child.0.stdout.take().unwrap();
        let (send, output) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            input: Some(input),
            output,
            next_id: 0,
        }
    }

    fn receive(&self, deadline: Instant, context: &str) -> Value {
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for {context}");
        let line = self
            .output
            .recv_timeout(remaining)
            .unwrap_or_else(|error| panic!("waiting for {context}: {error}"));
        let message: Value = serde_json::from_str(&line)
            .unwrap_or_else(|error| panic!("invalid stdio message for {context}: {error}: {line}"));
        assert_eq!(message["version"], 1, "{message}");
        message
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        self.request_version(1, method, params)
    }

    fn request_version(&mut self, version: u8, method: &str, params: Value) -> Value {
        self.next_id += 1;
        let id = self.next_id;
        let request = json!({"version":version,"id":id,"method":method,"params":params});
        let input = self.input.as_mut().unwrap();
        writeln!(input, "{request}").unwrap();
        input.flush().unwrap();
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let message = self.receive(deadline, method);
            if message.get("event").is_some() {
                assert_eq!(message["event"]["kind"], "repository_changed", "{message}");
            }
            if message.get("event").is_none() {
                assert_eq!(message["id"], id, "{method}: {message}");
                return message;
            }
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let response = self.request(method, params);
        assert!(response["error"].is_null(), "{method}: {response}");
        response.get("result").cloned().expect("missing result")
    }

    fn reject(&mut self, method: &str, params: Value) {
        let response = self.request(method, params);
        assert!(
            response["error"]["code"].is_string(),
            "{method}: {response}"
        );
        assert!(response["result"].is_null(), "{method}: {response}");
    }

    fn handshake(&mut self) {
        let capabilities = self.call(
            "capabilities",
            json!({"profile":PROFILE,"helperVersion":HELPER_VERSION}),
        );
        assert_eq!(capabilities["profile"], PROFILE);
        assert_eq!(capabilities["helperVersion"], HELPER_VERSION);
        assert_eq!(capabilities["protocol"]["major"], 1);
        let methods = capabilities["methods"].as_array().unwrap();
        assert_eq!(methods.len(), 6);
        for method in [
            "capabilities",
            "repository_open",
            "repository_watch",
            "repository_snapshot",
            "repository_history",
            "repository_close",
        ] {
            assert!(methods.iter().any(|entry| entry == method), "{methods:?}");
        }
        assert_eq!(capabilities["locations"], json!(["native"]));
        assert_eq!(capabilities["promptPolicy"], "disabled");
        assert_eq!(capabilities["accountPolicy"], "disabled");
    }

    fn open(&mut self, repo: &Path, expected_head: &str) -> String {
        let state = self.call("repository_open", json!({}));
        let session = &state["session"];
        assert_eq!(session["location"]["kind"], "native");
        assert_eq!(
            Path::new(session["root"].as_str().unwrap())
                .canonicalize()
                .unwrap(),
            repo.canonicalize().unwrap()
        );
        assert_eq!(session["head"], expected_head);
        assert!(state["refs"].is_array());
        session["handle"].as_str().unwrap().to_owned()
    }

    fn snapshot(&mut self, handle: &str, expected_head: &str) -> Value {
        let snapshot = self.call("repository_snapshot", json!({"handle":handle,"history":{}}));
        assert_eq!(snapshot["state"]["session"]["handle"], handle);
        assert_eq!(snapshot["state"]["session"]["head"], expected_head);
        assert_eq!(snapshot["status"]["head"], expected_head);
        assert_eq!(snapshot["history"]["commits"][0]["id"], expected_head);
        snapshot
    }

    fn changed(&self, handle: &str) {
        let message = self.receive(Instant::now() + TIMEOUT, "repository_changed");
        assert_eq!(message["event"]["kind"], "repository_changed", "{message}");
        assert_eq!(message["event"]["data"]["handle"], handle, "{message}");
    }

    fn disconnect(mut self) {
        drop(self.input.take());
        let status = self
            .child
            .wait()
            .unwrap()
            .expect("helper did not exit on EOF");
        assert!(status.success(), "helper exited with {status}");
    }
}

#[test]
fn preview_requires_negotiation_and_denies_other_locations_and_methods() {
    let repo = tempfile::tempdir().unwrap();
    git(
        repo.path(),
        &["init", "--quiet", "--template=", "-b", "main"],
    );
    let nested = repo.path().join("nested");
    fs::create_dir(&nested).unwrap();
    let mut client = Client::spawn(&nested);
    client.handshake();
    assert_eq!(
        client.request("repository_open", json!({}))["error"]["code"],
        "invalidPath"
    );
    git(&nested, &["init", "--quiet", "--template=", "-b", "main"]);
    client.reject("capabilities", json!({}));
    let opened = client.call("repository_open", json!({}));
    let handle = &opened["session"]["handle"];
    git(
        &nested,
        &["config", "core.worktree", repo.path().to_str().unwrap()],
    );
    for method in [
        "repository_watch",
        "repository_history",
        "repository_snapshot",
    ] {
        assert_eq!(
            client.request(method, json!({"handle":handle}))["error"]["code"],
            "staleOperation"
        );
    }
    client.call("repository_close", json!({"handle":handle}));
    client.reject("repository_open", json!({}));
    client.disconnect();

    let mut client = Client::spawn(repo.path());
    let handshake = json!({"profile":PROFILE,"helperVersion":HELPER_VERSION});
    assert_eq!(
        client.request_version(2, "capabilities", handshake)["error"]["code"],
        "unsupportedProtocol"
    );
    client.reject("capabilities", json!({}));
    client.reject(
        "capabilities",
        json!({"profile":PROFILE,"helperVersion":"wrong"}),
    );
    client.reject(
        "capabilities",
        json!({"profile":PROFILE,"helperVersion":HELPER_VERSION,"extra":true}),
    );
    for method in [
        "repository_open",
        "repository_snapshot",
        "repository_cancel_clone",
        "repository_prompt_reply",
    ] {
        assert_eq!(
            client.request(method, json!({}))["error"]["code"],
            "handshakeRequired"
        );
    }
    client.handshake();
    for kind in ["native", "wsl", "ssh"] {
        client.reject(
            "repository_open",
            json!({"location":{"kind":kind,"path":nested}}),
        );
    }
    let opened = client.call("repository_open", json!({}));
    assert!(opened["session"]["handle"].is_string());
    for method in gitty_core::protocol::supported_methods(true, true)
        .into_iter()
        .chain([
            "unknown_method".to_owned(),
            "repository_open_path".to_owned(),
        ])
    {
        if !gitty_core::AgentService::PREVIEW_METHODS.contains(&method.as_str()) {
            let response = client.request(&method, json!({}));
            assert_eq!(
                response["error"]["code"], "unsupportedOperation",
                "{method}: {response}"
            );
        }
    }
    client.disconnect();
}

#[test]
fn preview_rejects_mixed_startup_policies() {
    let dir = tempfile::tempdir().unwrap();
    let mut command = repo_command(env!("CARGO_BIN_EXE_gitty-cli"), dir.path());
    command
        .env_remove("GITTY_ASKPASS_PORT")
        .env_remove("GITTY_ASKPASS_TOKEN");
    let output = command
        .args(["capabilities", "--accounts-file", "--remote-read-only"])
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");

    for askpass in [false, true] {
        for args in [
            &["serve", "--stdio", "--remote-read-only", "--allow-prompts"][..],
            &["serve", "--stdio", "--accounts-file", "--remote-read-only"],
            &[
                "serve",
                "--stdio",
                "--remote-read-only",
                "--accounts-file",
                "accounts.json",
            ],
            &["--accounts-file", "--remote-read-only", "serve", "--stdio"],
            &[
                "--allow-prompts",
                "serve",
                "--stdio",
                "--accounts-file",
                "--remote-read-only",
            ],
            &[
                "--accounts-file",
                "--allow-prompts",
                "--remote-read-only",
                "serve",
                "--stdio",
            ],
        ] {
            let mut command = repo_command(env!("CARGO_BIN_EXE_gitty-cli"), dir.path());
            if askpass {
                command
                    .env("GITTY_ASKPASS_PORT", "invalid")
                    .env("GITTY_ASKPASS_TOKEN", "unused");
            } else {
                command
                    .env_remove("GITTY_ASKPASS_PORT")
                    .env_remove("GITTY_ASKPASS_TOKEN");
            }
            let mut process = Process(
                command
                    .args(args)
                    .stdin(Stdio::piped())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            );
            let status = process
                .wait()
                .unwrap()
                .unwrap_or_else(|| panic!("invalid startup did not exit: {args:?}"));
            assert_eq!(status.code(), Some(2), "{args:?}, askpass: {askpass}");
        }
    }
}

#[test]
fn remote_preview_is_read_only_and_isolates_live_connections() {
    let directory = tempfile::Builder::new()
        .prefix("gitty remote ")
        .tempdir()
        .unwrap();
    let repo = directory.path();
    git(repo, &["init", "--quiet", "--template=", "-b", "main"]);
    git(repo, &["config", "user.name", "Remote preview test"]);
    git(repo, &["config", "user.email", "preview@example.invalid"]);
    git(repo, &["config", "core.autocrlf", "false"]);
    let file = repo.join("tracked.txt");
    fs::write(&file, b"committed\n").unwrap();
    git(repo, &["add", "tracked.txt"]);
    git(repo, &["commit", "--quiet", "-m", "initial"]);
    let initial_head = head(repo);

    let mut first = Client::spawn(repo);
    first.handshake();
    let first_handle = first.open(repo, &initial_head);
    first.reject("repository_open", json!({}));

    let mut peer = Client::spawn(repo);
    peer.handshake();
    let peer_handle = peer.open(repo, &initial_head);
    assert_ne!(first_handle, peer_handle);
    first.reject(
        "repository_snapshot",
        json!({"handle":peer_handle,"history":{}}),
    );
    peer.reject(
        "repository_snapshot",
        json!({"handle":first_handle,"history":{}}),
    );
    for (client, handle) in [(&mut first, &first_handle), (&mut peer, &peer_handle)] {
        let watch = client.call("repository_watch", json!({"handle":handle}));
        assert_eq!(watch["active"], true, "{watch}");
    }

    git(
        repo,
        &["commit", "--quiet", "--allow-empty", "-m", "external"],
    );
    let new_head = head(repo);
    assert_ne!(new_head, initial_head);
    for (client, handle) in [(&mut first, &first_handle), (&mut peer, &peer_handle)] {
        client.changed(handle);
        client.snapshot(handle, &new_head);
    }
    let page = first.call(
        "repository_history",
        json!({"handle":first_handle,"limit":1}),
    );
    assert_eq!(page["commits"].as_array().unwrap().len(), 1);
    assert_eq!(page["commits"][0]["id"], new_head);
    let cursor = page["cursor"].as_str().unwrap();

    first.disconnect();
    Client::spawn(repo).reject("repository_open", json!({}));
    let mut restarted = Client::spawn(repo);
    restarted.handshake();
    let restarted_handle = restarted.open(repo, &new_head);
    assert_ne!(restarted_handle, first_handle);
    restarted.reject(
        "repository_snapshot",
        json!({"handle":first_handle,"history":{}}),
    );
    restarted.reject(
        "repository_history",
        json!({"handle":restarted_handle,"cursor":cursor,"limit":1}),
    );
    let watch = restarted.call("repository_watch", json!({"handle":restarted_handle}));
    assert_eq!(watch["active"], true, "{watch}");
    // Drain prior events through a response barrier, then require a quiet
    // interval longer than the watcher debounce before the second commit.
    peer.snapshot(&peer_handle, &new_head);
    assert!(matches!(
        peer.output.recv_timeout(Duration::from_millis(650)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    git(
        repo,
        &[
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "after reconnect",
        ],
    );
    let after_reconnect = head(repo);
    assert_ne!(after_reconnect, new_head);
    for (client, handle) in [
        (&mut restarted, &restarted_handle),
        (&mut peer, &peer_handle),
    ] {
        client.changed(handle);
        client.snapshot(handle, &after_reconnect);
    }
    restarted.call("repository_close", json!({"handle":restarted_handle}));
    restarted.reject(
        "repository_snapshot",
        json!({"handle":restarted_handle,"history":{}}),
    );
    restarted.disconnect();

    fs::write(&file, b"staged\n").unwrap();
    git(repo, &["add", "tracked.txt"]);
    fs::write(&file, b"unstaged\n").unwrap();
    let index = git(repo, &["ls-files", "--stage", "-z"]);
    let raw_index = fs::read(repo.join(".git/index")).unwrap();
    let refs = git(repo, &["show-ref", "--head"]);
    let worktree = fs::read(&file).unwrap();
    let snapshot = peer.snapshot(&peer_handle, &after_reconnect);
    peer.reject(
        "repository_stage",
        json!({"handle":peer_handle,"paths":["tracked.txt"]}),
    );
    peer.reject(
        "repository_create_commit",
        json!({
            "handle":peer_handle,
            "message":"must not commit",
            "expectedIndexFingerprint":snapshot["status"]["indexFingerprint"],
        }),
    );
    assert_eq!(git(repo, &["ls-files", "--stage", "-z"]), index);
    assert_eq!(fs::read(repo.join(".git/index")).unwrap(), raw_index);
    assert_eq!(git(repo, &["show-ref", "--head"]), refs);
    assert_eq!(fs::read(&file).unwrap(), worktree);
    peer.call("repository_close", json!({"handle":peer_handle}));
    peer.disconnect();
}
