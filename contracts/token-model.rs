use soroban_sdk::{contract, contractimpl, contracttype, Env};

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Balance(u32),
    TotalSupply,
}

#[contract]
pub struct Token;

fn read_balance(env: &Env, user: u32) -> u64 {
    env.storage()
        .persistent()
        .get(&DataKey::Balance(user))
        .unwrap_or(0)
}

fn read_supply(env: &Env) -> u64 {
    env.storage()
        .persistent()
        .get(&DataKey::TotalSupply)
        .unwrap_or(0)
}

#[contractimpl]
impl Token {
    /// Mint tokens to a user and return that user's new balance.
    pub fn mint(env: Env, user: u32, amount: u64) -> u64 {
        let balance = read_balance(&env, user);
        let supply = read_supply(&env);
        let next_balance = balance.checked_add(amount).expect("balance overflow");
        let next_supply = supply.checked_add(amount).expect("supply overflow");
        env.storage()
            .persistent()
            .set(&DataKey::Balance(user), &next_balance);
        env.storage()
            .persistent()
            .set(&DataKey::TotalSupply, &next_supply);
        next_balance
    }

    /// Burn tokens from a user and return that user's remaining balance.
    pub fn burn(env: Env, user: u32, amount: u64) -> u64 {
        let balance = read_balance(&env, user);
        let supply = read_supply(&env);
        let next_balance = balance.checked_sub(amount).expect("insufficient balance");
        let next_supply = supply.checked_sub(amount).expect("supply underflow");
        env.storage()
            .persistent()
            .set(&DataKey::Balance(user), &next_balance);
        env.storage()
            .persistent()
            .set(&DataKey::TotalSupply, &next_supply);
        next_balance
    }

    /// Transfer tokens and return the recipient's balance after the transfer.
    pub fn transfer(env: Env, from: u32, to: u32, amount: u64) -> u64 {
        #[cfg(feature = "supply-read")]
        let _supply = read_supply(&env);

        let sender_balance = read_balance(&env, from);
        let recipient_balance = if from == to {
            sender_balance
        } else {
            read_balance(&env, to)
        };
        let next_sender = sender_balance
            .checked_sub(amount)
            .expect("insufficient balance");
        if from == to {
            return sender_balance;
        }
        let next_recipient = recipient_balance
            .checked_add(amount)
            .expect("balance overflow");
        env.storage()
            .persistent()
            .set(&DataKey::Balance(from), &next_sender);
        env.storage()
            .persistent()
            .set(&DataKey::Balance(to), &next_recipient);
        next_recipient
    }

    /// Return a user's balance, or zero if no balance is stored.
    pub fn balance(env: Env, user: u32) -> u64 {
        read_balance(&env, user)
    }

    /// Return the separately stored total supply, or zero if unset.
    pub fn total_supply(env: Env) -> u64 {
        read_supply(&env)
    }
}

#[cfg(test)]
mod tests {
    use super::{DataKey, Token, TokenClient};
    use soroban_sdk::Env;

    #[test]
    fn mint_burn_transfer_and_supply_conserve_tokens() {
        let env = Env::default();
        let id = env.register(Token, ());
        let client = TokenClient::new(&env, &id);

        assert_eq!(client.mint(&1, &100), 100);
        assert_eq!(client.mint(&2, &40), 40);
        assert_eq!(client.total_supply(), 140);
        assert_eq!(client.transfer(&1, &2, &25), 65);
        assert_eq!(client.balance(&1), 75);
        assert_eq!(client.balance(&2), 65);
        assert_eq!(client.total_supply(), 140);
        assert_eq!(client.burn(&2, &15), 50);
        assert_eq!(
            client.balance(&1) + client.balance(&2),
            client.total_supply()
        );
        assert_eq!(client.total_supply(), 125);
    }

    #[test]
    fn zero_and_self_transfers_do_not_inflate_balances_or_supply() {
        let env = Env::default();
        let id = env.register(Token, ());
        let client = TokenClient::new(&env, &id);
        assert_eq!(client.mint(&7, &10), 10);
        assert_eq!(client.transfer(&7, &9, &0), 0);
        assert_eq!(client.transfer(&7, &7, &10), 10);
        assert_eq!(client.balance(&7), 10);
        assert_eq!(client.balance(&9), 0);
        assert_eq!(client.total_supply(), 10);
    }

    #[test]
    fn missing_reads_do_not_create_persistent_entries() {
        let env = Env::default();
        let id = env.register(Token, ());
        let client = TokenClient::new(&env, &id);
        assert_eq!(client.balance(&3), 0);
        assert_eq!(client.total_supply(), 0);
        assert!(!env.as_contract(&id, || {
            env.storage().persistent().has(&DataKey::Balance(3))
                || env.storage().persistent().has(&DataKey::TotalSupply)
        }));
    }

    #[test]
    fn failed_insufficient_burn_or_transfer_leaves_state_unchanged() {
        let env = Env::default();
        let id = env.register(Token, ());
        let client = TokenClient::new(&env, &id);
        client.mint(&1, &8);
        let before_supply = client.total_supply();
        assert!(client.try_burn(&1, &9).is_err());
        assert!(client.try_transfer(&1, &2, &9).is_err());
        assert!(client.try_transfer(&1, &1, &9).is_err());
        assert_eq!(client.balance(&1), 8);
        assert_eq!(client.balance(&2), 0);
        assert_eq!(client.total_supply(), before_supply);
    }

    #[cfg(feature = "supply-read")]
    #[test]
    fn baseline_and_candidate_match_across_operation_sequences() {
        use token_candidate::token_model::{Token as Candidate, TokenClient as CandidateClient};

        let baseline_env = Env::default();
        let candidate_env = Env::default();
        let baseline_id = baseline_env.register(Token, ());
        let candidate_id = candidate_env.register(Candidate, ());
        let baseline = TokenClient::new(&baseline_env, &baseline_id);
        let candidate = CandidateClient::new(&candidate_env, &candidate_id);

        for user in 1u32..=6 {
            assert_eq!(baseline.balance(&user), candidate.balance(&user));
        }
        for (user, amount) in [(1u32, 100u64), (2, 50), (3, 80), (4, 40), (5, 10), (6, 20)] {
            assert_eq!(
                baseline.mint(&user, &amount),
                candidate.mint(&user, &amount)
            );
        }
        assert_eq!(baseline.total_supply(), candidate.total_supply());
        assert_eq!(baseline.transfer(&1, &2, &5), 55);
        assert_eq!(candidate.transfer(&1, &2, &5), 55);
        assert_eq!(baseline.transfer(&3, &4, &7), 47);
        assert_eq!(candidate.transfer(&3, &4, &7), 47);
        assert_eq!(baseline.mint(&5, &11), candidate.mint(&5, &11));
        assert_eq!(baseline.burn(&6, &3), candidate.burn(&6, &3));
        assert_eq!(baseline.total_supply(), candidate.total_supply());
        assert_eq!(baseline.total_supply(), 308);
        assert_eq!(
            baseline.transfer(&1, &1, &0),
            candidate.transfer(&1, &1, &0)
        );
        assert_eq!(
            baseline.transfer(&2, &2, &3),
            candidate.transfer(&2, &2, &3)
        );

        for user in 1u32..=6 {
            assert_eq!(baseline.balance(&user), candidate.balance(&user));
        }
        assert_eq!(baseline.total_supply(), candidate.total_supply());
        assert!(baseline.try_transfer(&1, &1, &u64::MAX).is_err());
        assert!(candidate.try_transfer(&1, &1, &u64::MAX).is_err());
        assert_eq!(baseline.balance(&1), candidate.balance(&1));
        assert_eq!(baseline.total_supply(), candidate.total_supply());
    }

    #[test]
    fn failed_overflow_mint_or_transfer_leaves_state_unchanged() {
        let env = Env::default();
        let id = env.register(Token, ());
        let client = TokenClient::new(&env, &id);
        client.mint(&1, &u64::MAX);
        assert!(client.try_mint(&3, &1).is_err());
        env.as_contract(&id, || {
            env.storage()
                .persistent()
                .set(&DataKey::Balance(2), &u64::MAX);
        });
        assert!(client.try_transfer(&1, &2, &1).is_err());
        assert_eq!(client.balance(&1), u64::MAX);
        assert_eq!(client.balance(&2), u64::MAX);
        assert_eq!(client.total_supply(), u64::MAX);
    }
}
