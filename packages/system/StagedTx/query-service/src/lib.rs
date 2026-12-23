#[psibase::service(name = "staged-tx+1")]
#[allow(non_snake_case)]
mod service {
    use async_graphql::{connection::Connection, *};
    use psibase::*;
    use serde::Deserialize;
    use staged_tx::service::*;
    use std::str::FromStr;

    #[derive(SimpleObject, Deserialize, Debug)]
    struct Update {
        txid: Checksum256,
        actor: AccountNumber,
        datetime: TimePointUSec,
        event_type: String,
    }

    struct Query;

    #[async_graphql::Object]
    impl Query {
        /// Gets a staged tx by its id
        async fn details(&self, id: u32) -> Option<StagedTx> {
            StagedTxTable::with_service(staged_tx::SERVICE)
                .get_index_pk()
                .get(&id)
        }

        /// Get all responses to a staged transaction
        async fn responses(
            &self,
            id: u32,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, staged_tx::service::Response>> {
            TableQuery::subindex::<AccountNumber>(
                ResponseTable::with_service(staged_tx::SERVICE).get_index_pk(),
                &(id),
            )
            .first(first)
            .last(last)
            .before(before)
            .after(after)
            .query()
            .await
        }

        /// Gets all staged transactions
        async fn get_staged(
            &self,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, StagedTx>> {
            TableQuery::new(StagedTxTable::with_service(staged_tx::SERVICE).get_index_pk())
                .first(first)
                .last(last)
                .before(before)
                .after(after)
                .query()
                .await
        }

        // Gets the staged txs from a particular proposer
        async fn get_staged_by_proposer(
            &self,
            proposer: AccountNumber,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, StagedTx>> {
            TableQuery::subindex::<AccountNumber>(
                StagedTxTable::with_service(staged_tx::SERVICE).get_index_by_proposer(),
                &proposer,
            )
            .first(first)
            .last(last)
            .before(before)
            .after(after)
            .query()
            .await
        }

        /// Gets staged transaction IDs for staged transactions that include a specified party
        /// Where a `party` is a sender of an action within the staged transaction.
        async fn get_ids_for_party(
            &self,
            party: AccountNumber,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, StagedTxParty>> {
            TableQuery::subindex::<AccountNumber>(
                StagedTxPartyTable::with_service(staged_tx::SERVICE).get_index_by_party(),
                &party,
            )
            .first(first)
            .last(last)
            .before(before)
            .after(after)
            .query()
            .await
        }

        /// This query gets the historical actions taken with respect to staged transactions
        /// by a specified actor.
        async fn actor_history(
            &self,
            actor: String,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<EventConnection<Update>> {
            let actor = ExactAccountNumber::from_str(&actor).unwrap();
            EventQuery::new("history.staged-tx.updated")
                .condition(format!("actor = '{}'", actor))
                .first(first)
                .last(last)
                .before(before)
                .after(after)
                .query()
        }

        /// This query gets the historical updates for the staged tx with the specified txid
        async fn txid_history(
            &self,
            txid: String,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<EventConnection<Update>> {
            EventQuery::new("history.staged-tx.updated")
                .condition(format!("txid = X'{}'", txid))
                .first(first)
                .last(last)
                .before(before)
                .after(after)
                .query()
        }

        /// Fetches a single zero-PII PersonalRemittanceAttestation by ID
        async fn remittance_attestation(
            &self,
            attestation_id: u64,
        ) -> Option<PersonalRemittanceAttestation> {
            RemittanceAttestationTable::with_service(staged_tx::SERVICE)
                .get_index_pk()
                .get(&attestation_id)
        }

        /// Lists zero-PII PersonalRemittanceAttestations (optionally filtered by bridge corridor)
        async fn remittance_attestation_table(
            &self,
            corridor_jurisdiction: Option<String>,
        ) -> Vec<PersonalRemittanceAttestation> {
            let table = RemittanceAttestationTable::with_service(staged_tx::SERVICE);
            table
                .get_index_pk()
                .iter()
                .filter(|row| {
                    corridor_jurisdiction
                        .as_deref()
                        .map_or(true, |code| row.corridor_jurisdiction == code)
                })
                .collect()
        }

        /// Paginated GraphQL connection for PersonalRemittanceAttestations
        async fn remittance_attestations(
            &self,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, PersonalRemittanceAttestation>> {
            TableQuery::new(
                RemittanceAttestationTable::with_service(staged_tx::SERVICE).get_index_pk(),
            )
            .first(first)
            .last(last)
            .before(before)
            .after(after)
            .query()
            .await
        }

        /// Lists badge-gated Bayyinah witness attestations for a staged transaction
        async fn witness_attestations(&self, id: u32) -> Vec<WitnessAttestation> {
            WitnessAttestationTable::with_service(staged_tx::SERVICE)
                .get_index_pk()
                .range((id, AccountNumber::MIN)..=(id, AccountNumber::MAX))
                .collect()
        }

        /// Lists archived Bayyinah attestations for an executed staged transaction
        async fn executed_attestations(&self, id: u32) -> Vec<ExecutedAttestation> {
            ExecutedAttestationTable::with_service(staged_tx::SERVICE)
                .get_index_pk()
                .range((id, AccountNumber::MIN)..=(id, AccountNumber::MAX))
                .collect()
        }

        /// Fetches a single tenant-isolated EvidenceAttestation by ID
        async fn evidence_attestation(&self, attestation_id: u64) -> Option<EvidenceAttestation> {
            EvidenceAttestationTable::with_service(staged_tx::SERVICE)
                .get_index_pk()
                .get(&attestation_id)
        }

        /// Paginated GraphQL connection for tenant-isolated EvidenceAttestations
        async fn evidence_attestations(
            &self,
            namespace: Option<AccountNumber>,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, EvidenceAttestation>> {
            let table = EvidenceAttestationTable::with_service(staged_tx::SERVICE);
            if let Some(ns) = namespace {
                TableQuery::subindex::<u64>(table.get_index_by_namespace(), &ns)
                    .first(first)
                    .last(last)
                    .before(before)
                    .after(after)
                    .query()
                    .await
            } else {
                TableQuery::new(table.get_index_pk())
                    .first(first)
                    .last(last)
                    .before(before)
                    .after(after)
                    .query()
                    .await
            }
        }

        /// Fetches an immutable AttestationReceipt by attestation ID
        async fn attestation_receipt(&self, attestation_id: u64) -> Option<AttestationReceipt> {
            AttestationReceiptTable::with_service(staged_tx::SERVICE)
                .get_index_pk()
                .get(&attestation_id)
        }
    }

    #[action]
    #[allow(non_snake_case)]
    fn serveSys(request: HttpRequest) -> Option<HttpReply> {
        None.or_else(|| serve_graphql(&request, Query))
            .or_else(|| serve_graphiql(&request))
            .or_else(|| serve_simple_ui::<staged_tx::Wrapper>(&request))
    }
}
