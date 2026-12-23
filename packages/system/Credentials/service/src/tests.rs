#[cfg(all(test, target_family = "wasm"))]
mod tests {
    #[psibase::test_case(packages("Credentials"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}

#[cfg(test)]
mod unit_tests {
    use crate::service::{
        apply_domain_badge_recall, enforce_issuer_policy, validate_authorized_issuer,
        validate_domain_badge_issuance, SERVICE,
    };
    use crate::tables::tables::{AuthorizedIssuerCircleRecord, DomainBadgeRecord};
    use psibase::{account, Checksum256, TimePointSec};

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Cannot issue a domain badge to yourself")]
    fn test_self_issued_domain_badge_is_rejected() {
        let alice = account!("alice");
        validate_domain_badge_issuance(alice, alice, "master_appraiser");
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Domain must not be empty")]
    fn test_empty_domain_badge_is_rejected() {
        let alice = account!("alice");
        let guild = account!("guild");
        validate_domain_badge_issuance(guild, alice, "");
    }

    #[test]
    fn test_domain_badge_and_issuer_circle_records_are_badge_only() {
        let alice = account!("alice");
        let majlis = account!("majlis");
        let cert_hash = Checksum256::from([0x22; 32]);
        validate_domain_badge_issuance(majlis, alice, "humanitarian-verifier");
        muabase_core::validate_non_zero_digest(&cert_hash.0, "cert_hash").unwrap();

        let badge = DomainBadgeRecord {
            account: alice,
            domain: "humanitarian-verifier".to_string(),
            issuer: majlis,
            issued_at: TimePointSec { seconds: 100 },
            cert_hash,
            active: true,
        };
        assert!(badge.active);
        assert_eq!(badge.domain, "humanitarian-verifier");

        let circle = AuthorizedIssuerCircleRecord {
            circle_id: 7,
            domain: "humanitarian-verifier".to_string(),
            authorized_at: TimePointSec { seconds: 100 },
        };
        assert_eq!(circle.circle_id, 7);
    }

    #[test]
    fn given_accredited_issuer_or_circle_when_issuing_badges_then_bootstrap_is_closed_and_only_accredited_pass() {
        let majlis = account!("majlis");
        let sybil = account!("sybil");
        let groups = account!("groups");
        let prods_strong = account!("producers+3");

        // Closed bootstrap: unconfigured registry no longer permits arbitrary callers
        assert!(!validate_authorized_issuer(majlis, false, false, false));
        assert!(!validate_authorized_issuer(sybil, false, false, false));
        assert!(!validate_authorized_issuer(groups, false, false, false));

        // Explicit issuer accreditation (domain or global) and governance callers pass
        assert!(validate_authorized_issuer(majlis, false, true, false));
        assert!(validate_authorized_issuer(majlis, true, false, false));
        assert!(validate_authorized_issuer(SERVICE, false, false, false));
        assert!(validate_authorized_issuer(prods_strong, false, false, false));

        // Circle-backed `groups` service passes only when `AuthorizedIssuerCircleTable` matches
        assert!(validate_authorized_issuer(groups, false, false, true));
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Unauthorized credential issuer")]
    fn given_empty_issuer_registry_when_non_governance_issues_badge_then_rejected() {
        enforce_issuer_policy(
            account!("sybil"),
            Some("humanitarian-verifier"),
            false,
            false,
            false,
        );
    }

    #[test]
    fn given_valid_recall_evidence_when_revoking_badge_then_marks_badge_inactive() {
        let alice = account!("alice");
        let majlis = account!("majlis");
        let badge = DomainBadgeRecord {
            account: alice,
            domain: "humanitarian-verifier".to_string(),
            issuer: majlis,
            issued_at: TimePointSec { seconds: 100 },
            cert_hash: Checksum256::from([0x11; 32]),
            active: true,
        };
        let recall_digest = Checksum256::from([0xab; 32]);

        let revoked = apply_domain_badge_recall(
            majlis,
            badge,
            &recall_digest,
            false,
            true,
            false,
        );
        assert!(!revoked.active);
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "recall_evidence_digest must be a non-zero 32-byte SHA-256 digest")]
    fn given_zero_recall_digest_when_revoking_badge_then_rejected() {
        let badge = DomainBadgeRecord {
            account: account!("alice"),
            domain: "humanitarian-verifier".to_string(),
            issuer: account!("majlis"),
            issued_at: TimePointSec { seconds: 100 },
            cert_hash: Checksum256::from([0x11; 32]),
            active: true,
        };
        let _ = apply_domain_badge_recall(
            SERVICE,
            badge,
            &Checksum256::default(),
            false,
            false,
            false,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Unauthorized credential issuer")]
    fn given_unaccredited_caller_when_recalling_badge_then_rejected() {
        let badge = DomainBadgeRecord {
            account: account!("alice"),
            domain: "humanitarian-verifier".to_string(),
            issuer: account!("majlis"),
            issued_at: TimePointSec { seconds: 100 },
            cert_hash: Checksum256::from([0x11; 32]),
            active: true,
        };
        let _ = apply_domain_badge_recall(
            account!("sybil"),
            badge,
            &Checksum256::from([0xcd; 32]),
            false,
            false,
            false,
        );
    }

    #[test]
    #[cfg(not(target_family = "wasm"))]
    #[should_panic(expected = "Domain badge is already inactive")]
    fn given_inactive_badge_when_recalling_then_rejected() {
        let badge = DomainBadgeRecord {
            account: account!("alice"),
            domain: "humanitarian-verifier".to_string(),
            issuer: account!("majlis"),
            issued_at: TimePointSec { seconds: 100 },
            cert_hash: Checksum256::from([0x11; 32]),
            active: false,
        };
        let _ = apply_domain_badge_recall(
            account!("majlis"),
            badge,
            &Checksum256::from([0xef; 32]),
            false,
            true,
            false,
        );
    }
}
