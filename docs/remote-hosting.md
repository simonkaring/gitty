# Remote hosting

Status: **plan, nothing implemented.** Reviewed by two independent agents (Astra,
Fable) against the code on 2026-11-27; their blocking objections are folded in below.
Existing SSH behavior is documented in [ssh-remote-repositories.md](ssh-remote-repositories.md).

## Goal

Operate a repository on another machine (a VM running coding agents, another desktop)
from Gitty desktop, with live updates, without the user running commands. Any of
Windows, macOS and Linux can host or connect. Several routes are offered: SSH
(including Tailscale, bastions, `ProxyJump` through `~/.ssh/config`), direct,
hole-punched P2P and an end-to-end encrypted relay.

## Decisions

- **Trust:** every connected device has full access. A paired device is equivalent to
  a shell as the host user: Git runs hooks and filters by design, so "shared
  repositories" limit what Gitty offers, not what a device can execute. No read-only or
  less-trusted sharing.
- **Platforms:** hosts and clients on Windows, macOS and Linux (x86_64 and arm64).
- **Relays:** allowed. Direct is preferred; relay is the fallback. Self-hostable relay URL.
- **SSH host keys:** recorded only after the user confirms the fingerprint in the app,
  into an app-private `known_hosts`; the user's `~/.ssh/known_hosts` is still read. A
  changed key is a hard stop. Never `accept-new`.
- **SSH passwords:** accepted at connect time for the helper connection, never stored
  by default. Offer "use a key instead": with the password once, Gitty installs a
  generated or existing public key and later connections need no password.

## Architecture

One **remote session client** in `src-tauri` talks the existing engine protocol
(`gitty-cli serve --stdio`, `crates/gitty-core/src/agent.rs`) over a pluggable byte
stream: an SSH child's stdio, or an authenticated QUIC/TLS stream from the paired host.
Both routes share handle mapping, events, reconnect and capability handling.

- The host runs `gitty-cli` with a **remote profile** of `AgentService`: native
  locations only, no SSH/WSL/clone/provider/account/discovery methods, no prompts.
- **Protocol additions:** display-status and preview-diff variants (the desktop uses
  `display_status`/`preview_diff`, the agent uses strict `status`/`diff`); a
  capabilities handshake inside `dispatch` (protocol major, version, methods).
- **Frontend:** the user still sees an SSH or host location. `src/model/native.ts`
  routes by handle prefix, as for `demo:` handles. Local handle ↔ (connection
  generation, remote handle). Watch and auto-fetch are decided by capability, not by
  location kind (`src/model/autoFetch.ts`). Recents and dialogs stay local; remote paths
  never reach laptop shell actions. Tab restore learns the new identity
  (`src/model/tabs.ts`).
- **One connection per destination**, not per tab, so open-worktree checks, the
  session cap and the 4 + 8 request limit stay meaningful.

## Invariants

- **A session is wholly helper or wholly Git-only.** The backend is chosen at open or
  reopen; switching discards all review state. Status and hunk fingerprints are
  backend-specific (`repository.rs`), so backends never mix within a session.
- **Fallback is decided at connect time.** Missing, declined or incompatible helper →
  Git-only SSH. Host-key or checksum failure → refuse. A dropped helper connection keeps
  any unknown write outcome and reconnects; it never silently becomes Git-only.
- **Writes are never retried** after a lost response: show "outcome unknown", reconnect,
  reopen, refresh, invalidate cursors and reviews. Push is explicitly unverifiable.
- **Reviewed commit:** `create_commit` takes the reviewed HEAD ref and OID plus the staged
  tree id (index only, not worktree status, so a running agent does not make every
  commit stale). Either guarantee the reviewed tree lands on the reviewed ref with hook
  semantics preserved, or document the check as best-effort. Update every caller:
  desktop, TUI, one-shot `commit`, e2e bridge.
- **Helper integrity:** CI builds helpers first and embeds their SHA-256 in the desktop
  build. The hash is verified on the host after upload and before first execution; the
  desktop runs only the helper at its own exact versioned path.
- **Paired hosting:** one supervised `gitty-cli` child per authenticated connection
  (the event queue is single-consumer and the Git activity sink is a process-wide
  `OnceLock`, `process.rs:803`). Repositories are opened by opaque approved IDs, never by
  free paths. Revoking a paired device closes its live sessions and does not touch SSH
  access; the device list says so.

## Phases

Two tracks share phase 0 and the remote session client.

**0. Groundwork.** Done except the latency measurement:
- Reviewed commit: `RepositoryStatus.indexFingerprint` and
  `repository_create_commit({expectedIndexFingerprint})`, checked before Git runs and
  compared with the resulting commit afterwards (`mutationUnverified` on a difference).
  The desktop composer sends it. Test: `reviewed_commit_pins_head_branch_and_staged_content`.
- `AgentService` watch and reviewed commit over the protocol:
  `agent_watch_reports_changes_and_commit_pins_the_reviewed_index`.
- Git activity per session: not needed. Each SSH helper connection and each paired
  device gets its own `gitty-cli` process, so the process-wide sink already belongs to
  one client.
- inotify exhaustion (read, not run on Linux): a watcher that fails to start reports
  `{active: false, reason: "unavailable"}`; the client must poll when `active` is false.
- Stale claims fixed in `src-tauri/BACKEND.md` and the command matrix.
- Still open: measure Windows → real VM refresh latency.

**Track A: SSH (VMs, servers)**

1. **Live SSH helper, opt-in read-only preview.** `gitty-cli` for Linux x86_64/arm64
   (keyring feature-gated off so it links without libdbus), installed by hand at
   `~/.gitty/bin/<version>/`. Long-lived SSH child running the remote profile. Existing
   SSH users keep stage and commit on Git-only sessions. Acceptance: an agent commits on
   a real VM and the laptop updates from events.
2. **First release.** Consented install/update of the pinned helper over trusted SSH.
   Stage/unstage/commit with the reviewed precondition. Tests: dropped reply after a
   successful write, competing agent changing the index, version skew, missing or
   declined helper, large snapshot/diff against the 4 MiB response cap, client-side
   queueing under the 4 + 8 limit. Then un-refuse what a native host makes possible
   (`.gitignore` appends, conflict editing without `python3`); worktree move/remove only
   with cross-peer open-worktree protection.
3. **Easier SSH setup** (parallel). Host picker from `~/.ssh/config`. In-app host-key
   confirmation captured through `ssh` itself with authentication off and
   `ForwardAgent=no`, so `ProxyJump` works and nothing is offered to an unconfirmed host.
   Password at connect time and "use a key instead".
4. **Windows and macOS SSH hosts.** Helper builds for Windows and macOS. Git-only SSH stays
   POSIX-only (it needs `sh`); on Windows hosts the helper is invoked directly, with
   quoting safe under OpenSSH's default `cmd.exe`/PowerShell, or Git-only is refused with
   a reason.

**Track B: paired hosting (desktops on any OS, machines without SSH)**

5. **Spike.** iroh vs pinned TLS over TCP. Test LAN, Tailscale/VPN, public endpoint,
   two NATs, blocked UDP, relay fallback and self-hosted relay, on Windows, macOS and
   Linux. Measure binary size, latency and cancellation. Confirm what a
   direct-only policy contacts.
6. **Host and pairing.** "Allow remote access" in desktop Settings and `gitty-cli host`
   for headless machines, owned by the app rather than the window close path. One-time
   invite (link/QR) with host key, route candidates and secret; host-side expiry, single
   use, rate limit, atomic binding to the authenticated device key, no replayable early
   data. Fingerprint compared on both screens; optional host approval. Device list with
   revoke that closes live sessions. Audit log (device, operation, repository ID,
   outcome) separate from the content-bearing activity log. Route policy per host:
   direct preferred, relay fallback, or direct only; custom relay URL. Defined key loss,
   rotation, host reset and cloned-identity handling.
7. **Always on.** Tray and start at login; per-user service on Windows (Task Scheduler),
   macOS (launchd) and Linux (systemd `--user`); stop, disable, update; verify logout and
   reboot credential availability.

Each phase updates `src-tauri/BACKEND.md`, the command matrix, the affected knowledge
concepts and `README.md` for the contracts it delivers.

## Open risks

- iroh may relay data before a direct path exists; a strict direct-only policy must be
  verified, not assumed.
- Static Linux helper builds with the current dependency set are unverified.
- Windows OpenSSH command quoting for the helper invocation is unverified.
- A coding agent may write between Gitty's commit check and `git commit`; the guarantee
  depends on the phase 0 design.
- Real NAT, sleep, reconnect and service lifecycle behavior can only be checked on real
  machines; record platform-scoped evidence.
