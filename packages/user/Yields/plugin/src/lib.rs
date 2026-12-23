#[allow(warnings)]
mod bindings;

use bindings::exports::yields::plugin::api::Guest as Api;
use bindings::host::types::types::Error;
use bindings::tokens::plugin::helpers::decimal_to_u64;
use bindings::transact::plugin::api::add_action_to_transaction;

use psibase::define_trust;
use psibase::fracpack::Pack;

mod errors;

define_trust! {
    descriptions {
        Low => "",
        Medium => "Create a token stream",
        High => "Deposit tokens, claim and delete a stream",
    }
    functions {
        Low => [],
        Medium => [create],
        High => [deposit, claim, delete],
    }
}

struct YieldsPlugin;

impl Api for YieldsPlugin {
    fn create(half_life_seconds: u32, token_id: u32) -> Result<(), Error> {
        trust::assert_authorized(trust::FunctionName::create)?;

        let packed_args = yields::action_structs::create {
            half_life_seconds,
            token_id,
        }
        .packed();
        add_action_to_transaction(
            yields::action_structs::create::ACTION_NAME,
            &packed_args,
        )
    }

    fn deposit(nft_id: u32, token_id: u32, amount: String, memo: String) -> Result<(), Error> {
        trust::assert_authorized(trust::FunctionName::deposit)?;

        bindings::tokens::plugin::user::credit(
            token_id,
            &yields::SERVICE.to_string(),
            &amount,
            &memo,
        )?;

        let packed_args = yields::action_structs::deposit {
            nft_id,
            amount: decimal_to_u64(token_id, &amount)?.into(),
        }
        .packed();

        add_action_to_transaction(
            yields::action_structs::deposit::ACTION_NAME,
            &packed_args,
        )
    }

    fn claim(nft_id: u32) -> Result<(), Error> {
        trust::assert_authorized(trust::FunctionName::claim)?;

        let packed_args = yields::action_structs::claim { nft_id }.packed();

        add_action_to_transaction(
            yields::action_structs::claim::ACTION_NAME,
            &packed_args,
        )
    }

    fn delete(nft_id: u32) -> Result<(), Error> {
        trust::assert_authorized(trust::FunctionName::delete)?;

        let packed_args = yields::action_structs::delete { nft_id }.packed();

        add_action_to_transaction(
            yields::action_structs::delete::ACTION_NAME,
            &packed_args,
        )
    }
}

bindings::export!(YieldsPlugin with_types_in bindings);
