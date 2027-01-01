"""Microbenchmark measuring in-process PyO3 FFI overhead for VeriPack, VeriVM, and VeriTrie."""

import time
import nfoldx_core as nf

ADD_WASM = (
    b"\x00asm\x01\x00\x00\x00"
    b"\x01\x07\x01\x60\x02\x7f\x7f\x01\x7f"
    b"\x03\x02\x01\x00"
    b"\x07\x07\x01\x03add\x00\x00"
    b"\x0a\x09\x01\x07\x00\x20\x00\x20\x01\x6a\x0b"
)


def main() -> None:
    # 1. VeriTrie O(1) COW fork FFI latency
    art = nf.CowArt()
    for i in range(1000):
        art.put(f"k/{i:06d}".encode(), f"v/{i:06d}".encode())

    n_forks = 200_000
    t0 = time.perf_counter_ns()
    for _ in range(n_forks):
        _ = art.fork()
    fork_ns = (time.perf_counter_ns() - t0) / n_forks

    # 2. VeriPack frame encode + decode FFI latency
    fields = [b"op", b"acct/alice", b"1000000", b"\xab" * 32]
    n_vp = 100_000
    t0 = time.perf_counter_ns()
    for _ in range(n_vp):
        raw = nf.encode_veripack_frame(fields)
        _ = nf.decode_veripack_frame(raw)
    vp_ns = (time.perf_counter_ns() - t0) / n_vp

    # 3. VeriPack RedactedMultiproof verify FFI latency
    chunks = [nf.hash_field_bytes(f"f-{i}".encode()) for i in range(8)]
    root = nf.merkleize_chunks(chunks)
    proof = nf.build_redacted_multiproof(chunks, [0, 3, 7])
    n_mp = 20_000
    t0 = time.perf_counter_ns()
    for _ in range(n_mp):
        assert proof.verify(root)
    mp_us = (time.perf_counter_ns() - t0) / n_mp / 1000.0

    # 4. VeriVM single-call and batched pooled execution from Python
    vm = nf.VeriVm()
    pool = nf.LanePool(8, 2)
    # Warm module + stateless instance pool
    vm.execute_pooled_i32_pair(pool, ADD_WASM, "add", 1, 2)

    n_vm = 20_000
    t0 = time.perf_counter_ns()
    for i in range(n_vm):
        vm.execute_pooled_i32_pair(pool, ADD_WASM, "add", i, 1)
    vm_single_us = (time.perf_counter_ns() - t0) / n_vm / 1000.0

    pairs = [(i, 1) for i in range(10_000)]
    t0 = time.perf_counter_ns()
    vm.execute_batch_i32_pair(pool, ADD_WASM, "add", pairs)
    vm_batch_us = (time.perf_counter_ns() - t0) / len(pairs) / 1000.0

    print(f"nfoldx_core PyO3 FFI Benchmark:")
    print(f"  VeriTrie CowArt.fork()           : {fork_ns:.1f} ns/op (< 1 us FFI)")
    print(f"  VeriPack frame encode+decode     : {vp_ns:.1f} ns/op")
    print(f"  VeriPack RedactedMultiproof.verify: {mp_us:.3f} us/op")
    print(f"  VeriVM execute_pooled_i32_pair   : {vm_single_us:.3f} us/op ({1_000_000.0 / vm_single_us:,.0f} ops/s)")
    print(f"  VeriVM execute_batch_i32_pair    : {vm_batch_us:.3f} us/op ({1_000_000.0 / vm_batch_us:,.0f} ops/s)")


if __name__ == "__main__":
    main()
