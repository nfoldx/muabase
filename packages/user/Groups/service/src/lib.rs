#![allow(non_snake_case)]

pub mod domain;
mod tables;
#[cfg(test)]
mod tests;

#[allow(clippy::too_many_arguments)]
#[psibase::service(name = "groups", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{
        apply_delegate_opt_in, apply_delegate_vote, apply_recall_vote, build_auth_policy_binding,
        build_circle, build_dynamic_auth_policy, build_group, build_recall_case, finalize_circle,
        normalize_binding_scope,
    };
    use crate::tables::tables::*;
    use async_graphql::Object;
    use psibase::services::{
        auth_dyn::policy::DynamicAuthPolicy,
        credentials::Wrapper as CredentialsSvc,
        events,
        transact::{ServiceMethod, Wrapper as Transact},
    };
    use psibase::*;

    fn current_time_sec() -> u64 {
        Transact::call().currentBlock().time.seconds().seconds.max(0) as u64
    }

    fn verify_account_credentials(account: AccountNumber, required_domain: Option<&str>) {
        if let Some(domain) = required_domain {
            let clean = domain.trim();
            if !clean.is_empty() {
                assert!(
                    CredentialsSvc::call().hasDomainBadge(account, clean.to_string()),
                    "Account '{}' does not hold required active domain_badge '{}'",
                    account,
                    clean
                );
            }
        }
    }

    fn is_group_steward(group: &Group, actor: AccountNumber) -> bool {
        if actor == group.founder || group.account == Some(actor) {
            return true;
        }
        GroupMemberTable::read()
            .get_index_pk()
            .get(&(group.group_id, actor))
            .is_some_and(|m| m.active && matches!(m.role.as_str(), "founder" | "steward" | "admin"))
    }

    fn resolve_policy_binding(
        account: AccountNumber,
        service_name: Option<&str>,
        method_name: Option<&str>,
    ) -> Option<u64> {
        let pk = AuthPolicyBindingTable::read().get_index_pk();
        if let Some(svc) = service_name.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(meth) = method_name.map(str::trim).filter(|m| !m.is_empty()) {
                if let Some(exact) = pk.get(&(account, svc.to_string(), meth.to_string())) {
                    return Some(exact.circle_id);
                }
            }
            if let Some(svc_wild) = pk.get(&(account, svc.to_string(), "*".to_string())) {
                return Some(svc_wild.circle_id);
            }
        }
        pk.get(&(account, "*".to_string(), "*".to_string()))
            .map(|b| b.circle_id)
    }

    #[action]
    fn init() {
        let table = InitTable::new();
        if table.get_index_pk().get(&()).is_none() {
            table.put(&InitRow {}).unwrap();
        }
        let add_index = |method: &str, col: u8| {
            events::Wrapper::call().addIndex(
                EventDb::HistoryEvent,
                Wrapper::SERVICE,
                MethodNumber::from(method),
                col,
            );
        };
        add_index("groupCreated", 0);
        add_index("groupMemberUpdated", 0);
        add_index("circleCreated", 0);
        add_index("circleClosed", 0);
        add_index("recallProposed", 0);
        add_index("recallExecuted", 0);
        add_index("delegateSelected", 0);
    }

    #[pre_action(exclude(init, has_policy, get_policy))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("groups service not initialized");
    }

    /// Creates a standing or concentric recursive `Group` (community, trade guild, chapter, or cohort).
    #[action]
    pub fn createGroup(
        account: Option<AccountNumber>,
        parent_group_id: Option<u64>,
        label: String,
        charter_hash: Checksum256,
        required_domain: Option<String>,
        ends_at: Option<u64>,
    ) -> u64 {
        let founder = get_sender();
        let now = current_time_sec();

        let parent_depth = if let Some(pid) = parent_group_id {
            let parent = GroupTable::read()
                .get_index_pk()
                .get(&pid)
                .expect("Parent Group DNE");
            assert!(
                is_group_steward(&parent, founder),
                "Only a parent Group founder/steward may create nested Groups"
            );
            Some(parent.concentric_depth)
        } else {
            None
        };

        let group_id = SeqIdRow::next_group();
        let group = build_group(
            group_id,
            account,
            parent_group_id,
            parent_depth,
            founder,
            label,
            charter_hash,
            required_domain,
            ends_at,
            now,
        );

        GroupTable::new().put(&group).unwrap();
        GroupMemberTable::new()
            .put(&GroupMember {
                group_id,
                member: founder,
                role: "founder".to_string(),
                active: true,
                joined_at: now,
            })
            .unwrap();

        Wrapper::emit()
            .history()
            .groupCreated(group_id, parent_group_id.unwrap_or(0), founder);
        group_id
    }

    /// Adds or updates a member inside a `Group`, enforcing `creds` domain badge gates when configured.
    #[action]
    pub fn addGroupMember(group_id: u64, member: AccountNumber, role: String) {
        let sender = get_sender();
        let now = current_time_sec();
        let group = GroupTable::read()
            .get_index_pk()
            .get(&group_id)
            .expect("Group DNE");

        if let Some(end) = group.ends_at {
            assert!(now < end, "Group cohort window has expired");
        }

        let self_join_credentialed = sender == member && group.required_domain.is_some();
        assert!(
            is_group_steward(&group, sender) || self_join_credentialed,
            "Unauthorized to add member to Group"
        );

        verify_account_credentials(member, group.required_domain.as_deref());

        let clean_role = if role.trim().is_empty() {
            "member".to_string()
        } else {
            role.trim().to_string()
        };

        GroupMemberTable::new()
            .put(&GroupMember {
                group_id,
                member,
                role: clean_role,
                active: true,
                joined_at: now,
            })
            .unwrap();

        Wrapper::emit()
            .history()
            .groupMemberUpdated(group_id, member, true);
    }

    /// Deactivates a member in a `Group` (voluntary exit or steward removal).
    #[action]
    pub fn removeGroupMember(group_id: u64, member: AccountNumber) {
        let sender = get_sender();
        let group = GroupTable::read()
            .get_index_pk()
            .get(&group_id)
            .expect("Group DNE");

        assert!(
            sender == member || is_group_steward(&group, sender),
            "Unauthorized to remove member from Group"
        );

        let table = GroupMemberTable::new();
        let mut gm = table
            .get_index_pk()
            .get(&(group_id, member))
            .expect("GroupMember DNE");
        gm.active = false;
        table.put(&gm).unwrap();

        Wrapper::emit()
            .history()
            .groupMemberUpdated(group_id, member, false);
    }

    /// Creates a bounded deliberation/stewardship `Circle` (defaults to 3–7 peers; flexible 1..=64).
    #[action]
    pub fn createCircle(
        parent_group_id: Option<u64>,
        parent_circle_id: Option<u64>,
        namespace: AccountNumber,
        label: String,
        mandate_hash: Checksum256,
        lifecycle: u8,
        min_size: u16,
        max_size: u16,
        quorum_threshold: u8,
        required_domain: Option<String>,
        initial_members: Vec<AccountNumber>,
    ) -> u64 {
        let creator = get_sender();

        let group_depth = if let Some(gid) = parent_group_id {
            let group = GroupTable::read()
                .get_index_pk()
                .get(&gid)
                .expect("Parent Group DNE");
            let creator_in_group = is_group_steward(&group, creator)
                || GroupMemberTable::read()
                    .get_index_pk()
                    .get(&(gid, creator))
                    .is_some_and(|m| m.active);
            assert!(
                creator_in_group,
                "Creator must be an active member or steward of parent Group"
            );
            for &m in &initial_members {
                assert!(
                    GroupMemberTable::read()
                        .get_index_pk()
                        .get(&(gid, m))
                        .is_some_and(|gm| gm.active),
                    "Initial circle member '{}' is not an active member of parent Group {}",
                    m,
                    gid
                );
            }
            Some(group.concentric_depth)
        } else {
            None
        };

        let parent_circle_depth = if let Some(cid) = parent_circle_id {
            let pc = CircleTable::read()
                .get_index_pk()
                .get(&cid)
                .expect("Parent Circle DNE");
            assert_eq!(
                pc.status, CIRCLE_STATUS_ACTIVE,
                "Parent Circle must be active"
            );
            Some(pc.concentric_depth)
        } else {
            None
        };

        let parent_depth = match (group_depth, parent_circle_depth) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };

        let circle_id = SeqIdRow::next_circle();
        let circle = build_circle(
            circle_id,
            parent_group_id,
            parent_circle_id,
            parent_depth,
            namespace,
            creator,
            label,
            mandate_hash,
            lifecycle,
            min_size,
            max_size,
            quorum_threshold,
            required_domain,
            initial_members,
        );

        if circle.required_domain.is_some() {
            for &m in &circle.members {
                verify_account_credentials(m, circle.required_domain.as_deref());
            }
        }

        CircleTable::new().put(&circle).unwrap();
        Wrapper::emit()
            .history()
            .circleCreated(circle_id, parent_group_id.unwrap_or(0), namespace);
        circle_id
    }

    /// Adds a qualified member to an active `Circle` within `max_size`.
    #[action]
    pub fn addCircleMember(circle_id: u64, member: AccountNumber) {
        let sender = get_sender();
        let table = CircleTable::new();
        let mut circle = table
            .get_index_pk()
            .get(&circle_id)
            .expect("Circle DNE");
        assert_eq!(
            circle.status, CIRCLE_STATUS_ACTIVE,
            "Cannot add members to a closed Circle"
        );

        let group_steward = circle.parent_group_id.is_some_and(|gid| {
            GroupTable::read()
                .get_index_pk()
                .get(&gid)
                .is_some_and(|g| is_group_steward(&g, sender))
        });
        assert!(
            sender == circle.creator || circle.elected_delegate == Some(sender) || group_steward,
            "Unauthorized to add member to Circle"
        );
        assert!(
            !circle.members.contains(&member),
            "Account is already a member of this Circle"
        );
        assert!(
            circle.members.len() < circle.max_size as usize,
            "Circle has reached max_size"
        );

        if let Some(gid) = circle.parent_group_id {
            assert!(
                GroupMemberTable::read()
                    .get_index_pk()
                    .get(&(gid, member))
                    .is_some_and(|gm| gm.active),
                "Member '{}' is not an active member of parent Group {}",
                member,
                gid
            );
        }

        verify_account_credentials(member, circle.required_domain.as_deref());

        circle.members.push(member);
        table.put(&circle).unwrap();
    }

    /// Deterministically partitions active members of a `Group` into bounded `Circles` (defaults to 3–7).
    #[action]
    pub fn partitionGroupIntoCircles(
        group_id: u64,
        label_prefix: String,
        mandate_hash: Checksum256,
        lifecycle: u8,
        allowed_sizes: Vec<u32>,
        quorum_threshold: u8,
    ) -> Vec<u64> {
        let sender = get_sender();
        assert!(!label_prefix.trim().is_empty(), "label_prefix cannot be empty");
        let group = GroupTable::read()
            .get_index_pk()
            .get(&group_id)
            .expect("Group DNE");
        assert!(
            is_group_steward(&group, sender),
            "Only a Group founder/steward may partition members into Circles"
        );

        let mut active_members: Vec<AccountNumber> = GroupMemberTable::read()
            .get_index_pk()
            .range((group_id, AccountNumber::new(0))..=(group_id, AccountNumber::new(u64::MAX)))
            .filter(|gm| gm.active)
            .map(|gm| gm.member)
            .collect();
        active_members.sort_by_key(|a| a.value);

        let sizes = if allowed_sizes.is_empty() {
            muabase_core::DEFAULT_VIDEO_PARTITION_SIZES
        } else {
            &allowed_sizes
        };
        let chunks = muabase_core::gmp_partition(active_members.len() as u32, sizes)
            .expect("Unable to partition active group members into requested circle sizes");

        let norm_min = sizes
            .iter()
            .copied()
            .filter(|&s| s > 0)
            .min()
            .unwrap_or(muabase_core::DEFAULT_MIN_CIRCLE_SIZE as u32)
            .min(muabase_core::MAX_CIRCLE_SIZE_HARD_CAP as u32) as u16;
        let norm_max = sizes
            .iter()
            .copied()
            .filter(|&s| s > 0)
            .max()
            .unwrap_or(muabase_core::DEFAULT_MAX_CIRCLE_SIZE as u32)
            .min(muabase_core::MAX_CIRCLE_SIZE_HARD_CAP as u32) as u16;

        let namespace = group.account.unwrap_or(group.founder);
        let mut cursor = 0usize;
        let mut created_ids = Vec::with_capacity(chunks.len());

        for (idx, chunk_size) in chunks.into_iter().enumerate() {
            let end = cursor + chunk_size as usize;
            let slice = active_members[cursor..end].to_vec();
            cursor = end;

            let circle_id = SeqIdRow::next_circle();
            let circle = build_circle(
                circle_id,
                Some(group_id),
                None,
                Some(group.concentric_depth),
                namespace,
                sender,
                format!("{} #{}", label_prefix.trim(), idx + 1),
                mandate_hash.clone(),
                lifecycle,
                norm_min,
                norm_max,
                quorum_threshold,
                group.required_domain.clone(),
                slice,
            );
            CircleTable::new().put(&circle).unwrap();
            Wrapper::emit()
                .history()
                .circleCreated(circle_id, group_id, namespace);
            created_ids.push(circle_id);
        }

        created_ids
    }

    /// Closes an active `Circle` with an immutable 32-byte `decision_receipt_hash`.
    #[action]
    pub fn closeCircle(circle_id: u64, decision_receipt_hash: Checksum256) {
        let caller = get_sender();
        let table = CircleTable::new();
        let circle = table
            .get_index_pk()
            .get(&circle_id)
            .expect("Circle DNE");
        let closed = finalize_circle(circle, caller, decision_receipt_hash.clone());
        table.put(&closed).unwrap();
        Wrapper::emit()
            .history()
            .circleClosed(circle_id, decision_receipt_hash);
    }

    /// Binds an account (optionally scoped to `service_name` / `method_name`) to a concentric `Circle` for `auth-dyn`.
    #[action]
    pub fn bindAuthPolicy(
        account: AccountNumber,
        service_name: String,
        method_name: String,
        circle_id: u64,
        intent_hash: Checksum256,
    ) {
        assert_eq!(
            get_sender(),
            account,
            "Only the target account may bind its auth-dyn Circle policy"
        );
        let circle = CircleTable::read()
            .get_index_pk()
            .get(&circle_id)
            .expect("Circle DNE");
        let binding =
            build_auth_policy_binding(account, &service_name, &method_name, &circle, &intent_hash);
        AuthPolicyBindingTable::new().put(&binding).unwrap();
    }

    /// `AuthDynIntf::get_policy`: resolves exact `(service, method)` -> `(service, "*")` -> `("*", "*")`.
    #[action]
    pub fn get_policy(
        account: AccountNumber,
        method: Option<ServiceMethod>,
    ) -> DynamicAuthPolicy {
        let svc = method.as_ref().map(|m| m.service.to_string());
        let meth = method.as_ref().map(|m| m.method.to_string());
        let circle = resolve_policy_binding(account, svc.as_deref(), meth.as_deref())
            .and_then(|cid| CircleTable::read().get_index_pk().get(&cid));
        build_dynamic_auth_policy(circle.as_ref())
    }

    /// `AuthDynIntf::has_policy`: true if `account` has at least one active Circle policy binding.
    #[action]
    pub fn has_policy(account: AccountNumber) -> bool {
        let circles = CircleTable::read();
        AuthPolicyBindingTable::read()
            .get_index_pk()
            .range((account, String::new(), String::new())..)
            .take_while(|b| b.account == account)
            .any(|b| {
                circles
                    .get_index_pk()
                    .get(&b.circle_id)
                    .is_some_and(|c| c.status == CIRCLE_STATUS_ACTIVE && !c.members.is_empty())
            })
    }

    /// Proposes an evidence-gated binary recall against a `Group` / `Circle` member (zero people-ranking).
    #[action]
    pub fn proposeRecall(
        group_id: u64,
        circle_id: u64,
        target: AccountNumber,
        evidence_digest: Checksum256,
        required_approvals: u8,
    ) -> u64 {
        let proposer = get_sender();
        let _group = GroupTable::read()
            .get_index_pk()
            .get(&group_id)
            .expect("Group DNE");
        let circle = CircleTable::read()
            .get_index_pk()
            .get(&circle_id)
            .expect("Circle DNE");
        assert_eq!(circle.status, CIRCLE_STATUS_ACTIVE, "Circle is closed");
        assert!(
            circle.members.contains(&proposer),
            "Proposer must be an active member of the review Circle"
        );
        let target_in_scope = circle.members.contains(&target)
            || GroupMemberTable::read()
                .get_index_pk()
                .get(&(group_id, target))
                .is_some_and(|gm| gm.active);
        assert!(
            target_in_scope,
            "Recall target is not an active member of Group {} or Circle {}",
            group_id,
            circle_id
        );

        let recall_id = SeqIdRow::next_recall();
        let case = build_recall_case(
            recall_id,
            group_id,
            circle_id,
            target,
            proposer,
            evidence_digest,
            required_approvals,
        );
        RecallCaseTable::new().put(&case).unwrap();
        Wrapper::emit()
            .history()
            .recallProposed(recall_id, group_id, circle_id, target);
        recall_id
    }

    /// Votes on an evidence-gated binary recall; executes removal upon reaching quorum.
    #[action]
    pub fn voteRecall(recall_id: u64) {
        let voter = get_sender();
        let recall_table = RecallCaseTable::new();
        let recall = recall_table
            .get_index_pk()
            .get(&recall_id)
            .expect("RecallCase DNE");

        let circle_table = CircleTable::new();
        let mut circle = circle_table
            .get_index_pk()
            .get(&recall.circle_id)
            .expect("Circle DNE");

        let (updated, executed) = apply_recall_vote(recall, &circle, voter);
        let target = updated.target;
        let group_id = updated.group_id;
        recall_table.put(&updated).unwrap();

        if executed {
            circle.members.retain(|&m| m != target);
            if circle.elected_delegate == Some(target) {
                circle.elected_delegate = None;
                circle.delegate_expires_at = None;
            }
            circle_table.put(&circle).unwrap();

            let gm_table = GroupMemberTable::new();
            if let Some(mut gm) = gm_table.get_index_pk().get(&(group_id, target)) {
                gm.active = false;
                gm_table.put(&gm).unwrap();
            }
            Wrapper::emit().history().recallExecuted(recall_id, group_id, target);
        }
    }

    /// Opens an opt-in single-delegate *Shura* selection inside an active `Circle`.
    #[action]
    pub fn openDelegateSelection(circle_id: u64, term_end_sec: u64) -> u64 {
        let opener = get_sender();
        assert!(
            term_end_sec > current_time_sec(),
            "Delegate term_end_sec must be in the future"
        );
        let circle = CircleTable::read()
            .get_index_pk()
            .get(&circle_id)
            .expect("Circle DNE");
        assert_eq!(circle.status, CIRCLE_STATUS_ACTIVE, "Circle is closed");
        assert!(
            opener == circle.creator || circle.members.contains(&opener),
            "Only circle creator or active member may open delegate selection"
        );

        let selection_id = SeqIdRow::next_selection();
        DelegateSelectionTable::new()
            .put(&DelegateSelection {
                selection_id,
                circle_id,
                opener,
                term_end_sec,
                opt_in_candidates: Vec::new(),
                mandate_hashes: Vec::new(),
                voters: Vec::new(),
                choices: Vec::new(),
                elected_delegate: None,
            })
            .unwrap();
        selection_id
    }

    /// Opts an active `Circle` member into delegate selection with a 32-byte `mandate_hash`.
    #[action]
    pub fn optInCandidate(selection_id: u64, mandate_hash: Checksum256) {
        let candidate = get_sender();
        let table = DelegateSelectionTable::new();
        let selection = table
            .get_index_pk()
            .get(&selection_id)
            .expect("DelegateSelection DNE");
        let circle = CircleTable::read()
            .get_index_pk()
            .get(&selection.circle_id)
            .expect("Circle DNE");
        let updated = apply_delegate_opt_in(selection, &circle, candidate, mandate_hash);
        table.put(&updated).unwrap();
    }

    /// Casts a single-delegate vote for an opted-in candidate; sets a term-limited `elected_delegate` on quorum.
    #[action]
    pub fn voteDelegate(selection_id: u64, candidate: AccountNumber, intent_hash: Checksum256) {
        let voter = get_sender();
        let sel_table = DelegateSelectionTable::new();
        let selection = sel_table
            .get_index_pk()
            .get(&selection_id)
            .expect("DelegateSelection DNE");
        let circle_table = CircleTable::new();
        let mut circle = circle_table
            .get_index_pk()
            .get(&selection.circle_id)
            .expect("Circle DNE");

        if circle.required_domain.is_some() {
            verify_account_credentials(voter, circle.required_domain.as_deref());
            verify_account_credentials(candidate, circle.required_domain.as_deref());
        }

        let (updated, elected) =
            apply_delegate_vote(selection, &circle, voter, candidate, intent_hash);
        let term_end = updated.term_end_sec;
        sel_table.put(&updated).unwrap();

        if let Some(winner) = elected {
            circle.elected_delegate = Some(winner);
            circle.delegate_expires_at = Some(term_end);
            circle_table.put(&circle).unwrap();
            Wrapper::emit()
                .history()
                .delegateSelected(selection_id, circle.circle_id, winner, term_end);
        }
    }

    #[event(history)]
    pub fn groupCreated(group_id: u64, parent_group_id: u64, founder: AccountNumber) {}

    #[event(history)]
    pub fn groupMemberUpdated(group_id: u64, member: AccountNumber, active: bool) {}

    #[event(history)]
    pub fn circleCreated(circle_id: u64, parent_group_id: u64, namespace: AccountNumber) {}

    #[event(history)]
    pub fn circleClosed(circle_id: u64, decision_receipt_hash: Checksum256) {}

    #[event(history)]
    pub fn recallProposed(
        recall_id: u64,
        group_id: u64,
        circle_id: u64,
        target: AccountNumber,
    ) {
    }

    #[event(history)]
    pub fn recallExecuted(recall_id: u64, group_id: u64, target: AccountNumber) {}

    #[event(history)]
    pub fn delegateSelected(
        selection_id: u64,
        circle_id: u64,
        delegate: AccountNumber,
        term_end_sec: u64,
    ) {
    }

    struct Query;

    #[Object]
    impl Query {
        async fn group(&self, group_id: u64) -> Option<Group> {
            GroupTable::read().get_index_pk().get(&group_id)
        }

        async fn group_members(&self, group_id: u64) -> Vec<GroupMember> {
            GroupMemberTable::read()
                .get_index_pk()
                .range(
                    (group_id, AccountNumber::new(0))..=(group_id, AccountNumber::new(u64::MAX)),
                )
                .collect()
        }

        async fn circle(&self, circle_id: u64) -> Option<Circle> {
            CircleTable::read().get_index_pk().get(&circle_id)
        }

        async fn auth_policy(
            &self,
            account: AccountNumber,
            service_name: Option<String>,
            method_name: Option<String>,
        ) -> DynamicAuthPolicy {
            let circle = resolve_policy_binding(
                account,
                service_name.as_deref(),
                method_name.as_deref(),
            )
            .and_then(|cid| CircleTable::read().get_index_pk().get(&cid));
            build_dynamic_auth_policy(circle.as_ref())
        }

        async fn recall_case(&self, recall_id: u64) -> Option<RecallCase> {
            RecallCaseTable::read().get_index_pk().get(&recall_id)
        }

        async fn delegate_selection(&self, selection_id: u64) -> Option<DelegateSelection> {
            DelegateSelectionTable::read()
                .get_index_pk()
                .get(&selection_id)
        }
    }

    #[action]
    #[allow(non_snake_case)]
    fn serveSys(
        request: HttpRequest,
        _socket: Option<i32>,
        _user: Option<AccountNumber>,
    ) -> Option<HttpReply> {
        None.or_else(|| serve_graphql(&request, Query))
    }
}
