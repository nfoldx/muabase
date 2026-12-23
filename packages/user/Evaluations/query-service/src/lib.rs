#[psibase::service(name = "evals+1")]
#[allow(non_snake_case)]
mod service {
    use async_graphql::connection::Connection;
    use async_graphql::*;
    use evaluations::service::{
        RankingReceiptRecord, RankingReceiptTable, RankingRoundRecord, RankingRoundTable,
    };
    use psibase::*;

    struct Query;

    #[Object]
    impl Query {
        async fn rankingRound(&self, round_id: u64) -> Option<RankingRoundRecord> {
            RankingRoundTable::with_service(evaluations::SERVICE)
                .get_index_pk()
                .get(&round_id)
        }

        async fn rankingReceipt(&self, round_id: u64) -> Option<RankingReceiptRecord> {
            RankingReceiptTable::with_service(evaluations::SERVICE)
                .get_index_pk()
                .get(&round_id)
        }

        async fn rankingRounds(
            &self,
            namespace: Option<AccountNumber>,
            first: Option<i32>,
            last: Option<i32>,
            before: Option<String>,
            after: Option<String>,
        ) -> async_graphql::Result<Connection<RawKey, RankingRoundRecord>> {
            let table = RankingRoundTable::with_service(evaluations::SERVICE);
            if let Some(ns) = namespace {
                TableQuery::subindex::<u64>(table.get_index_by_namespace(), &(ns))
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
    }

    #[action]
    #[allow(non_snake_case)]
    fn serveSys(request: HttpRequest) -> Option<HttpReply> {
        None.or_else(|| serve_graphql(&request, Query))
            .or_else(|| serve_graphiql(&request))
    }
}
