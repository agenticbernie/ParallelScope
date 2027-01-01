#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Env, Map};

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Counters,
}

#[contract]
pub struct Counter;

#[contractimpl]
impl Counter {
    /// Increment one user's counter and return the updated value.
    pub fn increment(env: Env, user: u32) -> u64 {
        let mut counters: Map<u32, u64> = env
            .storage()
            .persistent()
            .get(&DataKey::Counters)
            .unwrap_or(Map::new(&env));
        let next = counters.get(user).unwrap_or(0).saturating_add(1);
        counters.set(user, next);
        env.storage().persistent().set(&DataKey::Counters, &counters);
        next
    }

    /// Return one user's counter, or zero if no value is stored.
    pub fn get(env: Env, user: u32) -> u64 {
        let counters: Map<u32, u64> = env
            .storage()
            .persistent()
            .get(&DataKey::Counters)
            .unwrap_or(Map::new(&env));
        counters.get(user).unwrap_or(0)
    }
}

#[cfg(test)]
mod tests {
    use super::{Counter, CounterClient};
    use counter_candidate::{Counter as Candidate, CounterClient as CandidateClient};
    use soroban_sdk::Env;

    #[test]
    fn missing_reads_do_not_create_storage_and_max_value_does_not_wrap() {
        use super::DataKey;
        use soroban_sdk::Map;

        let env = Env::default();
        let id = env.register(Counter, ());
        let client = CounterClient::new(&env, &id);

        assert_eq!(client.get(&3), 0);
        assert!(!env.as_contract(&id, || {
            env.storage().persistent().has(&DataKey::Counters)
        }));

        env.as_contract(&id, || {
            let mut counters: Map<u32, u64> = Map::new(&env);
            counters.set(3, u64::MAX);
            env.storage().persistent().set(&DataKey::Counters, &counters);
        });
        assert_eq!(client.increment(&3), u64::MAX);
        assert_eq!(client.get(&3), u64::MAX);
    }

    #[test]
    fn both_layouts_have_identical_counter_by_user_behavior() {
        let baseline_env = Env::default();
        let candidate_env = Env::default();
        let baseline_id = baseline_env.register(Counter, ());
        let candidate_id = candidate_env.register(Candidate, ());
        let baseline = CounterClient::new(&baseline_env, &baseline_id);
        let candidate = CandidateClient::new(&candidate_env, &candidate_id);

        // Both contracts start from empty, equivalent persistent state.
        for user in [7u32, 11u32] {
            assert_eq!(baseline.get(&user), 0);
            assert_eq!(candidate.get(&user), 0);
        }

        // Repeated writes for one user affect only that user's counter.
        assert_eq!(baseline.increment(&7), candidate.increment(&7));
        assert_eq!(baseline.increment(&7), candidate.increment(&7));
        assert_eq!(baseline.get(&7), candidate.get(&7));
        assert_eq!(baseline.get(&11), candidate.get(&11));
        assert_eq!(baseline.get(&11), 0);

        // A distinct user starts independently at one.
        assert_eq!(baseline.increment(&11), candidate.increment(&11));
        assert_eq!(baseline.get(&7), candidate.get(&7));
        assert_eq!(baseline.get(&11), candidate.get(&11));
        assert_eq!(baseline.get(&7), 2);
        assert_eq!(baseline.get(&11), 1);
    }
}
