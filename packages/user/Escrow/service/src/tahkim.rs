//! Pluggable odd-panel (>= 3) strict-majority Tahkim arbitration panel with exact escrow conservation.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum TahkimRuling {
    AwardCounterparty,
    RefundFunder,
    Split {
        funder_amount: u64,
        counterparty_amount: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TahkimVote {
    pub arbitrator: String,
    pub ruling: TahkimRuling,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TahkimPanel {
    pub arbitrators: Vec<String>,
    pub votes: Vec<TahkimVote>,
}

impl TahkimPanel {
    pub fn new(arbitrators: Vec<String>) -> Result<Self, String> {
        if arbitrators.len() < 3 || arbitrators.len() % 2 == 0 {
            return Err(format!(
                "Tahkim panel requires an odd number of arbitrators >= 3, got {}",
                arbitrators.len()
            ));
        }
        if arbitrators.iter().any(|a| a.trim().is_empty()) {
            return Err("All tahkim arbitrators must be non-empty".into());
        }
        for (i, a) in arbitrators.iter().enumerate() {
            for b in &arbitrators[i + 1..] {
                if a == b {
                    return Err("All tahkim arbitrators must be distinct".into());
                }
            }
        }
        Ok(Self {
            arbitrators,
            votes: Vec::new(),
        })
    }

    pub fn majority_threshold(&self) -> usize {
        (self.arbitrators.len() / 2) + 1
    }

    /// Returns the winning ruling once strict majority (`for_contractor >= majority` for
    /// `AwardCounterparty`, `against >= majority` for `RefundFunder`, or `>= majority` for an
    /// identical `Split`) has been reached.
    pub fn resolved_ruling(&self) -> Option<TahkimRuling> {
        let majority = self.majority_threshold();
        let for_contractor = self
            .votes
            .iter()
            .filter(|v| v.ruling == TahkimRuling::AwardCounterparty)
            .count();
        if for_contractor >= majority {
            return Some(TahkimRuling::AwardCounterparty);
        }
        let against = self
            .votes
            .iter()
            .filter(|v| v.ruling == TahkimRuling::RefundFunder)
            .count();
        if against >= majority {
            return Some(TahkimRuling::RefundFunder);
        }
        for vote in &self.votes {
            if matches!(vote.ruling, TahkimRuling::Split { .. }) {
                let count = self.votes.iter().filter(|v| v.ruling == vote.ruling).count();
                if count >= majority {
                    return Some(vote.ruling.clone());
                }
            }
        }
        None
    }

    pub fn cast_vote(
        &mut self,
        arbitrator: &str,
        ruling: TahkimRuling,
        total_escrow: u64,
    ) -> Result<Option<TahkimRuling>, String> {
        let majority = self.majority_threshold();
        if self.resolved_ruling().is_some() {
            return Err(format!(
                "Tahkim panel has already reached a {majority}-of-{} quorum",
                self.arbitrators.len()
            ));
        }
        if !self.arbitrators.iter().any(|a| a == arbitrator) {
            return Err(format!(
                "'{arbitrator}' is not on the tahkim arbitrator panel"
            ));
        }
        if self.votes.iter().any(|v| v.arbitrator == arbitrator) {
            return Err(format!("Arbitrator '{arbitrator}' has already voted"));
        }
        if let TahkimRuling::Split {
            funder_amount,
            counterparty_amount,
        } = ruling
        {
            if funder_amount.checked_add(counterparty_amount) != Some(total_escrow) {
                return Err("Split ruling must conserve total_escrow exactly".into());
            }
        }
        self.votes.push(TahkimVote {
            arbitrator: arbitrator.to_string(),
            ruling,
        });
        Ok(self.resolved_ruling())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn given_tahkim_panel_when_strict_majority_agrees_then_ruling_resolves_for_3_and_5_arbitrator_panels() {
        assert!(TahkimPanel::new(vec!["arb1".into(), "arb2".into()]).is_err());
        assert!(TahkimPanel::new(vec!["arb1".into(), "arb2".into(), "arb3".into(), "arb4".into()]).is_err());
        assert!(TahkimPanel::new(vec!["arb1".into(), "arb1".into(), "arb3".into()]).is_err());

        let mut panel3 = TahkimPanel::new(vec!["arb1".into(), "arb2".into(), "arb3".into()]).unwrap();
        assert_eq!(panel3.majority_threshold(), 2);
        let overflowing_split = TahkimRuling::Split {
            funder_amount: u64::MAX,
            counterparty_amount: 1,
        };
        assert!(panel3.cast_vote("arb1", overflowing_split, u64::MAX).is_err());

        let split = TahkimRuling::Split {
            funder_amount: 40_000,
            counterparty_amount: 60_000,
        };
        assert_eq!(panel3.cast_vote("arb1", split.clone(), 100_000).unwrap(), None);
        assert!(panel3.cast_vote("arb1", split.clone(), 100_000).is_err());
        assert!(panel3.cast_vote("outsider", split.clone(), 100_000).is_err());
        assert_eq!(
            panel3.cast_vote("arb2", split.clone(), 100_000).unwrap(),
            Some(split.clone())
        );
        assert!(panel3.cast_vote("arb3", split, 100_000).is_err());

        // 5-arbitrator panel requires 3-of-5 strict majority
        let mut panel5 = TahkimPanel::new(vec![
            "arb1".into(),
            "arb2".into(),
            "arb3".into(),
            "arb4".into(),
            "arb5".into(),
        ])
        .unwrap();
        assert_eq!(panel5.majority_threshold(), 3);
        assert_eq!(
            panel5.cast_vote("arb1", TahkimRuling::AwardCounterparty, 100_000).unwrap(),
            None
        );
        assert_eq!(
            panel5.cast_vote("arb2", TahkimRuling::AwardCounterparty, 100_000).unwrap(),
            None
        );
        assert_eq!(
            panel5.cast_vote("arb3", TahkimRuling::RefundFunder, 100_000).unwrap(),
            None
        );
        assert_eq!(
            panel5.cast_vote("arb4", TahkimRuling::AwardCounterparty, 100_000).unwrap(),
            Some(TahkimRuling::AwardCounterparty)
        );
        assert!(panel5.cast_vote("arb5", TahkimRuling::RefundFunder, 100_000).is_err());
    }
}

