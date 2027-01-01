import struct
import threading
import unittest

import nfoldx_core as nf

# Minimal deterministic Wasm module: (func (export "add") (param i32 i32) (result i32) local.get 0 local.get 1 i32.add)
ADD_WASM = (
    b"\x00asm\x01\x00\x00\x00"
    b"\x01\x07\x01\x60\x02\x7f\x7f\x01\x7f"
    b"\x03\x02\x01\x00"
    b"\x07\x07\x01\x03add\x00\x00"
    b"\x0a\x09\x01\x07\x00\x20\x00\x20\x01\x6a\x0b"
)


class TestNfoldxCore(unittest.TestCase):
    def test_veripack_frame_and_redacted_multiproof(self) -> None:
        fields = [b"alpha", b"", b"\x00\x01\x02\x03", b"omega"]
        frame = nf.encode_veripack_frame(fields)
        self.assertEqual(nf.decode_veripack_frame(frame), fields)
        with self.assertRaises(ValueError):
            nf.decode_veripack_frame(frame + b"\x00")

        chunks = [nf.hash_field_bytes(f"field-{i}".encode()) for i in range(8)]
        root = nf.merkleize_chunks(chunks)
        self.assertEqual(len(root), 32)

        proof = nf.build_redacted_multiproof(chunks, [0, 3, 7])
        self.assertEqual(len(proof.revealed), 3)
        self.assertTrue(proof.verify(root))
        self.assertTrue(nf.verify_redacted_multiproof(proof, root))

        tampered_root = bytes([root[0] ^ 0xFF]) + root[1:]
        self.assertFalse(proof.verify(tampered_root))

    def test_verivm_lane_pool_modes_and_multithreaded_gil_release(self) -> None:
        vm = nf.VeriVm()
        pool = nf.LanePool(4, 2)

        fast = vm.execute_pooled_i32_pair(
            pool, ADD_WASM, "add", 19, 23, lane="standard", mode="fast"
        )
        self.assertEqual(fast.result_i32, 42)
        self.assertFalse(fast.oracle_verified)
        self.assertEqual(len(fast.trace_commitment), 32)

        strict = vm.execute_pooled_i32_pair(
            pool,
            ADD_WASM,
            "add",
            19,
            23,
            lane="exit_critical",
            mode="dual_oracle_strict",
        )
        self.assertEqual(strict.result_i32, 42)
        self.assertTrue(strict.oracle_verified)
        self.assertEqual(strict.trace_commitment, fast.trace_commitment)

        batch = vm.execute_batch_i32_pair(
            pool,
            ADD_WASM,
            "add",
            [(i, i * 2) for i in range(16)],
            lane="standard",
            mode="sampled_oracle",
            sample_every=4,
        )
        self.assertEqual([o.result_i32 for o in batch], [i * 3 for i in range(16)])
        self.assertEqual([o.oracle_verified for o in batch], [i % 4 == 0 for i in range(16)])

        # Multi-threaded concurrent execution verifies GIL release + disjoint pool safety
        errors = []

        def worker(tid: int) -> None:
            try:
                for i in range(50):
                    out = vm.execute_pooled_i32_pair(
                        pool,
                        ADD_WASM,
                        "add",
                        tid,
                        i,
                        lane="exit_critical" if tid == 0 else "standard",
                        mode="fast",
                    )
                    if out.result_i32 != tid + i:
                        raise AssertionError(f"mismatch: {out.result_i32} != {tid + i}")
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(t,)) for t in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        self.assertEqual(pool.active_counts(), (0, 0))

    def test_veritrie_cow_fork_delta_overlay_and_offline_proofs(self) -> None:
        base = nf.CowArt()
        base.put(b"acct/alice", b"1000")
        base.put(b"acct/bob", b"2000")
        base_root = base.root_hash()

        # O(1) persistent fork does not mutate base
        branch = base.fork()
        branch.put(b"acct/alice", b"1500")
        branch.put(b"acct/carol", b"500")
        self.assertEqual(base.get(b"acct/alice"), b"1000")
        self.assertIsNone(base.get(b"acct/carol"))
        self.assertEqual(branch.get(b"acct/alice"), b"1500")
        self.assertEqual(base.root_hash(), base_root)
        self.assertNotEqual(branch.root_hash(), base_root)

        # Offline StateProof (inclusion + redacted + non-inclusion)
        inc = branch.prove_state(b"acct/alice", block_num=2)
        self.assertTrue(inc.is_inclusion)
        self.assertFalse(inc.value_redacted)
        self.assertEqual(inc.value, b"1500")
        self.assertTrue(inc.verify())
        self.assertIn("veritrie.state_proof.v1", inc.to_json())

        redacted = branch.prove_state(b"acct/alice", block_num=2, redact_value=True)
        self.assertTrue(redacted.is_inclusion)
        self.assertTrue(redacted.value_redacted)
        self.assertEqual(redacted.value, b"")
        self.assertTrue(redacted.verify())

        non_inc = branch.prove_state(b"acct/missing", block_num=2)
        self.assertFalse(non_inc.is_inclusion)
        self.assertTrue(non_inc.verify())

        # Offline DiffProof between base and branch
        diff = base.diff_proof(branch, block_num=2)
        self.assertEqual(diff.pre_state_root, base_root)
        self.assertEqual(diff.post_state_root, branch.root_hash())
        self.assertEqual(diff.mutation_count, 2)
        self.assertTrue(diff.verify())
        self.assertIn("veritrie.diff_proof.v1", diff.to_json())

        # DeltaOverlay nested marks + rollback + commit
        overlay = nf.DeltaOverlay(quota_bytes=4096)
        overlay.put(b"acct/alice", b"1111")
        m1 = overlay.mark()
        overlay.put(b"acct/bob", b"9999")
        self.assertEqual(overlay.get(base, b"acct/bob"), b"9999")
        overlay.rollback_to(m1)
        self.assertEqual(overlay.get(base, b"acct/bob"), b"2000")
        self.assertEqual(overlay.get(base, b"acct/alice"), b"1111")

        committed = overlay.commit_to(base)
        self.assertEqual(committed.get(b"acct/alice"), b"1111")
        self.assertEqual(committed.get(b"acct/bob"), b"2000")
        self.assertEqual(base.get(b"acct/alice"), b"1000")


if __name__ == "__main__":
    unittest.main()
