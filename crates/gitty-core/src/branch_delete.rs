use crate::{
    dto::{Error, RepositoryLocation, Result},
    process::{self, args},
    provider_accounts::AccountStore,
    repository::{resolve, Repository, Service},
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Upper bound on one batch request; larger folders are reviewed in parts.
pub const MAX_BATCH_BRANCHES: usize = 500;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchDeleteRequest {
    pub branch: String,
    pub expected_head: Option<String>,
    pub expected_head_ref: Option<String>,
    pub expected_local_oid: Option<String>,
    pub expected_origin_oid: Option<String>,
    pub expected_push_url: Option<String>,
    pub delete_local: bool,
    pub delete_origin: bool,
    pub force_local: bool,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchBatchDeleteItem {
    pub branch: String,
    pub expected_local_oid: Option<String>,
    pub expected_origin_oid: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchBatchDeleteRequest {
    pub branches: Vec<BranchBatchDeleteItem>,
    pub expected_head: Option<String>,
    pub expected_head_ref: Option<String>,
    pub expected_push_url: Option<String>,
    pub delete_local: bool,
    pub delete_origin: bool,
    /// Branch names, each already in `branches`, confirmed for forced local deletion.
    pub force_local: Vec<String>,
}

#[derive(Debug, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchDeleteTargetResult {
    pub target: &'static str,
    pub status: &'static str,
    pub error: Option<Error>,
    pub note: Option<String>,
}
#[derive(Debug, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchDeleteResult {
    pub local: Option<BranchDeleteTargetResult>,
    pub origin: Option<BranchDeleteTargetResult>,
}
#[derive(Debug, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchBatchDeleteOutcome {
    pub branch: String,
    pub local: Option<BranchDeleteTargetResult>,
    pub origin: Option<BranchDeleteTargetResult>,
}
#[derive(Debug, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BranchBatchDeleteResult {
    pub branches: Vec<BranchBatchDeleteOutcome>,
}

fn outcome(
    target: &'static str,
    status: &'static str,
    error: Option<Error>,
    note: Option<String>,
) -> BranchDeleteTargetResult {
    BranchDeleteTargetResult {
        target,
        status,
        error,
        note,
    }
}
fn origin_skipped(local: &BranchDeleteTargetResult) -> BranchDeleteTargetResult {
    outcome(
        "origin",
        "notAttempted",
        None,
        Some(if local.status == "unverified" {
            "Local deletion outcome is unverified; origin was left untouched.".into()
        } else {
            "Local deletion did not succeed; origin was left untouched.".into()
        }),
    )
}

/// Reads the exact destination of a single-ref push from a complete report.
pub(crate) fn porcelain_status<'a>(
    stdout: &'a str,
    destination: &str,
) -> Option<(&'a str, &'a str)> {
    let statuses = porcelain_statuses(stdout)?;
    (statuses.len() == 1)
        .then(|| statuses.get(destination).copied())
        .flatten()
}

type PushStatuses<'a> = HashMap<&'a str, (&'a str, &'a str)>;

fn porcelain_statuses(stdout: &str) -> Option<PushStatuses<'_>> {
    let mut lines = stdout.lines();
    let endpoint = lines.next()?.strip_prefix("To ")?;
    if endpoint.is_empty() || endpoint.chars().any(char::is_control) || !stdout.ends_with('\n') {
        return None;
    }
    // Older Git omits Done when send-pack fails. Require a refusal and a
    // complete set of requested destinations (checked by the caller) then.
    let done = lines.clone().next_back()? == "Done";
    if done {
        lines.next_back();
    }

    let mut statuses = HashMap::new();
    let mut rejected = false;
    for line in lines {
        let (flag, rest) = line.split_once('\t')?;
        let (refs, summary) = rest.split_once('\t')?;
        let (from, to) = refs.split_once(':')?;
        if !to.starts_with("refs/")
            || refs.chars().any(|c| c.is_control() || c == ' ')
            || to.contains(':')
            || summary.chars().any(char::is_control)
        {
            return None;
        }

        // Git emits confirmations before failures. A later success-shaped line
        // can be an injected continuation of a server-controlled refusal reason.
        if rejected && flag != "!" {
            return None;
        }
        let valid = match flag {
            "-" => from.is_empty() && summary == "[deleted]",
            "=" => !from.is_empty() && summary == "[up to date]",
            "*" => {
                !from.is_empty()
                    && matches!(summary, "[new branch]" | "[new tag]" | "[new reference]")
            }
            "+" => {
                !from.is_empty()
                    && summary
                        .strip_suffix(" (forced update)")
                        .is_some_and(|summary| oid_range(summary, "..."))
            }
            " " => !from.is_empty() && oid_range(summary, ".."),
            "!" => matches!(
                status_heading(summary),
                Some("[rejected]" | "[remote rejected]" | "[remote failure]")
            ),
            _ => false,
        };
        if !valid || statuses.insert(to, (flag, summary)).is_some() {
            return None;
        }
        rejected |= flag == "!";
    }
    (done || rejected).then_some(statuses)
}

fn oid_range(summary: &str, separator: &str) -> bool {
    summary.split_once(separator).is_some_and(|(old, new)| {
        [old, new]
            .iter()
            .all(|oid| !oid.is_empty() && oid.bytes().all(|byte| byte.is_ascii_hexdigit()))
    })
}

fn status_heading(summary: &str) -> Option<&str> {
    match summary.split_once(" (") {
        Some((heading, reason)) => reason.ends_with(')').then_some(heading),
        None => Some(summary),
    }
}

impl Service {
    pub fn delete_branch(
        &self,
        handle: &str,
        request: BranchDeleteRequest,
        askpass: Option<&crate::askpass::AskpassRegistry>,
    ) -> Result<BranchDeleteResult> {
        self.delete_branch_with_accounts(handle, request, askpass, None)
    }

    pub fn delete_branch_with_accounts(
        &self,
        handle: &str,
        request: BranchDeleteRequest,
        askpass: Option<&crate::askpass::AskpassRegistry>,
        accounts: Option<&AccountStore>,
    ) -> Result<BranchDeleteResult> {
        self.mutate(handle, |repo| {
            repo.delete_branch(request, askpass, accounts)
        })
    }

    pub fn delete_branches(
        &self,
        handle: &str,
        request: BranchBatchDeleteRequest,
        askpass: Option<&crate::askpass::AskpassRegistry>,
    ) -> Result<BranchBatchDeleteResult> {
        self.delete_branches_with_accounts(handle, request, askpass, None)
    }

    pub fn delete_branches_with_accounts(
        &self,
        handle: &str,
        request: BranchBatchDeleteRequest,
        askpass: Option<&crate::askpass::AskpassRegistry>,
        accounts: Option<&AccountStore>,
    ) -> Result<BranchBatchDeleteResult> {
        self.mutate(handle, |repo| {
            repo.delete_branches(request, askpass, accounts)
        })
    }
}

impl Repository {
    /// Checks shared by single and batch deletion; returns the symbolic HEAD.
    fn deletion_preflight(
        &self,
        expected_head: &Option<String>,
        expected_head_ref: &Option<String>,
    ) -> Result<Option<String>> {
        self.require_writable()?;
        if self.session.bare {
            return Err(Error::new(
                "bareRepository",
                "Branches cannot be deleted from a bare repository.",
            ));
        }
        if !self.unmerged()?.is_empty() {
            return Err(Error::new(
                "unresolvedConflict",
                "Resolve conflicts before deleting a branch.",
            ));
        }
        let op = self.operation_state()?;
        if op.kind != crate::operation_dto::OperationKind::None || !op.conflicts.is_empty() {
            return Err(Error::new(
                "operationInProgress",
                "Finish or abort the current Git operation before deleting a branch.",
            ));
        }
        let head = self.head_commit()?;
        let symbolic = self.check(&["symbolic-ref", "--quiet", "HEAD"])?;
        let head_ref = match symbolic.code {
            Some(0) => Some(process::text(symbolic.stdout)?.trim_end().to_owned()),
            Some(1) => None,
            _ => return Err(self.failed(&symbolic)),
        };
        if head != *expected_head || head_ref.as_deref() != expected_head_ref.as_deref() {
            return Err(Error::new(
                "staleOperation",
                "HEAD changed. Review the branch deletion again.",
            ));
        }
        Ok(head_ref)
    }

    fn delete_branch(
        &self,
        request: BranchDeleteRequest,
        askpass: Option<&crate::askpass::AskpassRegistry>,
        accounts: Option<&AccountStore>,
    ) -> Result<BranchDeleteResult> {
        let BranchDeleteRequest {
            branch,
            expected_head,
            expected_head_ref,
            expected_local_oid,
            expected_origin_oid,
            expected_push_url,
            delete_local,
            delete_origin,
            force_local,
        } = request;
        if !delete_local && !delete_origin {
            return Err(Error::new(
                "invalidRequest",
                "Select a branch target to delete.",
            ));
        }
        if force_local && !delete_local {
            return Err(Error::new(
                "invalidRequest",
                "Forced deletion applies only to the local branch target.",
            ));
        }
        self.remote_branch_name(&branch)?;
        if delete_local && expected_local_oid.is_none()
            || delete_origin && (expected_origin_oid.is_none() || expected_push_url.is_none())
        {
            return Err(Error::new(
                "invalidRequest",
                "Expected branch OIDs and push URL are required for selected targets.",
            ));
        }
        let head_ref = self.deletion_preflight(&expected_head, &expected_head_ref)?;
        let local_ref = format!("refs/heads/{branch}");
        if let Some(expected) = &expected_local_oid {
            if self.branch_oid(&local_ref)?.as_deref() != Some(expected) {
                return Err(Error::new(
                    "staleOperation",
                    "The local branch changed. Review the deletion again.",
                ));
            }
        }
        if delete_local && head_ref.as_deref() == Some(local_ref.as_str()) {
            return Err(Error::new(
                "currentBranch",
                "Switch to another branch before deleting the current branch.",
            ));
        }
        if delete_local && self.branch_checked_out(&local_ref)? {
            return Err(Error::new(
                "branchInUse",
                "This branch is checked out in a worktree.",
            ));
        }
        if delete_origin {
            if let Err(error) = self
                .origin_destination(expected_push_url.as_deref())
                .and_then(|_| self.origin_tracking(&branch, expected_origin_oid.as_deref()))
            {
                return Ok(BranchDeleteResult {
                    local: delete_local.then(|| {
                        outcome(
                            "local",
                            "notAttempted",
                            None,
                            Some("Origin preflight failed; local deletion was not started.".into()),
                        )
                    }),
                    origin: Some(outcome("origin", "failed", Some(error), None)),
                });
            }
        }
        let mut local = None;
        if delete_local {
            let result =
                self.delete_local_checked(&branch, expected_local_oid.as_deref(), force_local);
            // Every local path (including successful commands whose verification
            // failed) must pass the same gate before any remote deletion is attempted.
            if result.status != "deleted" {
                let origin = delete_origin.then(|| origin_skipped(&result));
                return Ok(BranchDeleteResult {
                    local: Some(result),
                    origin,
                });
            }
            local = Some(result);
        }
        let mut origin = None;
        if delete_origin {
            let result = (|| -> Result<_> {
                // Each recheck returns exactly the reviewed value or fails.
                let push_url = self.origin_destination(expected_push_url.as_deref())?;
                let current = self.origin_tracking(&branch, expected_origin_oid.as_deref())?;
                let stdout = self.push_origin_deletions(
                    &push_url,
                    format!("delete origin/{branch}"),
                    &[(branch.as_str(), current.as_str())],
                    askpass,
                    accounts,
                );
                let status = stdout
                    .as_deref()
                    .map(|stdout| porcelain_status(stdout, &local_ref));
                Ok(self.origin_deletion_result(&branch, &current, status))
            })();
            origin =
                Some(result.unwrap_or_else(|error| outcome("origin", "failed", Some(error), None)));
        }
        Ok(BranchDeleteResult { local, origin })
    }

    /// Deletes many branches under one mutation lock. Whole-request checks (HEAD,
    /// writability, operation state, origin destination) fail before any write;
    /// after that every branch reports its own outcome and the rest continue.
    fn delete_branches(
        &self,
        request: BranchBatchDeleteRequest,
        askpass: Option<&crate::askpass::AskpassRegistry>,
        accounts: Option<&AccountStore>,
    ) -> Result<BranchBatchDeleteResult> {
        let BranchBatchDeleteRequest {
            branches,
            expected_head,
            expected_head_ref,
            expected_push_url,
            delete_local,
            delete_origin,
            force_local,
        } = request;
        if !delete_local && !delete_origin {
            return Err(Error::new(
                "invalidRequest",
                "Select a branch target to delete.",
            ));
        }
        if branches.is_empty() || branches.len() > MAX_BATCH_BRANCHES {
            return Err(Error::new(
                "invalidRequest",
                format!("Select between 1 and {MAX_BATCH_BRANCHES} branches to delete."),
            ));
        }
        if !force_local.is_empty() && !delete_local {
            return Err(Error::new(
                "invalidRequest",
                "Forced deletion applies only to local branch targets.",
            ));
        }
        let mut names = HashSet::new();
        for item in &branches {
            self.remote_branch_name(&item.branch)?;
            if !names.insert(item.branch.as_str()) {
                return Err(Error::new(
                    "invalidRequest",
                    "Each branch may appear only once.",
                ));
            }
            if delete_local && item.expected_local_oid.is_none()
                || delete_origin && item.expected_origin_oid.is_none()
            {
                return Err(Error::new(
                    "invalidRequest",
                    "Expected branch OIDs are required for selected targets.",
                ));
            }
        }
        if force_local
            .iter()
            .any(|name| !names.contains(name.as_str()))
        {
            return Err(Error::new(
                "invalidRequest",
                "Forced deletion may name only branches in this request.",
            ));
        }
        if delete_origin && expected_push_url.is_none() {
            return Err(Error::new(
                "invalidRequest",
                "The reviewed origin push URL is required.",
            ));
        }
        let head_ref = self.deletion_preflight(&expected_head, &expected_head_ref)?;
        let reviewed_url = if delete_origin {
            Some(self.origin_destination(expected_push_url.as_deref())?)
        } else {
            None
        };
        let forced: HashSet<&str> = force_local.iter().map(String::as_str).collect();
        let mut outcomes = Vec::with_capacity(branches.len());
        let mut pending = Vec::new();
        for item in &branches {
            let branch = item.branch.clone();
            let local_ref = format!("refs/heads/{branch}");
            let refuse = |error: Error| {
                let local =
                    delete_local.then(|| outcome("local", "failed", Some(error.clone()), None));
                let origin = delete_origin.then(|| {
                    if delete_local {
                        outcome(
                            "origin",
                            "notAttempted",
                            None,
                            Some("Local preflight failed; origin was left untouched.".into()),
                        )
                    } else {
                        outcome("origin", "failed", Some(error.clone()), None)
                    }
                });
                BranchBatchDeleteOutcome {
                    branch: branch.clone(),
                    local,
                    origin,
                }
            };
            if delete_local {
                let checked = (|| -> Result<()> {
                    if self.branch_oid(&local_ref)?.as_deref() != item.expected_local_oid.as_deref()
                    {
                        return Err(Error::new(
                            "staleOperation",
                            "The local branch changed. Review the deletion again.",
                        ));
                    }
                    if head_ref.as_deref() == Some(local_ref.as_str()) {
                        return Err(Error::new(
                            "currentBranch",
                            "Switch to another branch before deleting the current branch.",
                        ));
                    }
                    if self.branch_checked_out(&local_ref)? {
                        return Err(Error::new(
                            "branchInUse",
                            "This branch is checked out in a worktree.",
                        ));
                    }
                    Ok(())
                })();
                if let Err(error) = checked {
                    outcomes.push(refuse(error));
                    continue;
                }
            }
            if delete_origin {
                if let Err(error) =
                    self.origin_tracking(&branch, item.expected_origin_oid.as_deref())
                {
                    outcomes.push(BranchBatchDeleteOutcome {
                        branch,
                        local: delete_local.then(|| {
                            outcome(
                                "local",
                                "notAttempted",
                                None,
                                Some(
                                    "Origin preflight failed; local deletion was not started."
                                        .into(),
                                ),
                            )
                        }),
                        origin: Some(outcome("origin", "failed", Some(error), None)),
                    });
                    continue;
                }
            }
            let local = delete_local.then(|| {
                self.delete_local_checked(
                    &branch,
                    item.expected_local_oid.as_deref(),
                    forced.contains(branch.as_str()),
                )
            });
            if let Some(result) = local.as_ref().filter(|result| result.status != "deleted") {
                let origin = delete_origin.then(|| origin_skipped(result));
                outcomes.push(BranchBatchDeleteOutcome {
                    branch,
                    local,
                    origin,
                });
                continue;
            }
            if delete_origin {
                pending.push(outcomes.len());
            }
            outcomes.push(BranchBatchDeleteOutcome {
                branch,
                local,
                origin: None,
            });
        }
        if pending.is_empty() {
            return Ok(BranchBatchDeleteResult { branches: outcomes });
        }
        let reviewed_url = reviewed_url.expect("origin destination preflighted");
        let destination = self.origin_destination(Some(&reviewed_url));
        let mut leased = Vec::new();
        for index in pending {
            let expected = branches
                .iter()
                .find(|item| item.branch == outcomes[index].branch)
                .and_then(|item| item.expected_origin_oid.clone());
            let checked = destination.clone().and_then(|_| {
                self.origin_tracking(&outcomes[index].branch, expected.as_deref())
                    .map_err(|_| {
                        Error::new(
                            "staleOperation",
                            "Origin branch changed during local deletion.",
                        )
                    })
            });
            match checked {
                Ok(oid) => leased.push((index, oid)),
                Err(error) => {
                    outcomes[index].origin = Some(outcome("origin", "failed", Some(error), None))
                }
            }
        }
        if leased.is_empty() {
            return Ok(BranchBatchDeleteResult { branches: outcomes });
        }
        let deletions: Vec<(&str, &str)> = leased
            .iter()
            .map(|(index, oid)| (outcomes[*index].branch.as_str(), oid.as_str()))
            .collect();
        let label = if deletions.len() == 1 {
            format!("delete origin/{}", deletions[0].0)
        } else {
            format!("delete {} origin branches", deletions.len())
        };
        let stdout =
            self.push_origin_deletions(&reviewed_url, label, &deletions, askpass, accounts);
        let statuses = stdout.as_deref().map(|stdout| {
            porcelain_statuses(stdout).filter(|statuses| {
                statuses.len() == leased.len()
                    && leased.iter().all(|(index, _)| {
                        matches!(
                            statuses
                                .get(format!("refs/heads/{}", outcomes[*index].branch).as_str()),
                            Some(("-" | "!", _))
                        )
                    })
            })
        });
        for (index, oid) in leased {
            let branch = &outcomes[index].branch;
            let status = statuses.as_ref().map_err(|error| *error).map(|statuses| {
                statuses
                    .as_ref()
                    .and_then(|statuses| statuses.get(format!("refs/heads/{branch}").as_str()))
                    .copied()
            });
            let result = self.origin_deletion_result(branch, &oid, status);
            outcomes[index].origin = Some(result);
        }
        Ok(BranchBatchDeleteResult { branches: outcomes })
    }

    /// Safe local deletion, then forced deletion only when requested and Git's
    /// refusal is verifiably the not-merged rule for the unchanged reviewed tip.
    fn delete_local_checked(
        &self,
        branch: &str,
        expected_local_oid: Option<&str>,
        force_local: bool,
    ) -> BranchDeleteTargetResult {
        let local_ref = format!("refs/heads/{branch}");
        match self.write(&args(&["branch", "-d", "--", branch]), &[], &[], 0) {
            Ok(out) if out.success => match self.branch_oid(&local_ref) {
                Ok(None) => outcome("local", "deleted", None, None),
                Ok(Some(_)) => outcome("local", "unverified", Some(Error::new("mutationUnverified", "The safe delete succeeded but the reviewed local ref still exists or moved.")), None),
                Err(error) => outcome("local", "unverified", Some(Error::new("mutationUnverified", format!("Safe deletion succeeded, but its result could not be verified: {}", error.message))), None),
            },
            Ok(out) => {
                let error = self.failed(&out);
                let actual = match self.branch_oid(&local_ref) {
                    Ok(actual) => actual,
                    Err(error) => {
                        return outcome("local", "unverified", Some(Error::new("mutationUnverified", format!("Safe deletion failed and the local ref could not be rechecked: {}", error.message))), None);
                    }
                };
                let unchanged = actual.as_deref() == expected_local_oid;
                let competing = self.branch_ref_lock_present(branch).unwrap_or(true)
                    || self.branch_checked_out(&local_ref).unwrap_or(true);
                let not_merged = unchanged
                    && !competing
                    && matches!(
                        self.branch_is_not_merged(branch, expected_local_oid),
                        Ok(true)
                    );
                if force_local && not_merged {
                    match self.write(&args(&["branch", "-D", "--", branch]), &[], &[], 0) {
                        Ok(forced) if forced.success => match self.branch_oid(&local_ref) {
                            Ok(None) => outcome("local", "deleted", None, None),
                            Ok(Some(_)) => outcome("local", "unverified", Some(Error::new("mutationUnverified", "The forced delete succeeded but the reviewed local ref still exists or moved.")), None),
                            Err(error) => outcome("local", "unverified", Some(Error::new("mutationUnverified", format!("Forced deletion succeeded, but its result could not be verified: {}", error.message))), None),
                        },
                        Ok(forced) => match self.branch_oid(&local_ref) {
                            Ok(after) if after.as_deref() != expected_local_oid => outcome("local", "unverified", Some(Error::new("mutationUnverified", "Forced deletion failed and the reviewed local ref changed.")), None),
                            Err(error) => outcome("local", "unverified", Some(Error::new("mutationUnverified", format!("Forced deletion failed and the local ref could not be rechecked: {}", error.message))), None),
                            Ok(_) => outcome("local", "failed", Some(self.failed(&forced)), None),
                        },
                        Err(error) => outcome("local", "unverified", Some(error), None),
                    }
                } else if !unchanged {
                    outcome(
                        "local",
                        "unverified",
                        Some(Error::new(
                            "mutationUnverified",
                            "Safe deletion failed and the reviewed local ref changed.",
                        )),
                        None,
                    )
                } else if not_merged {
                    outcome("local", "failed", Some(Error::new("branchNotMerged", "Git's safe delete refused because the branch is not merged into its configured upstream (if resolvable), otherwise HEAD.")), None)
                } else {
                    outcome("local", "failed", Some(error), None)
                }
            }
            Err(error) => outcome("local", "unverified", Some(error), None),
        }
    }

    /// One leased `git push` deleting every listed `(branch, expectedOid)` on origin.
    fn push_origin_deletions(
        &self,
        url: &str,
        label: String,
        deletions: &[(&str, &str)],
        askpass: Option<&crate::askpass::AskpassRegistry>,
        accounts: Option<&AccountStore>,
    ) -> Result<String> {
        let wsl = matches!(self.location(), RepositoryLocation::Wsl { .. });
        // An SSH repository pushes from its own host with its own keys;
        // there is no local askpass bridge to lend it.
        let ssh = matches!(self.location(), RepositoryLocation::Ssh { .. });
        let prompt_context =
            || crate::askpass::AskpassContext::new(&self.session.name, label.clone());
        #[cfg(windows)]
        let wsl_bridge = if let (RepositoryLocation::Wsl { distribution, .. }, Some(registry)) =
            (self.location(), askpass)
        {
            crate::askpass::wsl_executable_path(distribution)
                .ok()
                .map(|path| (path, registry.start_operation_with(prompt_context())))
        } else {
            None
        };
        #[cfg(not(windows))]
        let wsl_bridge: Option<(String, crate::askpass::AskpassGuard<'_>)> = None;
        let native_bridge = match (wsl || ssh, askpass) {
            (false, Some(registry)) => Some(registry.start_operation_with(prompt_context())),
            _ => None,
        };
        let normal = || -> Result<_> {
            let mut a = Vec::new();
            crate::credentials::configure(&mut a, self.location(), url)?;
            let (network, env) = match (&wsl_bridge, askpass) {
                (Some((path, guard)), Some(registry)) => {
                    crate::remote::network_args_wsl(path, registry, guard.token())
                }
                _ => {
                    let (mut network, env) =
                        crate::remote::network_args(askpass.is_some(), native_bridge.as_ref());
                    if wsl && askpass.is_some() {
                        crate::remote::allow_credential_helper_ui(&mut network);
                    }
                    (network, env)
                }
            };
            a.extend(network);
            Ok((a, env))
        };
        let mut push = args(&crate::remote::SAFE_PUSH);
        for (branch, oid) in deletions {
            push.push(format!("--force-with-lease=refs/heads/{branch}:{oid}"));
        }
        push.extend(args(&["--", "origin"]));
        for (branch, _) in deletions {
            push.push(format!(":refs/heads/{branch}"));
        }
        let (output, _) = self.push_with_accounts(accounts, url, &push, normal)?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    fn origin_deletion_result(
        &self,
        branch: &str,
        oid: &str,
        status: std::result::Result<Option<(&str, &str)>, &Error>,
    ) -> BranchDeleteTargetResult {
        let destination = format!("refs/heads/{branch}");
        let status = match status {
            Ok(status) => status,
            Err(error) if error.code == "mutationUnverified" => None,
            Err(error) => return outcome("origin", "failed", Some(error.clone()), None),
        };
        // A missing report or [remote failure] does not prove that the ref survived.
        // Do not surface stderr or the server-supplied reason in a status line.
        match status {
            Some(("-", "[deleted]")) => outcome(
                "origin",
                "deleted",
                None,
                self.remove_tracking_ref(branch, oid),
            ),
            Some(("!", summary))
                if matches!(status_heading(summary), Some("[rejected]" | "[remote rejected]")) =>
            {
                outcome(
                    "origin",
                    "failed",
                    Some(Error::new("git", format!("Origin refused deleting {destination}."))),
                    None,
                )
            }
            _ => outcome(
                "origin",
                "unverified",
                Some(Error::new(
                    "mutationUnverified",
                    format!("Deletion of {destination} on origin could not be verified and may have landed. Before trying again, check the ref at the reviewed push endpoint with git ls-remote --refs. This shows only its current state."),
                )),
                None,
            ),
        }
    }

    /// Removes the local tracking ref only if it still has the leased OID.
    fn remove_tracking_ref(&self, branch: &str, oid: &str) -> Option<String> {
        let cleanup = self.write(
            &args(&[
                "update-ref",
                "-d",
                &format!("refs/remotes/origin/{branch}"),
                oid,
            ]),
            &[],
            &[],
            0,
        );
        match cleanup {
            Ok(o) if o.success => None,
            _ => Some(
                "Remote branch deleted, but its local tracking ref could not be removed.".into(),
            ),
        }
    }

    fn branch_oid(&self, full_ref: &str) -> Result<Option<String>> {
        let out = self.check(&[
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            &format!("{full_ref}^{{commit}}"),
        ])?;
        match out.code {
            Some(0) => Ok(Some(process::text(out.stdout)?.trim_end().to_owned())),
            Some(1) => Ok(None),
            _ => Err(self.failed(&out)),
        }
    }

    pub(crate) fn branch_checked_out(&self, full_ref: &str) -> Result<bool> {
        let worktrees = self.check_text(&["worktree", "list", "--porcelain"])?;
        Ok(worktrees
            .lines()
            .filter_map(|line| line.strip_prefix("branch "))
            .any(|branch| branch == full_ref))
    }

    /// Origin must have exactly the reviewed single push URL and not be a mirror.
    fn origin_destination(&self, expected_push_url: Option<&str>) -> Result<String> {
        let push_url = self.push_destination("origin")?;
        if Some(push_url.as_str()) != expected_push_url {
            return Err(Error::new(
                "staleOperation",
                "Origin push URL changed. Review the deletion again.",
            ));
        }
        Ok(push_url)
    }

    /// The locally known origin branch must still have the reviewed OID.
    fn origin_tracking(&self, branch: &str, expected_oid: Option<&str>) -> Result<String> {
        let full_ref = format!("refs/remotes/origin/{branch}");
        let tracking_oid = self.branch_oid(&full_ref)?.ok_or_else(|| {
            Error::new(
                "staleOperation",
                "The locally known origin branch no longer exists. Review the deletion again.",
            )
        })?;
        if Some(tracking_oid.as_str()) != expected_oid {
            return Err(Error::new(
                "staleOperation",
                "The locally known origin branch changed. Review the deletion again.",
            ));
        }
        Ok(tracking_oid)
    }

    fn branch_ref_lock_present(&self, branch: &str) -> Result<bool> {
        let root = self.session.common_dir.trim_end_matches(['/', '\\']);
        let locks = [
            format!("{root}/refs/heads/{branch}.lock"),
            format!("{root}/packed-refs.lock"),
            format!("{root}/reftable/tables.list.lock"),
        ];
        match self.location() {
            RepositoryLocation::Native { .. } => {
                for path in &locks {
                    match std::fs::symlink_metadata(path) {
                        Ok(_) => return Ok(true),
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => return Err(error.into()),
                    }
                }
                Ok(false)
            }
            // A destructive delete is worth a few round trips; the SSH control
            // connection makes them cheap after the first one.
            RepositoryLocation::Wsl { .. } | RepositoryLocation::Ssh { .. } => {
                let (code, message) = if matches!(self.location(), RepositoryLocation::Wsl { .. }) {
                    ("wsl", "Unable to verify Git ref-lock state.")
                } else {
                    (
                        "ssh",
                        "Unable to verify Git ref-lock state on the remote host.",
                    )
                };
                for path in locks {
                    for flag in ["-e", "-L"] {
                        let command =
                            process::host_command(self.location(), &args(&["test", flag, &path]))?;
                        match process::run(command)?.code {
                            Some(0) => return Ok(true),
                            Some(1) => {}
                            _ => return Err(Error::new(code, message)),
                        }
                    }
                }
                Ok(false)
            }
        }
    }

    fn branch_is_not_merged(&self, branch: &str, oid: Option<&str>) -> Result<bool> {
        let Some(oid) = oid else { return Ok(false) };
        let upstream = self.check_text(&[
            "for-each-ref",
            "--format=%(upstream)",
            &format!("refs/heads/{branch}"),
        ])?;
        let destination = if upstream.is_empty() {
            "HEAD".to_string()
        } else {
            match resolve(self.location(), &upstream) {
                Ok(value) => value,
                Err(_) => "HEAD".into(),
            }
        };
        let check = self.check(&["merge-base", "--is-ancestor", oid, &destination])?;
        match check.code {
            Some(0) => Ok(false),
            Some(1) => Ok(true),
            _ => Err(self.failed(&check)),
        }
    }
}

#[cfg(test)]
mod porcelain_tests {
    use super::{porcelain_status, porcelain_statuses};

    #[test]
    fn incomplete_or_ambiguous_reports_cannot_confirm_a_deletion() {
        let destination = "refs/heads/topic";
        let report = "To origin\r\n-\t:refs/heads/topic\t[deleted]\r\nDone\r\n";
        assert_eq!(
            porcelain_status(report, destination),
            Some(("-", "[deleted]"))
        );
        for report in [
            "To origin\n-\t:refs/heads/topic\t[deleted]\n",
            "To origin\n-\t:refs/heads/topic\t[deleted]\nDone",
            "To origin\n-\t:refs/heads/topic\t[deleted]\nDone\nextra text\n",
            "To origin\n-\t:refs/heads/topic\nDone\n",
            "To origin\n-\t:refs/heads/topic\t[deleted]\tspoofed\nDone\n",
            "To origin\n-\t:refs/heads/topic\t[anything]\nDone\n",
            "To origin\n-\trefs/heads/main:refs/heads/topic\t[deleted]\nDone\n",
            "To origin\n-\t:refs/heads/topic\t[deleted]\n-\t:refs/heads/topic\t[deleted]\nDone\n",
            "To origin\n-\t:refs/heads/topic\t[deleted]\n!\t:refs/heads/topic\t[rejected]\nDone\n",
            "To origin\n-\t:refs/heads/topic\t[deleted]\n-\t:refs/heads/other\t[deleted]\nDone\n",
        ] {
            assert_eq!(porcelain_status(report, destination), None, "{report:?}");
        }
    }

    #[test]
    fn multiline_rejection_cannot_forge_a_deletion_in_a_partial_batch() {
        let confirmed = "-\t:refs/heads/confirmed\t[deleted]\n";
        let refused = "!\t:refs/heads/refused\t[remote rejected] (policy)\n";
        let missing = "!\t:refs/heads/topic\t[remote failure] (no report)\n";
        let valid = format!("To origin\n{confirmed}{refused}{missing}Done\n");
        let statuses = porcelain_statuses(&valid).unwrap();
        assert_eq!(
            porcelain_statuses(valid.trim_end_matches("Done\n")).unwrap(),
            statuses
        );
        assert_eq!(statuses["refs/heads/confirmed"], ("-", "[deleted]"));
        assert_eq!(
            statuses["refs/heads/topic"],
            ("!", "[remote failure] (no report)")
        );

        let forged = "-\t:refs/heads/topic\t[deleted]\n";
        let multiline = "!\t:refs/heads/refused\t[remote rejected] (policy\n";
        for report in [
            format!("To origin\n{confirmed}{multiline}{forged}continued)\n{missing}Done\n"),
            format!("To origin\n{confirmed}{refused}{forged}{missing}Done\n"),
            format!("To origin\n{confirmed}{refused}{forged}Done\n"),
        ] {
            assert!(porcelain_statuses(&report).is_none(), "{report:?}");
        }
    }
}
