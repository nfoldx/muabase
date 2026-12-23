#include <veritrie/cow_art.hpp>
#include <veritrie/detail/temp_dir.hpp>
#include <veritrie/proof.hpp>
#include <veritrie/realtime_bus.hpp>
#include <veritrie/sal.hpp>

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <iostream>
#include <memory>
#include <span>
#include <string>
#include <string_view>
#include <vector>

using namespace veritrie;
using Clock = std::chrono::steady_clock;

namespace
{
   struct FanoutResult
   {
      std::size_t subscribers     = 0;
      std::size_t commits         = 0;
      std::size_t frames_delivered = 0;
      double      p50_us          = 0.0;
      double      p99_us          = 0.0;
      double      commits_per_sec = 0.0;
   };

   double percentile_us(std::vector<double>& samples, double pct)
   {
      if (samples.empty())
         return 0.0;
      std::sort(samples.begin(), samples.end());
      const std::size_t idx =
          static_cast<std::size_t>(pct * static_cast<double>(samples.size() - 1));
      return samples[idx];
   }

   FanoutResult run_fanout(std::size_t num_subscribers, std::size_t num_commits)
   {
      auto                             bus = std::make_shared<RealtimeEventBus>(256);
      std::vector<SubscriptionHandle>  handles;
      handles.reserve(num_subscribers);

      std::size_t delivered = 0;
      std::size_t bytes_out = 0;

      for (std::size_t i = 0; i < num_subscribers; ++i)
      {
         handles.push_back(bus->subscribe(
             SubscriptionFilter{.service = "lease", .table = "LeaseTable"},
             [&](const TableChangeEvent& ev)
             {
                const auto frame = format_sse_frame(ev, false);
                bytes_out += frame.size();
                ++delivered;
             }));
      }

      std::vector<double> lat_us;
      lat_us.reserve(num_commits);

      const auto t_start = Clock::now();
      for (std::size_t c = 0; c < num_commits; ++c)
      {
         ChangeSet         cs;
         const std::string key = "lease/" + std::to_string(c);
         cs.on_write({reinterpret_cast<const std::byte*>(key.data()), key.size()});

         const auto t0 = Clock::now();
         bus->publish_commit(c + 1, "lease", "LeaseTable", cs,
                             "0000000000000000000000000000000000000000000000000000000000000001");
         const auto t1 = Clock::now();
         lat_us.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());
      }
      const auto   t_end     = Clock::now();
      const double total_sec = std::chrono::duration<double>(t_end - t_start).count();

      (void)bytes_out;
      return FanoutResult{
          .subscribers      = num_subscribers,
          .commits          = num_commits,
          .frames_delivered = delivered,
          .p50_us           = percentile_us(lat_us, 0.50),
          .p99_us           = percentile_us(lat_us, 0.99),
          .commits_per_sec  = total_sec > 0.0 ? static_cast<double>(num_commits) / total_sec : 0.0,
      };
   }

   FanoutResult run_diff_proof_fanout(std::size_t num_subscribers, std::size_t num_commits)
   {
      detail::ScopedTempDir dir{"muabase_diff_fanout"};
      SegmentAllocator      sal{dir.path / "sal", SalConfig{.segment_bytes = 64ull * 1024 * 1024}};
      CowArt                art{sal};
      Merkleizer            merkle{art};

      ArtRoot pre_root;
      for (std::size_t i = 0; i < 256; ++i)
      {
         const std::string key = "lease/seed/" + std::to_string(i);
         const std::string val = "init/" + std::to_string(i);
         pre_root = art.upsert(
             pre_root,
             {reinterpret_cast<const std::byte*>(key.data()), key.size()},
             {reinterpret_cast<const std::byte*>(val.data()), val.size()});
      }
      (void)merkle.compute_root(pre_root);

      auto                            bus = std::make_shared<RealtimeEventBus>(256);
      std::vector<SubscriptionHandle> handles;
      handles.reserve(num_subscribers);

      std::size_t delivered = 0;
      std::size_t bytes_out = 0;
      for (std::size_t i = 0; i < num_subscribers; ++i)
      {
         handles.push_back(bus->subscribe(
             SubscriptionFilter{.service = "lease", .table = "LeaseTable", .include_proof = true},
             [&](const TableChangeEvent& ev)
             {
                const auto frame = format_sse_frame(ev, true);
                bytes_out += frame.size();
                ++delivered;
             }));
      }

      std::vector<double> lat_us;
      lat_us.reserve(num_commits);

      const auto t_start = Clock::now();
      for (std::size_t c = 0; c < num_commits; ++c)
      {
         const std::string key      = "lease/item/" + std::to_string(c);
         const std::string val      = "active/" + std::to_string(c);
         auto              key_span = std::span<const std::byte>{
             reinterpret_cast<const std::byte*>(key.data()), key.size()};
         auto val_span = std::span<const std::byte>{
             reinterpret_cast<const std::byte*>(val.data()), val.size()};

         ArtRoot post_root = art.upsert(pre_root, key_span, val_span);
         ChangeSet cs;
         cs.on_write(key_span);
         BlockHeaderAnchor anchor{
             .block_num = static_cast<std::uint32_t>(c + 1),
             .block_id  = "blk-" + std::to_string(c + 1),
             .producer  = "bench",
         };

         const auto t0 = Clock::now();
         auto seq = bus->publish_diff_commit(c + 1, "lease", "LeaseTable", cs, merkle, pre_root,
                                             post_root, anchor, false);
         const auto t1 = Clock::now();
         if (!seq.has_value())
         {
            std::cerr << "publish_diff_commit failed at commit " << c << "\n";
            std::exit(1);
         }
         lat_us.push_back(std::chrono::duration<double, std::micro>(t1 - t0).count());
         pre_root = std::move(post_root);
      }
      const auto   t_end     = Clock::now();
      const double total_sec = std::chrono::duration<double>(t_end - t_start).count();

      (void)bytes_out;
      return FanoutResult{
          .subscribers      = num_subscribers,
          .commits          = num_commits,
          .frames_delivered = delivered,
          .p50_us           = percentile_us(lat_us, 0.50),
          .p99_us           = percentile_us(lat_us, 0.99),
          .commits_per_sec  = total_sec > 0.0 ? static_cast<double>(num_commits) / total_sec : 0.0,
      };
   }
}  // namespace

int main(int argc, char** argv)
{
   bool fast = false;
   bool json = false;
   for (int i = 1; i < argc; ++i)
   {
      if (std::string_view(argv[i]) == "--fast")
         fast = true;
      else if (std::string_view(argv[i]) == "--json")
         json = true;
   }

   const std::size_t commits      = fast ? 100 : 1000;
   const std::size_t diff_commits = fast ? 20 : 100;
   const auto        r100         = run_fanout(100, commits);
   const auto        r1000        = run_fanout(1000, commits);
   const auto        rdiff        = run_diff_proof_fanout(100, diff_commits);

   if (json)
   {
      std::printf(
          "{\"benchmark\":\"muabase_realtime_fanout\",\"fast\":%s,\"results\":["
          "{\"subscribers\":%zu,\"commits\":%zu,\"frames_delivered\":%zu,\"p50_us\":%.2f,\"p99_us\":%.2f,\"commits_per_sec\":%.1f},"
          "{\"subscribers\":%zu,\"commits\":%zu,\"frames_delivered\":%zu,\"p50_us\":%.2f,\"p99_us\":%.2f,\"commits_per_sec\":%.1f}"
          "],\"diff_proof_fanout\":"
          "{\"subscribers\":%zu,\"commits\":%zu,\"frames_delivered\":%zu,\"p50_us\":%.2f,\"p99_us\":%.2f,\"commits_per_sec\":%.1f}"
          "}\n",
          fast ? "true" : "false", r100.subscribers, r100.commits, r100.frames_delivered,
          r100.p50_us, r100.p99_us, r100.commits_per_sec, r1000.subscribers, r1000.commits,
          r1000.frames_delivered, r1000.p50_us, r1000.p99_us, r1000.commits_per_sec,
          rdiff.subscribers, rdiff.commits, rdiff.frames_delivered, rdiff.p50_us, rdiff.p99_us,
          rdiff.commits_per_sec);
   }
   else
   {
      std::printf("Muabase Realtime ChangeSet->SSE Fanout Benchmark (%zu commits)\n", commits);
      std::printf("  100 subscribers:       p50 = %.2f us | p99 = %.2f us | %.0f commits/s (%zu frames)\n",
                  r100.p50_us, r100.p99_us, r100.commits_per_sec, r100.frames_delivered);
      std::printf("  1000 subscribers:      p50 = %.2f us | p99 = %.2f us | %.0f commits/s (%zu frames)\n",
                  r1000.p50_us, r1000.p99_us, r1000.commits_per_sec, r1000.frames_delivered);
      std::printf("  100 subs + diff_proof: p50 = %.2f us | p99 = %.2f us | %.0f commits/s (%zu frames)\n",
                  rdiff.p50_us, rdiff.p99_us, rdiff.commits_per_sec, rdiff.frames_delivered);
   }
   return 0;
}
