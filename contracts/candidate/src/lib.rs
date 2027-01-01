#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Env};

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Counter(u32),
}

#[contract]
pub struct Counter;

#[contractimpl]
impl Counter {
    /// Increment one user's counter and return the updated value.
    pub fn increment(env: Env, user: u32) -> u64 {
        let key = DataKey::Counter(user);
        let next: u64 = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or(0u64)
            .saturating_add(1);
        env.storage().persistent().set(&key, &next);
        next
    }

    /// Return one user's counter, or zero if no value is stored.
    pub fn get(env: Env, user: u32) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::Counter(user))
            .unwrap_or(0u64)
    }
}

#[cfg(test)]
mod tests {
    use super::{Counter, CounterClient, DataKey};
    use soroban_sdk::Env;

    #[test]
    fn missing_reads_do_not_create_storage_and_max_value_does_not_wrap() {
        let env = Env::default();
        let id = env.register(Counter, ());
        let client = CounterClient::new(&env, &id);
        assert_eq!(client.get(&3), 0);
        assert!(!env.as_contract(&id, || env.storage().persistent().has(&DataKey::Counter(3))));
        env.as_contract(&id, || env.storage().persistent().set(&DataKey::Counter(3), &u64::MAX));
        assert_eq!(client.increment(&3), u64::MAX);
        assert_eq!(client.get(&3), u64::MAX);
        assert_eq!(client.get(&4), 0);
    }
}
