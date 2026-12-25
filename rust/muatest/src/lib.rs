//! `muatest` — Unified deterministic Wasm test harness backed by `nfoldx/verivm`,
//! `nfoldx/veritrie`, and `nfoldx/veripack`.
//!
//! Replaces legacy `psitest` + `muabase_test` with float-free `wasmtime` + `wasmi`
//! oracle verification and verifiable COW-ART state root transitions.

use veripack::VeriPack;
use veritrie::{ArtRoot, CowArt, Merkleizer};
use verivm::{Digest32, ExecutionTraceV1, VeriVm, VeriVmError};

/// Deterministic in-memory test chain uniting `veritrie` state snapshots with `verivm` execution.
pub struct MuaTestChain {
    vm: VeriVm,
    art: CowArt,
    root: ArtRoot,
    block_num: u32,
}

impl MuaTestChain {
    pub fn new() -> Result<Self, VeriVmError> {
        Ok(Self {
            vm: VeriVm::new()?,
            art: CowArt::new(),
            root: ArtRoot::empty(),
            block_num: 0,
        })
    }

    pub fn block_num(&self) -> u32 {
        self.block_num
    }

    pub fn state_root(&self) -> Digest32 {
        Merkleizer::compute_root(&self.root)
    }

    pub fn put_veripack<T: VeriPack>(&mut self, key: &[u8], value: &T) {
        self.root = self.art.upsert_veripack(&self.root, key, value);
    }

    pub fn get_veripack<T: VeriPack>(&self, key: &[u8]) -> Option<Result<T, veripack::VeriPackError>> {
        self.art.get_veripack::<T>(&self.root, key)
    }

    /// Execute a deterministic Wasm action on both `wasmtime` (fast path) and `wasmi` (oracle),
    /// advance block height, and emit a replayable `verivm.trace.v1` witness.
    pub fn exec_verified_i32_pair(
        &mut self,
        wasm_bytes: &[u8],
        entrypoint: &str,
        arg0: i32,
        arg1: i32,
        fuel_limit: u64,
        result_key: &[u8],
    ) -> Result<ExecutionTraceV1, VeriVmError> {
        let pre_root = self.state_root();
        let tx_batch_root = verivm::sha256_bytes(result_key);

        // Execute and cross-verify against stock wasmi oracle
        let dry = self.vm.execute_and_verify_oracle(
            wasm_bytes,
            entrypoint,
            arg0,
            arg1,
            fuel_limit,
            pre_root,
            tx_batch_root,
            pre_root,
        )?;

        // Commit deterministic VeriPack result into veritrie
        self.put_veripack(result_key, &dry.result_i32);
        self.block_num += 1;
        let post_root = self.state_root();

        self.vm.execute_and_verify_oracle(
            wasm_bytes,
            entrypoint,
            arg0,
            arg1,
            fuel_limit,
            pre_root,
            tx_batch_root,
            post_root,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADD_WASM: &[u8] = &[
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
        0x03, 0x02, 0x01, 0x00,
        0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
        0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
    ];

    #[test]
    fn muatest_executes_wasm_with_oracle_and_commits_veripack_to_veritrie() {
        let mut chain = MuaTestChain::new().unwrap();
        let trace = chain
            .exec_verified_i32_pair(ADD_WASM, "add", 19, 23, 1_000, b"test/sum")
            .unwrap();
        assert_eq!(trace.result_i32, 42);
        assert_eq!(chain.block_num(), 1);
        assert_eq!(chain.get_veripack::<i32>(b"test/sum"), Some(Ok(42)));
        assert_ne!(trace.post_state_root, trace.pre_state_root);
        assert_eq!(trace.post_state_root, chain.state_root());
    }
}
