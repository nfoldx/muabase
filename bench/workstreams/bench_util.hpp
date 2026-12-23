#pragma once

#include <veritrie/detail/temp_dir.hpp>

#include <sys/resource.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <limits>
#include <numeric>
#include <optional>
#include <random>
#include <span>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace muabase_bench
{
   using Clock = std::chrono::steady_clock;

   inline double ns_between(Clock::time_point t0, Clock::time_point t1) noexcept
   {
      return std::chrono::duration<double, std::nano>(t1 - t0).count();
   }

   struct LatencyStats
   {
      std::size_t count       = 0;
      double      total_ns    = 0.0;
      double      mean_ns     = 0.0;
      double      p50_ns      = 0.0;
      double      p95_ns      = 0.0;
      double      p99_ns      = 0.0;
      double      max_ns      = 0.0;
      double      ops_per_sec = 0.0;
   };

   inline LatencyStats compute_latency_stats(std::vector<double>& samples_ns,
                                             double               wall_ns = -1.0)
   {
      LatencyStats st{};
      st.count = samples_ns.size();
      if (samples_ns.empty())
         return st;

      double sum = 0.0;
      for (double v : samples_ns)
         sum += v;
      st.total_ns = wall_ns > 0.0 ? wall_ns : sum;
      st.mean_ns  = sum / static_cast<double>(samples_ns.size());

      std::sort(samples_ns.begin(), samples_ns.end());
      auto at_pct = [&](double pct) -> double
      {
         const std::size_t idx =
             static_cast<std::size_t>(pct * static_cast<double>(samples_ns.size() - 1));
         return samples_ns[idx];
      };
      st.p50_ns      = at_pct(0.50);
      st.p95_ns      = at_pct(0.95);
      st.p99_ns      = at_pct(0.99);
      st.max_ns      = samples_ns.back();
      st.ops_per_sec = st.total_ns > 0.0
                           ? (static_cast<double>(st.count) * 1e9) / st.total_ns
                           : 0.0;
      return st;
   }

   struct RssSnapshot
   {
      std::uint64_t vm_rss_kib        = 0;
      std::uint64_t vm_hwm_kib        = 0;
      std::uint64_t vm_lck_kib        = 0;
      std::uint64_t smaps_rss_kib     = 0;
      std::uint64_t smaps_pss_kib     = 0;
      std::uint64_t smaps_pss_anon_kib = 0;
      std::uint64_t smaps_pss_file_kib = 0;
      std::uint64_t smaps_priv_dirty_kib = 0;
      std::uint64_t smaps_shared_clean_kib = 0;
      std::uint64_t ru_maxrss_kib     = 0;
      std::uint64_t ru_minflt         = 0;
      std::uint64_t ru_majflt         = 0;
   };

   inline std::uint64_t parse_kib_field(std::string_view line) noexcept
   {
      auto colon = line.find(':');
      if (colon == std::string_view::npos)
         return 0;
      std::size_t i = colon + 1;
      while (i < line.size() && (line[i] == ' ' || line[i] == '\t'))
         ++i;
      std::uint64_t val = 0;
      while (i < line.size() && line[i] >= '0' && line[i] <= '9')
      {
         val = val * 10 + static_cast<std::uint64_t>(line[i] - '0');
         ++i;
      }
      return val;
   }

   inline RssSnapshot read_rss_snapshot()
   {
      RssSnapshot snap{};
      {
         std::ifstream f("/proc/self/status");
         std::string   line;
         while (std::getline(f, line))
         {
            if (line.rfind("VmRSS:", 0) == 0)
               snap.vm_rss_kib = parse_kib_field(line);
            else if (line.rfind("VmHWM:", 0) == 0)
               snap.vm_hwm_kib = parse_kib_field(line);
            else if (line.rfind("VmLck:", 0) == 0)
               snap.vm_lck_kib = parse_kib_field(line);
         }
      }
      {
         std::ifstream f("/proc/self/smaps_rollup");
         std::string   line;
         while (std::getline(f, line))
         {
            if (line.rfind("Rss:", 0) == 0)
               snap.smaps_rss_kib = parse_kib_field(line);
            else if (line.rfind("Pss:", 0) == 0)
               snap.smaps_pss_kib = parse_kib_field(line);
            else if (line.rfind("Pss_Anon:", 0) == 0)
               snap.smaps_pss_anon_kib = parse_kib_field(line);
            else if (line.rfind("Pss_File:", 0) == 0)
               snap.smaps_pss_file_kib = parse_kib_field(line);
            else if (line.rfind("Private_Dirty:", 0) == 0)
               snap.smaps_priv_dirty_kib = parse_kib_field(line);
            else if (line.rfind("Shared_Clean:", 0) == 0)
               snap.smaps_shared_clean_kib = parse_kib_field(line);
         }
      }
      struct rusage ru{};
      if (::getrusage(RUSAGE_SELF, &ru) == 0)
      {
         snap.ru_maxrss_kib = static_cast<std::uint64_t>(ru.ru_maxrss);
         snap.ru_minflt     = static_cast<std::uint64_t>(ru.ru_minflt);
         snap.ru_majflt     = static_cast<std::uint64_t>(ru.ru_majflt);
      }
      return snap;
   }

   inline std::uint64_t directory_disk_bytes(const std::filesystem::path& dir)
   {
      std::uint64_t   total = 0;
      std::error_code ec;
      if (!std::filesystem::exists(dir, ec))
         return 0;
      for (const auto& ent : std::filesystem::recursive_directory_iterator(dir, ec))
      {
         if (ent.is_regular_file(ec))
            total += ent.file_size(ec);
      }
      return total;
   }

   inline std::string json_escape(std::string_view s)
   {
      std::string out;
      out.reserve(s.size() + 4);
      for (char c : s)
      {
         switch (c)
         {
            case '"':
               out += "\\\"";
               break;
            case '\\':
               out += "\\\\";
               break;
            case '\n':
               out += "\\n";
               break;
            case '\r':
               out += "\\r";
               break;
            case '\t':
               out += "\\t";
               break;
            default:
               out.push_back(c);
               break;
         }
      }
      return out;
   }

   inline std::string format_latency_json(const LatencyStats& st)
   {
      std::ostringstream oss;
      oss << std::fixed << std::setprecision(2)
          << "{\"count\":" << st.count
          << ",\"total_ns\":" << st.total_ns
          << ",\"mean_ns\":" << st.mean_ns
          << ",\"p50_ns\":" << st.p50_ns
          << ",\"p95_ns\":" << st.p95_ns
          << ",\"p99_ns\":" << st.p99_ns
          << ",\"max_ns\":" << st.max_ns
          << ",\"ops_per_sec\":" << std::setprecision(1) << st.ops_per_sec << "}";
      return oss.str();
   }

   inline std::string format_rss_json(const RssSnapshot& r)
   {
      std::ostringstream oss;
      oss << "{\"vm_rss_kib\":" << r.vm_rss_kib
          << ",\"vm_hwm_kib\":" << r.vm_hwm_kib
          << ",\"vm_lck_kib\":" << r.vm_lck_kib
          << ",\"smaps_rss_kib\":" << r.smaps_rss_kib
          << ",\"smaps_pss_kib\":" << r.smaps_pss_kib
          << ",\"smaps_pss_anon_kib\":" << r.smaps_pss_anon_kib
          << ",\"smaps_pss_file_kib\":" << r.smaps_pss_file_kib
          << ",\"smaps_priv_dirty_kib\":" << r.smaps_priv_dirty_kib
          << ",\"smaps_shared_clean_kib\":" << r.smaps_shared_clean_kib
          << ",\"ru_maxrss_kib\":" << r.ru_maxrss_kib
          << ",\"ru_minflt\":" << r.ru_minflt
          << ",\"ru_majflt\":" << r.ru_majflt << "}";
      return oss.str();
   }

   // Universal Scalability Law: C(N) = N / (1 + sigma*(N - 1) + kappa*N*(N - 1))
   // Fits (sigma, kappa) >= 0 from measured physical-core points N in {1, 2, 4} so
   // we can project 8 and 16 physical cores transparently alongside 8/16 oversubscribed threads.
   struct UslFit
   {
      double sigma       = 0.0;
      double kappa       = 0.0;
      double tput_1_core = 0.0;
      double proj_4      = 0.0;
      double proj_8      = 0.0;
      double proj_16     = 0.0;

      double predict(double n) const noexcept
      {
         if (n <= 0.0)
            return 0.0;
         return tput_1_core * n / (1.0 + sigma * (n - 1.0) + kappa * n * (n - 1.0));
      }
   };

   inline UslFit fit_usl_1_2_4(double tput1, double tput2, double tput4) noexcept
   {
      UslFit fit{};
      fit.tput_1_core = tput1;
      if (tput1 <= 0.0 || tput2 <= 0.0 || tput4 <= 0.0)
         return fit;

      // Exact algebraic solution for N = 2 and N = 4 relative speedup C(N) = T(N)/T(1):
      //   1/C(N) * N - 1 = sigma*(N - 1) + kappa*N*(N - 1)
      // Let y2 = 2*T1/T2 - 1 = sigma + 2*kappa
      // Let y4 = 4*T1/T4 - 1 = 3*sigma + 12*kappa
      // => kappa = (y4 - 3*y2) / 6, sigma = y2 - 2*kappa (clamped >= 0).
      const double y2 = std::max(0.0, 2.0 * tput1 / tput2 - 1.0);
      const double y4 = std::max(0.0, 4.0 * tput1 / tput4 - 1.0);
      double       k  = (y4 - 3.0 * y2) / 6.0;
      double       s  = y2 - 2.0 * k;
      if (k < 0.0)
      {
         k = 0.0;
         // Least-squares sigma >= 0 over N=2,4: minimize (s - y2)^2 + (3s - y4)^2
         s = std::max(0.0, (y2 + 3.0 * y4) / 10.0);
      }
      if (s < 0.0)
      {
         s = 0.0;
         k = std::max(0.0, (2.0 * y2 + 12.0 * y4) / 148.0);
      }
      fit.sigma   = s;
      fit.kappa   = k;
      fit.proj_4  = fit.predict(4.0);
      fit.proj_8  = fit.predict(8.0);
      fit.proj_16 = fit.predict(16.0);
      return fit;
   }

   inline std::array<std::byte, 16> make_fixed_key16(std::string_view pfx, std::uint64_t idx)
   {
      std::array<std::byte, 16> out{};
      const std::size_t         plen = std::min<std::size_t>(8, pfx.size());
      std::memcpy(out.data(), pfx.data(), plen);
      for (int i = 0; i < 8; ++i)
         out[8 + i] = static_cast<std::byte>((idx >> ((7 - i) * 8)) & 0xFFu);
      return out;
   }

   inline std::vector<std::byte> make_pattern_bytes(std::size_t len, std::uint64_t seed)
   {
      std::vector<std::byte> buf(len);
      std::uint64_t          x = seed ^ 0x9E3779B97F4A7C15ull;
      for (std::size_t i = 0; i < len; i += 8)
      {
         x ^= x >> 12;
         x ^= x << 25;
         x ^= x >> 27;
         const std::uint64_t v    = x * 0x2545F4914F6CDD1Dull;
         const std::size_t   take = std::min<std::size_t>(8, len - i);
         std::memcpy(buf.data() + i, &v, take);
      }
      return buf;
   }
}  // namespace muabase_bench
