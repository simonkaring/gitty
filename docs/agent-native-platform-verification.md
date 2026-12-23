# Agent CLI and native platform verification

This checklist is evidence to collect, not a claim that each platform has been
tested. Record OS/version, architecture, artifact hash, command, result, and
skipped scope for each run. Browser Chromium/Playwright coverage is not packaged
Tauri desktop coverage.

## CLI release artifact

- [ ] Build a release CLI on each supported target with
  `npm run package:cli -- [--target RUST_TARGET] [--out-dir DIR]`.
- [ ] Keep each target's artifact separate. The adjacent JSON manifest records
  target, version when runnable on the build host, and SHA-256; it is not a
  signature or provenance attestation.
- [ ] On the matching host only, run `gitty-cli doctor --json` and
  `gitty-cli capabilities --json`; verify required Git availability and
  advertised protocol/methods. Never execute a foreign-target binary.
- [ ] Exercise the published stdio protocol and CLI commands against a disposable
  repository, including paths with spaces, Unicode, leading dashes, and
  newlines where the host/filesystem permits. Verify resulting Git state.
- [ ] Install version N, upgrade to N+1, and confirm invocation paths,
  configuration/state compatibility, and protocol-major compatibility. Test
  old-client/new-server and new-client/old-server behavior before declaring the
  protocol stable.
- [ ] Record compiler/toolchain and target prerequisites. A successful cross
  compile is not runtime verification.

## Packaged Tauri desktop (each target OS)

- [ ] Install and uninstall the actual platform package; verify app identity,
  launch/upgrade behavior, shortcuts, and cleanup of app/helper processes.
- [ ] Open repositories and exercise native IPC permissions, file/folder
  pickers, window controls, deep links if enabled, and filesystem access.
- [ ] Exercise authentication prompts and OS keychain/credential storage:
  success, cancel, missing credential, and cleanup/logout. Record account,
  network, and credential-store scope; mocks do not count as platform evidence.
- [ ] Check the bundled webview/runtime version, rendering, keyboard/focus,
  screen scaling, and accessibility with native assistive technology.
- [ ] Exercise editor/askpass integrations, cancellation, app close while helpers
  run, and ensure no orphaned child processes or leaked credentials.
- [ ] Record installer/signing/notarization verification separately; checksum
  metadata alone does not establish signing or release readiness.

## Automation boundary

Tauri's [v2 WebDriver documentation](https://v2.tauri.app/develop/tests/webdriver/)
describes desktop WebDriver testing on Windows, Linux, and macOS, with platform
setup requirements. The direct `tauri-driver` route has platform-specific limits;
consult the [manual setup](https://v2.tauri.app/develop/tests/webdriver/manual-setup)
for the current matrix (notably, its direct desktop driver is not a macOS route).
Evaluate the chosen driver and its native dependencies per platform before
claiming desktop automation. Playwright running a browser/Chromium app remains
rendered-browser evidence, not packaged Tauri runtime evidence.

## Recorded verification

### Windows test-signed desktop rehearsal, 2026-12-17

Windows x64 build 26300, WebView2 159.0.4402.55, Git 2.56.0.windows.4.
Two local release builds from the engineering checkout used temporary Tauri
configuration (`app.gitty.rehearsal`, `Gitty Rehearsal`, 0.1.0 and 0.1.1).
These were development snapshots during G5-01, not tagged releases or a
test of every final change. The repository version remains 0.1.0.

1. Build with `npm run build` and `cargo build --locked --release -p gitty --bin gitty`
   for each test version, overriding `TAURI_CONFIG` only for that build.
   Copy each executable into a disposable directory. Sign the copies with
   Windows SDK 10.0.26100.0 SignTool, SHA-256, a short-lived test code-signing
   certificate and private test CA. No roots are installed into Windows.
2. Verify each embedded Authenticode signature with `signify` 0.9.3 trusting
   only that CA. Both passed; flipping byte 65,536 in each signed image
   produced `AuthenticodeInvalidDigestError`. Verify the SHA-256 of the file
   at the launch path against the signed copy before each launch.
3. Use a fresh WebView2 profile, the separate rehearsal app-data identity
   and two disposable repositories without remotes. Launch the first by
   path. Open the second through recents, reorder with Alt+Left, and mark
   its unstaged patch reviewed. Close via the window control and require exit
   code 0. Wait for that profile's WebView2 processes to exit before swapping
   the executable; a fixed delay proved unreliable.
4. Launch 0.1.1 then 0.1.0 at the same path without arguments. On each launch
   verify the reported version and app ID, saved tab IDs/order, active tab,
   End/Home selection and focus, and the mark. After each exit compare all
   refs including HEAD, index and config bytes, tracked and untracked content.
   All passed. Launch to visible commit row was 4,018 / 4,601 / 4,004 ms
   respectively (one run, CDP over loopback, not a performance comparison).

Signed executable SHA-256 from the successful run:

- 0.1.0: `5222c445df5f5b4d0a60b9b2830b20b4ee99f1c0706ced8f335d5919fab64adb`
- 0.1.1: `ad1b599f66f17b5b43ef54e9a3e6e2bec58d14b5fda8c732be4c75c9b77e02e4`

This tests portable replacement and application state. For release acceptance,
repeat on disposable target systems using authenticated production packages,
publisher identity, timestamps and platform trust checks. Record supported
downgrade or uninstall/reinstall behavior, shortcuts, resources, state and
cleanup. The draft workflow does not provide signed installers. Windows
publisher trust and revocation, macOS notarization and Linux package signing
remain untested.

- Windows x86_64: `@tauri-apps/api` and `@tauri-apps/cli` 2.12.4 with Rust
  `tauri` 2.12.5; `npm run tauri -- info` reported these versions without a
  mismatch, and `npm run build`, `npm run check:rust`,
  `npm run test:rust`, and `npm run tauri -- build --no-bundle` passed.
  The Tauri CLI's installed-package version check ran without a mismatch
  warning. The no-bundle build produced `target/release/gitty.exe`; this verifies
  native compilation only, not launch/runtime, installation, signing, or
  notarization.

### macOS host checks, 2026-12-23

Apple M1 Pro, 16 GiB, macOS 27.2.1 (arm64), Git 2.54.0 (Apple Git-157), Rust
1.98.1, Node 26.15.0, Python 3.9.6. Checkout `9aa2769` plus the local fixes
below. These are host test suites and benchmarks, not a packaged desktop,
signed artifact, live SSH or provider-account run.

- `npm test` passed 583 tests in 86 files; `npm run build` passed.
- `cargo fmt --all -- --check`, `npm run check:rust` and
  `npm run test:rust -- --no-fail-fast` passed: 487 passed, 3 ignored.
  `npm run test:headless` also passed.
- `npm run test:e2e` passed the environment test and all 17 real-Git Chromium
  scenarios. That run found and fixed three macOS-only issues: the environment
  test compared `/var` with `/private/var`; the sidebar ref and folder action
  buttons needed an explicit Shift+F10/ContextMenu handler because macOS
  Chromium does not synthesize a context menu event; and Playwright's webserver
  teardown force-killed the harness, leaving a detached Vite server holding the
  output pipes open. `playwright.config.ts` now requests graceful `SIGTERM`
  shutdown.
- `scripts/test-tui.py` passed 5 consecutive runs after `resize()` began to
  clear the captured screen so the test waits for the resized redraw before
  sending keys.
- `scripts/bench-tui.py --generate` on a new 200,000-commit synthetic merge
  fixture (before the spawn fix below): release TUI opened in 1,030 ms, paged
  2,000 pages in 20,310 ms with 877 ms layout/render time, and recorded
  50k/100k/150k/200k commit checkpoints at 4.75/9.72/14.87/20.31 s. Peak RSS is
  Linux-only and was `null` here.
- Replacing the TUI terminal worker's `pre_exec(setsid)` fork hook with direct
  `posix_spawn` + `POSIX_SPAWN_SETSID` passed 25 focused `process` tests
  (including a new isolated-session and bounded-file-input case), 9 `stream`
  tests, `cargo fmt --all -- --check`, `npm run check:headless` and
  `npm run test:headless`. `scripts/test-tui.py` passed again, including the
  `/dev/tty` isolation hook. Two runs on freshly generated 200,000-commit
  fixtures paged 2,000 pages in 17,390 ms and 16,860 ms (`GITTY_TRACE_PROCESS=1`),
  with flat median `git` spawn near 0.34 ms across the traced run.
- `.github/workflows/checks.yml` defines Linux frontend/headless checks and the
  TUI PTY smoke for pushes and pull requests. It has not run on GitHub Actions
  from this checkout, and no Linux/WSL runtime check was performed here.
- `npm run bench:fixtures -- --force` rebuilt the four synthetic fixtures.
  `npm run bench:backend -- --repos ... --iterations 5` passed. Warm medians on
  `small` / `large-history` / `wide-status`: `open` 28 / 44 / 29 ms,
  `tabOpenTotal` 130 / 815 / 801 ms, `snapshotRefresh` 82 / 300 / 757 ms,
  `status` 49 / 200 / 795 ms, `historyFirstPage` 40 / 553 / 34 ms,
  `history5000` 128 / 783 / 72 ms, `commitDetail` 11 / 12 / 13 ms, `search`
  38 / 605 / 22 ms, `rawGitFirst200` 15 / 509 / 11 ms. This run has no
  commit-graph, clone or app-level timing; it is not a speedup comparison
  against earlier macOS rows.

Open on this platform: production packaged install/upgrade/signing/notarization,
packaged-desktop sign-in UI, live Azure DevOps provider accounts, non-loopback
SSH hosts, and Linux/WSL runs.

### macOS packaged desktop, CLI artifact and prompt checks, 2026-12-23

Apple M1 Pro, 16 GiB, macOS 27.2.1 (arm64), Git 2.54.0, Rust 1.98.1, Node
26.15.0. Checkout `eb12376`, same host as the host checks above. These are
local artifact and prompt checks, not production package acceptance, Azure
DevOps live accounts or a non-loopback SSH host; the live GitHub and GitLab
checks are recorded below.

- **Packaged desktop:** `APPLE_SIGNING_IDENTITY="Apple Development: simonkaring@gmail.com (UB9M3BR745)" npm run desktop:build`
  built `target/release/bundle/macos/Gitty.app` and
  `Gitty_0.1.0_aarch64.dmg` (DMG SHA-256
  `3c694cb813574db0fce8defa01c201c88d2513c16e4558b91249a5f49eed4e4f`; app
  executable `70a44f88edf81cecad00d8752d77fbda1d13749159ae110ada44487c89bbfa94`).
  `codesign --verify --deep --strict` passed for the Apple Development
  signature; `spctl -a -vv --type execute` rejected it and Tauri skipped
  notarization because no notarization credentials were supplied. The DMG was
  mounted, `Gitty.app` was copied from it to a temporary directory, and it was
  launched with a disposable repository path. The app opened that repository
  with its history row, commit detail and `readme.txt` visible; recents updated
  to the path and the app exited after an Apple Events quit. A macOS Documents
  folder access prompt appeared and was not granted. Later prompt checks below
  cover the native folder pickers and keychain access prompt. Still not
  exercised: install into `/Applications`, uninstall, upgrade/rollback,
  packaged-desktop sign-in UI, accessibility and notarized distribution.
- **CLI release artifact:** `npm run package:cli -- --out-dir /tmp/gitty-cli-artifact`
  built an `aarch64-apple-darwin` `gitty-cli` (SHA-256
  `ee4a5e0bf020f8af4bd45128aed332d40b3c490991136ca124e5b2dc673c1be0`;
  manifest version 0.1.0, target `aarch64-apple-darwin`). On this host
  `doctor --json` reported Git 2.54.0 and `platform: macos`; `capabilities --json`
  reported `locations: native, ssh` and `accountPolicy: disabled`. On a
  disposable repository, `stage` and `commit` handled paths containing a space,
  Unicode text, a leading dash and a newline; the index bytes matched the
  selected names. A `serve --stdio` session returned capabilities, opened the
  repository, read its snapshot and history, and closed cleanly. Only this
  host target was built; Linux and Windows artifacts remain open.
- **TUI prompt checks (release CLI):**
  - `credential.helper=osxkeychain` against a loopback smart-HTTP basic-auth
    fixture: the first fetch prompted for username and password through the TUI
    askpass, completed, and stored the credential in the login keychain; a
    second fetch after a new remote commit updated the tracking ref with no
    prompt. The temporary keychain item was deleted afterwards.
  - A passphrase-protected ed25519 key against a real loopback `/usr/sbin/sshd`
    on an ephemeral port (temporary host key and authorized key file): the TUI
    showed `SSH key passphrase (masked)`; after entry the fetch completed and
    the sshd log recorded `Accepted publickey`. The test invoked the real
    `/usr/bin/ssh` through a PATH wrapper adding `-F` with an isolated config,
    because Gitty fixes `core.sshCommand` and OpenSSH reads `~/.ssh` from the
    passwd home rather than `$HOME`.
  - A passphrase-protected GPG key (Homebrew gnupg 2.5.24, `pinentry-curses`)
    with a fresh agent: the TUI commit failed visibly with
    `gpg failed to sign the data` and did not create a commit; HEAD and the
    staged file were unchanged and the TUI stayed responsive and exited
    cleanly. With the passphrase already cached in the agent, the TUI committed
    and displayed `Committed <oid>`; the commit carried a `gpgsig` header.
    Terminal pinentry cannot prompt inside the isolated session.
  - GUI pinentry (Homebrew `pinentry-mac` 1.3.1.1) with a fresh GPG agent:
    the TUI commit opened a `pinentry-mac` process; after the test entered the
    passphrase through macOS System Events, the TUI displayed `Committed <oid>`
    and the new commit carried a `gpgsig` header. The test used a temporary
    `GNUPGHOME` and killed the agent afterwards.
  - Bundled Git Credential Manager 2.9.1 (`target/release/gcm/git-credential-manager`)
    configured as the repository credential helper, with a temporary `HOME`,
    `credential.credentialStore=plaintext` and `GCM_TRACE` outside the repo:
    against a loopback smart-HTTP basic-auth fixture, the TUI fetch opened the
    GCM GUI dialog (`Enter your credentials for http://127.0.0.1:<port>`).
    After entering the fixture username and password, the fetch completed and
    updated the remote-tracking ref; a second fetch after a new remote commit
    reused the stored credential with no prompt. This tests the bundled GCM
    executable in the release TUI with an explicitly configured helper. The
    packaged desktop app's automatic fallback injection is covered in the next
    section.

### macOS packaged desktop keychain, folder-picker and GCM fallback checks, 2026-12-23

Apple M1 Pro, macOS 27.2.1 (arm64), using an isolated copy of the packaged app
bundle built for the check above (same Apple Development signature). The copy
used a new bundle identifier and executable name (`app.gitty.desktop.probe`,
`gitty-probe`), an ad-hoc signature and a temporary `HOME`; this kept the user's
tabs, WebKit storage, account metadata and real keychain accounts untouched.
This is not an installed `/Applications` or notarized package.

- **Folder pickers:** from a fresh profile, the Welcome screen's `Open folder…`
  button opened the native macOS folder dialog titled `Open Git repository`.
  Cmd+Shift+G navigation and confirmation opened a disposable repository and
  recorded its canonical path in recents. On the Clone screen, `Choose…` opened
  the native dialog titled `Choose clone destination folder`; selecting a temp
  folder updated the displayed destination. The fixture paths were under
  `/tmp`, so no Documents-folder access prompt appeared.
- **Keychain access prompt:** a disposable `github` account metadata entry in
  the temporary profile pointed at a matching disposable generic-password item
  under `app.gitty.desktop.provider`, created with a dummy token and an ACL that
  trusted only `/usr/bin/true`. The temporary profile symlinked
  `Library/Keychains` to the real login keychain so keychain lookup could work.
  Opening Clone selected that account and made the app read the item; macOS
  displayed the native Security Agent prompt: `Gitty Probe wants to use your
  confidential information stored in "app.gitty.desktop.provider" in your
  keychain.` Choosing Deny dismissed the prompt; the app showed `Stored
  credential is missing; reconnect this account` and stayed responsive. The
  disposable item was deleted afterwards and the two pre-existing keychain items
  remained. Allowing access (which requires the login keychain password) and the
  packaged desktop sign-in UI were not exercised.
- **Desktop automatic GCM fallback:** a loopback HTTPS smart-HTTP fixture used a
  self-signed certificate and `http.sslVerify=false`; the repo had a local
  non-GCM no-op credential helper, and the app ran with isolated Git config
  (`GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`) and
  `GCM_CREDENTIAL_STORE=plaintext` in the temporary environment so the host
  system `osxkeychain` helper was not involved. An explicit Fetch issued from
  the app started the bundled resource
  `Contents/Resources/gcm/git-credential-manager`. The GCM GUI showed `Enter
  your credentials for https://127.0.0.1:<port>/`; entering the fixture
  username and password completed the fetch and updated
  `refs/remotes/origin/main` to the remote tip. GCM wrote its credential store
  under the temporary `HOME`, and no login keychain item was added. After a new
  remote commit, a second Fetch completed with no credential entry and no GCM
  dialog, using the stored credential. The app's automatic fallback injection
  was tested on this fixture; a real provider host and the host's normal
  `osxkeychain` helper were not exercised. No repository config or real
  keychain item was changed by the fixture.

Not covered here: packaged desktop sign-in UI, allowing a keychain prompt,
installed/notarized distribution, and automatic GCM fallback on a real provider.

### macOS live GitHub provider check, 2026-12-23

Apple M1 Pro, 16 GiB, macOS 27.2.1 (arm64), release CLI artifact
`aarch64-apple-darwin` from `/tmp/gitty-cli-artifact/gitty-cli`. This check used
the existing macOS keychain credential for GitHub user `simonkaring` (API
scopes reported: `gist, repo, workflow`) through `serve --stdio
--accounts-file`; no token values are recorded here.

- **Create disposable repo:** GitHub REST created private repository
  `simonkaring/gitty-live-check-20261223-8699b2` with an initial `main` commit.
- **Token connect and list:** `provider_connect_token` verified the token and
  stored it in the OS credential store; the temporary metadata file held no
  token. `list_provider_accounts` returned the account with `oauth: false`.
- **Discovery:** `provider_repositories` found the private test repository on
  page 1 with clone URL `https://github.com/simonkaring/gitty-live-check-20261223-8699b2.git`.
- **Account clone:** `repository_clone` with `accountId` cloned it successfully;
  `.git/config` contained no token or Authorization header, and the clone
  history showed the initial commit.
- **Pull requests:** after a feature branch commit and push with ordinary Git
  credentials, `provider_pull_requests` returned an empty list;
  `provider_create_pull_request` created PR #1 (`Gitty live check PR`, source
  `gitty-live-check`, target `main`, state `open`, URL
  `https://github.com/simonkaring/gitty-live-check-20261223-8699b2/pull/1`).
  The GitHub API and a second Gitty list call both returned the PR. The
  unrelated `README.md` bytes and local `main` commit were unchanged.
- **Disconnect:** `provider_disconnect` removed the metadata entry, and the
  keychain lookup for that account ID then failed.
- **Cleanup limitation:** PR #1 was closed and the test branch deleted via the
  GitHub API. Deleting the disposable repository returned HTTP 403 because the
  existing token lacks the `delete_repo` scope; the private repository remains
  and needs manual deletion or a token with that scope.

Not covered by this token check: GitHub browser OAuth (recorded in the next
section), Azure DevOps and GitLab live accounts, account-backed push fallback,
and the packaged desktop sign-in UI.

### macOS live GitHub browser OAuth check, 2026-12-23

Apple M1 Pro, macOS 27.2.1 (arm64), release CLI artifact
`aarch64-apple-darwin` from `/tmp/gitty-cli-artifact/gitty-cli`. The browser
device flow (`provider_oauth_start`/`provider_oauth_poll`) connected GitHub
user `simonkaring` with `oauth: true`; the OAuth token was stored in the macOS
keychain and the temporary metadata file held no token. No token values are
recorded here.

- **Discovery and clone:** `provider_repositories` found the existing private
  test repository on page 1. `repository_clone` with the OAuth `accountId`
  cloned it successfully; `.git/config` contained no token or Authorization
  header.
- **Pull requests:** after a feature branch commit and push with ordinary Git
  keychain credentials, `provider_pull_requests` returned an empty list and
  `provider_create_pull_request` created PR #2 (`Gitty live OAuth check PR`,
  source `gitty-live-oauth`, target `main`, state `open`, URL
  `https://github.com/simonkaring/gitty-live-check-20261223-8699b2/pull/2`).
  The GitHub API and a second Gitty list call both returned the PR. The
  unrelated `README.md` bytes and local `main` commit were unchanged.
- **Disconnect:** `provider_disconnect` removed the metadata entry, and the
  keychain lookup for that OAuth account ID then failed. The two pre-existing
  GitHub account keychain items remained present.
- **Cleanup limitation:** PR #2 was closed and the test branch deleted via the
  GitHub API. Deleting repository `simonkaring/gitty-live-check-20261223-8699b2`
  still returns HTTP 403 because neither available GitHub credential has the
  `delete_repo` scope; the private repository remains and needs manual deletion
  or a token with that scope.

Not covered here: account-backed push fallback and the packaged desktop sign-in
UI.

### macOS live GitLab browser OAuth check, 2026-12-23

Apple M1 Pro, macOS 27.2.1 (arm64), release CLI artifact
`aarch64-apple-darwin` from `/tmp/gitty-cli-artifact/gitty-cli`. The provider's
OAuth application first rejected Gitty's scopes (`api read_user
write_repository`) with `invalid_scope`; after the application was updated to
allow those scopes, the browser device flow connected GitLab user `skaring`
with `oauth: true`. The OAuth token was stored in the macOS keychain and the
temporary metadata file held no token. No token values are recorded here.

- **Create disposable project:** GitLab REST created private project
  `skaring/gitty-live-check-20261223-cdde8c` (project ID `90668723`, default
  branch `main`) with an initial commit.
- **Discovery and clone:** `provider_repositories` found the private project on
  page 1 with clone URL
  `https://gitlab.com/skaring/gitty-live-check-20261223-cdde8c.git`.
  `repository_clone` with the OAuth `accountId` cloned it successfully;
  `.git/config` contained no token or Authorization header.
- **Merge requests:** after a feature branch commit, push used the OAuth token
  only through a temporary askpass environment variable. `provider_pull_requests`
  returned an empty list and `provider_create_pull_request` created MR #1
  (`Gitty live GitLab check MR`, source `gitty-live-gitlab`, target `main`,
  state `opened`, URL
  `https://gitlab.com/skaring/gitty-live-check-20261223-cdde8c/-/merge_requests/1`).
  The GitLab API and a second Gitty list call both returned the MR. The
  unrelated `README.md` bytes and local `main` commit were unchanged.
- **Disconnect:** `provider_disconnect` removed the metadata entry, and the
  keychain lookup for that OAuth account ID then failed.
- **Cleanup:** MR #1 was closed (HTTP 200), the test branch was deleted (HTTP
  204), and project deletion was accepted (HTTP 202) for both disposable
  projects created during the probe. No test project is expected to remain.

Not covered here: account-backed push fallback and the packaged desktop sign-in
UI.

### Azure DevOps live provider check: not completed, 2026-12-23

A device-flow sign-in was started with the release CLI artifact, but the user
reported that the work-account code did not work and chose not to sign in with
the work Azure account. No Azure DevOps account, organization, project, clone
or PR was tested. The existing Azure CLI token on the host was expired
(`AADSTS50173`), and the stored `dev.azure.com` keychain credential returned
HTTP 401 against the profile endpoint. Azure DevOps live provider acceptance
remains open until a non-work or dedicated test account is available.
