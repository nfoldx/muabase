#![allow(non_snake_case)]

#[cfg(all(test, target_family = "wasm"))]
mod tests {
    use crate::tables::Stream;
    use crate::Wrapper as Yields;
    use psibase::services::nft::Wrapper as Nfts;
    use psibase::services::tokens::{Quantity, Wrapper as Tokens};
    use psibase::*;

    static ALICE: AccountNumber = account!("alice");
    static BOB: AccountNumber = account!("bob");
    static CHARLIE: AccountNumber = account!("charlie");
    static YIELDS: AccountNumber = Yields::SERVICE;

    fn get_balance(chain: &psibase::Chain, token_id: u32, account: AccountNumber) -> Quantity {
        Tokens::push(&chain)
            .getBalance(token_id, account)
            .get()
            .unwrap()
    }

    fn get_stream(chain: &psibase::Chain, nft_id: u32) -> Stream {
        Yields::push(&chain)
            .get_stream(nft_id)
            .get()
            .unwrap()
            .unwrap()
    }

    fn tokens_credit(
        chain: &psibase::Chain,
        token_id: u32,
        creditor: AccountNumber,
        debitor: AccountNumber,
        amount: u64,
    ) {
        Tokens::push_from(&chain, creditor)
            .credit(
                token_id,
                debitor,
                amount.into(),
                "memo".to_string().try_into().unwrap(),
            )
            .get()
            .unwrap();
    }

    /// Creates alice, bob, charlie, and alice mints a new token with supply 1000_0000.
    fn setup_env(chain: &psibase::Chain) -> u32 {
        for account in [ALICE, BOB, CHARLIE] {
            chain.new_account(account).unwrap();

            // For token balances
            Tokens::push_from(&chain, account)
                .setUserConf(
                    psibase::services::tokens::BalanceFlags::AUTO_DEBIT.index(),
                    true,
                )
                .get()
                .unwrap();
        }

        let supply = Quantity::from(1000_0000);

        let token_id = Tokens::push_from(&chain, ALICE)
            .create(4.try_into().unwrap(), supply)
            .get()
            .unwrap();
        let nft_id = Tokens::push(&chain)
            .getToken(token_id)
            .get()
            .unwrap()
            .nft_id;
        Nfts::push_from(&chain, ALICE)
            .debit(nft_id, "".into())
            .get()
            .unwrap();

        Tokens::push_from(&chain, ALICE)
            .mint(token_id, supply, "memo".to_string().try_into().unwrap())
            .get()
            .unwrap();
        token_id
    }

    struct TestHelper {
        chain: psibase::Chain,
        token_id: u32,
    }

    impl TestHelper {
        const HALF_LIFE: u32 = 10000;

        fn new(mut chain: psibase::Chain) -> Self {
            chain.set_auto_block_start(false);
            reset_clock(&chain);
            let token_id = setup_env(&chain);

            Self { chain, token_id }
        }

        fn credit(&self, creditor: AccountNumber, debitor: AccountNumber, amount: u64) {
            tokens_credit(&self.chain, self.token_id, creditor, debitor, amount);
        }

        fn get_balance(&self, account: AccountNumber) -> Quantity {
            get_balance(&self.chain, self.token_id, account)
        }

        fn create_stream(&self, owner: AccountNumber, deposit_amount: u64) -> u32 {
            let id = create_stream(&self.chain, owner, Self::HALF_LIFE, self.token_id);
            self.deposit(owner, id, deposit_amount);
            id
        }

        fn deposit(&self, sender: AccountNumber, stream_nft_id: u32, amount: u64) {
            self.credit(sender, YIELDS, amount);
            Yields::push_from(&self.chain, sender)
                .deposit(stream_nft_id, amount.into())
                .get()
                .unwrap();
        }

        fn transfer_stream_ownership(
            &self,
            sender: AccountNumber,
            recipient: AccountNumber,
            stream_nft_id: u32,
        ) {
            Nfts::push_from(&self.chain, sender).credit(
                stream_nft_id,
                recipient,
                "Giving tokenstream NFT".into(),
            );
            Nfts::push_from(&self.chain, recipient)
                .debit(stream_nft_id, "claiming tokenstream NFT".into());
        }

        fn stream(&self, stream_nft_id: u32) -> Stream {
            get_stream(&self.chain, stream_nft_id)
        }

        fn claim(&self, recipient: AccountNumber, stream_nft_id: u32) {
            Yields::push_from(&self.chain, recipient)
                .claim(stream_nft_id)
                .get()
                .unwrap();
        }

        fn pass_time(&self, seconds: i64) {
            self.chain.start_block_after(Seconds::new(seconds).into());
        }
    }

    // λ = ln(2) / half_life_seconds
    fn rate(half_life_seconds: u32) -> f64 {
        std::f64::consts::LN_2 / half_life_seconds as f64
    }

    // Δt > (1/λ) * ln(P(0))
    pub fn full_vesting_time(half_life_seconds: u32, balance: u64) -> i64 {
        if balance == 0 {
            return 0;
        }

        let factor = 1.0 / rate(half_life_seconds);
        let t = factor * ((balance as f64).ln());

        t.ceil() as i64
    }

    fn reset_clock(chain: &psibase::Chain) {
        let time: i64 = 1000;
        chain.start_block_at(TimePointSec { seconds: time }.microseconds());
    }

    fn create_stream(
        chain: &psibase::Chain,
        author: AccountNumber,
        half_life_seconds: u32,
        token_id: u32,
    ) -> u32 {
        let id = Yields::push_from(&chain, author)
            .create(half_life_seconds, token_id)
            .get()
            .unwrap();
        Nfts::push_from(&chain, author)
            .debit(id, "".into())
            .get()
            .unwrap();
        id
    }

    #[psibase::test_case(packages("Yields"))]
    fn test_basics(mut chain: psibase::Chain) -> Result<(), psibase::Error> {
        chain.set_auto_block_start(false);
        reset_clock(&chain);
        let token_id = setup_env(&chain);

        let id = create_stream(&chain, ALICE, TestHelper::HALF_LIFE, token_id);

        // Test zero deposit fails
        let result = Yields::push_from(&chain, ALICE)
            .deposit(id, 0.into())
            .get();
        assert!(result.is_err(), "Depositing zero should fail");
        assert_eq!(
            get_stream(&chain, id).total_deposited,
            0.into(),
            "No tokens should be deposited"
        );

        // Claim yields nothing since there's been no deposit
        let q = Yields::push_from(&chain, ALICE).claim(id).get()?;
        assert!(q.value == 0, "Claim should return 0");

        // Make deposit
        tokens_credit(&chain, token_id, ALICE, YIELDS, 500);
        Yields::push_from(&chain, ALICE)
            .deposit(id, 500.into())
            .get()
            .unwrap();

        // Check claim yields nothing when no vesting has yet occured
        Nfts::push_from(&chain, ALICE).credit(id, BOB, "memo".into());
        Nfts::push_from(&chain, BOB).debit(id, "memo".into());
        let q = Yields::push_from(&chain, BOB).claim(id).get()?;
        assert!(q.value == 0, "Claim should return 0");

        // Check total deposited is correct
        chain.start_block();
        assert_eq!(get_stream(&chain, id).total_deposited, 500.into());

        Ok(())
    }

    #[psibase::test_case(packages("Yields"))]
    fn test_full_vesting_time(chain: psibase::Chain) {
        let test = TestHelper::new(chain);
        let stream = test.create_stream(ALICE, 500);

        let alice_balance_before = test.get_balance(ALICE);

        // Wait for 1 less than the full vesting time
        let expected_full_vesting_wait_time = full_vesting_time(TestHelper::HALF_LIFE, 500);
        test.pass_time(expected_full_vesting_wait_time - 1);
        test.claim(ALICE, stream);
        let total_claimed = test.get_balance(ALICE) - alice_balance_before;
        assert!(
            total_claimed == 499.into(),
            "Alice should not have claimed the full balance. She claimed {} of 500",
            total_claimed.value
        );

        // Finish waiting full vesting time
        test.pass_time(1);
        test.claim(ALICE, stream);
        let total_claimed = test.get_balance(ALICE) - alice_balance_before;
        assert_eq!(total_claimed, 500.into());
    }

    #[psibase::test_case(packages("Yields"))]
    fn claiming_sparsely_is_same_as_regularly(chain: psibase::Chain) {
        let test = TestHelper::new(chain);

        test.credit(ALICE, BOB, 100_000);
        let stream1 = test.create_stream(BOB, 100_000);

        test.credit(ALICE, CHARLIE, 100_000);
        let stream2 = test.create_stream(CHARLIE, 100_000);

        for _ in 0..8 {
            test.pass_time(50);
            test.claim(BOB, stream1);
        }

        test.claim(CHARLIE, stream2);

        let expected_vested = 2735;
        assert_eq!(
            test.get_balance(BOB).value,
            expected_vested,
            "regular claims should vest the half-life amount"
        );
        assert_eq!(
            test.get_balance(CHARLIE).value,
            expected_vested,
            "one claim at the same time should vest the same amount"
        );
    }

    #[psibase::test_case(packages("Yields"))]
    fn multiple_deposits_same_stream(chain: psibase::Chain) {
        let test = TestHelper::new(chain);
        let stream = test.create_stream(ALICE, 300);

        // Check second deposit works
        test.pass_time(50);
        test.deposit(ALICE, stream, 200);
        assert_eq!(test.stream(stream).total_deposited, 500.into());

        // Check claim still works
        test.pass_time(50);
        test.claim(ALICE, stream);
        assert!(
            test.get_balance(ALICE).value > 0,
            "Alice should have claimed some tokens"
        );
    }

    #[psibase::test_case(packages("Yields"))]
    fn stream_transfer_preserves_vesting(chain: psibase::Chain) {
        let test = TestHelper::new(chain);
        let stream = test.create_stream(ALICE, 500);

        test.pass_time(50);

        test.transfer_stream_ownership(ALICE, BOB, stream);
        test.transfer_stream_ownership(BOB, CHARLIE, stream);

        test.pass_time(50);

        test.claim(CHARLIE, stream);
        assert!(
            test.get_balance(CHARLIE).value > 0,
            "Charlie should claim vested tokens"
        );
        assert_eq!(
            test.stream(stream).total_deposited,
            500.into(),
            "Total deposited should remain unchanged"
        );
    }

    #[psibase::test_case(packages("Yields"))]
    fn precision_check(chain: psibase::Chain) {
        let test = TestHelper::new(chain);
        let stream_nft_id = test.create_stream(ALICE, 80_000);

        let alice_balance_before = test.get_balance(ALICE);
        test.pass_time(TestHelper::HALF_LIFE as i64 * 3);
        test.claim(ALICE, stream_nft_id);
        let total_claimed = test.get_balance(ALICE) - alice_balance_before;

        assert!(
            (69_999..=70_001).contains(&total_claimed.value),
            "Claimed amount {} not in expected range 69_999..=70_001",
            total_claimed.value
        );
    }

    /// A deposit must not vest principal that is still unvested.
    #[psibase::test_case(packages("Yields"))]
    fn deposit_after_partial_claim_keeps_unvested_locked(chain: psibase::Chain) {
        let test = TestHelper::new(chain);
        let stream = test.create_stream(ALICE, 1000);

        test.pass_time(TestHelper::HALF_LIFE as i64);
        let claimed = Yields::push_from(&test.chain, ALICE)
            .claim(stream)
            .get()
            .unwrap();
        assert_eq!(claimed, 500.into(), "one half-life vests half of 1000");

        test.deposit(ALICE, stream, 1);
        let stored = test.stream(stream).claimable_at_last_deposit;
        assert_eq!(
            stored,
            0.into(),
            "deposit stored {} as already claimable; the unvested remainder must stay locked",
            stored.value
        );
    }
}

#[cfg(test)]
mod unit_tests {
    use crate::tables::Stream;
    use psibase::TimePointSec;

    #[test]
    fn given_stream_when_vesting_across_exact_and_fractional_half_lives_then_is_deterministic_integer_fixed_point(
    ) {
        let stream = Stream {
            nft_id: 1,
            token_id: 1,
            half_life_seconds: 10_000,
            total_deposited: 80_000.into(),
            total_claimed: 0.into(),
            last_deposit_timestamp: TimePointSec::from(1_000),
            claimable_at_last_deposit: 0.into(),
        };

        // 0 elapsed & pre-deposit timestamps vest 0
        assert_eq!(stream.vested_at(1_000).value, 0);
        assert_eq!(stream.vested_at(500).value, 0);

        // Exact half-lives via bit-shift (exact integer division with zero f64)
        assert_eq!(stream.vested_at(11_000).value, 40_000); // 1 half-life: 80_000 - 40_000
        assert_eq!(stream.vested_at(21_000).value, 60_000); // 2 half-lives: 80_000 - 20_000
        assert_eq!(stream.vested_at(31_000).value, 70_000); // 3 half-lives: 80_000 - 10_000
        assert_eq!(stream.vested_at(41_000).value, 75_000); // 4 half-lives: 80_000 - 5_000

        // >= 64 half-lives saturates to full principal
        assert_eq!(stream.vested_at(1_000 + 64 * 10_000).value, 80_000);

        // Fractional half-life (400s / 10_000s of 100_000) matches deterministic Taylor series
        let fractional = Stream {
            nft_id: 2,
            token_id: 1,
            half_life_seconds: 10_000,
            total_deposited: 100_000.into(),
            total_claimed: 0.into(),
            last_deposit_timestamp: TimePointSec::from(1_000),
            claimable_at_last_deposit: 0.into(),
        };
        assert_eq!(fractional.vested_at(1_400).value, 2_735);

        // Preserved prior claimable balance adds cleanly to newly vested principal
        let stacked = Stream {
            nft_id: 3,
            token_id: 1,
            half_life_seconds: 10_000,
            total_deposited: 10_000.into(),
            total_claimed: 0.into(),
            last_deposit_timestamp: TimePointSec::from(1_000),
            claimable_at_last_deposit: 2_000.into(),
        };
        assert_eq!(stacked.vested_at(11_000).value, 2_000 + 4_000);
    }
}
