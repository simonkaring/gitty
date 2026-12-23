---
type: Platform Boundary
title: Repository cloning and accounts
description: Connected-account repository browsing, clone credential scope, and native/WSL limits.
status: draft
sources:
  - id: discovery
    resource: ../../crates/gitty-core/src/provider_repositories.rs
  - id: accounts
    resource: ../../crates/gitty-core/src/provider_accounts.rs
  - id: push
    resource: ../../crates/gitty-core/src/remote.rs
  - id: clone
    resource: ../../crates/gitty-core/src/clone.rs
  - id: browser
    resource: ../../src/components/RepositoryBrowser.tsx
  - id: entry
    resource: ../../src/components/Welcome.tsx
  - id: ui-tests
    resource: ../../src/components/RepositoryBrowser.test.tsx
  - id: contract
    resource: ../../src-tauri/BACKEND.md
  - id: settings
    resource: ../../src/components/IntegrationsSettings.tsx
  - id: settings-tests
    resource: ../../src/components/IntegrationsSettings.test.tsx
  - id: settings-smoke
    resource: ../../src/components/integrations.smoke.mjs
---

# Repository cloning and accounts

Azure DevOps discovery uses the profile member ID for organization lookup;
[OAuth](../../crates/gitty-core/src/provider_oauth.rs) uses `emailAddress`
for the account name. An Azure list count, if supplied, must match the raw
array before filtering disabled repositories. The default-project short URL
`org/_git/repo` also works for [PR requests](../../crates/gitty-core/src/provider_pr.rs)
and [browser links](../../src/model/pullRequest.ts). Offline contract tests
do not establish live service permissions or registration.[^discovery][^contract]

Integrations settings groups connected-account metadata separately from provider
selection and setup. Changing providers clears unfinished token fields; provider
selection is locked while connecting or disconnecting. Browser authorization shows
the user code until approval or cancellation, with access-token fallback and
Bitbucket's token-only setup. Failed account loading offers retry rather than an
empty-account claim. Browser preview exposes provider choices but no connection
controls or native account reads. Mocked component tests cover these UI paths,
credential clearing, device polling/cancellation and disconnect failures; they do
not exercise real OAuth or OS credential storage. The optional integration smoke
checks light/dark and narrow browser layout with mocked Tauri IPC, including
provider setup and device cancellation.[^settings][^settings-tests][^settings-smoke]

The Clone screen defaults to connected-account browsing. GitHub.com and GitLab.com
return pages of accessible repositories; the UI filters loaded names/namespaces
and offers load more. Azure DevOps Services discovers organizations through the
profile/accounts API, or accepts a manually entered organization name, then reads
that organization's unpaged repository list and derives project filters from it.
Requests have fixed provider origins, bounded responses and no redirects. Pagination
links do not become arbitrary credential-bearing requests.[^discovery][^browser]

Discovery/clone IPC exposes account metadata and credential-free clone URLs, not tokens. Tokens live in the
OS credential store, with existing OAuth refresh applied on lookup. The refresh runs
without the account lock, so a slow provider call delays only that request, and a
refresh that finishes after a disconnect does not write a token back. Disconnect
removes the account from the metadata list before deleting its token, so a failed
write leaves a usable pair instead of a listed account nothing can authenticate.
Selecting a
repository adds its account ID to the clone request. Native HTTPS clones inject a
repository-URL-scoped Authorization header via process-local Git config, disable
helper/prompt fallback and redirects, and redact tokens from progress/errors.
Cloning never stores those credentials in repository configuration or selects the
account for subsequent fetch/pull/push.[^accounts][^discovery][^clone]

Later native HTTPS pushes to GitHub.com, GitLab.com or Azure DevOps (branch, tag
and origin branch deletion) may borrow a connected account of that provider, but
only as a fallback: a hook-free dry run first tries normal Git authentication
without prompts. Only a dry-run authentication failure without a ref status
allows account probes, one token at a time. At most one real push runs;
an ambiguous reply never triggers a retry. The success notice names
the account used; when none works, the result lists a classified reason per
account. Fetch and pull never use accounts. Commit profiles stay independent of
accounts: an off-by-default setting only lets the profile editor fill in a
connected GitHub account's no-reply identity. Unit tests cover URL
matching, account ordering and the sign-in-failure classification; dry-run
probes force `LC_ALL=C` so Git's English diagnostics classify the same under
other locales. No test exercises a live provider push.[^push][^discovery][^contract]

Account-based clones require native destinations and canonical cloud HTTPS URLs;
WSL, SSH, Bitbucket and self-hosted accounts use neither this browser nor its token
injection. URL cloning still supports configured Git/SSH credentials and WSL helper
authentication. Existing cancellation, temporary-directory ownership and no-replace
publication guards (with a checked plain rename on filesystems that lack a no-replace
rename) are shared by both clone paths. A publication failure after a successful
clone keeps the finished copy and names it in the error; only a failed, timed-out or
cancelled clone deletes its owned temporary directory, so a lost race for the
destination name never costs a finished download.[^clone] The shared child waiter kills/reaps the
local process tree; abnormal pipe-reader cleanup is bounded even when an escaped
descendant keeps a pipe open.[^entry][^clone][^contract]

Changing accounts/organizations clears selection and keyed browser lifetimes ignore
old results. Closing account settings refreshes metadata; API errors offer retry and
organization discovery failure still permits manual entry. Mocked UI tests cover
selection-to-clone IPC, URL fallback, pagination/filtering, stale account responses,
Azure project filtering and manual organization fallback. Rust tests cover provider
response shapes, rejected URLs/cursors and a real Git loopback HTTP request proving
header isolation to the selected repository. Live macOS checks on 2026-12-23
covered GitHub token and browser OAuth sign-in, repository discovery, account
clone and PR list/create; GitLab browser OAuth needed the app registration to
allow `api read_user write_repository` and passed discovery, account clone and
MR list/create. Azure DevOps live permissions, packaged desktop sign-in UI and
Windows/WSL execution remain open. The macOS packaged keychain access prompt
(Deny path) and desktop automatic GCM fallback are recorded in [packaged prompt
evidence](../agent-native-platform-verification.md#macos-packaged-desktop-keychain-folder-picker-and-gcm-fallback-checks-2026-12-23).
See the
[GitHub token](../agent-native-platform-verification.md#macos-live-github-provider-check-2026-12-23),
[GitHub browser OAuth](../agent-native-platform-verification.md#macos-live-github-browser-oauth-check-2026-12-23)
and [GitLab browser OAuth](../agent-native-platform-verification.md#macos-live-gitlab-browser-oauth-check-2026-12-23)
evidence.[^browser][^ui-tests][^discovery]

[^discovery]: Provider listing, URL validation, clone credentials and Rust tests.
[^accounts]: Credential storage and refreshed token lookup.
[^push]: Account fallback for native pushes (`push_with_accounts`) and its tests.
[^clone]: Shared clone subprocess and publication lifecycle.
[^browser]: Browser loading, filtering and request invalidation.
[^entry]: Account/URL clone form and destination choice.
[^ui-tests]: Mocked connected-account browser regressions.
[^contract]: Detailed IPC and transport authentication contracts.
[^settings]: Provider selection, connection setup and account metadata presentation.
[^settings-tests]: Mocked integration settings interaction regressions.
[^settings-smoke]: Optional browser rendering and mocked authorization smoke checks.
