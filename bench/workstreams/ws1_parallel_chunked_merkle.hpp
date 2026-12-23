#pragma once

#include "bench_util.hpp"

#include <veritrie/chunked_merkle.hpp>

#include <openssl/evp.h>

#if defined(__AVX2__) || defined(__AVX512F__)
#include <immintrin.h>
#elif defined(__ARM_NEON)
#include <arm_neon.h>
#endif

#include <algorithm>
#include <array>
#include <atomic>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <functional>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

namespace muabase_bench::ws1
{
   using Digest256 = std::array<std::uint8_t, 32>;

   // Legacy per-call EVP_MD_CTX allocation baseline (fixed via TLS ctx in veritrie::detail::Sha256Hasher)
   inline Digest256 flat_sha256_evp_fresh(const std::byte* data, std::size_t len)
   {
      EVP_MD_CTX* ctx = ::EVP_MD_CTX_new();
      if (!ctx)
         throw std::runtime_error("EVP_MD_CTX_new failed");
      Digest256    out{};
      unsigned int out_len = 0;
      if (::EVP_DigestInit_ex(ctx, ::EVP_sha256(), nullptr) != 1 ||
          (len > 0 && ::EVP_DigestUpdate(ctx, data, len) != 1) ||
          ::EVP_DigestFinal_ex(ctx, out.data(), &out_len) != 1)
      {
         ::EVP_MD_CTX_free(ctx);
         throw std::runtime_error("EVP SHA-256 failed");
      }
      ::EVP_MD_CTX_free(ctx);
      return out;
   }

   // Optimized flat SHA-256 baseline reusing thread_local EVP_MD_CTX (eliminates malloc/free)
   inline Digest256 flat_sha256_evp_reused(const std::byte* data, std::size_t len)
   {
      struct ThreadCtx
      {
         EVP_MD_CTX* ctx = nullptr;
         ThreadCtx() : ctx(::EVP_MD_CTX_new())
         {
            if (!ctx)
               throw std::runtime_error("EVP_MD_CTX_new failed");
         }
         ~ThreadCtx()
         {
            if (ctx)
               ::EVP_MD_CTX_free(ctx);
         }
      };
      thread_local ThreadCtx tctx;
      Digest256              out{};
      unsigned int           out_len = 0;
      if (::EVP_DigestInit_ex(tctx.ctx, ::EVP_sha256(), nullptr) != 1 ||
          (len > 0 && ::EVP_DigestUpdate(tctx.ctx, data, len) != 1) ||
          ::EVP_DigestFinal_ex(tctx.ctx, out.data(), &out_len) != 1)
      {
         throw std::runtime_error("EVP SHA-256 reused failed");
      }
      return out;
   }

   inline constexpr std::array<std::uint32_t, 64> kSha256K = {
       0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
       0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
       0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
       0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
       0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
       0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
       0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
       0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
   };

   inline constexpr std::array<std::uint32_t, 8> kSha256IV = {
       0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
       0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u,
   };

#if defined(__AVX2__)
   inline __m256i rotr_avx2(__m256i x, int n) noexcept
   {
      return _mm256_or_si256(_mm256_srli_epi32(x, n), _mm256_slli_epi32(x, 32 - n));
   }

   // Computes SHA-256 simultaneously over 8 equal-length buffers in AVX2 8x32-bit SIMD lanes.
   inline void sha256_x8_avx2(const std::array<const std::byte*, 8>& ptrs,
                              std::size_t                           len,
                              std::array<Digest256, 8>&             outs)
   {
      __m256i state[8];
      for (int i = 0; i < 8; ++i)
         state[i] = _mm256_set1_epi32(static_cast<int>(kSha256IV[i]));

      const __m256i bswap_mask = _mm256_set_epi8(
          12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3,
          12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3);

      auto compress_block = [&](const std::array<const std::byte*, 8>& bptrs) noexcept
      {
         __m256i W[64];
         for (int g = 0; g < 4; ++g)
         {
            const int off = g * 16;
            auto load_pair = [&](int l) noexcept -> __m256i
            {
               const __m128i lo = _mm_loadu_si128(reinterpret_cast<const __m128i*>(bptrs[l] + off));
               const __m128i hi =
                   _mm_loadu_si128(reinterpret_cast<const __m128i*>(bptrs[l + 4] + off));
               return _mm256_shuffle_epi8(_mm256_set_m128i(hi, lo), bswap_mask);
            };
            const __m256i r0 = load_pair(0);
            const __m256i r1 = load_pair(1);
            const __m256i r2 = load_pair(2);
            const __m256i r3 = load_pair(3);

            const __m256i t0 = _mm256_unpacklo_epi32(r0, r1);
            const __m256i t1 = _mm256_unpacklo_epi32(r2, r3);
            const __m256i t2 = _mm256_unpackhi_epi32(r0, r1);
            const __m256i t3 = _mm256_unpackhi_epi32(r2, r3);

            W[g * 4 + 0] = _mm256_unpacklo_epi64(t0, t1);
            W[g * 4 + 1] = _mm256_unpackhi_epi64(t0, t1);
            W[g * 4 + 2] = _mm256_unpacklo_epi64(t2, t3);
            W[g * 4 + 3] = _mm256_unpackhi_epi64(t2, t3);
         }

         for (int t = 16; t < 64; ++t)
         {
            const __m256i w15 = W[t - 15];
            const __m256i s0  = _mm256_xor_si256(
                _mm256_xor_si256(rotr_avx2(w15, 7), rotr_avx2(w15, 18)),
                _mm256_srli_epi32(w15, 3));
            const __m256i w2 = W[t - 2];
            const __m256i s1 = _mm256_xor_si256(
                _mm256_xor_si256(rotr_avx2(w2, 17), rotr_avx2(w2, 19)),
                _mm256_srli_epi32(w2, 10));
            W[t] = _mm256_add_epi32(_mm256_add_epi32(W[t - 16], s0),
                                    _mm256_add_epi32(W[t - 7], s1));
         }

         __m256i a = state[0], b = state[1], c = state[2], d = state[3];
         __m256i e = state[4], f = state[5], g = state[6], h = state[7];

         for (int t = 0; t < 64; ++t)
         {
            const __m256i S1 = _mm256_xor_si256(
                _mm256_xor_si256(rotr_avx2(e, 6), rotr_avx2(e, 11)), rotr_avx2(e, 25));
            const __m256i ch =
                _mm256_xor_si256(_mm256_and_si256(e, f), _mm256_andnot_si256(e, g));
            const __m256i kv = _mm256_set1_epi32(static_cast<int>(kSha256K[t]));
            const __m256i temp1 = _mm256_add_epi32(
                _mm256_add_epi32(h, S1), _mm256_add_epi32(ch, _mm256_add_epi32(kv, W[t])));
            const __m256i S0 = _mm256_xor_si256(
                _mm256_xor_si256(rotr_avx2(a, 2), rotr_avx2(a, 13)), rotr_avx2(a, 22));
            const __m256i maj = _mm256_xor_si256(
                _mm256_xor_si256(_mm256_and_si256(a, b), _mm256_and_si256(a, c)),
                _mm256_and_si256(b, c));
            const __m256i temp2 = _mm256_add_epi32(S0, maj);

            h = g;
            g = f;
            f = e;
            e = _mm256_add_epi32(d, temp1);
            d = c;
            c = b;
            b = a;
            a = _mm256_add_epi32(temp1, temp2);
         }

         state[0] = _mm256_add_epi32(state[0], a);
         state[1] = _mm256_add_epi32(state[1], b);
         state[2] = _mm256_add_epi32(state[2], c);
         state[3] = _mm256_add_epi32(state[3], d);
         state[4] = _mm256_add_epi32(state[4], e);
         state[5] = _mm256_add_epi32(state[5], f);
         state[6] = _mm256_add_epi32(state[6], g);
         state[7] = _mm256_add_epi32(state[7], h);
      };

      const std::size_t full_blocks = len / 64;
      for (std::size_t blk = 0; blk < full_blocks; ++blk)
      {
         std::array<const std::byte*, 8> bptrs{};
         const std::size_t               off = blk * 64;
         for (int l = 0; l < 8; ++l)
            bptrs[l] = ptrs[l] + off;
         compress_block(bptrs);
      }

      // Pad remainder (1 or 2 blocks per lane)
      const std::size_t rem          = len - full_blocks * 64;
      const std::size_t tail_blocks  = (rem + 1 + 8 <= 64) ? 1 : 2;
      const std::uint64_t bit_len    = static_cast<std::uint64_t>(len) * 8ull;
      alignas(32) std::byte tail[8][128]{};
      for (int l = 0; l < 8; ++l)
      {
         if (rem > 0)
            std::memcpy(tail[l], ptrs[l] + full_blocks * 64, rem);
         tail[l][rem] = std::byte{0x80};
         const std::size_t len_off = tail_blocks * 64 - 8;
         for (int b = 0; b < 8; ++b)
            tail[l][len_off + b] = static_cast<std::byte>((bit_len >> ((7 - b) * 8)) & 0xFFu);
      }

      for (std::size_t tb = 0; tb < tail_blocks; ++tb)
      {
         std::array<const std::byte*, 8> bptrs{};
         for (int l = 0; l < 8; ++l)
            bptrs[l] = tail[l] + tb * 64;
         compress_block(bptrs);
      }

      alignas(32) std::uint32_t out_words[8][8]{};
      for (int j = 0; j < 8; ++j)
      {
         const __m256i be = _mm256_shuffle_epi8(state[j], bswap_mask);
         _mm256_store_si256(reinterpret_cast<__m256i*>(out_words[j]), be);
      }
      for (int l = 0; l < 8; ++l)
      {
         for (int j = 0; j < 8; ++j)
            std::memcpy(outs[l].data() + j * 4, &out_words[j][l], 4);
      }
   }
#endif

   inline void hash_8_chunks_simd(const std::array<const std::byte*, 8>& ptrs,
                                  std::size_t                           len,
                                  bool                                  use_simd,
                                  std::array<Digest256, 8>&             outs)
   {
#if defined(__AVX2__)
      if (use_simd)
      {
         sha256_x8_avx2(ptrs, len, outs);
         return;
      }
#elif defined(__ARM_NEON)
      // Dispatch hook for NEON sha256 multi-buffer on ARM64 targets
#endif
      (void)use_simd;
      for (int l = 0; l < 8; ++l)
         outs[l] = flat_sha256_evp_reused(ptrs[l], len);
   }

   class WorkerPool
   {
     public:
      explicit WorkerPool(std::size_t num_threads)
      {
         num_threads = std::max<std::size_t>(1, num_threads);
         if (num_threads == 1)
            return;
         _threads.reserve(num_threads - 1);
         for (std::size_t i = 0; i < num_threads - 1; ++i)
         {
            _threads.emplace_back([this] { worker_loop(); });
         }
      }

      ~WorkerPool()
      {
         {
            std::lock_guard lk{_mtx};
            _stop = true;
         }
         _cv_work.notify_all();
         for (auto& t : _threads)
            t.join();
      }

      std::size_t thread_count() const noexcept { return _threads.size() + 1; }

      template <typename Fn>
      void parallel_for_chunks(std::size_t num_items, std::size_t grain, Fn&& fn)
      {
         if (_threads.empty() || num_items <= grain)
         {
            for (std::size_t i = 0; i < num_items; i += grain)
               fn(i, std::min(i + grain, num_items));
            return;
         }

         std::atomic<std::size_t> next_idx{0};
         auto                     run_range = [&]()
         {
            while (true)
            {
               const std::size_t start = next_idx.fetch_add(grain, std::memory_order_relaxed);
               if (start >= num_items)
                  break;
               fn(start, std::min(start + grain, num_items));
            }
         };

         {
            std::lock_guard lk{_mtx};
            _current_task = &run_range;
            _task_fn      = [](void* p) { (*static_cast<decltype(run_range)*>(p))(); };
            _active       = _threads.size();
            ++_epoch;
         }
         _cv_work.notify_all();

         // Calling thread also participates as worker #0
         run_range();

         std::unique_lock lk{_mtx};
         _cv_done.wait(lk, [&] { return _active == 0; });
         _current_task = nullptr;
         _task_fn      = nullptr;
      }

     private:
      void worker_loop()
      {
         std::uint64_t seen_epoch = 0;
         while (true)
         {
            void* task_ptr = nullptr;
            void (*task_exec)(void*) = nullptr;
            {
               std::unique_lock lk{_mtx};
               _cv_work.wait(lk, [&] { return _stop || _epoch != seen_epoch; });
               if (_stop)
                  return;
               seen_epoch = _epoch;
               task_ptr   = _current_task;
               task_exec  = _task_fn;
            }
            if (task_exec && task_ptr)
               task_exec(task_ptr);

            std::lock_guard lk{_mtx};
            if (--_active == 0)
               _cv_done.notify_one();
         }
      }

      std::vector<std::thread> _threads;
      std::mutex               _mtx;
      std::condition_variable  _cv_work;
      std::condition_variable  _cv_done;
      bool                     _stop         = false;
      std::uint64_t            _epoch        = 0;
      std::size_t              _active       = 0;
      void*                    _current_task = nullptr;
      void (*_task_fn)(void*)                = nullptr;
   };

   struct ChunkedMerkleTree
   {
      std::size_t            total_bytes    = 0;
      std::size_t            chunk_bytes    = 0;
      Digest256              root{};
      std::vector<Digest256> leaf_hashes;
      std::vector<Digest256> internal_hashes;  // level-by-level binary Merkle parents
      std::size_t            metadata_bytes = 0;
   };

   inline Digest256 hash_merkle_pair(std::uint32_t level, const Digest256& lhs, const Digest256& rhs)
   {
      std::array<std::byte, 1 + 4 + 32 + 32> buf{};
      buf[0] = std::byte{0x11};
      std::memcpy(buf.data() + 1, &level, 4);
      std::memcpy(buf.data() + 5, lhs.data(), 32);
      std::memcpy(buf.data() + 37, rhs.data(), 32);
      return flat_sha256_evp_reused(buf.data(), buf.size());
   }

   inline Digest256 hash_tree_root_envelope(std::uint64_t    total_bytes,
                                            std::uint32_t    chunk_bytes,
                                            const Digest256& top)
   {
      std::array<std::byte, 1 + 8 + 4 + 32> buf{};
      buf[0] = std::byte{0x12};
      std::memcpy(buf.data() + 1, &total_bytes, 8);
      std::memcpy(buf.data() + 9, &chunk_bytes, 4);
      std::memcpy(buf.data() + 13, top.data(), 32);
      return flat_sha256_evp_reused(buf.data(), buf.size());
   }

   inline ChunkedMerkleTree build_chunked_merkle(const std::byte* data,
                                                 std::size_t      len,
                                                 std::size_t      chunk_bytes,
                                                 WorkerPool&      pool,
                                                 bool             use_simd)
   {
      ChunkedMerkleTree tree;
      tree.total_bytes = len;
      tree.chunk_bytes = chunk_bytes;
      const std::size_t num_chunks =
          len == 0 ? 1 : (len + chunk_bytes - 1) / chunk_bytes;
      tree.leaf_hashes.resize(num_chunks);

      const std::size_t full_chunks = len / chunk_bytes;
      const std::size_t rem_bytes   = len - full_chunks * chunk_bytes;

      // Dispatch groups of 8 full equal-length chunks so SIMD fills all 8 AVX2 lanes
      const std::size_t num_simd_batches = full_chunks / 8;
      pool.parallel_for_chunks(
          num_simd_batches, 1,
          [&](std::size_t b_begin, std::size_t b_end)
          {
             for (std::size_t b = b_begin; b < b_end; ++b)
             {
                const std::size_t             c0 = b * 8;
                std::array<const std::byte*, 8> ptrs{};
                for (int l = 0; l < 8; ++l)
                   ptrs[l] = data + (c0 + l) * chunk_bytes;
                std::array<Digest256, 8> outs{};
                hash_8_chunks_simd(ptrs, chunk_bytes, use_simd, outs);
                for (int l = 0; l < 8; ++l)
                   tree.leaf_hashes[c0 + l] = outs[l];
             }
          });

      // Tail full chunks (< 8)
      const std::size_t tail_start = num_simd_batches * 8;
      if (use_simd && (full_chunks - tail_start) >= 2)
      {
         std::array<const std::byte*, 8> ptrs{};
         const std::size_t               cnt = full_chunks - tail_start;
         for (int l = 0; l < 8; ++l)
            ptrs[l] = data + (tail_start + std::min<std::size_t>(l, cnt - 1)) * chunk_bytes;
         std::array<Digest256, 8> outs{};
         hash_8_chunks_simd(ptrs, chunk_bytes, true, outs);
         for (std::size_t l = 0; l < cnt; ++l)
            tree.leaf_hashes[tail_start + l] = outs[l];
      }
      else
      {
         for (std::size_t c = tail_start; c < full_chunks; ++c)
            tree.leaf_hashes[c] = flat_sha256_evp_reused(data + c * chunk_bytes, chunk_bytes);
      }

      if (len == 0)
      {
         tree.leaf_hashes[0] = flat_sha256_evp_reused(nullptr, 0);
      }
      else if (rem_bytes > 0)
      {
         tree.leaf_hashes[full_chunks] =
             flat_sha256_evp_reused(data + full_chunks * chunk_bytes, rem_bytes);
      }

      // Reduce binary Merkle tree bottom-up
      std::vector<Digest256> level = tree.leaf_hashes;
      std::uint32_t          lvl   = 0;
      while (level.size() > 1)
      {
         const std::size_t      next_cnt = (level.size() + 1) / 2;
         std::vector<Digest256> next(next_cnt);
         for (std::size_t i = 0; i < next_cnt; ++i)
         {
            const Digest256& lhs = level[i * 2];
            const Digest256& rhs = (i * 2 + 1 < level.size()) ? level[i * 2 + 1] : lhs;
            next[i]              = hash_merkle_pair(lvl, lhs, rhs);
         }
         tree.internal_hashes.insert(tree.internal_hashes.end(), next.begin(), next.end());
         level = std::move(next);
         ++lvl;
      }

      tree.root = hash_tree_root_envelope(len, static_cast<std::uint32_t>(chunk_bytes), level[0]);
      tree.metadata_bytes = (tree.leaf_hashes.size() + tree.internal_hashes.size() + 1) * 32 + 16;
      return tree;
   }

   struct DeltaSyncReport
   {
      std::size_t total_chunks        = 0;
      std::size_t dirty_chunks        = 0;
      std::size_t metadata_bytes      = 0;
      std::size_t delta_payload_bytes = 0;
      std::size_t delta_total_bytes   = 0;
      double      bandwidth_savings_pct = 0.0;
      double      rehash_ns           = 0.0;
   };

   inline DeltaSyncReport evaluate_delta_sync(const ChunkedMerkleTree& old_tree,
                                              const std::byte*         new_data,
                                              std::size_t              new_len,
                                              WorkerPool&              pool,
                                              bool                     use_simd)
   {
      const auto t0 = Clock::now();
      ChunkedMerkleTree new_tree =
          build_chunked_merkle(new_data, new_len, old_tree.chunk_bytes, pool, use_simd);
      const auto t1 = Clock::now();

      std::size_t dirty_chunks        = 0;
      std::size_t delta_payload_bytes = 0;
      for (std::size_t i = 0; i < new_tree.leaf_hashes.size(); ++i)
      {
         const bool changed = (i >= old_tree.leaf_hashes.size()) ||
                              (new_tree.leaf_hashes[i] != old_tree.leaf_hashes[i]);
         if (changed)
         {
            ++dirty_chunks;
            const std::size_t off = i * new_tree.chunk_bytes;
            const std::size_t csz = std::min(new_tree.chunk_bytes, new_len - off);
            delta_payload_bytes += csz;
         }
      }

      // Metadata exchanged = manifest of leaf hashes + dirty chunk indices
      const std::size_t meta_xchg = new_tree.leaf_hashes.size() * 32 + dirty_chunks * 4;
      const std::size_t total_tx  = meta_xchg + delta_payload_bytes;
      const double      savings =
          new_len > 0 ? (1.0 - static_cast<double>(total_tx) / static_cast<double>(new_len)) * 100.0
                      : 0.0;

      return DeltaSyncReport{
          .total_chunks          = new_tree.leaf_hashes.size(),
          .dirty_chunks          = dirty_chunks,
          .metadata_bytes        = meta_xchg,
          .delta_payload_bytes   = delta_payload_bytes,
          .delta_total_bytes     = total_tx,
          .bandwidth_savings_pct = savings,
          .rehash_ns             = ns_between(t0, t1),
      };
   }

   inline bool self_test()
   {
#if defined(__AVX2__)
      const std::array<std::size_t, 12> test_lens = {
          0, 1, 55, 56, 63, 64, 65, 127, 128, 4096, 131072, 2097152};
      for (std::size_t len : test_lens)
      {
         std::array<std::vector<std::byte>, 8> bufs;
         std::array<const std::byte*, 8>       ptrs{};
         for (int l = 0; l < 8; ++l)
         {
            bufs[l] = make_pattern_bytes(len, 1000ull + l * 97 + len);
            ptrs[l] = bufs[l].data();
         }
         std::array<Digest256, 8> avx_out{};
         sha256_x8_avx2(ptrs, len, avx_out);
         for (int l = 0; l < 8; ++l)
         {
            Digest256 ref = flat_sha256_evp_reused(ptrs[l], len);
            if (avx_out[l] != ref)
               return false;
         }
      }
#endif
      // Verify determinism across thread counts & scalar vs AVX2
      auto       blob = make_pattern_bytes(2 * 1024 * 1024 + 137, 0xABCD1234ull);
      WorkerPool p1(1), p4(4);
      auto       t_scalar = build_chunked_merkle(blob.data(), blob.size(), 131072, p1, false);
      auto       t_simd   = build_chunked_merkle(blob.data(), blob.size(), 131072, p4, true);
      if (t_scalar.root != t_simd.root || t_scalar.leaf_hashes != t_simd.leaf_hashes)
         return false;

      // Mutate 1 chunk and verify delta sync detects exactly 1 dirty chunk
      auto blob2 = blob;
      blob2[500'000] ^= std::byte{0xFF};
      auto delta = evaluate_delta_sync(t_simd, blob2.data(), blob2.size(), p4, true);
      if (delta.dirty_chunks != 1)
         return false;

      // Verify production veritrie::compute_snapshot_manifest + plan_snapshot_delta
      const veritrie::ChunkedMerkleConfig prod_cfg{};
      auto small_manifest = veritrie::compute_snapshot_manifest(
          std::span<const std::byte>(blob.data(), 4096), prod_cfg);
      if (small_manifest.strategy != veritrie::SnapshotHashStrategy::FlatSha256 ||
          !veritrie::verify_snapshot_manifest(
              std::span<const std::byte>(blob.data(), 4096), small_manifest))
      {
         return false;
      }

      auto m1 = veritrie::compute_snapshot_manifest(blob, prod_cfg);
      auto m2 = veritrie::compute_snapshot_manifest(blob2, prod_cfg);
      if (m1.strategy != veritrie::SnapshotHashStrategy::ChunkedTree ||
          !veritrie::verify_snapshot_manifest(blob, m1) ||
          !veritrie::verify_snapshot_manifest(blob2, m2))
      {
         return false;
      }
      auto plan = veritrie::plan_snapshot_delta(m1, m2, prod_cfg);
      if (!plan.use_delta_sync || plan.dirty_chunk_indices.size() != 1 ||
          plan.wire_bytes >= plan.full_bytes)
      {
         return false;
      }
      return true;
   }
}  // namespace muabase_bench::ws1
