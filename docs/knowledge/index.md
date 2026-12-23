---
okf_version: "0.2"
---

# Repository behavior

- [Git mutation safeguards](git-mutation-safeguards.md) - Explicit write scope, stale-review checks, and reconciliation after uncertain outcomes.
- [History acceleration](history-acceleration.md) - Explicit commit-graph writes, object-store-only scope, and dismissible slow-history advice.
- [Snapshot and refresh coherence](snapshot-and-refresh-coherence.md) - How repository snapshots, pinned history, and session-aware refresh fit together.
- [Native and WSL boundaries](native-and-wsl-boundaries.md) - Where Git and filesystem work execute and which platform capabilities differ.
- [SSH repository transport](ssh-remote-repositories.md) - How a repository on another machine is opened, which actions run remotely, and what stays refused.
- [Repository cloning and accounts](repository-cloning-and-accounts.md) - Connected-account repository browsing, clone credential scope, and native/WSL limits.
- [History avatar preferences](history-avatar-preferences.md) - Persisted author avatar choices and optional avatar nodes in the history graph.
- [History column sizing](history-column-sizing.md) - History column resizing, initial message fill, graph alignment after reordering, and narrow-pane layout.
- [Sidebar sections](sidebar-sections.md) - Colorized, reorderable and hideable sidebar sections and the shared options menu.
- [Repository tab ordering](repository-tab-ordering.md) - Drag and keyboard tab reordering, active identity, and persisted repository order.
- [Worktree management](worktree-management.md) - Sidebar discovery, reviewed worktree mutations, and open-session safeguards.
- [Action notifications](action-notifications.md) - Remote and stash success summaries and merge-work recovery notices in the bottom-left toast region.
- [History search and workspace entry points](history-search.md) - Search result inspection, graph and working-row reveal, footer commands, and settings-based demo switching.
- [Split diff review](split-diff-review.md) - Paired before/after rows, fixed gutters, shared horizontal scrolling, virtualized rows, roving line focus, and original line-selection identity.
- [Working changes at scale](working-changes-at-scale.md) - Memoized working-file data, measured viewport-only rows, and targeted native patch reads.
- [Design family icons](design-family-icons.md) - How every in-app icon switches between Lucide and animated Material-style glyphs for the Material Google design family.
- [Theme palettes and contrast](theme-palettes-and-contrast.md) - How preset palettes become CSS tokens, which colors are derived for readability, and what the contrast guard covers.

# Verification and upkeep

- [Engineering programme](engineering-programme.md) - Phase gates, implementation queue, compatibility evidence and batch verification.
- [Demo and native verification](demo-and-native-verification.md) - Which checks exercise simulated IPC, real Git, or platform runtime behavior.
- [Headless inspection](headless-inspection.md) - Headless CLI and stdio repository API, conditional host discovery, and real-Git browser test bridge.
- [Real-Git browser agent testing](browser-agent-testing.md) - Fixture-bounded Playwright access to real Git mutations and its desktop verification limits.
- [Agent command and host parity](agent-command-matrix.md) - Registered Tauri commands, events, channels, and current headless dispositions.
- [Performance benchmarks](performance-benchmarks.md) - Backend timing, macOS UI-client comparisons (Gitty, GitKraken, GitHub Desktop, GitCraft), Windows app comparisons and the macOS/Linux terminal-client run, with the limits of each measurement.
- [Knowledge maintenance](maintenance.md) - How to keep this small source-backed OKF bundle aligned with code and tests.
