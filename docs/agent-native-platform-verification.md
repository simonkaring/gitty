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
