//   SPDX-License-Identifier: BSD-3-Clause

//! VaultBoard: the mailbox a Tari L1 vault's members coordinate through, in place of the relay server
//! (docs/vault-design.md section 19). It holds no funds and decides nothing about payments: every message
//! is still sealed and signed by the vault protocol and checked by each member's wallet.
//!
//! What it does enforce is who may write and where:
//!
//! * The board is created for one vault id with the members' L1 address spend keys, in slot order, and is never
//!   changed. The vault id is the vault's own (its L1 keys are derived from it), not the board's address, so a
//!   vault can move to another board, or back to the relay, without changing a key.
//! * A member binds the Ootle key it writes with to its slot by `bind`, with a signature by its L1 address key
//!   over `ootle-bind:<board>:<slot>:<generation>:<ootle key>` (the wallet's message-signing scheme, checked here
//!   with the engine's point arithmetic and a Blake2b-512 challenge). The key must be the one signing the
//!   transaction, so a copied signature binds nothing. A member can bind a new key later (a lost or changed Ootle
//!   account) by signing the next generation; an old signature cannot be replayed. A key holds one slot at a time.
//! * Only bound keys may `put`, and a key whose path names a slot (`.../slot<i>/...`) only from that slot's key.
//!   Strangers cannot fill the board.
//! * Each entry is its own record NFT, numbered from 1 in the order written, so the component's own state
//!   stays small however many entries there are: a component's state traps on load at about 190 KiB.
//!
//! Entries are never changed or removed. When the same key is written twice, readers take the first.

use blake2::{Blake2b512, Digest};
use tari_template_lib::intrinsics::{ristretto_add, ristretto_is_canonical, ristretto_is_identity, ristretto_mul, ristretto_mul_base, scalar_from_uniform_bytes, scalar_is_canonical};
use tari_template_lib::prelude::*;
use tari_template_lib::types::crypto::Scalar32Bytes;

const KIND: &str = "outruna-vault-board/v2";
const MAX_MEMBERS: usize = 12;
const MAX_META: usize = 4 * 1024;
const MAX_KEY: usize = 96;
/// Above the relay's 48 KiB, so anything the vault protocol writes there fits here too.
const MAX_VALUE: usize = 64 * 1024;
/// Years of payments. The component keeps one vault reference per VAULT_SIZE entries, about 35 KiB at the cap.
const MAX_ENTRIES: u64 = 1_000_000;
/// Entries per records vault before a new one is started, so no one vault substate grows large.
const VAULT_SIZE: u32 = 1_000;
const SIGNING_TAG: &[u8] = b"com.tari.base_layer.wallet.message_signing.v1.challenge";

/// A record's id: the entry's number, big-endian in 32 bytes, so a reader can address entry `n` directly.
fn entry_id(seq: u64) -> NonFungibleId {
    let mut id = [0u8; 32];
    id[24..].copy_from_slice(&seq.to_be_bytes());
    NonFungibleId::from_u256(id)
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(DIGITS[(b >> 4) as usize] as char);
        s.push(DIGITS[(b & 15) as usize] as char);
    }
    s
}

fn key_from_hex(s: &str) -> RistrettoPublicKeyBytes {
    let key = RistrettoPublicKeyBytes::from_hex(s).expect("bad key");
    assert!(ristretto_is_canonical(&key) && !ristretto_is_identity(&key), "bad key");
    key
}

fn scalar_from_hex(s: &str) -> Scalar32Bytes {
    assert!(s.len() == 64, "bad signature");
    let mut out = [0u8; 32];
    for (i, pair) in s.as_bytes().chunks(2).enumerate() {
        let d = |c: u8| match c {
            b'0'..=b'9' => c - b'0',
            b'a'..=b'f' => c - b'a' + 10,
            _ => panic!("bad signature"),
        };
        out[i] = (d(pair[0]) << 4) | d(pair[1]);
    }
    let s = Scalar32Bytes::from(out);
    assert!(scalar_is_canonical(&s), "bad signature");
    s
}

/// The L1 wallet's message signature (tari_crypto Schnorr with the wallet message-signing domain): valid when
/// s·G = R + e·P, e being the wide reduction of Blake2b-512 over the domain tag, R, P and the message, each
/// length-prefixed.
fn wallet_signature_valid(public: &RistrettoPublicKeyBytes, nonce: &RistrettoPublicKeyBytes, s: &Scalar32Bytes, message: &[u8]) -> bool {
    if !ristretto_is_canonical(nonce) || ristretto_is_identity(nonce) {
        return false;
    }
    let mut h = Blake2b512::new();
    for part in [SIGNING_TAG, nonce.as_bytes(), public.as_bytes(), message] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part);
    }
    let wide: [u8; 64] = h.finalize().into();
    let e = scalar_from_uniform_bytes(&wide);
    ristretto_mul_base(s) == ristretto_add(nonce, &ristretto_mul(public, &e))
}

/// Lowercase letters, digits and `. _ / -`, no empty segment, as the relay's keys are.
fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_KEY
        && !key.starts_with('/')
        && !key.ends_with('/')
        && !key.contains("//")
        && key.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'/' | b'-'))
}

/// The slot a key's path names, if any. A segment `slot` followed by digits names a slot and must be written
/// canonically (`slot0` to `slot99`, no leading zero): `None` (an invalid key) if one is not, or if two disagree.
fn named_slot(key: &str) -> Option<Option<u32>> {
    let mut found: Option<u32> = None;
    for seg in key.split('/') {
        let Some(rest) = seg.strip_prefix("slot") else { continue };
        if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        if rest.len() > 2 || (rest.len() > 1 && rest.starts_with('0')) {
            return None;
        }
        let n: u32 = rest.parse().ok()?;
        if found.is_some_and(|f| f != n) {
            return None;
        }
        found = Some(n);
    }
    Some(found)
}

#[template]
mod vault_board {
    use super::*;

    pub struct VaultBoard {
        meta: String,
        vault_id: String,
        network: u8,
        members: Vec<RistrettoPublicKeyBytes>,
        /// Per slot: (Ootle key, generation, binding nonce, binding signature), once bound. The signature is kept so
        /// a reader can check it too.
        bindings: Vec<Option<(RistrettoPublicKeyBytes, u32, RistrettoPublicKeyBytes, Scalar32Bytes)>>,
        records: ResourceAddress,
        badge: Vault,
        vault: Vault,
        vault_count: u32,
        full_vaults: Vec<Vault>,
        count: u64,
        per_slot: Vec<u64>,
    }

    impl VaultBoard {
        /// `vault_id` is the vault's id (64 lowercase hex); `meta` its description for readers (thresholds,
        /// addresses); `network` the L1 network byte the members' wallets sign for; `members` their address spend
        /// keys (hex), in slot order.
        pub fn new(vault_id: String, meta: String, network: u8, members: Vec<String>) -> Component<Self> {
            assert!(vault_id.len() == 64 && vault_id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')), "bad vault id");
            assert!(!meta.is_empty() && meta.len() <= MAX_META, "meta size");
            assert!(members.len() >= 2 && members.len() <= MAX_MEMBERS, "2 to 12 members");
            let members: Vec<RistrettoPublicKeyBytes> = members.iter().map(|m| key_from_hex(m)).collect();
            for (i, m) in members.iter().enumerate() {
                assert!(!members[..i].contains(m), "a member is listed twice");
            }
            let badge_id = NonFungibleId::from_u32(0);
            let badge = ResourceBuilder::non_fungible().with_owner_rule(OwnerRule::None).initial_supply([badge_id.clone()]);
            let badge_address = NonFungibleAddress::new(badge.resource_address(), badge_id);
            let records = ResourceBuilder::non_fungible()
                .with_owner_rule(OwnerRule::None)
                .with_token_symbol("VAULTMSG")
                .mintable(rule!(non_fungible(badge_address.clone())), rule!(deny_all))
                .update_non_fungible_data(rule!(deny_all), rule!(deny_all))
                .withdrawable(rule!(deny_all), rule!(deny_all))
                .build();
            let n = members.len();
            Component::new(Self {
                meta,
                vault_id,
                network,
                members,
                bindings: vec![None; n],
                records,
                badge: Vault::from_bucket(badge),
                vault: Vault::new_empty(records),
                vault_count: 0,
                full_vaults: Vec::new(),
                count: 0,
                per_slot: vec![0; n],
            })
            .with_owner_rule(OwnerRule::None)
            .with_access_rules(AccessRules::allow_all())
            .create()
        }

        /// Binds the transaction's signing key to `slot`, with the member's L1 signature (`nonce`, `signature`, hex)
        /// for `generation`: 0 for the first binding, one more than the current one to replace it.
        pub fn bind(&mut self, slot: u32, generation: u32, nonce: String, signature: String) {
            let slot = slot as usize;
            assert!(slot < self.members.len(), "no such slot");
            let next = self.bindings[slot].as_ref().map_or(0, |b| b.1.checked_add(1).expect("generation"));
            assert!(generation == next, "wrong generation");
            let signer = CallerContext::transaction_signer_public_key();
            assert!(self.slot_of(&signer).is_none(), "this key is already bound");
            let nonce = key_from_hex(&nonce);
            let s = scalar_from_hex(&signature);
            let board = CallerContext::current_component_address().to_string();
            let vid = board.strip_prefix("component_").unwrap_or(&board);
            let message = format!("outruna-vault-member-v1:{}:bind:ootle-bind:{}:{}:{}:{}", self.network, vid, slot, generation, hex(signer.as_bytes()));
            assert!(wallet_signature_valid(&self.members[slot], &nonce, &s, message.as_bytes()), "invalid binding signature");
            self.bindings[slot] = Some((signer, generation, nonce, s));
        }

        /// Writes an entry as the transaction signer's slot. Returns its number.
        pub fn put(&mut self, key: String, value: String) -> u64 {
            let signer = CallerContext::transaction_signer_public_key();
            let slot = self.slot_of(&signer).expect("not a bound member");
            assert!(valid_key(&key), "invalid key");
            match named_slot(&key) {
                None => panic!("invalid key"),
                Some(Some(named)) => assert!(named as usize == slot, "that is another member's slot"),
                Some(None) => {}
            }
            assert!(!value.is_empty() && value.len() <= MAX_VALUE, "value size");
            assert!(self.count < MAX_ENTRIES, "board is full");
            assert!(self.per_slot[slot] < MAX_ENTRIES / self.members.len() as u64, "member limit reached");
            if self.vault_count >= VAULT_SIZE {
                let full = core::mem::replace(&mut self.vault, Vault::new_empty(self.records));
                self.full_vaults.push(full);
                self.vault_count = 0;
            }
            let seq = self.count + 1;
            let manager = ResourceManager::get(self.records);
            let data = (key, slot as u32, value);
            let record = self.badge.authorize_with(|| manager.mint_non_fungible(entry_id(seq), &data, &()));
            self.vault.deposit(record);
            self.vault_count += 1;
            self.per_slot[slot] += 1;
            self.count = seq;
            seq
        }

        pub fn kind(&self) -> String {
            KIND.to_string()
        }

        pub fn vault_id(&self) -> String {
            self.vault_id.clone()
        }

        pub fn meta(&self) -> String {
            self.meta.clone()
        }

        pub fn count(&self) -> u64 {
            self.count
        }

        /// The entry numbered `seq`: (key, slot, value).
        pub fn entry(&self, seq: u64) -> (String, u32, String) {
            assert!(seq >= 1 && seq <= self.count, "no such entry");
            ResourceManager::get(self.records).get_non_fungible(&entry_id(seq)).get_data()
        }
    }

    impl VaultBoard {
        fn slot_of(&self, key: &RistrettoPublicKeyBytes) -> Option<usize> {
            self.bindings.iter().position(|b| b.as_ref().is_some_and(|(k, _, _, _)| k == key))
        }
    }
}
