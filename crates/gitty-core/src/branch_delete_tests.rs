use crate::{
    branch_delete::{BranchBatchDeleteItem, BranchBatchDeleteRequest, BranchDeleteRequest},
    repository::Service,
    tests::{commit, git, init, open},
};

#[test]
fn branch_delete_request_rejects_unknown_fields_and_uses_camel_case() {
    let valid = serde_json::json!({
        "branch": "feature/nested", "expectedHead": null, "expectedHeadRef": "refs/heads/main",
        "expectedLocalOid": "0123456789012345678901234567890123456789", "deleteLocal": true,
        "deleteOrigin": false, "forceLocal": false
    });
    assert!(serde_json::from_value::<BranchDeleteRequest>(valid.clone()).is_ok());
    let mut invalid = valid;
    invalid["surprise"] = serde_json::json!(true);
    assert!(serde_json::from_value::<BranchDeleteRequest>(invalid).is_err());
}

#[test]
#[cfg(unix)]
fn successful_local_delete_with_recreated_ref_never_deletes_origin_even_when_forced() {
    use std::os::unix::fs::PermissionsExt;
    for force in [false, true] {
        let repo = init();
        std::fs::write(repo.path().join("base"), "base").unwrap();
        commit(repo.path(), "base");
        git(repo.path(), &["switch", "-c", "topic"]);
        if force {
            std::fs::write(repo.path().join("topic"), "unmerged").unwrap();
        }
        let tip = if force {
            commit(repo.path(), "unmerged")
        } else {
            git(repo.path(), &["rev-parse", "HEAD"])
        };
        git(repo.path(), &["switch", "main"]);
        let remote = tempfile::tempdir().unwrap();
        git(remote.path(), &["init", "--bare"]);
        let remote_path = remote.path().to_str().unwrap();
        git(repo.path(), &["remote", "add", "origin", remote_path]);
        git(
            repo.path(),
            &["push", "origin", "refs/heads/topic:refs/heads/topic"],
        );
        let hooks = repo.path().join(".git/recreate-hooks");
        std::fs::create_dir(&hooks).unwrap();
        let hook = hooks.join("reference-transaction");
        std::fs::write(&hook, format!("#!/bin/sh\n[ \"$1\" = committed ] || exit 0\nwhile read old new ref; do\n if [ \"$ref\" = refs/heads/topic ] && [ \"$new\" = 0000000000000000000000000000000000000000 ]; then git update-ref refs/heads/topic '{tip}'; fi\ndone\n")).unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        git(
            repo.path(),
            &["config", "core.hooksPath", hooks.to_str().unwrap()],
        );
        let data = tempfile::tempdir().unwrap();
        let mut service = Service::new(data.path().into());
        let state = open(&mut service, repo.path());
        let mut req = request("topic", &state, &tip, force);
        req.delete_origin = true;
        req.expected_origin_oid = Some(tip.clone());
        req.expected_push_url = Some(remote_path.into());
        let result = service
            .delete_branch(&state.session.handle, req, None)
            .unwrap();
        assert_eq!(result.local.unwrap().status, "unverified");
        assert_eq!(result.origin.unwrap().status, "notAttempted");
        assert_eq!(git(remote.path(), &["rev-parse", "refs/heads/topic"]), tip);
    }
}

fn request(
    branch: &str,
    state: &crate::dto::RepositoryState,
    oid: &str,
    force: bool,
) -> BranchDeleteRequest {
    BranchDeleteRequest {
        branch: branch.into(),
        expected_head: state.session.head.clone(),
        expected_head_ref: state.session.head_ref.clone(),
        expected_local_oid: Some(oid.into()),
        expected_origin_oid: None,
        expected_push_url: None,
        delete_local: true,
        delete_origin: false,
        force_local: force,
    }
}

#[test]
fn branch_delete_requires_fresh_state_and_refuses_current_branch() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "one").unwrap();
    let tip = commit(repo.path(), "base");
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let error = service
        .delete_branch(
            &state.session.handle,
            request("main", &state, &tip, false),
            None,
        )
        .unwrap_err();
    assert_eq!(error.code, "currentBranch");
    git(repo.path(), &["branch", "topic", &tip]);
    let mut stale = request("topic", &state, &tip, false);
    stale.expected_head = Some("stale".into());
    assert_eq!(
        service
            .delete_branch(&state.session.handle, stale, None)
            .unwrap_err()
            .code,
        "staleOperation"
    );
}

#[test]
fn branch_delete_safe_failure_is_classified_and_force_requires_a_second_request() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    commit(repo.path(), "base");
    git(repo.path(), &["switch", "-c", "topic"]);
    std::fs::write(repo.path().join("topic"), "topic").unwrap();
    let tip = commit(repo.path(), "topic");
    git(repo.path(), &["switch", "main"]);
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let result = service
        .delete_branch(
            &state.session.handle,
            request("topic", &state, &tip, false),
            None,
        )
        .unwrap();
    assert_eq!(result.local.unwrap().error.unwrap().code, "branchNotMerged");
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/topic"]), tip);
    let forced = service
        .delete_branch(
            &state.session.handle,
            request("topic", &state, &tip, true),
            None,
        )
        .unwrap();
    assert_eq!(forced.local.unwrap().status, "deleted");
    assert!(git(repo.path(), &["branch", "--list", "topic"]).is_empty());
}

#[test]
fn branch_delete_ref_lock_failure_is_not_misreported_as_unmerged() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let tip = commit(repo.path(), "base");
    git(repo.path(), &["branch", "topic", &tip]);
    std::fs::write(repo.path().join(".git/refs/heads/topic.lock"), "held").unwrap();
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let result = service
        .delete_branch(
            &state.session.handle,
            request("topic", &state, &tip, false),
            None,
        )
        .unwrap();
    assert_eq!(result.local.unwrap().error.unwrap().code, "git");
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/topic"]), tip);
}

#[test]
fn branch_delete_protects_branches_checked_out_in_linked_worktrees() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let tip = commit(repo.path(), "base");
    let linked = tempfile::tempdir().unwrap();
    let worktree = linked.path().join("worktree");
    git(
        repo.path(),
        &["worktree", "add", "-b", "topic", worktree.to_str().unwrap()],
    );
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let error = service
        .delete_branch(
            &state.session.handle,
            request("topic", &state, &tip, false),
            None,
        )
        .unwrap_err();
    assert_eq!(error.code, "branchInUse");
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/topic"]), tip);
}

#[test]
fn stale_origin_oid_or_push_url_preflight_prevents_local_deletion() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let base = commit(repo.path(), "base");
    git(repo.path(), &["branch", "topic", &base]);
    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "--bare"]);
    let remote_path = remote.path().to_str().unwrap();
    git(repo.path(), &["remote", "add", "origin", remote_path]);
    git(
        repo.path(),
        &["push", "origin", "refs/heads/topic:refs/heads/topic"],
    );
    git(
        repo.path(),
        &[
            "fetch",
            "origin",
            "refs/heads/topic:refs/remotes/origin/topic",
        ],
    );
    std::fs::write(repo.path().join("later"), "later").unwrap();
    let moved = commit(repo.path(), "later");
    git(
        repo.path(),
        &["update-ref", "refs/remotes/origin/topic", &moved],
    );

    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let request = |expected_origin_oid: &str, expected_push_url: &str| BranchDeleteRequest {
        branch: "topic".into(),
        expected_head: state.session.head.clone(),
        expected_head_ref: state.session.head_ref.clone(),
        expected_local_oid: Some(base.clone()),
        expected_origin_oid: Some(expected_origin_oid.into()),
        expected_push_url: Some(expected_push_url.into()),
        delete_local: true,
        delete_origin: true,
        force_local: false,
    };
    let stale_oid = service
        .delete_branch(&state.session.handle, request(&base, remote_path), None)
        .unwrap();
    assert_eq!(stale_oid.local.unwrap().status, "notAttempted");
    assert_eq!(
        stale_oid.origin.unwrap().error.unwrap().code,
        "staleOperation"
    );
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/topic"]), base);

    git(
        repo.path(),
        &["update-ref", "refs/remotes/origin/topic", &base],
    );
    let other = tempfile::tempdir().unwrap();
    git(other.path(), &["init", "--bare"]);
    git(
        repo.path(),
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            other.path().to_str().unwrap(),
        ],
    );
    let stale_url = service
        .delete_branch(&state.session.handle, request(&base, remote_path), None)
        .unwrap();
    assert_eq!(stale_url.local.unwrap().status, "notAttempted");
    assert_eq!(
        stale_url.origin.unwrap().error.unwrap().code,
        "staleOperation"
    );
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/topic"]), base);
}

#[test]
fn confirmed_force_in_both_scope_deletes_local_then_leased_origin() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    commit(repo.path(), "base");
    git(repo.path(), &["switch", "-c", "topic"]);
    std::fs::write(repo.path().join("topic"), "topic").unwrap();
    let tip = commit(repo.path(), "topic work");
    git(repo.path(), &["switch", "main"]);
    std::fs::write(repo.path().join("main-only"), "main").unwrap();
    commit(repo.path(), "main work");

    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "--bare"]);
    let remote_path = remote.path().to_str().unwrap();
    git(repo.path(), &["remote", "add", "origin", remote_path]);
    git(
        repo.path(),
        &["push", "origin", &format!("{tip}:refs/heads/topic")],
    );
    git(
        repo.path(),
        &[
            "fetch",
            "origin",
            "refs/heads/topic:refs/remotes/origin/topic",
        ],
    );

    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let request = |force_local| BranchDeleteRequest {
        branch: "topic".into(),
        expected_head: state.session.head.clone(),
        expected_head_ref: state.session.head_ref.clone(),
        expected_local_oid: Some(tip.clone()),
        expected_origin_oid: Some(tip.clone()),
        expected_push_url: Some(remote_path.into()),
        delete_local: true,
        delete_origin: true,
        force_local,
    };
    let refused = service
        .delete_branch(&state.session.handle, request(false), None)
        .unwrap();
    assert_eq!(
        refused.local.as_ref().unwrap().error.as_ref().unwrap().code,
        "branchNotMerged"
    );
    assert_eq!(refused.origin.as_ref().unwrap().status, "notAttempted");
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/topic"]), tip);

    let forced = service
        .delete_branch(&state.session.handle, request(true), None)
        .unwrap();
    assert_eq!(forced.local.as_ref().unwrap().status, "deleted");
    assert_eq!(forced.origin.as_ref().unwrap().status, "deleted");
    assert!(git(repo.path(), &["for-each-ref", "refs/heads/topic"]).is_empty());
    assert!(git(remote.path(), &["for-each-ref", "refs/heads/topic"]).is_empty());
}

#[test]
fn origin_delete_uses_a_lease_and_keeps_local_tracking_ref_when_peer_moved() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let base = commit(repo.path(), "base");
    git(repo.path(), &["branch", "topic", &base]);
    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "--bare"]);
    let remote_path = remote.path().to_str().unwrap();
    git(repo.path(), &["remote", "add", "origin", remote_path]);
    git(
        repo.path(),
        &["push", "origin", "refs/heads/topic:refs/heads/topic"],
    );
    git(
        repo.path(),
        &[
            "fetch",
            "origin",
            "refs/heads/topic:refs/remotes/origin/topic",
        ],
    );

    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let request = BranchDeleteRequest {
        branch: "topic".into(),
        expected_head: state.session.head.clone(),
        expected_head_ref: state.session.head_ref.clone(),
        expected_local_oid: None,
        expected_origin_oid: Some(base.clone()),
        expected_push_url: Some(remote_path.into()),
        delete_local: false,
        delete_origin: true,
        force_local: false,
    };
    let peer = tempfile::tempdir().unwrap();
    git(
        peer.path(),
        &["clone", remote_path, peer.path().to_str().unwrap()],
    );
    git(
        peer.path(),
        &["switch", "-c", "topic", "--track", "origin/topic"],
    );
    git(peer.path(), &["config", "user.name", "Peer"]);
    git(peer.path(), &["config", "user.email", "peer@example.test"]);
    std::fs::write(peer.path().join("peer"), "peer").unwrap();
    let moved = commit(peer.path(), "peer movement");
    git(
        peer.path(),
        &["push", "origin", &format!("{moved}:refs/heads/topic")],
    );
    let result = service
        .delete_branch(&state.session.handle, request, None)
        .unwrap();
    assert_eq!(result.origin.as_ref().unwrap().status, "failed");
    let error = result.origin.unwrap().error.unwrap();
    assert_eq!(error.code, "git", "{error:?}");
    assert_eq!(
        git(remote.path(), &["rev-parse", "refs/heads/topic"]),
        moved
    );
    assert_eq!(
        git(repo.path(), &["rev-parse", "refs/remotes/origin/topic"]),
        base
    );
    git(
        repo.path(),
        &[
            "fetch",
            "origin",
            "refs/heads/topic:refs/remotes/origin/topic",
        ],
    );
    let refreshed = BranchDeleteRequest {
        branch: "topic".into(),
        expected_head: state.session.head.clone(),
        expected_head_ref: state.session.head_ref.clone(),
        expected_local_oid: None,
        expected_origin_oid: Some(moved),
        expected_push_url: Some(remote_path.into()),
        delete_local: false,
        delete_origin: true,
        force_local: false,
    };
    let deleted = service
        .delete_branch(&state.session.handle, refreshed, None)
        .unwrap();
    assert_eq!(deleted.origin.unwrap().status, "deleted");
    assert!(git(repo.path(), &["for-each-ref", "refs/remotes/origin/topic"]).is_empty());
    assert!(git(remote.path(), &["for-each-ref", "refs/heads/topic"]).is_empty());
}

fn batch(
    state: &crate::dto::RepositoryState,
    items: &[(&str, Option<&str>, Option<&str>)],
    delete_local: bool,
    push_url: Option<&str>,
    force: &[&str],
) -> BranchBatchDeleteRequest {
    BranchBatchDeleteRequest {
        branches: items
            .iter()
            .map(|(branch, local, origin)| BranchBatchDeleteItem {
                branch: (*branch).into(),
                expected_local_oid: local.map(Into::into),
                expected_origin_oid: origin.map(Into::into),
            })
            .collect(),
        expected_head: state.session.head.clone(),
        expected_head_ref: state.session.head_ref.clone(),
        expected_push_url: push_url.map(Into::into),
        delete_local,
        delete_origin: push_url.is_some(),
        force_local: force.iter().map(|name| (*name).into()).collect(),
    }
}

#[test]
fn batch_request_is_strict_and_validated_before_writes() {
    let valid = serde_json::json!({
        "branches": [{ "branch": "feat/a", "expectedLocalOid": "0123456789012345678901234567890123456789", "expectedOriginOid": null }],
        "expectedHead": null, "expectedHeadRef": "refs/heads/main", "expectedPushUrl": null,
        "deleteLocal": true, "deleteOrigin": false, "forceLocal": []
    });
    assert!(serde_json::from_value::<BranchBatchDeleteRequest>(valid.clone()).is_ok());
    let mut invalid = valid;
    invalid["branches"][0]["surprise"] = serde_json::json!(true);
    assert!(serde_json::from_value::<BranchBatchDeleteRequest>(invalid).is_err());

    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let tip = commit(repo.path(), "base");
    git(repo.path(), &["branch", "feat/a", &tip]);
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let handle = &state.session.handle;
    let duplicate = batch(
        &state,
        &[("feat/a", Some(&tip), None), ("feat/a", Some(&tip), None)],
        true,
        None,
        &[],
    );
    assert_eq!(
        service
            .delete_branches(handle, duplicate, None)
            .unwrap_err()
            .code,
        "invalidRequest"
    );
    let foreign_force = batch(
        &state,
        &[("feat/a", Some(&tip), None)],
        true,
        None,
        &["other"],
    );
    assert_eq!(
        service
            .delete_branches(handle, foreign_force, None)
            .unwrap_err()
            .code,
        "invalidRequest"
    );
    let mut stale = batch(&state, &[("feat/a", Some(&tip), None)], true, None, &[]);
    stale.expected_head = Some("stale".into());
    assert_eq!(
        service
            .delete_branches(handle, stale, None)
            .unwrap_err()
            .code,
        "staleOperation"
    );
    assert_eq!(git(repo.path(), &["rev-parse", "refs/heads/feat/a"]), tip);
}

#[test]
fn batch_local_delete_reports_each_branch_and_forces_only_confirmed_names() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let base = commit(repo.path(), "base");
    git(repo.path(), &["branch", "feat/merged", &base]);
    git(repo.path(), &["branch", "feat/stale", &base]);
    git(repo.path(), &["switch", "-c", "feat/unmerged"]);
    std::fs::write(repo.path().join("work"), "work").unwrap();
    let unmerged = commit(repo.path(), "unmerged");
    git(repo.path(), &["switch", "main"]);
    let linked = tempfile::tempdir().unwrap();
    let worktree = linked.path().join("worktree");
    git(
        repo.path(),
        &[
            "worktree",
            "add",
            "-b",
            "feat/used",
            worktree.to_str().unwrap(),
        ],
    );
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let handle = &state.session.handle;
    let items = [
        ("feat/merged", Some(base.as_str()), None),
        (
            "feat/stale",
            Some("0000000000000000000000000000000000000001"),
            None,
        ),
        ("feat/unmerged", Some(unmerged.as_str()), None),
        ("feat/used", Some(base.as_str()), None),
        ("main", Some(base.as_str()), None),
    ];
    let result = service
        .delete_branches(handle, batch(&state, &items, true, None, &[]), None)
        .unwrap();
    let status = |name: &str| {
        let item = result
            .branches
            .iter()
            .find(|item| item.branch == name)
            .unwrap();
        let local = item.local.as_ref().unwrap();
        (
            local.status,
            local.error.as_ref().map(|error| error.code.clone()),
        )
    };
    assert_eq!(status("feat/merged"), ("deleted", None));
    assert_eq!(
        status("feat/stale"),
        ("failed", Some("staleOperation".into()))
    );
    assert_eq!(
        status("feat/unmerged"),
        ("failed", Some("branchNotMerged".into()))
    );
    assert_eq!(status("feat/used"), ("failed", Some("branchInUse".into())));
    assert_eq!(status("main"), ("failed", Some("currentBranch".into())));
    assert_eq!(
        git(repo.path(), &["rev-parse", "refs/heads/feat/stale"]),
        base
    );
    assert_eq!(
        git(repo.path(), &["rev-parse", "refs/heads/feat/unmerged"]),
        unmerged
    );

    let forced = service
        .delete_branches(
            handle,
            batch(
                &state,
                &[("feat/unmerged", Some(&unmerged), None)],
                true,
                None,
                &["feat/unmerged"],
            ),
            None,
        )
        .unwrap();
    assert_eq!(forced.branches[0].local.as_ref().unwrap().status, "deleted");
    assert!(git(repo.path(), &["for-each-ref", "refs/heads/feat/unmerged"]).is_empty());
}

#[test]
fn batch_origin_delete_uses_one_leased_push_and_reports_partial_refusal() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let base = commit(repo.path(), "base");
    for branch in ["feat/one", "feat/two", "feat/moved"] {
        git(repo.path(), &["branch", branch, &base]);
    }
    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "--bare"]);
    let remote_path = remote.path().to_str().unwrap();
    git(repo.path(), &["remote", "add", "origin", remote_path]);
    git(
        repo.path(),
        &["push", "origin", "refs/heads/feat/*:refs/heads/feat/*"],
    );
    git(repo.path(), &["fetch", "origin"]);
    let peer = tempfile::tempdir().unwrap();
    git(
        peer.path(),
        &["clone", remote_path, peer.path().to_str().unwrap()],
    );
    git(
        peer.path(),
        &["switch", "-c", "feat/moved", "--track", "origin/feat/moved"],
    );
    git(peer.path(), &["config", "user.name", "Peer"]);
    git(peer.path(), &["config", "user.email", "peer@example.test"]);
    std::fs::write(peer.path().join("peer"), "peer").unwrap();
    let moved = commit(peer.path(), "peer movement");
    git(
        peer.path(),
        &["push", "origin", &format!("{moved}:refs/heads/feat/moved")],
    );

    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let items = [
        ("feat/one", Some(base.as_str()), Some(base.as_str())),
        ("feat/two", Some(base.as_str()), Some(base.as_str())),
        ("feat/moved", Some(base.as_str()), Some(base.as_str())),
    ];
    let result = service
        .delete_branches(
            &state.session.handle,
            batch(&state, &items, true, Some(remote_path), &[]),
            None,
        )
        .unwrap();
    let origin = |name: &str| {
        result
            .branches
            .iter()
            .find(|item| item.branch == name)
            .unwrap()
            .origin
            .as_ref()
            .unwrap()
    };
    assert_eq!(origin("feat/one").status, "deleted");
    assert_eq!(origin("feat/two").status, "deleted");
    assert_eq!(
        origin("feat/moved").status,
        "failed",
        "{:?}",
        origin("feat/moved")
    );
    assert!(git(
        remote.path(),
        &["for-each-ref", "refs/heads/feat/one", "refs/heads/feat/two"]
    )
    .is_empty());
    assert!(git(
        repo.path(),
        &["for-each-ref", "refs/remotes/origin/feat/one"]
    )
    .is_empty());
    assert_eq!(
        git(remote.path(), &["rev-parse", "refs/heads/feat/moved"]),
        moved
    );
    assert_eq!(
        git(
            repo.path(),
            &["rev-parse", "refs/remotes/origin/feat/moved"]
        ),
        base
    );
}

#[test]
fn origin_deletion_requires_a_per_ref_reply_and_hides_push_diagnostics() {
    let repo = init();
    std::fs::write(repo.path().join("base"), "base").unwrap();
    let base = commit(repo.path(), "base");
    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "--bare"]);
    let remote_path = remote.path().to_str().unwrap();
    git(repo.path(), &["remote", "add", "origin", remote_path]);
    for branch in ["single", "first", "second"] {
        git(repo.path(), &["branch", branch, &base]);
    }
    git(repo.path(), &["push", "origin", "--all"]);
    let data = tempfile::tempdir().unwrap();
    let mut service = Service::new(data.path().into());
    let state = open(&mut service, repo.path());
    let configure_transport = |body: &str| {
        git(
            repo.path(),
            &[
                "config",
                "remote.origin.receivepack",
                &format!(
                    "receive() {{ echo attempt >> .git/attempts; \
                     echo 'private transport diagnostic' >&2; {body}; }}; receive"
                ),
            ],
        );
    };
    let delete_single = || {
        let mut req = request("single", &state, &base, false);
        req.delete_local = false;
        req.expected_local_oid = None;
        req.delete_origin = true;
        req.expected_origin_oid = Some(base.clone());
        req.expected_push_url = Some(remote_path.into());
        service
            .delete_branch(&state.session.handle, req, None)
            .unwrap()
            .origin
            .unwrap()
    };
    let assert_result = |result: crate::branch_delete::BranchDeleteTargetResult, status, code| {
        assert_eq!(result.status, status);
        let error = result.error.unwrap();
        assert_eq!(error.code, code);
        assert!(!error.message.contains("private transport diagnostic"));
        assert!(!error.message.contains(remote_path));
    };

    git(remote.path(), &["config", "receive.denyDeletes", "true"]);
    configure_transport(r#"git receive-pack "$@""#);
    assert_result(delete_single(), "failed", "git");
    git(remote.path(), &["config", "receive.denyDeletes", "false"]);

    configure_transport("exit 1");
    assert_result(delete_single(), "unverified", "mutationUnverified");
    assert_eq!(
        git(remote.path(), &["rev-parse", "refs/heads/single"]),
        base
    );

    // Apply the push on the remote, but drop the receive-pack status report.
    configure_transport(
        r#"git receive-pack --advertise-refs "$@" &&
           git receive-pack --stateless-rpc "$@" >/dev/null"#,
    );
    assert_result(delete_single(), "unverified", "mutationUnverified");
    let result = service
        .delete_branches(
            &state.session.handle,
            batch(
                &state,
                &[("first", None, Some(&base)), ("second", None, Some(&base))],
                false,
                Some(remote_path),
                &[],
            ),
            None,
        )
        .unwrap();
    for item in result.branches {
        assert_result(item.origin.unwrap(), "unverified", "mutationUnverified");
    }
    for branch in ["single", "first", "second"] {
        assert!(git(
            remote.path(),
            &["for-each-ref", &format!("refs/heads/{branch}")]
        )
        .is_empty());
        assert_eq!(
            git(
                repo.path(),
                &["rev-parse", &format!("refs/remotes/origin/{branch}")]
            ),
            base
        );
    }
    let attempts = std::fs::read_to_string(repo.path().join(".git/attempts")).unwrap();
    assert_eq!(attempts.lines().count(), 4);
}
