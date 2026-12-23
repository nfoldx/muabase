#include "bench_util.hpp"
#include "ws1_parallel_chunked_merkle.hpp"
#include "ws2_pinned_speculative_handle.hpp"
#include "ws3_dual_tier_dax.hpp"
#include "ws4_egress_ring_group_commit.hpp"

#include <veritrie/chunked_merkle.hpp>
#include <veritrie/cow_art.hpp>
#include <veritrie/dax_extent.hpp>
#include <veritrie/dwal.hpp>
#include <veritrie/pinned_handle.hpp>
#include <veritrie/proof.hpp>
#include <veritrie/sal.hpp>
#include <veritrie/store.hpp>
#include <veritrie/tx_session.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <iomanip>
#include <iostream>
#include <memory>
#include <mutex>
#include <random>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

using namespace muabase_bench;

namespace
{
   inline std::span<const char> as_cspan(std::span<const std::byte> b) noexcept
   {
      return {reinterpret_cast<const char*>(b.data()), b.size()};
   }

   inline std::uint64_t xorshift64(std::uint64_t& x) noexcept
   {
      x ^= x << 13;
      x ^= x >> 7;
      x ^= x << 17;
      return x;
   }

   // =========================================================================
   // WS1 Benchmarks
   // =========================================================================

   struct Ws1Row
   {
      std::string  mode;
      std::size_t  payload_bytes  = 0;
      std::size_t  chunk_bytes    = 0;
      std::size_t  threads        = 1;
      std::size_t  metadata_bytes = 0;
      LatencyStats stats;
   };

   std::string run_ws1_json()
   {
      std::vector<Ws1Row>                                    payload_rows;
      const std::vector<std::pair<std::size_t, std::size_t>> sizes_iters = {
          {256, 2000},
          {4096, 1500},
          {32768, 500},
          {65536, 400},
          {262144, 200},
          {1048576, 80},
          {16777216, 16},
          {67108864, 8},
      };

      ws1::WorkerPool       pool1(1), pool4(4);
      volatile std::uint8_t sink = 0;

      for (const auto& [sz, iters] : sizes_iters)
      {
         auto buf = make_pattern_bytes(sz, 0x12345678ull ^ sz);

         // 1. Legacy per-call EVP allocation baseline
         {
            for (std::size_t w = 0; w < 2; ++w)
               sink ^= ws1::flat_sha256_evp_fresh(buf.data(), buf.size())[0];
            std::vector<double> lats;
            lats.reserve(iters);
            const auto t_wall0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       d  = ws1::flat_sha256_evp_fresh(buf.data(), buf.size());
               const auto t1 = Clock::now();
               sink ^= d[0];
               lats.push_back(ns_between(t0, t1));
            }
            const auto t_wall1 = Clock::now();
            payload_rows.push_back(Ws1Row{"flat_evp_fresh", sz, 0, 1, 32,
                                          compute_latency_stats(lats, ns_between(t_wall0, t_wall1))});
         }

         // 2. Flat EVP reused (matches veritrie::detail::Sha256Hasher TLS ctx)
         {
            for (std::size_t w = 0; w < 2; ++w)
               sink ^= ws1::flat_sha256_evp_reused(buf.data(), buf.size())[0];
            std::vector<double> lats;
            lats.reserve(iters);
            const auto t_wall0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       d  = ws1::flat_sha256_evp_reused(buf.data(), buf.size());
               const auto t1 = Clock::now();
               sink ^= d[0];
               lats.push_back(ns_between(t0, t1));
            }
            const auto t_wall1 = Clock::now();
            payload_rows.push_back(Ws1Row{"flat_evp_reused", sz, 0, 1, 32,
                                          compute_latency_stats(lats, ns_between(t_wall0, t_wall1))});
         }

         // 3. Chunked 128 KiB scalar 1T
         {
            std::vector<double> lats;
            lats.reserve(iters);
            std::size_t meta    = 0;
            const auto  t_wall0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       tr = ws1::build_chunked_merkle(buf.data(), buf.size(), 131072, pool1, false);
               const auto t1 = Clock::now();
               sink ^= tr.root[0];
               meta = tr.metadata_bytes;
               lats.push_back(ns_between(t0, t1));
            }
            const auto t_wall1 = Clock::now();
            payload_rows.push_back(Ws1Row{"chunked_128k_scalar", sz, 131072, 1, meta,
                                          compute_latency_stats(lats, ns_between(t_wall0, t_wall1))});
         }

         // 4. Chunked 128 KiB AVX2 4T
         {
            std::vector<double> lats;
            lats.reserve(iters);
            std::size_t meta    = 0;
            const auto  t_wall0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       tr = ws1::build_chunked_merkle(buf.data(), buf.size(), 131072, pool4, true);
               const auto t1 = Clock::now();
               sink ^= tr.root[0];
               meta = tr.metadata_bytes;
               lats.push_back(ns_between(t0, t1));
            }
            const auto t_wall1 = Clock::now();
            payload_rows.push_back(Ws1Row{"chunked_128k_avx2", sz, 131072, 4, meta,
                                          compute_latency_stats(lats, ns_between(t_wall0, t_wall1))});
         }

         // 5. Chunked 2 MiB AVX2 4T
         {
            std::vector<double> lats;
            lats.reserve(iters);
            std::size_t meta    = 0;
            const auto  t_wall0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       tr = ws1::build_chunked_merkle(buf.data(), buf.size(), 2097152, pool4, true);
               const auto t1 = Clock::now();
               sink ^= tr.root[0];
               meta = tr.metadata_bytes;
               lats.push_back(ns_between(t0, t1));
            }
            const auto t_wall1 = Clock::now();
            payload_rows.push_back(Ws1Row{"chunked_2m_avx2", sz, 2097152, 4, meta,
                                          compute_latency_stats(lats, ns_between(t_wall0, t_wall1))});
         }

         // 6. Production veritrie::compute_snapshot_manifest (size-gated 512 KiB threshold)
         {
            const veritrie::ChunkedMerkleConfig prod_cfg{};
            std::vector<double>                  lats;
            lats.reserve(iters);
            std::size_t meta    = 0;
            std::size_t cbytes  = 0;
            const auto  t_wall0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       m  = veritrie::compute_snapshot_manifest(buf, prod_cfg);
               const auto t1 = Clock::now();
               sink ^= m.root[0];
               meta   = m.metadata_bytes();
               cbytes = m.chunk_bytes;
               lats.push_back(ns_between(t0, t1));
            }
            const auto t_wall1 = Clock::now();
            payload_rows.push_back(
                Ws1Row{"veritrie_snapshot_manifest", sz, cbytes, prod_cfg.worker_threads, meta,
                       compute_latency_stats(lats, ns_between(t_wall0, t_wall1))});
         }
      }

      struct ScaleRow
      {
         std::string  mode;
         std::size_t  threads = 1;
         LatencyStats stats;
         double       mb_per_sec = 0.0;
      };
      std::vector<ScaleRow> scale_rows;
      auto                  snap64 = make_pattern_bytes(64 * 1024 * 1024, 0xCAFEBABEull);
      for (std::size_t chunk_sz : {std::size_t(131072), std::size_t(2097152)})
      {
         const std::string tag = (chunk_sz == 131072) ? "snap64m_128k_avx2" : "snap64m_2m_avx2";
         for (std::size_t th :
              {std::size_t(1), std::size_t(2), std::size_t(4), std::size_t(8), std::size_t(16)})
         {
            ws1::WorkerPool     pool(th);
            std::vector<double> lats;
            const std::size_t   iters = 8;
            lats.reserve(iters);
            (void)ws1::build_chunked_merkle(snap64.data(), snap64.size(), chunk_sz, pool, true);
            const auto t_w0 = Clock::now();
            for (std::size_t i = 0; i < iters; ++i)
            {
               const auto t0 = Clock::now();
               auto       tr = ws1::build_chunked_merkle(snap64.data(), snap64.size(), chunk_sz, pool, true);
               const auto t1 = Clock::now();
               sink ^= tr.root[0];
               lats.push_back(ns_between(t0, t1));
            }
            const auto   t_w1 = Clock::now();
            auto         st   = compute_latency_stats(lats, ns_between(t_w0, t_w1));
            const double mbps = (64.0 * static_cast<double>(iters)) / (st.total_ns / 1e9);
            scale_rows.push_back(ScaleRow{tag, th, st, mbps});
         }
      }

      struct DeltaRow
      {
         std::size_t          payload_bytes = 0;
         std::size_t          chunk_bytes   = 0;
         double               dirty_pct     = 0.0;
         ws1::DeltaSyncReport rep;
      };
      std::vector<DeltaRow> delta_rows;
      auto                  run_delta_suite = [&](std::size_t len, std::size_t chunk_sz)
      {
         auto              base     = make_pattern_bytes(len, 0x5555ull ^ len);
         auto              old_tree = ws1::build_chunked_merkle(base.data(), base.size(), chunk_sz, pool4, true);
         const std::size_t total_chunks = old_tree.leaf_hashes.size();
         for (double pct : {1.0, 5.0, 10.0, 25.0, 50.0})
         {
            auto        mut = base;
            std::size_t cnt = std::max<std::size_t>(
                1, static_cast<std::size_t>(std::llround(static_cast<double>(total_chunks) * pct / 100.0)));
            cnt = std::min(cnt, total_chunks);
            for (std::size_t c = 0; c < cnt; ++c)
            {
               const std::size_t idx = (c * total_chunks / cnt) * chunk_sz;
               if (idx < mut.size())
                  mut[idx] ^= std::byte{0xAA};
            }
            auto rep = ws1::evaluate_delta_sync(old_tree, mut.data(), mut.size(), pool4, true);
            delta_rows.push_back(DeltaRow{len, chunk_sz, pct, rep});
         }
      };
      run_delta_suite(1 * 1024 * 1024, 4096);
      run_delta_suite(1 * 1024 * 1024, 131072);
      run_delta_suite(64 * 1024 * 1024, 131072);
      run_delta_suite(64 * 1024 * 1024, 2097152);

      auto find_mbps = [&](std::string_view m, std::size_t th) -> double
      {
         for (const auto& r : scale_rows)
            if (r.mode == m && r.threads == th)
               return r.mb_per_sec;
         return 0.0;
      };
      auto usl_128k = fit_usl_1_2_4(find_mbps("snap64m_128k_avx2", 1),
                                    find_mbps("snap64m_128k_avx2", 2),
                                    find_mbps("snap64m_128k_avx2", 4));
      auto usl_2m   = fit_usl_1_2_4(find_mbps("snap64m_2m_avx2", 1),
                                    find_mbps("snap64m_2m_avx2", 2),
                                    find_mbps("snap64m_2m_avx2", 4));
      (void)sink;

      std::ostringstream oss;
      oss << "{\n  \"payload_sweep\": [\n";
      for (std::size_t i = 0; i < payload_rows.size(); ++i)
      {
         const auto& r = payload_rows[i];
         oss << "    {\"mode\":\"" << r.mode << "\",\"payload_bytes\":" << r.payload_bytes
             << ",\"chunk_bytes\":" << r.chunk_bytes << ",\"threads\":" << r.threads
             << ",\"metadata_bytes\":" << r.metadata_bytes
             << ",\"stats\":" << format_latency_json(r.stats) << "}"
             << (i + 1 < payload_rows.size() ? "," : "") << "\n";
      }
      oss << "  ],\n  \"thread_scaling\": [\n";
      for (std::size_t i = 0; i < scale_rows.size(); ++i)
      {
         const auto& r = scale_rows[i];
         oss << std::fixed << std::setprecision(2)
             << "    {\"mode\":\"" << r.mode << "\",\"threads\":" << r.threads
             << ",\"mb_per_sec\":" << r.mb_per_sec
             << ",\"stats\":" << format_latency_json(r.stats) << "}"
             << (i + 1 < scale_rows.size() ? "," : "") << "\n";
      }
      oss << "  ],\n  \"usl_projections\": {\n"
          << std::fixed << std::setprecision(4)
          << "    \"snap64m_128k_avx2\":{\"sigma\":" << usl_128k.sigma
          << ",\"kappa\":" << usl_128k.kappa << ",\"proj_8c_mbps\":" << std::setprecision(1) << usl_128k.proj_8
          << ",\"proj_16c_mbps\":" << usl_128k.proj_16 << "},\n"
          << std::setprecision(4)
          << "    \"snap64m_2m_avx2\":{\"sigma\":" << usl_2m.sigma
          << ",\"kappa\":" << usl_2m.kappa << ",\"proj_8c_mbps\":" << std::setprecision(1) << usl_2m.proj_8
          << ",\"proj_16c_mbps\":" << usl_2m.proj_16 << "}\n"
          << "  },\n  \"delta_sync\": [\n";
      for (std::size_t i = 0; i < delta_rows.size(); ++i)
      {
         const auto& r = delta_rows[i];
         oss << std::fixed << std::setprecision(2)
             << "    {\"payload_bytes\":" << r.payload_bytes
             << ",\"chunk_bytes\":" << r.chunk_bytes
             << ",\"dirty_pct\":" << r.dirty_pct
             << ",\"total_chunks\":" << r.rep.total_chunks
             << ",\"dirty_chunks\":" << r.rep.dirty_chunks
             << ",\"metadata_bytes\":" << r.rep.metadata_bytes
             << ",\"delta_total_bytes\":" << r.rep.delta_total_bytes
             << ",\"bandwidth_savings_pct\":" << r.rep.bandwidth_savings_pct
             << ",\"rehash_ns\":" << r.rep.rehash_ns << "}"
             << (i + 1 < delta_rows.size() ? "," : "") << "\n";
      }
      oss << "  ]\n}";
      return oss.str();
   }

   // =========================================================================
   // WS2 Benchmarks (Live VeriTrie Store+Delta vs TxSession vs execute_parallel_batch vs PinnedHandle)
   // =========================================================================

   std::string run_ws2_json()
   {
      constexpr std::size_t kSeedKeys      = 20'000;
      constexpr std::size_t kWritesPerSess = 16;

      struct Ws2Result
      {
         std::string  engine;
         std::size_t  threads   = 1;
         int          abort_pct = 90;
         LatencyStats stats;
      };
      std::vector<Ws2Result> results;

      struct ParallelBatchMeta
      {
         std::size_t threads         = 1;
         int         abort_pct       = 90;
         std::size_t batches         = 0;
         std::size_t committed_txs   = 0;
         std::size_t aborted_txs     = 0;
         std::size_t conflict_reruns = 0;
         std::size_t waves           = 0;
      };
      std::vector<ParallelBatchMeta> pbatch_meta;

      // Setup VeriTrie Store (actual useVeriTrie.cpp Delta isolation path)
      veritrie::detail::ScopedTempDir store_dir{"ws2_veritrie_store"};
      veritrie::Store                 store{
          store_dir.path,
          veritrie::StoreConfig{
              .segment_bytes             = 64ull * 1024 * 1024,
              .sync                      = veritrie::SyncPolicy::None,
              .default_delta_quota_bytes = 1024 * 1024,
          },
          veritrie::OpenMode::Create};
      veritrie::ArtRoot store_top;
      std::mutex        store_commit_mtx;
      {
         auto ws = store.start_write_session();
         for (std::uint64_t i = 0; i < kSeedKeys; ++i)
         {
            auto k = make_fixed_key16("acct/", i);
            auto v = make_pattern_bytes(64, i + 1);
            ws->upsert(store_top, as_cspan(k), as_cspan(v));
         }
         ws->set_top_root(store_top);
      }

      // Setup CowArt + SAL once for TxSession, execute_parallel_batch, and PinnedStateHandle
      veritrie::detail::ScopedTempDir sal_dir{"ws2_sal"};
      veritrie::SegmentAllocator      sal{sal_dir.path / "sal",
                                     veritrie::SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
      veritrie::CowArt                art{sal};
      veritrie::ArtRoot               art_base;
      {
         veritrie::TxSession init{art, art_base};
         for (std::uint64_t i = 0; i < kSeedKeys; ++i)
            init.upsert(make_fixed_key16("acct/", i), make_pattern_bytes(64, i + 1));
         art_base = init.commit().post_root;
         art.drain_garbage(8192);
      }
      std::mutex art_commit_mtx;

      auto run_veritrie_delta = [&](std::size_t threads, int abort_pct, std::size_t sess_per_thread)
      {
         std::vector<std::vector<double>> per_t(threads);
         std::vector<std::thread>         workers;
         const auto                       t_w0 = Clock::now();
         for (std::size_t tid = 0; tid < threads; ++tid)
         {
            workers.emplace_back([&, tid]()
            {
               auto            ws = store.start_write_session();
               std::mt19937_64 rng(1000 + tid);
               auto            val = make_pattern_bytes(64, tid + 77);
               veritrie::Delta delta{1024 * 1024};
               per_t[tid].reserve(sess_per_thread);

               for (std::size_t s = 0; s < sess_per_thread; ++s)
               {
                  const bool do_abort = static_cast<int>((s * 17 + tid) % 100) < abort_pct;
                  const auto t0       = Clock::now();
                  auto       mark     = delta.save();
                  for (std::size_t w = 0; w < kWritesPerSess; ++w)
                  {
                     auto k = make_fixed_key16("acct/", (rng() % kSeedKeys));
                     delta.put(as_cspan(k), as_cspan(val));
                  }
                  if (do_abort)
                  {
                     delta.restore(mark);
                     delta.clear();
                  }
                  else
                  {
                     delta.commit_all_marks();
                     {
                        std::lock_guard lk{store_commit_mtx};
                        ws->apply(store_top, delta);
                     }
                     delta.clear();
                  }
                  const auto t1 = Clock::now();
                  per_t[tid].push_back(ns_between(t0, t1));
               }
            });
         }
         for (auto& w : workers)
            w.join();
         store.art().drain_garbage(10000);
         const auto          t_w1 = Clock::now();
         std::vector<double> all;
         for (const auto& v : per_t)
            all.insert(all.end(), v.begin(), v.end());
         results.push_back(Ws2Result{"veritrie_delta_live", threads, abort_pct,
                                     compute_latency_stats(all, ns_between(t_w0, t_w1))});
      };

      auto run_tx_session = [&](std::size_t threads, int abort_pct, std::size_t sess_per_thread)
      {
         std::vector<std::vector<double>> per_t(threads);
         std::vector<std::thread>         workers;
         const auto                       t_w0 = Clock::now();
         for (std::size_t tid = 0; tid < threads; ++tid)
         {
            workers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(2000 + tid);
               auto            val = make_pattern_bytes(64, tid + 88);
               per_t[tid].reserve(sess_per_thread);

               for (std::size_t s = 0; s < sess_per_thread; ++s)
               {
                  const bool        do_abort = static_cast<int>((s * 17 + tid) % 100) < abort_pct;
                  const auto        t0       = Clock::now();
                  veritrie::ArtRoot snap;
                  {
                     std::lock_guard lk{art_commit_mtx};
                     snap = art_base;
                  }
                  {
                     veritrie::TxSession tx{art, snap};
                     for (std::size_t w = 0; w < kWritesPerSess; ++w)
                     {
                        auto k = make_fixed_key16("acct/", (rng() % kSeedKeys));
                        tx.upsert(k, val);
                     }
                     if (!do_abort)
                     {
                        auto            cmt = tx.commit();
                        std::lock_guard lk{art_commit_mtx};
                        art_base = cmt.post_root;
                     }
                  }
                  if ((s & 31) == 31)
                     art.drain_garbage(1024);
                  const auto t1 = Clock::now();
                  per_t[tid].push_back(ns_between(t0, t1));
               }
            });
         }
         for (auto& w : workers)
            w.join();
         art.drain_garbage(10000);
         const auto          t_w1 = Clock::now();
         std::vector<double> all;
         for (const auto& v : per_t)
            all.insert(all.end(), v.begin(), v.end());
         results.push_back(Ws2Result{"veritrie_tx_session", threads, abort_pct,
                                     compute_latency_stats(all, ns_between(t_w0, t_w1))});
      };

      auto run_parallel_batch = [&](std::size_t threads, int abort_pct, std::size_t total_batches)
      {
         constexpr std::size_t          kBatchSize = 64;
         std::vector<double>            tx_lats;
         tx_lats.reserve(total_batches * kBatchSize);
         ParallelBatchMeta              meta{.threads = threads, .abort_pct = abort_pct, .batches = total_batches};
         const auto                     val = make_pattern_bytes(64, 5150);

         const auto t_w0 = Clock::now();
         for (std::size_t b = 0; b < total_batches; ++b)
         {
            std::vector<veritrie::ParallelTxFn> fns;
            fns.reserve(kBatchSize);
            for (std::size_t k = 0; k < kBatchSize; ++k)
            {
               const bool          do_abort = static_cast<int>((k * 17 + b) % 100) < abort_pct;
               const std::uint64_t seed     = (b + 1) * 1009ull + k * 17ull;
               fns.emplace_back([&, do_abort, seed](veritrie::TxSession& tx) -> bool
               {
                  std::uint64_t rng = seed;
                  for (std::size_t w = 0; w < kWritesPerSess; ++w)
                  {
                     auto key = make_fixed_key16("acct/", xorshift64(rng) % kSeedKeys);
                     tx.upsert(key, val);
                  }
                  return !do_abort;
               });
            }

            const auto t0  = Clock::now();
            auto       res = veritrie::execute_parallel_batch(
                art, art_base, fns, veritrie::ParallelBatchConfig{.worker_threads = threads});
            const auto t1 = Clock::now();

            art_base = std::move(res.post_root);
            art.drain_garbage(4096);

            meta.committed_txs += res.stats.committed_txs;
            meta.aborted_txs += res.stats.aborted_txs;
            meta.conflict_reruns += res.stats.conflict_reruns;
            meta.waves += res.stats.parallel_waves;

            const double per_tx_ns = ns_between(t0, t1) / static_cast<double>(kBatchSize);
            for (std::size_t k = 0; k < kBatchSize; ++k)
               tx_lats.push_back(per_tx_ns);
         }
         const auto t_w1 = Clock::now();
         results.push_back(Ws2Result{"veritrie_parallel_batch", threads, abort_pct,
                                     compute_latency_stats(tx_lats, ns_between(t_w0, t_w1))});
         pbatch_meta.push_back(meta);
      };

      auto run_pinned =
          [&](std::size_t threads, int abort_pct, std::size_t sess_per_thread, bool fresh_mmap_per_sess)
      {
         std::vector<std::vector<double>> per_t(threads);
         std::vector<std::thread>         workers;
         ws2::PinnedHandleManager         mgr{1024 * 1024, 32};
         std::atomic<std::uint64_t>       next_sid{1};
         const auto                       t_w0 = Clock::now();
         for (std::size_t tid = 0; tid < threads; ++tid)
         {
            workers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(3000 + tid);
               auto            val = make_pattern_bytes(64, tid + 99);
               per_t[tid].reserve(sess_per_thread);

               std::shared_ptr<ws2::PinnedStateHandle> stream_h;
               std::uint64_t                           stream_sid = 0;
               if (!fresh_mmap_per_sess)
               {
                  veritrie::ArtRoot snap;
                  {
                     std::lock_guard lk{art_commit_mtx};
                     snap = art_base;
                  }
                  stream_sid = next_sid.fetch_add(1);
                  stream_h   = mgr.open_stream(stream_sid, 1, art, snap);
               }

               for (std::size_t s = 0; s < sess_per_thread; ++s)
               {
                  const bool do_abort = static_cast<int>((s * 17 + tid) % 100) < abort_pct;
                  const auto t0       = Clock::now();
                  if (fresh_mmap_per_sess)
                  {
                     veritrie::ArtRoot snap;
                     {
                        std::lock_guard lk{art_commit_mtx};
                        snap = art_base;
                     }
                     auto sid = next_sid.fetch_add(1);
                     auto h   = mgr.open_stream(sid, 1, art, snap);
                     for (std::size_t w = 0; w < kWritesPerSess; ++w)
                        h->upsert(make_fixed_key16("acct/", (rng() % kSeedKeys)), val);
                     if (!do_abort)
                     {
                        std::lock_guard lk{art_commit_mtx};
                        art_base = h->commit_onto(art_base);
                     }
                     mgr.close_stream(sid);
                  }
                  else
                  {
                     for (std::size_t w = 0; w < kWritesPerSess; ++w)
                        stream_h->upsert(make_fixed_key16("acct/", (rng() % kSeedKeys)), val);
                     veritrie::ArtRoot snap;
                     if (do_abort)
                     {
                        stream_h->abort();
                        std::lock_guard lk{art_commit_mtx};
                        snap = art_base;
                     }
                     else
                     {
                        std::lock_guard lk{art_commit_mtx};
                        art_base = stream_h->commit_onto(art_base);
                        snap     = art_base;
                     }
                     stream_h->reset_for_next_tx(std::move(snap), 1);
                  }
                  const auto t1 = Clock::now();
                  per_t[tid].push_back(ns_between(t0, t1));
               }
               if (stream_sid != 0)
                  mgr.close_stream(stream_sid);
            });
         }
         for (auto& w : workers)
            w.join();
         art.drain_garbage(10000);
         const auto          t_w1 = Clock::now();
         std::vector<double> all;
         for (const auto& v : per_t)
            all.insert(all.end(), v.begin(), v.end());
         results.push_back(Ws2Result{
             fresh_mmap_per_sess ? "pinned_handle_fresh_mmap" : "pinned_handle_stream_reuse",
             threads, abort_pct, compute_latency_stats(all, ns_between(t_w0, t_w1))});
      };

      auto run_pinned_pool = [&](std::size_t threads, int abort_pct, std::size_t sess_per_thread)
      {
         veritrie::PinnedStatePool pool(veritrie::PinnedPoolConfig{
             .arena_capacity_bytes      = 128 * 1024,
             .max_standard_handles      = 256,
             .max_exit_critical_handles = 64,
             .max_cached_arenas         = 256,
         });
         std::vector<std::vector<double>> per_t(threads);
         std::vector<std::thread>         workers;
         const auto                       t_w0 = Clock::now();
         for (std::size_t tid = 0; tid < threads; ++tid)
         {
            workers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(6000 + tid);
               auto            val = make_pattern_bytes(64, tid + 201);
               per_t[tid].reserve(sess_per_thread);
               for (std::size_t s = 0; s < sess_per_thread; ++s)
               {
                  const bool do_abort = static_cast<int>((s * 17 + tid) % 100) < abort_pct;
                  veritrie::ArtRoot snap;
                  {
                     std::lock_guard lk{art_commit_mtx};
                     snap = art_base;
                  }
                  const auto t0 = Clock::now();
                  auto       h  = pool.acquire(art, snap, veritrie::StreamPriority::Standard);
                  for (std::size_t w = 0; w < kWritesPerSess; ++w)
                     h.put(make_fixed_key16("acct/", (rng() % kSeedKeys)), val);
                  if (do_abort)
                  {
                     h.abort();
                  }
                  else
                  {
                     veritrie::Delta delta;
                     h.export_to_delta(delta);
                     (void)delta.bytes();
                  }
                  const auto t1 = Clock::now();
                  per_t[tid].push_back(ns_between(t0, t1));
               }
            });
         }
         for (auto& w : workers)
            w.join();
         const auto          t_w1 = Clock::now();
         std::vector<double> all;
         for (const auto& v : per_t)
            all.insert(all.end(), v.begin(), v.end());
         results.push_back(Ws2Result{"veritrie_pinned_pool", threads, abort_pct,
                                     compute_latency_stats(all, ns_between(t_w0, t_w1))});
      };

      // Multi-core sweep at 90% abort rate
      for (std::size_t th :
           {std::size_t(1), std::size_t(2), std::size_t(4), std::size_t(8), std::size_t(16)})
      {
         const std::size_t n_sess = th <= 4 ? 300 : 200;
         run_veritrie_delta(th, 90, n_sess);
         run_tx_session(th, 90, n_sess);
         run_parallel_batch(th, 90, 5);
         run_pinned(th, 90, n_sess, true);
         run_pinned(th, 90, n_sess, false);
         run_pinned_pool(th, 90, n_sess);
      }

      // Abort-rate sensitivity at 4 threads
      for (int apct : {0, 50, 99})
      {
         run_veritrie_delta(4, apct, 250);
         run_tx_session(4, apct, 250);
         run_parallel_batch(4, apct, 4);
         run_pinned(4, apct, 250, true);
         run_pinned(4, apct, 250, false);
      }

      // Concurrent committed reader interference test (reader during 4 speculative writers)
      struct InterferenceRow
      {
         std::string  engine;
         LatencyStats reader_stats;
      };
      std::vector<InterferenceRow> interference;

      // 1) VeriTrie Delta reader interference (Store::ReadSession under 4 Delta writer loops)
      {
         std::atomic<bool>        stop{false};
         std::vector<std::thread> writers;
         for (int tid = 0; tid < 4; ++tid)
         {
            writers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(9000 + tid);
               auto            val = make_pattern_bytes(64, tid + 1);
               veritrie::Delta d{1024 * 1024};
               while (!stop.load(std::memory_order_relaxed))
               {
                  auto m = d.save();
                  for (int w = 0; w < 8; ++w)
                  {
                     auto k = make_fixed_key16("acct/", rng() % kSeedKeys);
                     d.put(as_cspan(k), as_cspan(val));
                  }
                  d.restore(m);
                  d.clear();
               }
            });
         }
         std::vector<double> r_lats;
         r_lats.reserve(4000);
         auto              rs = store.start_read_session();
         std::vector<char> out;
         std::mt19937_64   rrng(4242);
         const auto        rw0 = Clock::now();
         for (int i = 0; i < 4000; ++i)
         {
            auto       k  = make_fixed_key16("acct/", rrng() % kSeedKeys);
            const auto t0 = Clock::now();
            (void)rs->get(store_top, as_cspan(k), &out);
            const auto t1 = Clock::now();
            r_lats.push_back(ns_between(t0, t1));
         }
         const auto rw1 = Clock::now();
         stop.store(true);
         for (auto& w : writers)
            w.join();
         interference.push_back({"veritrie_delta_reader_storm",
                                 compute_latency_stats(r_lats, ns_between(rw0, rw1))});
      }

      // 2) VeriTrie TxSession reader interference
      {
         std::atomic<bool>        stop{false};
         std::vector<std::thread> writers;
         for (int tid = 0; tid < 4; ++tid)
         {
            writers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(9100 + tid);
               auto            val = make_pattern_bytes(64, tid + 2);
               while (!stop.load(std::memory_order_relaxed))
               {
                  veritrie::TxSession tx{art, art_base};
                  for (int w = 0; w < 8; ++w)
                     tx.upsert(make_fixed_key16("acct/", rng() % kSeedKeys), val);
               }
            });
         }
         std::vector<double> r_lats;
         r_lats.reserve(4000);
         std::mt19937_64 rrng(4242);
         const auto      rw0 = Clock::now();
         for (int i = 0; i < 4000; ++i)
         {
            auto       k  = make_fixed_key16("acct/", rrng() % kSeedKeys);
            const auto t0 = Clock::now();
            auto       v  = art.get(art_base, k);
            const auto t1 = Clock::now();
            (void)v;
            r_lats.push_back(ns_between(t0, t1));
         }
         const auto rw1 = Clock::now();
         stop.store(true);
         for (auto& w : writers)
            w.join();
         art.drain_garbage(10000);
         interference.push_back({"veritrie_tx_session_reader_storm",
                                 compute_latency_stats(r_lats, ns_between(rw0, rw1))});
      }

      // 3) PinnedStateHandle reader interference (stream reuse)
      {
         std::atomic<bool>        stop{false};
         ws2::PinnedHandleManager mgr{1024 * 1024, 32};
         std::vector<std::thread> writers;
         for (int tid = 0; tid < 4; ++tid)
         {
            writers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(9200 + tid);
               auto            val = make_pattern_bytes(64, tid + 3);
               const auto      sid = static_cast<std::uint64_t>(tid + 1);
               auto            h   = mgr.open_stream(sid, 1, art, art_base);
               while (!stop.load(std::memory_order_relaxed))
               {
                  for (int w = 0; w < 8; ++w)
                     h->upsert(make_fixed_key16("acct/", rng() % kSeedKeys), val);
                  h->reset_for_next_tx(art_base, 1);
               }
               mgr.close_stream(sid);
            });
         }
         std::vector<double> r_lats;
         r_lats.reserve(4000);
         std::mt19937_64 rrng(4242);
         const auto      rw0 = Clock::now();
         for (int i = 0; i < 4000; ++i)
         {
            auto       k  = make_fixed_key16("acct/", rrng() % kSeedKeys);
            const auto t0 = Clock::now();
            auto       v  = art.get(art_base, k);
            const auto t1 = Clock::now();
            (void)v;
            r_lats.push_back(ns_between(t0, t1));
         }
         const auto rw1 = Clock::now();
         stop.store(true);
         for (auto& w : writers)
            w.join();
         interference.push_back({"pinned_stream_reuse_reader_storm",
                                 compute_latency_stats(r_lats, ns_between(rw0, rw1))});
      }

      // 4) PinnedStateHandle fresh-mmap per abort
      {
         std::atomic<bool>        stop{false};
         ws2::PinnedHandleManager mgr{1024 * 1024, 32};
         std::vector<std::thread> writers;
         for (int tid = 0; tid < 4; ++tid)
         {
            writers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(9300 + tid);
               auto            val = make_pattern_bytes(64, tid + 4);
               std::uint64_t   sid = static_cast<std::uint64_t>(tid) * 100000 + 1;
               while (!stop.load(std::memory_order_relaxed))
               {
                  auto h = mgr.open_stream(sid, 1, art, art_base);
                  for (int w = 0; w < 8; ++w)
                     h->upsert(make_fixed_key16("acct/", rng() % kSeedKeys), val);
                  mgr.close_stream(sid++);
               }
            });
         }
         std::vector<double> r_lats;
         r_lats.reserve(4000);
         std::mt19937_64 rrng(4242);
         const auto      rw0 = Clock::now();
         for (int i = 0; i < 4000; ++i)
         {
            auto       k  = make_fixed_key16("acct/", rrng() % kSeedKeys);
            const auto t0 = Clock::now();
            auto       v  = art.get(art_base, k);
            const auto t1 = Clock::now();
            (void)v;
            r_lats.push_back(ns_between(t0, t1));
         }
         const auto rw1 = Clock::now();
         stop.store(true);
         for (auto& w : writers)
            w.join();
         interference.push_back({"pinned_fresh_mmap_reader_storm",
                                 compute_latency_stats(r_lats, ns_between(rw0, rw1))});
      }

      auto find_ops = [&](std::string_view eng, std::size_t th) -> double
      {
         for (const auto& r : results)
            if (r.engine == eng && r.threads == th && r.abort_pct == 90)
               return r.stats.ops_per_sec;
         return 0.0;
      };
      auto usl_delta = fit_usl_1_2_4(find_ops("veritrie_delta_live", 1),
                                     find_ops("veritrie_delta_live", 2),
                                     find_ops("veritrie_delta_live", 4));
      auto usl_pbatch = fit_usl_1_2_4(find_ops("veritrie_parallel_batch", 1),
                                      find_ops("veritrie_parallel_batch", 2),
                                      find_ops("veritrie_parallel_batch", 4));
      auto usl_pinned_fresh = fit_usl_1_2_4(find_ops("pinned_handle_fresh_mmap", 1),
                                            find_ops("pinned_handle_fresh_mmap", 2),
                                            find_ops("pinned_handle_fresh_mmap", 4));
      auto usl_pinned_reuse = fit_usl_1_2_4(find_ops("pinned_handle_stream_reuse", 1),
                                            find_ops("pinned_handle_stream_reuse", 2),
                                            find_ops("pinned_handle_stream_reuse", 4));

      std::ostringstream oss;
      oss << "{\n  \"sessions\": [\n";
      for (std::size_t i = 0; i < results.size(); ++i)
      {
         const auto& r = results[i];
         oss << "    {\"engine\":\"" << r.engine << "\",\"threads\":" << r.threads
             << ",\"abort_pct\":" << r.abort_pct
             << ",\"stats\":" << format_latency_json(r.stats) << "}"
             << (i + 1 < results.size() ? "," : "") << "\n";
      }
      oss << "  ],\n  \"parallel_batch_stats\": [\n";
      for (std::size_t i = 0; i < pbatch_meta.size(); ++i)
      {
         const auto& m = pbatch_meta[i];
         oss << "    {\"threads\":" << m.threads << ",\"abort_pct\":" << m.abort_pct
             << ",\"batches\":" << m.batches << ",\"committed_txs\":" << m.committed_txs
             << ",\"aborted_txs\":" << m.aborted_txs << ",\"conflict_reruns\":" << m.conflict_reruns
             << ",\"waves\":" << m.waves << "}" << (i + 1 < pbatch_meta.size() ? "," : "") << "\n";
      }
      oss << "  ],\n  \"reader_interference\": [\n";
      for (std::size_t i = 0; i < interference.size(); ++i)
      {
         const auto& r = interference[i];
         oss << "    {\"scenario\":\"" << r.engine
             << "\",\"stats\":" << format_latency_json(r.reader_stats) << "}"
             << (i + 1 < interference.size() ? "," : "") << "\n";
      }
      auto emit_usl = [&](std::string_view name, const UslFit& u, bool comma)
      {
         oss << "  \"" << name << "\":{" << std::fixed << std::setprecision(4)
             << "\"sigma\":" << u.sigma << ",\"kappa\":" << u.kappa << std::setprecision(1)
             << ",\"proj_8c_ops_sec\":" << u.proj_8 << ",\"proj_16c_ops_sec\":" << u.proj_16 << "}"
             << (comma ? ",\n" : "\n");
      };
      oss << "  ],\n";
      emit_usl("usl_veritrie_delta", usl_delta, true);
      emit_usl("usl_veritrie_parallel_batch", usl_pbatch, true);
      emit_usl("usl_pinned_fresh_mmap", usl_pinned_fresh, true);
      emit_usl("usl_pinned_stream_reuse", usl_pinned_reuse, false);
      oss << "}";
      return oss.str();
   }

   // =========================================================================
   // WS3 Benchmarks (VeriTrie Hot vs Cold Demoted vs DaxExtentFile & Store Recovery)
   // =========================================================================

   std::string run_ws3_json()
   {
      constexpr std::size_t kEntries = 50'000;
      constexpr std::size_t kValLen  = 256;

      veritrie::detail::ScopedTempDir dir{"ws3_bench"};

      // 1. Populate VeriTrie CowArt + SAL Hot Tier (4 MiB segments)
      veritrie::SegmentAllocator sal_hot{dir.path / "sal_hot",
                                         veritrie::SalConfig{.segment_bytes = 4ull * 1024 * 1024}};
      veritrie::CowArt           art_hot{sal_hot};
      veritrie::ArtRoot          root_hot;
      {
         veritrie::DwalEngine dwal{dir.path / "dwal_hot", art_hot};
         for (std::uint64_t i = 0; i < kEntries; ++i)
            dwal.upsert(0, make_fixed_key16("hist/", i), make_pattern_bytes(kValLen, i + 555));
         root_hot = dwal.flush(0, true);
         art_hot.drain_garbage(30000);
      }

      // 2. Populate VeriTrie CowArt + SAL Cold Demoted Tier (4 MiB segments, sealed segments unmapped to segments.cold)
      veritrie::SegmentAllocator sal_cold{
          dir.path / "sal_cold",
          veritrie::SalConfig{
              .segment_bytes  = 4ull * 1024 * 1024,
              .mfu_difficulty = 1000,  // Prevent read benchmark from promoting all nodes back into RAM
          }};
      veritrie::CowArt  art_cold{sal_cold};
      veritrie::ArtRoot root_cold;
      {
         veritrie::DwalEngine dwal{dir.path / "dwal_cold", art_cold};
         for (std::uint64_t i = 0; i < kEntries; ++i)
            dwal.upsert(0, make_fixed_key16("hist/", i), make_pattern_bytes(kValLen, i + 555));
         root_cold = dwal.flush(0, true);
         art_cold.drain_garbage(30000);
      }
      const std::size_t demoted_segs = sal_cold.demote_sealed_hot_segments();
      const auto        cold_st0     = sal_cold.stats();
      if (demoted_segs == 0 || cold_st0.cold_segments == 0)
         throw std::runtime_error("Expected cold_segments > 0 after demote_sealed_hot_segments");

      // 3. Compact to DaxExtentFile (preserving anchored veritrie state root)
      veritrie::Merkleizer merkle{art_hot};
      const auto           t_cmp0        = Clock::now();
      auto                 entries       = ws3::extract_sorted_entries(art_hot, root_hot);
      auto                 anchored_root = merkle.compute_root(root_hot);
      auto                 dax_path      = dir.path / "hist_50k.dax";
      auto                 dax           = ws3::DaxExtentFile::compact_and_open(
          dax_path, 0, 99, entries, anchored_root);
      const auto t_cmp1 = Clock::now();

      const auto prod_dax_path = dir.path / "prod_hist_50k.dax";
      veritrie::DaxExtentView::compact_from_art(
          prod_dax_path, art_hot, root_hot, 0, 99, 200);
      auto prod_dax = veritrie::DaxExtentView::open_readonly(prod_dax_path, false);

      // 4. Persistent Store vs DAX open/recovery latency & disk size on 50k records
      double        store_reopen_ms  = 0.0;
      std::uint64_t store_disk_bytes = 0;
      const auto    store_dir        = dir.path / "store_50k";
      {
         veritrie::Store st{
             store_dir, veritrie::StoreConfig{.segment_bytes = 4ull * 1024 * 1024},
             veritrie::OpenMode::Create};
         auto              ws = st.start_write_session();
         veritrie::ArtRoot r;
         for (std::uint64_t i = 0; i < kEntries; ++i)
         {
            auto k = make_fixed_key16("hist/", i);
            auto v = make_pattern_bytes(kValLen, i + 555);
            ws->upsert(r, as_cspan(k), as_cspan(v));
         }
         ws->set_top_root(r);
      }
      store_disk_bytes = directory_disk_bytes(store_dir);
      {
         const auto tr0 = Clock::now();
         veritrie::Store reopened{
             store_dir, veritrie::StoreConfig{.segment_bytes = 4ull * 1024 * 1024},
             veritrie::OpenMode::ReadOnly};
         auto            ws  = reopened.start_write_session();
         auto            top = ws->get_top_root();
         (void)top;
         const auto tr1  = Clock::now();
         store_reopen_ms = ns_between(tr0, tr1) / 1e6;
      }

      double dax_open_ms = 0.0;
      {
         const auto td0  = Clock::now();
         auto       dax2 = ws3::DaxExtentFile::open_readonly(dax_path);
         auto       v    = dax2->get_view(make_fixed_key16("hist/", 25000));
         (void)v;
         const auto td1 = Clock::now();
         dax_open_ms    = ns_between(td0, td1) / 1e6;
      }

      struct ReadRow
      {
         std::string  engine;
         std::string  op;
         std::size_t  threads = 1;
         LatencyStats stats;
      };
      std::vector<ReadRow> read_rows;

      auto bench_point = [&](const std::string& eng, std::size_t threads, auto&& fn)
      {
         const std::size_t                reads_per_t = 6000;
         std::vector<std::vector<double>> per_t(threads);
         std::vector<std::thread>         workers;
         const auto                       t_w0 = Clock::now();
         for (std::size_t tid = 0; tid < threads; ++tid)
         {
            workers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(7000 + tid);
               per_t[tid].reserve(reads_per_t);
               fn(tid, rng, reads_per_t, per_t[tid]);
            });
         }
         for (auto& w : workers)
            w.join();
         const auto          t_w1 = Clock::now();
         std::vector<double> all;
         for (const auto& v : per_t)
            all.insert(all.end(), v.begin(), v.end());
         read_rows.push_back(ReadRow{eng, "point_lookup", threads,
                                     compute_latency_stats(all, ns_between(t_w0, t_w1))});
      };

      auto bench_scan = [&](const std::string& eng, std::size_t threads, auto&& fn)
      {
         const std::size_t                scans_per_t = 120;
         std::vector<std::vector<double>> per_t(threads);
         std::vector<std::thread>         workers;
         const auto                       t_w0 = Clock::now();
         for (std::size_t tid = 0; tid < threads; ++tid)
         {
            workers.emplace_back([&, tid]()
            {
               std::mt19937_64 rng(8000 + tid);
               per_t[tid].reserve(scans_per_t);
               fn(tid, rng, scans_per_t, per_t[tid]);
            });
         }
         for (auto& w : workers)
            w.join();
         const auto          t_w1 = Clock::now();
         std::vector<double> all;
         for (const auto& v : per_t)
            all.insert(all.end(), v.begin(), v.end());
         read_rows.push_back(ReadRow{eng, "range_scan_100", threads,
                                     compute_latency_stats(all, ns_between(t_w0, t_w1))});
      };

      for (std::size_t th :
           {std::size_t(1), std::size_t(2), std::size_t(4), std::size_t(8), std::size_t(16)})
      {
         bench_point("veritrie_cowart_hot", th,
                     [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                     {
                        for (std::size_t i = 0; i < n; ++i)
                        {
                           auto        k    = make_fixed_key16("hist/", rng() % kEntries);
                           std::size_t vlen = 0;
                           const auto  t0   = Clock::now();
                           art_hot.view(root_hot, k,
                                        [&](veritrie::ValueTag, std::span<const std::byte> v)
                                        { vlen = v.size(); });
                           const auto t1 = Clock::now();
                           if (vlen != kValLen)
                              throw std::runtime_error("CowArt hot read failed");
                           lats.push_back(ns_between(t0, t1));
                        }
                     });

         bench_point("veritrie_cowart_cold_demoted", th,
                     [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                     {
                        for (std::size_t i = 0; i < n; ++i)
                        {
                           auto        k    = make_fixed_key16("hist/", rng() % kEntries);
                           std::size_t vlen = 0;
                           const auto  t0   = Clock::now();
                           art_cold.view(root_cold, k,
                                         [&](veritrie::ValueTag, std::span<const std::byte> v)
                                         { vlen = v.size(); });
                           const auto t1 = Clock::now();
                           if (vlen != kValLen)
                              throw std::runtime_error("CowArt cold read failed");
                           lats.push_back(ns_between(t0, t1));
                        }
                     });

         bench_point("dax_extent_mmap", th,
                     [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                     {
                        for (std::size_t i = 0; i < n; ++i)
                        {
                           auto       k  = make_fixed_key16("hist/", rng() % kEntries);
                           const auto t0 = Clock::now();
                           auto       v  = dax->get_view(k);
                           const auto t1 = Clock::now();
                           if (!v || v->size() != kValLen)
                              throw std::runtime_error("DAX read failed");
                           lats.push_back(ns_between(t0, t1));
                        }
                     });

         bench_point("veritrie_dax_extent_view", th,
                     [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                     {
                        for (std::size_t i = 0; i < n; ++i)
                        {
                           auto       k  = make_fixed_key16("hist/", rng() % kEntries);
                           const auto t0 = Clock::now();
                           auto       v  = prod_dax.get_view(k);
                           const auto t1 = Clock::now();
                           if (!v || v->size() != kValLen)
                              throw std::runtime_error("Production DaxExtentView read failed");
                           lats.push_back(ns_between(t0, t1));
                        }
                     });

         bench_scan("veritrie_cowart_hot", th,
                    [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                    {
                       for (std::size_t i = 0; i < n; ++i)
                       {
                          auto                   k = make_fixed_key16("hist/", rng() % (kEntries - 101));
                          std::vector<std::byte> probe(k.begin(), k.end());
                          const auto             t0 = Clock::now();
                          for (int c = 0; c < 100; ++c)
                          {
                             auto cand = art_hot.lower_bound(root_hot, probe, 0);
                             if (!cand.has_value())
                                break;
                             probe = std::move(cand->key);
                             probe.push_back(std::byte{0x00});
                          }
                          const auto t1 = Clock::now();
                          lats.push_back(ns_between(t0, t1));
                       }
                    });

         bench_scan("veritrie_cowart_cold_demoted", th,
                    [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                    {
                       for (std::size_t i = 0; i < n; ++i)
                       {
                          auto                   k = make_fixed_key16("hist/", rng() % (kEntries - 101));
                          std::vector<std::byte> probe(k.begin(), k.end());
                          const auto             t0 = Clock::now();
                          for (int c = 0; c < 100; ++c)
                          {
                             auto cand = art_cold.lower_bound(root_cold, probe, 0);
                             if (!cand.has_value())
                                break;
                             probe = std::move(cand->key);
                             probe.push_back(std::byte{0x00});
                          }
                          const auto t1 = Clock::now();
                          lats.push_back(ns_between(t0, t1));
                       }
                    });

         bench_scan("dax_extent_mmap", th,
                    [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                    {
                       for (std::size_t i = 0; i < n; ++i)
                       {
                          auto        k   = make_fixed_key16("hist/", rng() % (kEntries - 101));
                          std::size_t sum = 0;
                          const auto  t0  = Clock::now();
                          dax->scan_from(k, 100,
                                         [&](std::span<const std::byte>, std::span<const std::byte> v)
                                         { sum += v.size(); });
                          const auto t1 = Clock::now();
                          if (sum == 0)
                             throw std::runtime_error("DAX scan failed");
                          lats.push_back(ns_between(t0, t1));
                       }
                    });

         bench_scan("veritrie_dax_extent_view", th,
                    [&](std::size_t, std::mt19937_64& rng, std::size_t n, std::vector<double>& lats)
                    {
                       for (std::size_t i = 0; i < n; ++i)
                       {
                          auto        k   = make_fixed_key16("hist/", rng() % (kEntries - 101));
                          std::size_t sum = 0;
                          const auto  t0  = Clock::now();
                          prod_dax.scan_range(
                              k, {}, 100,
                              [&](std::span<const std::byte>, std::span<const std::byte> v)
                              {
                                 sum += v.size();
                                 return true;
                              });
                          const auto t1 = Clock::now();
                          if (sum == 0)
                             throw std::runtime_error("Production DaxExtentView scan failed");
                          lats.push_back(ns_between(t0, t1));
                       }
                    });
      }

      const auto cold_st1 = sal_cold.stats();

      // Compaction churn stress test (50 epochs, 20% overwrite churn, compacted every 5 epochs)
      double recent_churn_ms = 0.0;
      double recent_write_mb = 0.0;
      {
         veritrie::SegmentAllocator sal_c{dir.path / "sal_churn",
                                          veritrie::SalConfig{.segment_bytes = 16ull * 1024 * 1024}};
         veritrie::CowArt           art_c{sal_c};
         veritrie::ArtRoot          rc;
         for (std::uint64_t i = 0; i < 5000; ++i)
            rc = art_c.upsert(rc, make_fixed_key16("rec/", i), make_pattern_bytes(256, i));
         std::mt19937_64 rng(777);
         const auto      tc0 = Clock::now();
         for (int ep = 1; ep <= 50; ++ep)
         {
            for (int m = 0; m < 1000; ++m)
            {
               auto idx = rng() % 5000;
               rc       = art_c.upsert(rc, make_fixed_key16("rec/", idx),
                                 make_pattern_bytes(256, ep * 10000 + m));
            }
            if ((ep % 5) == 0)
            {
               auto ents = ws3::extract_sorted_entries(art_c, rc);
               auto ext  = ws3::DaxExtentFile::compact_and_open(
                   dir.path / ("churn_" + std::to_string(ep) + ".dax"),
                   static_cast<std::uint64_t>(ep - 4), static_cast<std::uint64_t>(ep), ents);
               recent_write_mb += static_cast<double>(ext->file_bytes()) / (1024.0 * 1024.0);
            }
            art_c.drain_garbage(4096);
         }
         const auto tc1  = Clock::now();
         recent_churn_ms = ns_between(tc0, tc1) / 1e6;
      }

      auto find_ops = [&](std::string_view eng, std::string_view op, std::size_t th) -> double
      {
         for (const auto& r : read_rows)
            if (r.engine == eng && r.op == op && r.threads == th)
               return r.stats.ops_per_sec;
         return 0.0;
      };
      auto usl_dax_pt  = fit_usl_1_2_4(find_ops("dax_extent_mmap", "point_lookup", 1),
                                       find_ops("dax_extent_mmap", "point_lookup", 2),
                                       find_ops("dax_extent_mmap", "point_lookup", 4));
      auto usl_hot_pt  = fit_usl_1_2_4(find_ops("veritrie_cowart_hot", "point_lookup", 1),
                                       find_ops("veritrie_cowart_hot", "point_lookup", 2),
                                       find_ops("veritrie_cowart_hot", "point_lookup", 4));
      auto usl_cold_pt = fit_usl_1_2_4(find_ops("veritrie_cowart_cold_demoted", "point_lookup", 1),
                                       find_ops("veritrie_cowart_cold_demoted", "point_lookup", 2),
                                       find_ops("veritrie_cowart_cold_demoted", "point_lookup", 4));

      std::ostringstream oss;
      oss << std::fixed << std::setprecision(2)
          << "{\n  \"compaction\": {"
          << "\"entries\":" << kEntries
          << ",\"raw_kv_bytes\":" << (kEntries * (16 + kValLen))
          << ",\"dax_file_bytes\":" << dax->file_bytes()
          << ",\"dax_sync_active\":" << (dax->dax_sync_active() ? "true" : "false")
          << ",\"compact_50k_ms\":" << (ns_between(t_cmp0, t_cmp1) / 1e6)
          << ",\"churn_50ep_compact_every5_ms\":" << recent_churn_ms
          << ",\"churn_write_amp_mb\":" << recent_write_mb
          << ",\"veritrie_store_50k_disk_bytes\":" << store_disk_bytes
          << ",\"veritrie_store_reopen_ms\":" << store_reopen_ms
          << ",\"dax_extent_open_ms\":" << dax_open_ms
          << ",\"cold_demoted_segments\":" << cold_st0.cold_segments
          << ",\"cold_remaining_hot_segments\":" << cold_st0.hot_segments
          << ",\"cold_file_bytes\":" << cold_st0.cold_file_bytes
          << ",\"io_uring_active\":" << (cold_st0.io_uring_active ? "true" : "false")
          << ",\"cold_reads_executed\":" << cold_st1.cold_reads
          << ",\"cold_mfu_promotions\":" << cold_st1.mfu_promotions
          << "},\n  \"reads\": [\n";
      for (std::size_t i = 0; i < read_rows.size(); ++i)
      {
         const auto& r = read_rows[i];
         oss << "    {\"engine\":\"" << r.engine << "\",\"op\":\"" << r.op
             << "\",\"threads\":" << r.threads
             << ",\"stats\":" << format_latency_json(r.stats) << "}"
             << (i + 1 < read_rows.size() ? "," : "") << "\n";
      }
      oss << "  ],\n  \"usl_projections\": {\n"
          << std::setprecision(4)
          << "    \"dax_point\":{\"sigma\":" << usl_dax_pt.sigma << ",\"kappa\":" << usl_dax_pt.kappa
          << std::setprecision(1) << ",\"proj_8c\":" << usl_dax_pt.proj_8
          << ",\"proj_16c\":" << usl_dax_pt.proj_16 << "},\n"
          << std::setprecision(4)
          << "    \"veritrie_hot_point\":{\"sigma\":" << usl_hot_pt.sigma << ",\"kappa\":" << usl_hot_pt.kappa
          << std::setprecision(1) << ",\"proj_8c\":" << usl_hot_pt.proj_8
          << ",\"proj_16c\":" << usl_hot_pt.proj_16 << "},\n"
          << std::setprecision(4)
          << "    \"veritrie_cold_point\":{\"sigma\":" << usl_cold_pt.sigma << ",\"kappa\":" << usl_cold_pt.kappa
          << std::setprecision(1) << ",\"proj_8c\":" << usl_cold_pt.proj_8
          << ",\"proj_16c\":" << usl_cold_pt.proj_16 << "}\n  }\n}";
      return oss.str();
   }

   // =========================================================================
   // WS4 Benchmarks (VeriTrie DwalEngine + VeriTrie Store Flush vs Lockless Egress Ring)
   // =========================================================================

   std::string run_ws4_json()
   {
      struct Ws4Row
      {
         std::string   scenario;
         std::string   engine;
         std::size_t   threads        = 1;
         double        avg_batch_size = 1.0;
         std::uint64_t fdatasyncs     = 0;
         LatencyStats  stats;
      };
      std::vector<Ws4Row> rows;

      const auto val64 = make_pattern_bytes(64, 0xABCDull);

      // 1. Low-load Q == 1 sequential burst (200 durable commits)
      {
         veritrie::detail::ScopedTempDir dir{"ws4_q1_dwal"};
         veritrie::SegmentAllocator      sal{dir.path / "sal",
                                        veritrie::SalConfig{.segment_bytes = 8 * 1024 * 1024}};
         veritrie::CowArt                art{sal};
         veritrie::DwalEngine            dwal{dir.path / "wal", art};
         std::vector<double>             lats;
         lats.reserve(200);
         const auto tw0 = Clock::now();
         for (int i = 0; i < 200; ++i)
         {
            auto                         k = make_fixed_key16("q1/", static_cast<std::uint64_t>(i));
            const veritrie::DwalMutation m{.is_remove = false, .key = k, .value = val64};
            const auto                   t0 = Clock::now();
            dwal.apply_batch(0, std::span<const veritrie::DwalMutation>(&m, 1), true);
            const auto t1 = Clock::now();
            lats.push_back(ns_between(t0, t1));
         }
         const auto tw1 = Clock::now();
         rows.push_back(Ws4Row{"low_load_q1", "veritrie_dwal_sync", 1, 1.0, 200,
                               compute_latency_stats(lats, ns_between(tw0, tw1))});
      }

      {
         veritrie::detail::ScopedTempDir dir{"ws4_q1_store"};
         veritrie::Store                 store{
             dir.path,
             veritrie::StoreConfig{
                 .segment_bytes = 8 * 1024 * 1024,
                 .sync          = veritrie::SyncPolicy::Flush,
             },
             veritrie::OpenMode::Create};
         auto                ws = store.start_write_session();
         veritrie::ArtRoot   top;
         std::vector<double> lats;
         lats.reserve(200);
         const auto tw0 = Clock::now();
         for (int i = 0; i < 200; ++i)
         {
            auto       k  = make_fixed_key16("q1/", static_cast<std::uint64_t>(i));
            const auto t0 = Clock::now();
            ws->upsert(top, as_cspan(k), as_cspan(val64));
            ws->set_top_root(top, /*urgent=*/true);
            const auto t1 = Clock::now();
            lats.push_back(ns_between(t0, t1));
         }
         const auto tw1 = Clock::now();
         rows.push_back(Ws4Row{"low_load_q1", "veritrie_store_flush", 1, 1.0, 200,
                               compute_latency_stats(lats, ns_between(tw0, tw1))});
      }

      {
         veritrie::detail::ScopedTempDir dir{"ws4_q1_adapt"};
         ws4::LocklessEgressWal          wal{dir.path / "egress.wal",
                                    ws4::CommitPolicy::AdaptiveSlidingWindow};
         std::vector<double>             lats;
         lats.reserve(200);
         const auto tw0 = Clock::now();
         for (int i = 0; i < 200; ++i)
         {
            auto       k  = make_fixed_key16("q1/", static_cast<std::uint64_t>(i));
            const auto t0 = Clock::now();
            wal.append(0, static_cast<std::uint64_t>(i + 1), k, val64);
            const auto t1 = Clock::now();
            lats.push_back(ns_between(t0, t1));
         }
         const auto tw1 = Clock::now();
         auto       st  = wal.stats();
         rows.push_back(Ws4Row{"low_load_q1", "egress_ring_adaptive_q1", 1, st.avg_batch_size,
                               st.fdatasync_calls, compute_latency_stats(lats, ns_between(tw0, tw1))});
      }

      {
         veritrie::detail::ScopedTempDir dir{"ws4_q1_fixed500"};
         ws4::LocklessEgressWal          wal{dir.path / "egress.wal",
                                    ws4::CommitPolicy::FixedWindow500us};
         std::vector<double>             lats;
         lats.reserve(200);
         const auto tw0 = Clock::now();
         for (int i = 0; i < 200; ++i)
         {
            auto       k  = make_fixed_key16("q1/", static_cast<std::uint64_t>(i));
            const auto t0 = Clock::now();
            wal.append(0, static_cast<std::uint64_t>(i + 1), k, val64);
            const auto t1 = Clock::now();
            lats.push_back(ns_between(t0, t1));
         }
         const auto tw1 = Clock::now();
         auto       st  = wal.stats();
         rows.push_back(Ws4Row{"low_load_q1", "egress_ring_fixed_500us", 1, st.avg_batch_size,
                               st.fdatasync_calls, compute_latency_stats(lats, ns_between(tw0, tw1))});
      }

      // 2. Multi-tenant concurrency scaling: 1, 2, 4, 8, 16 threads
      for (std::size_t th :
           {std::size_t(1), std::size_t(2), std::size_t(4), std::size_t(8), std::size_t(16)})
      {
         const std::size_t durable_per_t = (th <= 4) ? 100 : 60;

         // 2a. Baseline veritrie::DwalEngine sync per tx (wal_mtx + RootSlot::mtx across fdatasync)
         {
            veritrie::detail::ScopedTempDir dir{"ws4_mt_dwal"};
            veritrie::SegmentAllocator      sal{dir.path / "sal",
                                           veritrie::SalConfig{.segment_bytes = 8 * 1024 * 1024}};
            veritrie::CowArt                art{sal};
            veritrie::DwalEngine            dwal{dir.path / "wal", art};
            std::vector<std::vector<double>> per_t(th);
            std::vector<std::thread>         workers;
            const auto                       tw0 = Clock::now();
            for (std::size_t tid = 0; tid < th; ++tid)
            {
               workers.emplace_back([&, tid]()
               {
                  per_t[tid].reserve(durable_per_t);
                  for (std::size_t i = 0; i < durable_per_t; ++i)
                  {
                     auto                         k = make_fixed_key16("mt/", tid * 100000 + i);
                     const veritrie::DwalMutation m{
                         .is_remove = false, .key = k, .value = val64};
                     const auto t0 = Clock::now();
                     dwal.apply_batch(static_cast<std::uint16_t>(tid),
                                      std::span<const veritrie::DwalMutation>(&m, 1), true);
                     const auto t1 = Clock::now();
                     per_t[tid].push_back(ns_between(t0, t1));
                  }
               });
            }
            for (auto& w : workers)
               w.join();
            const auto          tw1 = Clock::now();
            std::vector<double> all;
            for (const auto& v : per_t)
               all.insert(all.end(), v.begin(), v.end());
            rows.push_back(Ws4Row{"multi_tenant_durable", "veritrie_dwal_sync", th, 1.0,
                                  th * durable_per_t,
                                  compute_latency_stats(all, ns_between(tw0, tw1))});
         }

         // 2b. Actual useVeriTrie.cpp path: Store::WriteSession::set_top_root with SyncPolicy::Flush
         // (Measured at 1, 4, 16 threads — serializes on Impl::state_mtx + DAG serialize + fdatasync)
         if (th == 1 || th == 4 || th == 16)
         {
            veritrie::detail::ScopedTempDir dir{"ws4_mt_store"};
            veritrie::Store                 store{
                dir.path,
                veritrie::StoreConfig{
                    .segment_bytes = 8 * 1024 * 1024,
                    .sync          = veritrie::SyncPolicy::Flush,
                },
                veritrie::OpenMode::Create};
            const std::size_t                store_per_t = (th == 16) ? 40 : 80;
            std::mutex                       top_mtx;
            veritrie::ArtRoot                top;
            std::vector<std::vector<double>> per_t(th);
            std::vector<std::thread>         workers;
            const auto                       tw0 = Clock::now();
            for (std::size_t tid = 0; tid < th; ++tid)
            {
               workers.emplace_back([&, tid]()
               {
                  auto ws = store.start_write_session();
                  per_t[tid].reserve(store_per_t);
                  for (std::size_t i = 0; i < store_per_t; ++i)
                  {
                     auto       k  = make_fixed_key16("st/", tid * 100000 + i);
                     const auto t0 = Clock::now();
                     {
                        std::lock_guard lk{top_mtx};
                        ws->upsert(top, as_cspan(k), as_cspan(val64));
                        ws->set_top_root(top, /*urgent=*/false);
                     }
                     const auto t1 = Clock::now();
                     per_t[tid].push_back(ns_between(t0, t1));
                  }
               });
            }
            for (auto& w : workers)
               w.join();
            const auto          tw1 = Clock::now();
            std::vector<double> all;
            for (const auto& v : per_t)
               all.insert(all.end(), v.begin(), v.end());
            rows.push_back(Ws4Row{"multi_tenant_durable", "veritrie_store_flush", th, 1.0,
                                  th * store_per_t,
                                  compute_latency_stats(all, ns_between(tw0, tw1))});
         }

         // 2c. Lockless Egress Ring + Adaptive Sliding Window (durable)
         {
            veritrie::detail::ScopedTempDir dir{"ws4_mt_adapt"};
            ws4::LocklessEgressWal          wal{dir.path / "egress.wal",
                                       ws4::CommitPolicy::AdaptiveSlidingWindow};
            std::vector<std::vector<double>> per_t(th);
            std::vector<std::thread>         workers;
            const auto                       tw0 = Clock::now();
            for (std::size_t tid = 0; tid < th; ++tid)
            {
               workers.emplace_back([&, tid]()
               {
                  per_t[tid].reserve(durable_per_t);
                  for (std::size_t i = 0; i < durable_per_t; ++i)
                  {
                     auto       k  = make_fixed_key16("mt/", tid * 100000 + i);
                     const auto t0 = Clock::now();
                     wal.append(static_cast<std::uint16_t>(tid), static_cast<std::uint64_t>(i + 1),
                                k, val64);
                     const auto t1 = Clock::now();
                     per_t[tid].push_back(ns_between(t0, t1));
                  }
               });
            }
            for (auto& w : workers)
               w.join();
            const auto          tw1 = Clock::now();
            auto                st  = wal.stats();
            std::vector<double> all;
            for (const auto& v : per_t)
               all.insert(all.end(), v.begin(), v.end());
            rows.push_back(Ws4Row{"multi_tenant_durable", "egress_ring_adaptive", th,
                                  st.avg_batch_size, st.fdatasync_calls,
                                  compute_latency_stats(all, ns_between(tw0, tw1))});
         }

         // 2d. Buffered DWAL (sync=false, mutex-contended) vs Async Lockless Egress Ring
         const std::size_t async_per_t = 4000;
         {
            veritrie::detail::ScopedTempDir dir{"ws4_mt_dwal_buf"};
            veritrie::SegmentAllocator      sal{dir.path / "sal",
                                           veritrie::SalConfig{.segment_bytes = 16 * 1024 * 1024}};
            veritrie::CowArt                art{sal};
            veritrie::DwalEngine            dwal{dir.path / "wal", art};
            std::vector<std::vector<double>> per_t(th);
            std::vector<std::thread>         workers;
            const auto                       tw0 = Clock::now();
            for (std::size_t tid = 0; tid < th; ++tid)
            {
               workers.emplace_back([&, tid]()
               {
                  per_t[tid].reserve(async_per_t);
                  for (std::size_t i = 0; i < async_per_t; ++i)
                  {
                     auto                         k = make_fixed_key16("mt/", tid * 100000 + i);
                     const veritrie::DwalMutation m{
                         .is_remove = false, .key = k, .value = val64};
                     const auto t0 = Clock::now();
                     dwal.apply_batch(static_cast<std::uint16_t>(tid),
                                      std::span<const veritrie::DwalMutation>(&m, 1), false);
                     const auto t1 = Clock::now();
                     per_t[tid].push_back(ns_between(t0, t1));
                  }
               });
            }
            for (auto& w : workers)
               w.join();
            const auto          tw1 = Clock::now();
            std::vector<double> all;
            for (const auto& v : per_t)
               all.insert(all.end(), v.begin(), v.end());
            rows.push_back(Ws4Row{"multi_tenant_async", "veritrie_dwal_buffered", th, 1.0, 0,
                                  compute_latency_stats(all, ns_between(tw0, tw1))});
         }

         {
            veritrie::detail::ScopedTempDir dir{"ws4_mt_ring_async"};
            ws4::LocklessEgressWal          wal{dir.path / "egress.wal",
                                       ws4::CommitPolicy::AsyncRingOnly};
            std::vector<std::vector<double>> per_t(th);
            std::vector<std::thread>         workers;
            const auto                       tw0 = Clock::now();
            for (std::size_t tid = 0; tid < th; ++tid)
            {
               workers.emplace_back([&, tid]()
               {
                  per_t[tid].reserve(async_per_t);
                  for (std::size_t i = 0; i < async_per_t; ++i)
                  {
                     auto       k  = make_fixed_key16("mt/", tid * 100000 + i);
                     const auto t0 = Clock::now();
                     wal.append(static_cast<std::uint16_t>(tid), static_cast<std::uint64_t>(i + 1),
                                k, val64);
                     const auto t1 = Clock::now();
                     per_t[tid].push_back(ns_between(t0, t1));
                  }
               });
            }
            for (auto& w : workers)
               w.join();
            wal.sync_barrier();
            const auto          tw1 = Clock::now();
            auto                st  = wal.stats();
            std::vector<double> all;
            for (const auto& v : per_t)
               all.insert(all.end(), v.begin(), v.end());
            rows.push_back(Ws4Row{"multi_tenant_async", "egress_ring_lockless", th,
                                  st.avg_batch_size, st.fdatasync_calls,
                                  compute_latency_stats(all, ns_between(tw0, tw1))});
         }
      }

      // 3. UrgentBarrier immediate-flush test under 16-thread load
      // 15 producer threads hammer AdaptiveSlidingWindow continuously; thread 0 sends 50 urgent=true commits.
      {
         veritrie::detail::ScopedTempDir dir{"ws4_urgent_16t"};
         ws4::LocklessEgressWal          wal{dir.path / "egress.wal",
                                    ws4::CommitPolicy::AdaptiveSlidingWindow};
         std::atomic<bool>               stop{false};
         std::vector<std::thread>        flooders;
         for (int tid = 1; tid <= 15; ++tid)
         {
            flooders.emplace_back([&, tid]()
            {
               std::uint64_t seq = 1;
               while (!stop.load(std::memory_order_relaxed))
               {
                  auto k = make_fixed_key16("fl/", static_cast<std::uint64_t>(tid * 1000000) + seq);
                  wal.append(static_cast<std::uint16_t>(tid), seq++, k, val64, false);
               }
            });
         }
         std::this_thread::sleep_for(std::chrono::milliseconds(20));

         std::vector<double> urgent_lats;
         urgent_lats.reserve(50);
         const auto tw0 = Clock::now();
         for (int i = 0; i < 50; ++i)
         {
            auto       k  = make_fixed_key16("urg/", static_cast<std::uint64_t>(i));
            const auto t0 = Clock::now();
            wal.append(0, static_cast<std::uint64_t>(i + 1), k, val64, /*urgent=*/true);
            const auto t1 = Clock::now();
            urgent_lats.push_back(ns_between(t0, t1));
         }
         const auto tw1 = Clock::now();
         stop.store(true);
         for (auto& th : flooders)
            th.join();
         auto st = wal.stats();
         rows.push_back(Ws4Row{"urgent_bypass_16t", "egress_ring_urgent_under_load", 16,
                               st.avg_batch_size, st.urgent_flushes,
                               compute_latency_stats(urgent_lats, ns_between(tw0, tw1))});
      }

      auto find_ops = [&](std::string_view sc, std::string_view eng, std::size_t th) -> double
      {
         for (const auto& r : rows)
            if (r.scenario == sc && r.engine == eng && r.threads == th)
               return r.stats.ops_per_sec;
         return 0.0;
      };
      auto usl_adapt_dur = fit_usl_1_2_4(find_ops("multi_tenant_durable", "egress_ring_adaptive", 1),
                                         find_ops("multi_tenant_durable", "egress_ring_adaptive", 2),
                                         find_ops("multi_tenant_durable", "egress_ring_adaptive", 4));
      auto usl_ring_async = fit_usl_1_2_4(find_ops("multi_tenant_async", "egress_ring_lockless", 1),
                                          find_ops("multi_tenant_async", "egress_ring_lockless", 2),
                                          find_ops("multi_tenant_async", "egress_ring_lockless", 4));

      std::ostringstream oss;
      oss << "{\n  \"results\": [\n";
      for (std::size_t i = 0; i < rows.size(); ++i)
      {
         const auto& r = rows[i];
         oss << std::fixed << std::setprecision(2)
             << "    {\"scenario\":\"" << r.scenario << "\",\"engine\":\"" << r.engine
             << "\",\"threads\":" << r.threads
             << ",\"avg_batch_size\":" << r.avg_batch_size
             << ",\"fdatasync_calls\":" << r.fdatasyncs
             << ",\"stats\":" << format_latency_json(r.stats) << "}"
             << (i + 1 < rows.size() ? "," : "") << "\n";
      }
      oss << "  ],\n  \"usl_projections\": {\n"
          << std::setprecision(4)
          << "    \"egress_ring_adaptive_durable\":{\"sigma\":" << usl_adapt_dur.sigma
          << ",\"kappa\":" << usl_adapt_dur.kappa << std::setprecision(1)
          << ",\"proj_8c\":" << usl_adapt_dur.proj_8
          << ",\"proj_16c\":" << usl_adapt_dur.proj_16 << "},\n"
          << std::setprecision(4)
          << "    \"egress_ring_lockless_async\":{\"sigma\":" << usl_ring_async.sigma
          << ",\"kappa\":" << usl_ring_async.kappa << std::setprecision(1)
          << ",\"proj_8c\":" << usl_ring_async.proj_8
          << ",\"proj_16c\":" << usl_ring_async.proj_16 << "}\n  }\n}";
      return oss.str();
   }

   // =========================================================================
   // Isolated Subprocess RSS Cases (--rss-case)
   // =========================================================================

   int run_rss_case(std::string_view name)
   {
      RssSnapshot                   before = read_rss_snapshot();
      RssSnapshot                   after{};
      std::uint64_t                 disk_bytes = 0;
      std::optional<veritrie::SalStats> sal_stats;

      if (name == "ws1_flat_64m")
      {
         auto buf = make_pattern_bytes(64 * 1024 * 1024, 0x1111ull);
         auto d   = ws1::flat_sha256_evp_reused(buf.data(), buf.size());
         (void)d;
         after = read_rss_snapshot();
      }
      else if (name == "ws1_chunked_128k_4t_64m")
      {
         auto            buf = make_pattern_bytes(64 * 1024 * 1024, 0x1111ull);
         ws1::WorkerPool pool(4);
         auto            tr = ws1::build_chunked_merkle(buf.data(), buf.size(), 131072, pool, true);
         (void)tr.root;
         after = read_rss_snapshot();
      }
      else if (name == "ws2_veritrie_delta_256sess" || name == "ws2_veritrie_delta_256sess_dos_capped")
      {
         const bool                      is_dos = (name == "ws2_veritrie_delta_256sess_dos_capped");
         veritrie::detail::ScopedTempDir dir{"rss_ws2_delta"};
         veritrie::Store                 store{
             dir.path,
             veritrie::StoreConfig{
                 .segment_bytes             = 64ull * 1024 * 1024,
                 .default_delta_quota_bytes = 65536,
             },
             veritrie::OpenMode::Create};
         {
            auto              ws = store.start_write_session();
            veritrie::ArtRoot base;
            for (std::uint64_t i = 0; i < 10'000; ++i)
            {
               auto k = make_fixed_key16("acct/", i);
               auto v = make_pattern_bytes(64, i);
               ws->upsert(base, as_cspan(k), as_cspan(v));
            }
            ws->set_top_root(base);
         }

         std::vector<veritrie::Delta> deltas;
         deltas.reserve(256);
         auto big4k = make_pattern_bytes(4096, 999);
         for (int s = 0; s < 256; ++s)
         {
            veritrie::Delta d{65536};
            if (is_dos)
            {
               try
               {
                  for (int w = 0; w < 256; ++w)
                  {
                     auto k = make_fixed_key16("spec/", static_cast<std::uint64_t>(s * 1000 + w));
                     d.put(as_cspan(k), as_cspan(big4k));
                  }
               }
               catch (const veritrie::DeltaQuotaExceeded&)
               {
               }
            }
            else
            {
               for (int w = 0; w < 15; ++w)
               {
                  auto k = make_fixed_key16("spec/", static_cast<std::uint64_t>(s * 100 + w));
                  d.put(as_cspan(k), as_cspan(big4k));
               }
            }
            deltas.push_back(std::move(d));
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = store.allocator().stats();
      }
      else if (name == "ws2_txsession_256sess")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws2_tx"};
         veritrie::SegmentAllocator      sal{dir.path / "sal",
                                        veritrie::SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
         veritrie::CowArt                art{sal};
         veritrie::ArtRoot               base;
         {
            veritrie::TxSession init{art, base};
            for (std::uint64_t i = 0; i < 10'000; ++i)
               init.upsert(make_fixed_key16("acct/", i), make_pattern_bytes(64, i));
            base = init.commit().post_root;
            art.drain_garbage(20000);
         }

         std::vector<std::unique_ptr<veritrie::TxSession>> sess;
         sess.reserve(256);
         auto big4k = make_pattern_bytes(4096, 999);
         for (int s = 0; s < 256; ++s)
         {
            auto tx = std::make_unique<veritrie::TxSession>(art, base);
            for (int w = 0; w < 16; ++w)
               tx->upsert(make_fixed_key16("spec/", static_cast<std::uint64_t>(s * 100 + w)), big4k);
            sess.push_back(std::move(tx));
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = sal.stats();
      }
      else if (name == "ws2_pinned_256sess_64k_cap" || name == "ws2_pinned_256sess_dos_capped")
      {
         const bool                      is_dos = (name == "ws2_pinned_256sess_dos_capped");
         const std::size_t               cap    = 65536;
         veritrie::detail::ScopedTempDir dir{"rss_ws2_pin"};
         veritrie::SegmentAllocator      sal{dir.path / "sal",
                                        veritrie::SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
         veritrie::CowArt                art{sal};
         veritrie::ArtRoot               base;
         {
            veritrie::TxSession init{art, base};
            for (std::uint64_t i = 0; i < 10'000; ++i)
               init.upsert(make_fixed_key16("acct/", i), make_pattern_bytes(64, i));
            base = init.commit().post_root;
            art.drain_garbage(20000);
         }

         ws2::PinnedHandleManager                             mgr{cap, 32};
         std::vector<std::shared_ptr<ws2::PinnedStateHandle>> handles;
         handles.reserve(256);
         auto big4k = make_pattern_bytes(4096, 999);
         for (int s = 0; s < 256; ++s)
         {
            auto h = mgr.open_stream(static_cast<std::uint64_t>(s + 1), 1, art, base);
            if (is_dos)
            {
               try
               {
                  for (int w = 0; w < 256; ++w)
                     h->upsert(make_fixed_key16("spec/", static_cast<std::uint64_t>(s * 1000 + w)),
                               big4k);
               }
               catch (const ws2::ArenaQuotaExceeded&)
               {
               }
            }
            else
            {
               for (int w = 0; w < 15; ++w)
                  h->upsert(make_fixed_key16("spec/", static_cast<std::uint64_t>(s * 100 + w)), big4k);
            }
            handles.push_back(std::move(h));
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = sal.stats();
      }
      else if (name == "ws3_veritrie_hot_50k" || name == "ws3_veritrie_demoted_50k")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws3_art"};
         // Use 4 MiB segments so ~5 segments seal and actually demote to segments.cold
         veritrie::SegmentAllocator sal{dir.path / "sal",
                                        veritrie::SalConfig{.segment_bytes = 4ull * 1024 * 1024}};
         veritrie::CowArt           art{sal};
         veritrie::ArtRoot          root;
         {
            veritrie::DwalEngine dwal{dir.path / "dwal", art};
            for (std::uint64_t i = 0; i < 50'000; ++i)
               dwal.upsert(0, make_fixed_key16("hist/", i), make_pattern_bytes(256, i + 555));
            root = dwal.flush(0, true);
            art.drain_garbage(30000);
         }
         if (name == "ws3_veritrie_demoted_50k")
            sal.demote_sealed_hot_segments();
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = sal.stats();
      }
      else if (name == "ws3_veritrie_store_50k")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws3_store"};
         {
            veritrie::Store st{dir.path,
                               veritrie::StoreConfig{.segment_bytes = 4ull * 1024 * 1024},
                               veritrie::OpenMode::Create};
            auto              ws = st.start_write_session();
            veritrie::ArtRoot r;
            for (std::uint64_t i = 0; i < 50'000; ++i)
            {
               auto k = make_fixed_key16("hist/", i);
               auto v = make_pattern_bytes(256, i + 555);
               ws->upsert(r, as_cspan(k), as_cspan(v));
            }
            ws->set_top_root(r);
         }
         // Reopen ReadOnly cleanly without builder heap
         veritrie::Store reopened{dir.path,
                                  veritrie::StoreConfig{.segment_bytes = 4ull * 1024 * 1024},
                                  veritrie::OpenMode::ReadOnly};
         auto                  rs  = reopened.start_read_session();
         auto                  ws  = reopened.start_write_session();
         auto                  top = ws->get_top_root();
         std::vector<char>     out;
         volatile std::uint8_t acc = 0;
         for (std::uint64_t i = 0; i < 50'000; ++i)
         {
            auto k = make_fixed_key16("hist/", i);
            if (rs->get(top, as_cspan(k), &out) && !out.empty())
               acc ^= static_cast<std::uint8_t>(out[0]);
         }
         (void)acc;
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = reopened.allocator().stats();
      }
      else if (name == "ws3_dax_50k" || name == "ws3_dax_50k_cold")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws3_dax"};
         std::vector<veritrie::KvEntry>  entries;
         entries.reserve(50'000);
         for (std::uint64_t i = 0; i < 50'000; ++i)
         {
            auto k = make_fixed_key16("hist/", i);
            auto v = make_pattern_bytes(256, i + 555);
            entries.push_back(veritrie::KvEntry{
                .key   = {k.begin(), k.end()},
                .value = std::move(v),
                .tag   = veritrie::ValueTag::Bytes,
            });
         }
         auto ext_path = dir.path / "hist_50k.dax";
         {
            auto ext = ws3::DaxExtentFile::compact_and_open(ext_path, 0, 99, entries);
         }
         entries.clear();
         entries.shrink_to_fit();
         auto ext = ws3::DaxExtentFile::open_readonly(ext_path);
         if (name == "ws3_dax_50k_cold")
         {
            ext->drop_page_cache();
         }
         else
         {
            volatile std::uint8_t acc = 0;
            for (std::uint64_t i = 0; i < 50'000; ++i)
            {
               auto v = ext->get_view(make_fixed_key16("hist/", i));
               if (v && !v->empty())
                  acc ^= static_cast<std::uint8_t>((*v)[0]);
            }
            (void)acc;
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
      }
      else if (name == "ws3_veritrie_blobs_16m_hot" || name == "ws3_veritrie_blobs_16m_demoted")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws3_vblobs"};
         veritrie::SegmentAllocator      sal{dir.path / "sal",
                                        veritrie::SalConfig{.segment_bytes = 4ull * 1024 * 1024}};
         veritrie::CowArt                art{sal};
         veritrie::ArtRoot               root;
         for (std::uint64_t i = 0; i < 64; ++i)
            root = art.upsert(root, make_fixed_key16("site/", i),
                              make_pattern_bytes(256 * 1024, i + 101));
         art.drain_garbage(4096);
         if (name == "ws3_veritrie_blobs_16m_demoted")
            sal.demote_sealed_hot_segments();
         volatile std::uint8_t acc = 0;
         for (std::uint64_t i = 0; i < 64; ++i)
         {
            art.view(root, make_fixed_key16("site/", i),
                     [&](veritrie::ValueTag, std::span<const std::byte> v)
                     {
                        if (!v.empty())
                           acc ^= static_cast<std::uint8_t>(v[0]);
                     });
         }
         (void)acc;
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = sal.stats();
      }
      else if (name == "ws3_dax_blobs_16m")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws3_dax_blobs"};
         std::vector<veritrie::KvEntry>  entries;
         for (std::uint64_t i = 0; i < 64; ++i)
         {
            auto k = make_fixed_key16("site/", i);
            auto v = make_pattern_bytes(256 * 1024, i + 101);
            entries.push_back(veritrie::KvEntry{
                .key   = {k.begin(), k.end()},
                .value = std::move(v),
                .tag   = veritrie::ValueTag::Bytes});
         }
         auto ext_path = dir.path / "sites_16m.dax";
         {
            auto ext = ws3::DaxExtentFile::compact_and_open(ext_path, 0, 99, entries);
         }
         entries.clear();
         entries.shrink_to_fit();
         auto                  ext = ws3::DaxExtentFile::open_readonly(ext_path);
         volatile std::uint8_t acc = 0;
         for (std::uint64_t i = 0; i < 64; ++i)
         {
            auto v = ext->get_view(make_fixed_key16("site/", i));
            if (v && !v->empty())
               acc ^= static_cast<std::uint8_t>((*v)[0]);
         }
         (void)acc;
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
      }
      else if (name == "ws4_dwal_sync_4t")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws4_dwal"};
         veritrie::SegmentAllocator      sal{dir.path / "sal",
                                        veritrie::SalConfig{.segment_bytes = 8 * 1024 * 1024}};
         veritrie::CowArt                art{sal};
         veritrie::DwalEngine            dwal{dir.path / "wal", art};
         auto                            val64 = make_pattern_bytes(64, 1);
         for (int i = 0; i < 200; ++i)
         {
            auto                         k = make_fixed_key16("w/", static_cast<std::uint64_t>(i));
            const veritrie::DwalMutation m{.is_remove = false, .key = k, .value = val64};
            dwal.apply_batch(static_cast<std::uint16_t>(i % 4),
                             std::span<const veritrie::DwalMutation>(&m, 1), false);
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
      }
      else if (name == "ws4_store_flush_4t")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws4_store"};
         veritrie::Store                 store{
             dir.path,
             veritrie::StoreConfig{
                 .segment_bytes = 8 * 1024 * 1024,
                 .sync          = veritrie::SyncPolicy::Flush,
             },
             veritrie::OpenMode::Create};
         auto              ws    = store.start_write_session();
         auto              val64 = make_pattern_bytes(64, 1);
         veritrie::ArtRoot top;
         for (int i = 0; i < 200; ++i)
         {
            auto k = make_fixed_key16("w/", static_cast<std::uint64_t>(i));
            ws->upsert(top, as_cspan(k), as_cspan(val64));
            ws->set_top_root(top, false);
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
         sal_stats  = store.allocator().stats();
      }
      else if (name == "ws4_egress_ring_4t")
      {
         veritrie::detail::ScopedTempDir dir{"rss_ws4_ring"};
         ws4::LocklessEgressWal          wal{dir.path / "egress.wal",
                                    ws4::CommitPolicy::AdaptiveSlidingWindow};
         auto                            val64 = make_pattern_bytes(64, 1);
         for (int i = 0; i < 200; ++i)
         {
            wal.append(static_cast<std::uint16_t>(i % 4), static_cast<std::uint64_t>(i + 1),
                       make_fixed_key16("w/", static_cast<std::uint64_t>(i)), val64);
         }
         after      = read_rss_snapshot();
         disk_bytes = directory_disk_bytes(dir.path);
      }
      else
      {
         std::cerr << "Unknown rss-case: " << name << "\n";
         return 2;
      }

      std::cout << "{\"case\":\"" << name << "\",\"disk_bytes\":" << disk_bytes;
      if (sal_stats)
      {
         std::cout << ",\"sal\":{\"live_objects\":" << sal_stats->live_objects
                   << ",\"hot_segments\":" << sal_stats->hot_segments
                   << ",\"hot_segment_bytes\":" << sal_stats->hot_segment_bytes
                   << ",\"cold_segments\":" << sal_stats->cold_segments
                   << ",\"cold_file_bytes\":" << sal_stats->cold_file_bytes << "}";
      }
      std::cout << ",\"before\":" << format_rss_json(before)
                << ",\"after\":" << format_rss_json(after) << "}\n";
      return 0;
   }
}  // namespace

int main(int argc, char** argv)
{
   bool        self_test = false;
   std::string ws        = "all";
   std::string rss_case;

   for (int i = 1; i < argc; ++i)
   {
      std::string_view arg(argv[i]);
      if (arg == "--self-test")
      {
         self_test = true;
      }
      else if (arg == "--ws" && i + 1 < argc)
      {
         ws = argv[++i];
      }
      else if (arg == "--rss-case" && i + 1 < argc)
      {
         rss_case = argv[++i];
      }
   }

   if (self_test)
   {
      const bool ok1 = ws1::self_test();
      const bool ok2 = ws2::self_test();
      const bool ok3 = ws3::self_test();
      const bool ok4 = ws4::self_test();
      std::cout << "{\"self_test\":{\"ws1\":" << (ok1 ? "true" : "false")
                << ",\"ws2\":" << (ok2 ? "true" : "false")
                << ",\"ws3\":" << (ok3 ? "true" : "false")
                << ",\"ws4\":" << (ok4 ? "true" : "false") << "}}\n";
      return (ok1 && ok2 && ok3 && ok4) ? 0 : 1;
   }

   if (!rss_case.empty())
      return run_rss_case(rss_case);

   if (ws == "1")
   {
      std::cout << run_ws1_json() << "\n";
      return 0;
   }
   if (ws == "2")
   {
      std::cout << run_ws2_json() << "\n";
      return 0;
   }
   if (ws == "3")
   {
      std::cout << run_ws3_json() << "\n";
      return 0;
   }
   if (ws == "4")
   {
      std::cout << run_ws4_json() << "\n";
      return 0;
   }
   if (ws == "all")
   {
      std::string j1 = run_ws1_json();
      std::string j2 = run_ws2_json();
      std::string j3 = run_ws3_json();
      std::string j4 = run_ws4_json();
      std::cout << "{\n"
                << "  \"ws1\": " << j1 << ",\n"
                << "  \"ws2\": " << j2 << ",\n"
                << "  \"ws3\": " << j3 << ",\n"
                << "  \"ws4\": " << j4 << "\n"
                << "}\n";
      return 0;
   }

   std::cerr << "Usage: workstream_eval_bench [--self-test] [--ws 1|2|3|4|all] [--rss-case NAME]\n";
   return 2;
}
