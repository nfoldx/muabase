// Reproducible storage-engine benchmark for veritrie vs SQLite WAL.
//
// Workload matches SpacetimeDB's account-transfer benchmark:
//   - 10,000 accounts, 64-bit integer balances
//   - Each transfer reads (from, to), validates balance >= amount, updates both
//   - Two contention profiles: alpha = 0.0 (uniform) and alpha = 1.5 (Zipf power-law)
//   - Plus cryptographic verifiability overhead (Merkle root, inclusion proof, offline verify)
//
// Build (from repo root):
//   g++ -O3 -std=c++20 -DNDEBUG -DWITH_SQLITE -Ilibraries/veritrie/include \
//     libraries/veritrie/src/*.cpp bench/veritrie_bench.cpp \
//     -lsqlite3 -lcrypto -lpthread -o /tmp/veritrie_bench
//
// Run:
//   /tmp/veritrie_bench [--json] [--fast]

#include <veritrie/cow_art.hpp>
#include <veritrie/dwal.hpp>
#include <veritrie/node_mode.hpp>
#include <veritrie/proof.hpp>
#include <veritrie/sal.hpp>
#include <veritrie/tx_session.hpp>

#ifdef WITH_SQLITE
#include <sqlite3.h>
#endif

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <optional>
#include <random>
#include <string>
#include <string_view>
#include <veritrie/detail/temp_dir.hpp>
#include <vector>

using namespace veritrie;
using Clock = std::chrono::steady_clock;

namespace
{
   struct ScopedDir : veritrie::detail::ScopedTempDir
   {
      explicit ScopedDir(const std::string& name)
          : veritrie::detail::ScopedTempDir("muabase_bench_" + name)
      {
      }
   };

   struct KeyBuf
   {
      std::array<std::byte, 8> bytes{};
      explicit KeyBuf(std::uint32_t id)
      {
         bytes[0] = std::byte{'a'};
         bytes[1] = std::byte{'c'};
         bytes[2] = std::byte{'c'};
         bytes[3] = std::byte{'/'};
         bytes[4] = static_cast<std::byte>((id >> 24) & 0xFF);
         bytes[5] = static_cast<std::byte>((id >> 16) & 0xFF);
         bytes[6] = static_cast<std::byte>((id >> 8) & 0xFF);
         bytes[7] = static_cast<std::byte>(id & 0xFF);
      }
      std::span<const std::byte> span() const { return bytes; }
   };

   std::array<std::byte, 8> encode_i64(std::int64_t v)
   {
      std::array<std::byte, 8> out{};
      std::memcpy(out.data(), &v, sizeof(v));
      return out;
   }

   std::int64_t decode_i64(std::span<const std::byte> sp)
   {
      std::int64_t v = 0;
      if (sp.size() >= sizeof(v))
         std::memcpy(&v, sp.data(), sizeof(v));
      return v;
   }

   struct ZipfGenerator
   {
      std::vector<double> cdf;
      ZipfGenerator(std::uint32_t n, double alpha)
      {
         cdf.resize(n);
         double sum = 0.0;
         for (std::uint32_t i = 0; i < n; ++i)
         {
            sum += 1.0 / std::pow(static_cast<double>(i + 1), alpha);
            cdf[i] = sum;
         }
         for (auto& v : cdf)
            v /= sum;
      }

      std::uint32_t sample(std::mt19937_64& rng) const
      {
         std::uniform_real_distribution<double> dist(0.0, 1.0);
         double                                 u  = dist(rng);
         auto                                   it = std::lower_bound(cdf.begin(), cdf.end(), u);
         return static_cast<std::uint32_t>(
             std::min<std::size_t>(std::distance(cdf.begin(), it), cdf.size() - 1));
      }
   };

   struct TransferOp
   {
      std::uint32_t from;
      std::uint32_t to;
      std::int64_t  amount;
   };

   std::vector<TransferOp> generate_ops(std::uint32_t num_accounts,
                                        std::size_t   num_ops,
                                        double        alpha,
                                        std::uint64_t seed)
   {
      std::mt19937_64                              rng(seed);
      std::vector<TransferOp>                      ops;
      ops.reserve(num_ops);
      std::uniform_int_distribution<std::uint32_t> uni(0, num_accounts - 1);
      std::optional<ZipfGenerator>                 zipf;
      if (alpha > 0.0)
         zipf.emplace(num_accounts, alpha);

      for (std::size_t i = 0; i < num_ops; ++i)
      {
         std::uint32_t a = zipf ? zipf->sample(rng) : uni(rng);
         std::uint32_t b = zipf ? zipf->sample(rng) : uni(rng);
         while (b == a)
            b = zipf ? zipf->sample(rng) : uni(rng);
         ops.push_back({a, b, 1});
      }
      return ops;
   }

   struct BenchRow
   {
      std::string workload;
      std::string engine;
      double      tps     = 0.0;
      double      p50_us  = 0.0;
      double      p99_us  = 0.0;
      std::size_t ops     = 0;
   };

   BenchRow summarize(const std::string&   workload,
                      const std::string&   engine,
                      double               total_sec,
                      std::vector<double>& lat_us)
   {
      BenchRow r;
      r.workload = workload;
      r.engine   = engine;
      r.ops      = lat_us.size();
      r.tps      = total_sec > 0.0 ? static_cast<double>(lat_us.size()) / total_sec : 0.0;
      if (!lat_us.empty())
      {
         std::sort(lat_us.begin(), lat_us.end());
         r.p50_us = lat_us[lat_us.size() * 50 / 100];
         r.p99_us = lat_us[lat_us.size() * 99 / 100];
      }
      return r;
   }

   BenchRow bench_dwal(const std::string&             workload,
                       const std::string&             label,
                       std::uint32_t                  num_accounts,
                       const std::vector<TransferOp>& ops,
                       std::size_t                    sync_every_n,
                       std::size_t                    merkle_every_n)
   {
      ScopedDir        dir{"dwal"};
      SegmentAllocator sal{dir.path / "sal", SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
      CowArt           art{sal};

      ArtRoot base;
      {
         DwalConfig seed_cfg{.swap_threshold_ops = 500'000, .sync_wal_on_write = false};
         DwalEngine seeder{dir.path / "seed_wal", art, seed_cfg};
         for (std::uint32_t i = 0; i < num_accounts; ++i)
         {
            KeyBuf k{i};
            auto   v = encode_i64(1'000'000'000);
            seeder.upsert(0, k.span(), v);
         }
         base = seeder.flush(0, true);
      }

      DwalConfig cfg{.swap_threshold_ops = 500'000, .sync_wal_on_write = false};
      DwalEngine dwal{dir.path / "wal", art, cfg};
      dwal.set_base_root(0, base);

      Merkleizer merkle{art};
      if (merkle_every_n > 0)
         (void)merkle.compute_root(base);

      std::vector<double> lat_us;
      lat_us.reserve(ops.size());

      auto t0 = Clock::now();
      for (std::size_t i = 0; i < ops.size(); ++i)
      {
         auto   op_start = Clock::now();
         KeyBuf kf{ops[i].from};
         KeyBuf kt{ops[i].to};
         auto   fb = dwal.get(0, kf.span());
         auto   tb = dwal.get(0, kt.span());
         if (fb && tb)
         {
            auto fval = decode_i64(*fb);
            auto tval = decode_i64(*tb);
            if (fval >= ops[i].amount)
            {
               auto nf = encode_i64(fval - ops[i].amount);
               auto nt = encode_i64(tval + ops[i].amount);
               const std::array<DwalMutation, 2> batch = {
                   DwalMutation{.is_remove = false, .key = kf.span(), .value = nf},
                   DwalMutation{.is_remove = false, .key = kt.span(), .value = nt},
               };
               const bool do_sync = (sync_every_n > 0) && (((i + 1) % sync_every_n) == 0);
               dwal.apply_batch(0, batch, do_sync);
            }
         }
         if (merkle_every_n > 0 && ((i + 1) % merkle_every_n == 0))
         {
            ArtRoot r = dwal.flush(0, true);
            (void)merkle.compute_root(r);
         }
         auto op_end = Clock::now();
         lat_us.push_back(std::chrono::duration<double, std::micro>(op_end - op_start).count());
      }
      auto   t1        = Clock::now();
      double total_sec = std::chrono::duration<double>(t1 - t0).count();
      return summarize(workload, label, total_sec, lat_us);
   }

   BenchRow bench_tx_session(const std::string&             workload,
                             const std::string&             label,
                             std::uint32_t                  num_accounts,
                             const std::vector<TransferOp>& ops)
   {
      ScopedDir        dir{"tx_session"};
      SegmentAllocator sal{dir.path / "sal", SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
      CowArt           art{sal};

      ArtRoot root;
      {
         TxSession init{art, root};
         for (std::uint32_t i = 0; i < num_accounts; ++i)
         {
            KeyBuf k{i};
            auto   v = encode_i64(1'000'000'000);
            init.upsert(k.span(), v);
         }
         root = init.commit().post_root;
      }

      std::vector<double> lat_us;
      lat_us.reserve(ops.size());

      auto t0 = Clock::now();
      for (std::size_t i = 0; i < ops.size(); ++i)
      {
         auto      op_start = Clock::now();
         TxSession tx{art, root};
         KeyBuf    kf{ops[i].from};
         KeyBuf    kt{ops[i].to};
         auto      fb = tx.get(kf.span());
         auto      tb = tx.get(kt.span());
         if (fb && tb)
         {
            auto fval = decode_i64(*fb);
            auto tval = decode_i64(*tb);
            if (fval >= ops[i].amount)
            {
               auto nf = encode_i64(fval - ops[i].amount);
               auto nt = encode_i64(tval + ops[i].amount);
               tx.upsert(kf.span(), nf);
               tx.upsert(kt.span(), nt);
            }
         }
         root = tx.commit().post_root;
         if ((i & 255) == 255)
            art.drain_garbage(2048);
         auto op_end = Clock::now();
         lat_us.push_back(std::chrono::duration<double, std::micro>(op_end - op_start).count());
      }
      auto   t1        = Clock::now();
      double total_sec = std::chrono::duration<double>(t1 - t0).count();
      return summarize(workload, label, total_sec, lat_us);
   }

#ifdef WITH_SQLITE
   BenchRow bench_sqlite(const std::string&             workload,
                         const std::string&             label,
                         std::uint32_t                  num_accounts,
                         const std::vector<TransferOp>& ops,
                         const char*                    sync_mode)
   {
      ScopedDir   dir{"sqlite_" + std::string(sync_mode)};
      std::string db_path = (dir.path / "bank.sqlite").string();
      sqlite3*    db      = nullptr;
      sqlite3_open(db_path.c_str(), &db);

      auto exec = [&](const std::string& sql)
      {
         char* err = nullptr;
         if (sqlite3_exec(db, sql.c_str(), nullptr, nullptr, &err) != SQLITE_OK)
         {
            std::cerr << "SQLite error: " << (err ? err : "unknown") << "\n";
            sqlite3_free(err);
         }
      };

      exec("PRAGMA journal_mode=WAL;");
      exec(std::string("PRAGMA synchronous=") + sync_mode + ";");
      exec("CREATE TABLE accounts (id INTEGER PRIMARY KEY, balance INTEGER NOT NULL);");
      exec("BEGIN;");
      sqlite3_stmt* ins = nullptr;
      sqlite3_prepare_v2(db, "INSERT INTO accounts(id, balance) VALUES (?, ?);", -1, &ins, nullptr);
      for (std::uint32_t i = 0; i < num_accounts; ++i)
      {
         sqlite3_reset(ins);
         sqlite3_bind_int(ins, 1, static_cast<int>(i));
         sqlite3_bind_int64(ins, 2, 1'000'000'000);
         sqlite3_step(ins);
      }
      sqlite3_finalize(ins);
      exec("COMMIT;");

      sqlite3_stmt* sel = nullptr;
      sqlite3_stmt* upd = nullptr;
      sqlite3_prepare_v2(db, "SELECT balance FROM accounts WHERE id = ?;", -1, &sel, nullptr);
      sqlite3_prepare_v2(db, "UPDATE accounts SET balance = ? WHERE id = ?;", -1, &upd, nullptr);

      std::vector<double> lat_us;
      lat_us.reserve(ops.size());

      auto t0 = Clock::now();
      for (std::size_t i = 0; i < ops.size(); ++i)
      {
         auto op_start = Clock::now();
         exec("BEGIN IMMEDIATE;");
         std::int64_t fval = 0, tval = 0;
         sqlite3_reset(sel);
         sqlite3_bind_int(sel, 1, static_cast<int>(ops[i].from));
         if (sqlite3_step(sel) == SQLITE_ROW)
            fval = sqlite3_column_int64(sel, 0);

         sqlite3_reset(sel);
         sqlite3_bind_int(sel, 1, static_cast<int>(ops[i].to));
         if (sqlite3_step(sel) == SQLITE_ROW)
            tval = sqlite3_column_int64(sel, 0);

         if (fval >= ops[i].amount)
         {
            sqlite3_reset(upd);
            sqlite3_bind_int64(upd, 1, fval - ops[i].amount);
            sqlite3_bind_int(upd, 2, static_cast<int>(ops[i].from));
            sqlite3_step(upd);

            sqlite3_reset(upd);
            sqlite3_bind_int64(upd, 1, tval + ops[i].amount);
            sqlite3_bind_int(upd, 2, static_cast<int>(ops[i].to));
            sqlite3_step(upd);
         }
         exec("COMMIT;");
         auto op_end = Clock::now();
         lat_us.push_back(std::chrono::duration<double, std::micro>(op_end - op_start).count());
      }
      auto   t1        = Clock::now();
      double total_sec = std::chrono::duration<double>(t1 - t0).count();

      sqlite3_finalize(sel);
      sqlite3_finalize(upd);
      sqlite3_close(db);
      return summarize(workload, label, total_sec, lat_us);
   }
#endif

   BenchRow bench_mode_runtime(const std::string&             workload,
                               const std::string&             label,
                               std::uint32_t                  num_accounts,
                               const std::vector<TransferOp>& ops,
                               NodeModeConfig                 cfg)
   {
      ScopedDir dir{"mode"};
      {
         ModeRuntime seeder(dir.path, NodeModeConfig{
                                          .mode               = NodeExecutionMode::Standalone,
                                          .sync_wal_on_commit = false,
                                          .segment_bytes      = 64ull * 1024 * 1024,
                                      });
         for (std::uint32_t i = 0; i < num_accounts; ++i)
         {
            KeyBuf k{i};
            auto   v = encode_i64(1'000'000'000);
            (void)seeder.commit_kv(k.span(), v);
         }
         seeder.flush_and_sync();
      }

      ModeRuntime         rt(dir.path, std::move(cfg));
      std::vector<double> lat_us;
      lat_us.reserve(ops.size());

      auto t0 = Clock::now();
      for (std::size_t i = 0; i < ops.size(); ++i)
      {
         auto   op_start = Clock::now();
         KeyBuf kf{ops[i].from};
         KeyBuf kt{ops[i].to};
         auto   fb = rt.get(kf.span());
         auto   tb = rt.get(kt.span());
         if (fb && tb)
         {
            auto fval = decode_i64(*fb);
            auto tval = decode_i64(*tb);
            if (fval >= ops[i].amount)
            {
               auto nf = encode_i64(fval - ops[i].amount);
               auto nt = encode_i64(tval + ops[i].amount);
               (void)rt.commit_kv(kf.span(), nf);
               (void)rt.commit_kv(kt.span(), nt);
            }
         }
         auto op_end = Clock::now();
         lat_us.push_back(std::chrono::duration<double, std::micro>(op_end - op_start).count());
      }
      auto   t1        = Clock::now();
      double total_sec = std::chrono::duration<double>(t1 - t0).count();
      return summarize(workload, label, total_sec, lat_us);
   }

   struct MerkleBenchResult
   {
      double        full_root_ms       = 0.0;
      std::uint64_t full_hashed        = 0;
      double        inc_root_ms        = 0.0;
      std::uint64_t inc_hashed         = 0;
      std::uint64_t inc_cache_hits     = 0;
      double        prove_p50_us       = 0.0;
      double        prove_p99_us       = 0.0;
      double        verify_p50_us      = 0.0;
      double        verify_p99_us      = 0.0;
      double        avg_steps          = 0.0;
      double        range_prove_p50_us = 0.0;
      double        range_prove_p99_us = 0.0;
      double        range_verify_p50_us = 0.0;
      double        range_verify_p99_us = 0.0;
   };

   MerkleBenchResult bench_merkle(std::uint32_t num_accounts, std::uint32_t num_proofs)
   {
      ScopedDir        dir{"merkle"};
      SegmentAllocator sal{dir.path / "sal", SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
      CowArt           art{sal};
      DwalEngine       dwal{dir.path / "wal", art, DwalConfig{}};
      for (std::uint32_t i = 0; i < num_accounts; ++i)
      {
         KeyBuf k{i};
         auto   v = encode_i64(1'000'000 + i);
         dwal.upsert(0, k.span(), v);
      }
      ArtRoot    root = dwal.flush(0, true);
      Merkleizer merkle{art};

      auto t0 = Clock::now();
      (void)merkle.compute_root(root);
      auto   t1  = Clock::now();
      auto   st0 = merkle.stats();

      for (std::uint32_t i = 0; i < 100; ++i)
      {
         KeyBuf k{(i * 97) % num_accounts};
         auto   v = encode_i64(2'000'000 + i);
         dwal.upsert(0, k.span(), v);
      }
      ArtRoot     root2    = dwal.flush(0, true);
      auto        t2       = Clock::now();
      Checksum256 inc_root = merkle.compute_root(root2);
      auto        t3       = Clock::now();
      auto        st1      = merkle.stats();

      std::vector<double> prove_us, verify_us;
      prove_us.reserve(num_proofs);
      verify_us.reserve(num_proofs);
      std::size_t total_steps = 0;
      for (std::uint32_t i = 0; i < num_proofs; ++i)
      {
         KeyBuf k{(i * 19) % num_accounts};
         auto   val = art.get(root2, k.span());
         auto   p0  = Clock::now();
         auto   prf = merkle.prove_inclusion(root2, k.span());
         auto   p1  = Clock::now();
         bool   ok  = Merkleizer::verify_inclusion(inc_root, k.span(), *val, prf);
         auto   p2  = Clock::now();
         if (!ok)
         {
            std::cerr << "Merkle verification failed!\n";
            std::exit(1);
         }
         total_steps += prf.steps.size();
         prove_us.push_back(std::chrono::duration<double, std::micro>(p1 - p0).count());
         verify_us.push_back(std::chrono::duration<double, std::micro>(p2 - p1).count());
      }
      std::sort(prove_us.begin(), prove_us.end());
      std::sort(verify_us.begin(), verify_us.end());

      std::vector<double> range_prove_us, range_verify_us;
      range_prove_us.reserve(num_proofs);
      range_verify_us.reserve(num_proofs);
      const std::uint32_t max_start = num_accounts > 64 ? (num_accounts - 64) : 1;
      for (std::uint32_t i = 0; i < num_proofs; ++i)
      {
         KeyBuf lower_k{(i * 19) % max_start};
         auto   p0   = Clock::now();
         auto   rprf = merkle.prove_range(root2, lower_k.span(), {}, 64, false);
         auto   p1   = Clock::now();
         bool   ok   = Merkleizer::verify_range(inc_root, rprf) && !rprf.entries.empty();
         auto   p2   = Clock::now();
         if (!ok)
         {
            std::cerr << "Merkle range verification failed!\n";
            std::exit(1);
         }
         range_prove_us.push_back(std::chrono::duration<double, std::micro>(p1 - p0).count());
         range_verify_us.push_back(std::chrono::duration<double, std::micro>(p2 - p1).count());
      }
      std::sort(range_prove_us.begin(), range_prove_us.end());
      std::sort(range_verify_us.begin(), range_verify_us.end());

      return MerkleBenchResult{
          .full_root_ms        = std::chrono::duration<double, std::milli>(t1 - t0).count(),
          .full_hashed         = st0.nodes_hashed,
          .inc_root_ms         = std::chrono::duration<double, std::milli>(t3 - t2).count(),
          .inc_hashed          = st1.nodes_hashed - st0.nodes_hashed,
          .inc_cache_hits      = st1.cache_hits - st0.cache_hits,
          .prove_p50_us        = prove_us[prove_us.size() * 50 / 100],
          .prove_p99_us        = prove_us[prove_us.size() * 99 / 100],
          .verify_p50_us       = verify_us[verify_us.size() * 50 / 100],
          .verify_p99_us       = verify_us[verify_us.size() * 99 / 100],
          .avg_steps           = static_cast<double>(total_steps) / num_proofs,
          .range_prove_p50_us  = range_prove_us[range_prove_us.size() * 50 / 100],
          .range_prove_p99_us  = range_prove_us[range_prove_us.size() * 99 / 100],
          .range_verify_p50_us = range_verify_us[range_verify_us.size() * 50 / 100],
          .range_verify_p99_us = range_verify_us[range_verify_us.size() * 99 / 100],
      };
   }
}  // namespace

int main(int argc, char** argv)
{
   bool json_mode = false;
   bool fast_mode = false;
   for (int i = 1; i < argc; ++i)
   {
      std::string_view arg(argv[i]);
      if (arg == "--json")
         json_mode = true;
      else if (arg == "--fast")
         fast_mode = true;
   }

   const std::uint32_t kAccounts   = fast_mode ? 2'000 : 10'000;
   const std::size_t   kFastOps    = fast_mode ? 4'000 : 20'000;
   const std::size_t   kGroupOps   = fast_mode ? 1'000 : 6'400;
   const std::size_t   kDurableOps = fast_mode ? 50 : 300;
   const std::uint32_t kProofs     = fast_mode ? 100 : 500;

   std::vector<BenchRow> rows;
   auto                  run_workload = [&](const std::string& wname, double alpha)
   {
      auto ops_fast  = generate_ops(kAccounts, kFastOps, alpha, 42);
      auto ops_group = generate_ops(kAccounts, kGroupOps, alpha, 42);
      auto ops_dur   = generate_ops(kAccounts, kDurableOps, alpha, 42);

      rows.push_back(bench_dwal(wname, "veritrie DWAL (buffered WAL)", kAccounts, ops_fast, 0, 0));
      rows.push_back(
          bench_dwal(wname, "veritrie DWAL + CowArt + Merkle/1k", kAccounts, ops_fast, 0, 1000));
      rows.push_back(bench_dwal(wname, "veritrie DWAL (group-commit/64 fdatasync)", kAccounts,
                                ops_group, 64, 0));
      rows.push_back(bench_tx_session(wname, "veritrie TxSession (COW snapshot/tx)", kAccounts,
                                      ops_fast));
#ifdef WITH_SQLITE
      rows.push_back(
          bench_sqlite(wname, "SQLite WAL (synchronous=NORMAL)", kAccounts, ops_fast, "NORMAL"));
#endif
      std::vector<TransferOp> ops_anchor(
          ops_fast.begin(),
          ops_fast.begin() +
              static_cast<std::ptrdiff_t>(std::min<std::size_t>(ops_fast.size(), fast_mode ? 64 : 320)));
      std::vector<TransferOp> ops_bft(
          ops_dur.begin(),
          ops_dur.begin() + static_cast<std::ptrdiff_t>(std::min<std::size_t>(ops_dur.size(), 100)));
      rows.push_back(bench_mode_runtime(
          wname, "veritrie ModeRuntime: Standalone (DWAL)", kAccounts, ops_fast,
          NodeModeConfig{
              .mode               = NodeExecutionMode::Standalone,
              .sync_wal_on_commit = false,
              .segment_bytes      = 64ull * 1024 * 1024,
          }));
      rows.push_back(bench_mode_runtime(
          wname, "veritrie ModeRuntime: Anchor (chkpt/64)", kAccounts, ops_anchor,
          NodeModeConfig{
              .mode                    = NodeExecutionMode::Anchor,
              .anchor_interval_commits = 64,
              .sync_wal_on_commit      = true,
              .segment_bytes           = 64ull * 1024 * 1024,
          }));
      rows.push_back(bench_mode_runtime(
          wname, "veritrie ModeRuntime: Bft (3f+1, sync+Merkle/tx)", kAccounts, ops_bft,
          NodeModeConfig{
              .mode               = NodeExecutionMode::Bft,
              .sync_wal_on_commit = true,
              .validator_count    = 4,
              .segment_bytes      = 64ull * 1024 * 1024,
          }));
      rows.push_back(bench_dwal(wname, "veritrie DWAL (per-tx fdatasync)", kAccounts, ops_dur, 1,
                                0));
#ifdef WITH_SQLITE
      rows.push_back(
          bench_sqlite(wname, "SQLite WAL (synchronous=FULL)", kAccounts, ops_dur, "FULL"));
#endif
   };

   run_workload("alpha=0.0", 0.0);
   run_workload("alpha=1.5", 1.5);
   auto merkle = bench_merkle(kAccounts, kProofs);

   if (json_mode)
   {
      std::cout << "{\n  \"accounts\": " << kAccounts << ",\n  \"transfers\": [\n";
      for (std::size_t i = 0; i < rows.size(); ++i)
      {
         const auto& r = rows[i];
         std::cout << "    {\"workload\":\"" << r.workload << "\",\"engine\":\"" << r.engine
                   << "\",\"tps\":" << std::fixed << std::setprecision(1) << r.tps
                   << ",\"p50_us\":" << std::setprecision(2) << r.p50_us
                   << ",\"p99_us\":" << r.p99_us << ",\"ops\":" << r.ops << "}"
                   << (i + 1 < rows.size() ? "," : "") << "\n";
      }
      std::cout << "  ],\n  \"merkle\": {"
                << "\"full_root_ms\":" << std::setprecision(2) << merkle.full_root_ms
                << ",\"full_nodes_hashed\":" << merkle.full_hashed
                << ",\"incremental_root_ms\":" << merkle.inc_root_ms
                << ",\"incremental_nodes_hashed\":" << merkle.inc_hashed
                << ",\"incremental_cache_hits\":" << merkle.inc_cache_hits
                << ",\"prove_inclusion_p50_us\":" << merkle.prove_p50_us
                << ",\"prove_inclusion_p99_us\":" << merkle.prove_p99_us
                << ",\"verify_inclusion_p50_us\":" << merkle.verify_p50_us
                << ",\"verify_inclusion_p99_us\":" << merkle.verify_p99_us
                << ",\"avg_steps\":" << merkle.avg_steps
                << ",\"range_prove_p50_us\":" << merkle.range_prove_p50_us
                << ",\"range_prove_p99_us\":" << merkle.range_prove_p99_us
                << ",\"range_verify_p50_us\":" << merkle.range_verify_p50_us
                << ",\"range_verify_p99_us\":" << merkle.range_verify_p99_us << "}\n}\n";
      return 0;
   }

   std::cout << "=== VeriTrie Storage Engine Benchmark (accounts=" << kAccounts
             << ", in-process C++20) ===\n";
   std::string last_w;
   for (const auto& r : rows)
   {
      if (r.workload != last_w)
      {
         std::cout << "\n--- Workload: " << r.workload << " ---\n";
         last_w = r.workload;
      }
      std::cout << std::left << std::setw(50) << r.engine << " | TPS: " << std::right
                << std::setw(9) << std::fixed << std::setprecision(0) << r.tps
                << " | p50: " << std::setw(8) << std::setprecision(2) << r.p50_us << " us"
                << " | p99: " << std::setw(8) << std::setprecision(2) << r.p99_us << " us"
                << " | n=" << r.ops << "\n";
   }
   std::cout << "\n=== Cryptographic Verifiability Overhead (N=" << kAccounts << ") ===\n"
             << std::fixed << std::setprecision(2)
             << "Full Merkle root (cold):        " << merkle.full_root_ms
             << " ms (nodes_hashed=" << merkle.full_hashed << ")\n"
             << "Incremental root (100 dirty):   " << merkle.inc_root_ms
             << " ms (delta_hashed=" << merkle.inc_hashed
             << ", cache_hits=" << merkle.inc_cache_hits << ")\n"
             << "prove_inclusion  (n=" << kProofs << "):       p50=" << merkle.prove_p50_us
             << " us, p99=" << merkle.prove_p99_us << " us (avg_steps=" << merkle.avg_steps << ")\n"
             << "verify_inclusion (n=" << kProofs << "):       p50=" << merkle.verify_p50_us
             << " us, p99=" << merkle.verify_p99_us << " us (offline SHA-256)\n"
             << "prove_range(64)  (n=" << kProofs << "):       p50=" << merkle.range_prove_p50_us
             << " us, p99=" << merkle.range_prove_p99_us << " us\n"
             << "verify_range(64) (n=" << kProofs << "):       p50=" << merkle.range_verify_p50_us
             << " us, p99=" << merkle.range_verify_p99_us << " us (offline SHA-256)\n";
   return 0;
}
