//   SPDX-License-Identifier: BSD-3-Clause
//! Tests of VaultBoard, the mailbox that replaces the vault relay (docs/vault-design.md section 19).
//! Binding signatures are made with tari_crypto's own Schnorr implementation and the L1 wallet's
//! message-signing domain, so the contract's hand-built verifier is checked against an independent one.

use tari_crypto::{
    hash_domain,
    keys::{PublicKey as _, SecretKey as _},
    ristretto::{RistrettoPublicKey, RistrettoSchnorrWithDomain, RistrettoSecretKey},
    tari_utilities::hex::Hex,
};
use tari_ootle_transaction::args;
use tari_template_lib::prelude::ComponentAddress;
use tari_template_test_tooling::{Package, TemplateTest};

/// A test engine with the template: compiled from source, or, with VAULT_BOARD_WASM set, the exact binary
/// that is to be published.
fn engine() -> TemplateTest {
    match std::env::var("VAULT_BOARD_WASM") {
        Ok(path) => {
            let code = std::fs::read(path).expect("VAULT_BOARD_WASM");
            let address = tari_template_lib::types::Hash32::from_array([7u8; 32]);
            let mut builder = Package::builder();
            builder.add_all_builtin_templates();
            builder.add_template_from_code(address, code).expect("load template");
            let mut test = TemplateTest::from_package(builder.build());
            test.bootstrap_state();
            test
        },
        Err(_) => TemplateTest::new(CRATE_PATH, TEMPLATE_PATHS),
    }
}

hash_domain!(WalletMessageSigningDomain, "com.tari.base_layer.wallet.message_signing", 1);
type WalletSig = RistrettoSchnorrWithDomain<WalletMessageSigningDomain>;

const TEMPLATE_PATHS: &[&str] = &["tests/templates/vault_board"];
const CRATE_PATH: &str = env!("CARGO_MANIFEST_DIR");
const NET: u8 = 38;
const VID: &str = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

struct World {
    test: TemplateTest,
    board: ComponentAddress,
    /// The members' L1 address keys.
    l1: Vec<RistrettoSecretKey>,
    /// The members' Ootle signing keys.
    ootle: Vec<RistrettoSecretKey>,
}

fn pk_hex(k: &RistrettoSecretKey) -> String {
    RistrettoPublicKey::from_secret_key(k).to_hex()
}

fn vid(board: ComponentAddress) -> String {
    board.to_string().trim_start_matches("component_").to_string()
}

fn run(test: &mut TemplateTest, board: ComponentAddress, method: &str, args: Vec<tari_ootle_transaction::builder::named_args::NamedArg>, who: &RistrettoSecretKey) -> Result<(), String> {
    let mut b = test.transaction();
    b = b.call_method(board, method, args);
    let tx = b.build_and_seal(who);
    let r = test.execute_and_commit_on_success(tx, vec![]);
    match r.finalize.result.any_reject() {
        None => Ok(()),
        Some(reason) => Err(format!("{reason:?}")),
    }
}

fn create(test: &mut TemplateTest, meta: &str, members: Vec<String>) -> Result<ComponentAddress, String> {
    let template = test.get_template_address("VaultBoard");
    let before: Vec<ComponentAddress> = test.read_only_state_store().get_components_by_template_address(template).map(|v| v.into_iter().map(|c| c.0).collect()).unwrap_or_default();
    let tx = test.transaction().call_function(template, "new", args![VID.to_string(), meta.to_string(), NET, members]).build_and_seal(test.secret_key());
    let r = test.execute_and_commit_on_success(tx, vec![]);
    if let Some(reason) = r.finalize.result.any_reject() {
        return Err(format!("{reason:?}"));
    }
    let all = test.read_only_state_store().get_components_by_template_address(template).unwrap();
    let new: Vec<ComponentAddress> = all.into_iter().map(|c| c.0).filter(|c| !before.contains(c)).collect();
    assert_eq!(new.len(), 1, "one board created");
    Ok(new[0])
}

fn world(n: usize) -> World {
    let mut test = engine();
    let l1: Vec<_> = (0..n).map(|_| RistrettoSecretKey::random(&mut rand::rng())).collect();
    let ootle: Vec<_> = (0..n).map(|_| test.create_empty_account().2).collect();
    let board = create(&mut test, "{\"m\":2}", l1.iter().map(pk_hex).collect()).unwrap();
    World { test, board, l1, ootle }
}

/// The L1 wallet's signature over the binding message, as signVaultMember("bind", ...) makes it.
fn bind_sig(l1: &RistrettoSecretKey, board: ComponentAddress, slot: usize, ootle_pk: &str) -> (String, String) {
    bind_sig_gen(l1, board, slot, 0, ootle_pk)
}

fn bind_sig_gen(l1: &RistrettoSecretKey, board: ComponentAddress, slot: usize, generation: u32, ootle_pk: &str) -> (String, String) {
    let message = format!("outruna-vault-member-v1:{NET}:bind:ootle-bind:{}:{slot}:{generation}:{ootle_pk}", vid(board));
    let sig = WalletSig::sign(l1, message.as_bytes(), &mut rand::rng()).unwrap();
    (sig.get_public_nonce().to_hex(), sig.get_signature().to_hex())
}

impl World {
    fn bind_as(&mut self, slot: usize, signer: &RistrettoSecretKey, sig: (String, String)) -> Result<(), String> {
        self.bind_gen(slot, 0, signer, sig)
    }
    fn bind_gen(&mut self, slot: usize, generation: u32, signer: &RistrettoSecretKey, sig: (String, String)) -> Result<(), String> {
        let board = self.board;
        run(&mut self.test, board, "bind", args![slot as u32, generation, sig.0, sig.1], signer)
    }
    fn bind(&mut self, slot: usize) -> Result<(), String> {
        let sig = bind_sig(&self.l1[slot], self.board, slot, &pk_hex(&self.ootle[slot]));
        let k = self.ootle[slot].clone();
        self.bind_as(slot, &k, sig)
    }
    fn put_as(&mut self, who: &RistrettoSecretKey, key: &str, value: &str) -> Result<(), String> {
        let board = self.board;
        run(&mut self.test, board, "put", args![key.to_string(), value.to_string()], who)
    }
    fn put(&mut self, slot: usize, key: &str, value: &str) -> Result<(), String> {
        let k = self.ootle[slot].clone();
        self.put_as(&k, key, value)
    }
    fn call<T: for<'a> tari_bor::Decode<'a, ()> + 'static>(&mut self, method: &str, a: Vec<tari_ootle_transaction::builder::named_args::NamedArg>) -> T {
        let tx = self.test.transaction().call_method(self.board, method, a).build_and_seal(self.test.secret_key());
        self.test.execute_expect_success(tx, vec![]);
        self.test.expect_return(0)
    }
    fn entry(&mut self, seq: u64) -> (String, u32, String) {
        self.call("entry", args![seq])
    }
}

#[test]
fn a_member_binds_with_its_l1_signature_and_writes() {
    let mut w = world(3);
    w.bind(0).unwrap();
    w.bind(2).unwrap();
    w.put(0, "setup/slot0/pub", "a").unwrap();
    w.put(2, "sweep/abc/slot2/commit", "b").unwrap();
    w.put(0, "deposit/x", "c").unwrap();
    assert_eq!(w.call::<u64>("count", args![]), 3);
    assert_eq!(w.entry(1), ("setup/slot0/pub".to_string(), 0, "a".to_string()));
    assert_eq!(w.entry(2), ("sweep/abc/slot2/commit".to_string(), 2, "b".to_string()));
    assert_eq!(w.entry(3), ("deposit/x".to_string(), 0, "c".to_string()));
    assert_eq!(w.call::<String>("kind", args![]), "outruna-vault-board/v2");
    assert_eq!(w.call::<String>("meta", args![]), "{\"m\":2}");
    assert_eq!(w.call::<String>("vault_id", args![]), VID);
}

#[test]
fn strangers_and_unbound_members_cannot_write() {
    let mut w = world(3);
    let stranger = w.test.create_empty_account().2;
    assert!(w.put_as(&stranger, "deposit/x", "junk").unwrap_err().contains("not a bound member"));
    assert!(w.put(1, "deposit/x", "early").unwrap_err().contains("not a bound member"));
    assert_eq!(w.call::<u64>("count", args![]), 0);
}

#[test]
fn bad_bindings_are_refused() {
    let mut w = world(3);
    let board = w.board;
    let o0 = pk_hex(&w.ootle[0]);
    // signed by the wrong L1 key
    let wrong = bind_sig(&w.l1[1], board, 0, &o0);
    let k0 = w.ootle[0].clone();
    assert!(w.bind_as(0, &k0, wrong).unwrap_err().contains("invalid binding signature"));
    // a member's real signature, sent by someone else's Ootle key
    let real = bind_sig(&w.l1[0], board, 0, &o0);
    let thief = w.test.create_empty_account().2;
    assert!(w.bind_as(0, &thief, real.clone()).unwrap_err().contains("invalid binding signature"));
    // a signature for slot 0 used for slot 1
    let k1 = w.ootle[1].clone();
    let for_slot0 = bind_sig(&w.l1[0], board, 0, &pk_hex(&k1));
    assert!(w.bind_as(1, &k1, for_slot0).unwrap_err().contains("invalid binding signature"));
    // a signature made for another board
    let other = create(&mut w.test, "other", w.l1.iter().map(pk_hex).collect()).unwrap();
    assert_ne!(other, board);
    let elsewhere = bind_sig(&w.l1[0], other, 0, &o0);
    assert!(w.bind_as(0, &k0, elsewhere).unwrap_err().contains("invalid binding signature"));
    // a signature with the wrong network byte
    let msg = format!("outruna-vault-member-v1:{}:bind:ootle-bind:{}:0:0:{o0}", NET + 1, vid(board));
    let sig = WalletSig::sign(&w.l1[0], msg.as_bytes(), &mut rand::rng()).unwrap();
    assert!(w.bind_as(0, &k0, (sig.get_public_nonce().to_hex(), sig.get_signature().to_hex())).unwrap_err().contains("invalid binding signature"));
    // a tampered s
    let (n, s) = real.clone();
    let mut bad_s = s.clone().into_bytes();
    bad_s[0] = if bad_s[0] == b'0' { b'1' } else { b'0' };
    assert!(w.bind_as(0, &k0, (n, String::from_utf8(bad_s).unwrap())).is_err());
    // the real one works, once
    w.bind_as(0, &k0, real.clone()).unwrap();
    assert!(w.bind_as(0, &k0, real).unwrap_err().contains("wrong generation"));
    // one Ootle key cannot hold two slots
    let again = bind_sig(&w.l1[1], board, 1, &o0);
    assert!(w.bind_as(1, &k0, again).unwrap_err().contains("already bound"));
    // no such slot
    let far = bind_sig(&w.l1[1], board, 5, &pk_hex(&k1));
    assert!(w.bind_as(5, &k1, far).unwrap_err().contains("no such slot"));
}

#[test]
fn a_member_cannot_write_into_another_members_slot() {
    let mut w = world(3);
    w.bind(0).unwrap();
    w.bind(1).unwrap();
    assert!(w.put(1, "dkg/slot0/to1", "x").unwrap_err().contains("another member's slot"));
    assert!(w.put(1, "sweep/s/slot0", "x").unwrap_err().contains("another member's slot"));
    // two slot segments that disagree are not a key at all
    assert!(w.put(1, "dkg/slot1/slot0", "x").unwrap_err().contains("invalid key"));
    // non-canonical slot numbers are not keys either, so they cannot dodge the rule
    for key in ["dkg/slot00/x", "dkg/slot01/x", "dkg/slot000", "dkg/slot100/x"] {
        assert!(w.put(1, key, "x").unwrap_err().contains("invalid key"), "{key}");
    }
    w.put(1, "dkg/slot1/to0", "x").unwrap();
    // not a slot segment: "slots", "slotx"
    w.put(1, "slots/x", "x").unwrap();
}

#[test]
fn bad_keys_and_values_are_refused() {
    let mut w = world(2);
    w.bind(0).unwrap();
    for key in ["", "Upper", "a//b", "/a", "a/", "a b", "a\n", &"x".repeat(97)] {
        assert!(w.put(0, key, "v").unwrap_err().contains("invalid key"), "key {key:?}");
    }
    assert!(w.put(0, "k", "").unwrap_err().contains("value size"));
    assert!(w.put(0, "k", &"v".repeat(64 * 1024 + 1)).unwrap_err().contains("value size"));
    w.put(0, "k", &"v".repeat(64 * 1024)).unwrap();
}

#[test]
fn the_board_holds_far_more_than_one_component_could() {
    // 12 × 30 KiB = 360 KiB of entries: past the ~190 KiB at which a component's own state traps on load.
    let mut w = world(2);
    w.bind(0).unwrap();
    let big = "v".repeat(30 * 1024);
    for i in 0..12 {
        w.put(0, &format!("k{i}"), &big).unwrap();
    }
    assert_eq!(w.call::<u64>("count", args![]), 12);
    assert_eq!(w.entry(12).0, "k11");
    w.put(0, "after", "still writable").unwrap();
}

#[test]
fn records_move_to_a_new_vault_when_one_is_full() {
    let mut w = world(2);
    w.bind(1).unwrap();
    for i in 0..1003u32 {
        w.put(1, &format!("e{i}"), "x").unwrap();
    }
    assert_eq!(w.call::<u64>("count", args![]), 1003);
    assert_eq!(w.entry(1001).0, "e1000");
    assert_eq!(w.entry(1).0, "e0");
}

#[test]
fn creation_is_checked() {
    let mut test = engine();
    let a = pk_hex(&RistrettoSecretKey::random(&mut rand::rng()));
    let b = pk_hex(&RistrettoSecretKey::random(&mut rand::rng()));
    assert!(create(&mut test, "m", vec![a.clone()]).unwrap_err().contains("2 to 12 members"));
    assert!(create(&mut test, "m", vec![a.clone(), a.clone()]).unwrap_err().contains("listed twice"));
    assert!(create(&mut test, "m", vec![a.clone(), "00".repeat(32)]).unwrap_err().contains("bad key"));
    assert!(create(&mut test, "m", vec![a.clone(), "zz".to_string()]).unwrap_err().contains("bad key"));
    assert!(create(&mut test, "", vec![a.clone(), b.clone()]).unwrap_err().contains("meta size"));
    let template = test.get_template_address("VaultBoard");
    for bad in ["", "A1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90", "ab"] {
        let tx = test.transaction().call_function(template, "new", args![bad.to_string(), "m".to_string(), NET, vec![a.clone(), b.clone()]]).build_and_seal(test.secret_key());
        let r = test.execute_and_commit_on_success(tx, vec![]);
        assert!(format!("{:?}", r.finalize.result.any_reject()).contains("bad vault id"), "{bad}");
    }
    create(&mut test, "m", vec![a, b]).unwrap();
}

#[test]
fn a_member_can_move_its_slot_to_a_new_key_and_old_signatures_cannot_be_replayed() {
    let mut w = world(2);
    let board = w.board;
    w.bind(0).unwrap();
    w.put(0, "a/slot0", "old key").unwrap();
    let old = w.ootle[0].clone();
    let new = w.test.create_empty_account().2;
    // generation 0 again, even freshly signed, is refused
    let again = bind_sig_gen(&w.l1[0], board, 0, 0, &pk_hex(&new));
    assert!(w.bind_gen(0, 0, &new, again).unwrap_err().contains("wrong generation"));
    // skipping a generation is refused
    let skip = bind_sig_gen(&w.l1[0], board, 0, 2, &pk_hex(&new));
    assert!(w.bind_gen(0, 2, &new, skip).unwrap_err().contains("wrong generation"));
    // a signature for generation 1 made for another key binds nothing
    let other = bind_sig_gen(&w.l1[0], board, 0, 1, &pk_hex(&old));
    assert!(w.bind_gen(0, 1, &new, other).unwrap_err().contains("invalid binding signature"));
    // the member's own signature for generation 1 moves the slot
    let next = bind_sig_gen(&w.l1[0], board, 0, 1, &pk_hex(&new));
    w.bind_gen(0, 1, &new, next.clone()).unwrap();
    assert!(w.put_as(&old, "b", "x").unwrap_err().contains("not a bound member"));
    w.put_as(&new, "b/slot0", "new key").unwrap();
    assert_eq!(w.entry(2), ("b/slot0".to_string(), 0, "new key".to_string()));
    // and the generation-1 signature cannot be used again
    assert!(w.bind_gen(0, 1, &new, next).unwrap_err().contains("wrong generation"));
    // only the member's L1 key can move it: another member's signature is refused
    let hijack = bind_sig_gen(&w.l1[1], board, 0, 2, &pk_hex(&old));
    assert!(w.bind_gen(0, 2, &old, hijack).unwrap_err().contains("invalid binding signature"));
}
