#pragma once

#include "bench_util.hpp"

#include <veritrie/dwal.hpp>

#include <fcntl.h>
#include <unistd.h>

#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <stdexcept>
#include <thread>
#include <vector>

namespace muabase_bench::ws4
{
   inline constexpr std::uint32_t kWalFrameMagic = 0x4C41574Du;  // "MWAL"

   constexpr std::array<std::uint32_t, 256> make_crc32_table() noexcept
   {
      std::array<std::uint32_t, 256> tbl{};
      for (std::uint32_t i = 0; i < 256; ++i)
      {
         std::uint32_t c = i;
         for (int bit = 0; bit < 8; ++bit)
            c = (c >> 1) ^ (0xEDB88320u & -(c & 1u));
         tbl[i] = c;
      }
      return tbl;
   }

   inline constexpr auto kCrc32Table = make_crc32_table();

   inline std::uint32_t crc32_ieee(std::span<const std::byte> data) noexcept
   {
      std::uint32_t crc = 0xFFFFFFFFu;
      for (std::byte b : data)
      {
         const auto idx = static_cast<std::uint8_t>((crc ^ std::to_integer<std::uint8_t>(b)) & 0xFFu);
         crc            = (crc >> 8) ^ kCrc32Table[idx];
      }
      return ~crc;
   }

   enum class CommitPolicy : std::uint8_t
   {
      AdaptiveSlidingWindow = 0,  // Flush immediately if Q==1 or urgent; coalesce dynamically when Q>10
      FixedWindow500us      = 1,  // Control: always wait up to 500us even when Q==1
      AsyncRingOnly         = 2,  // Return as soon as ring slot published (explicit non-custodial standalone opt-in only)
   };

   struct EgressWalStats
   {
      std::uint64_t frames_flushed  = 0;
      std::uint64_t fdatasync_calls = 0;
      std::uint64_t q1_immediate    = 0;
      std::uint64_t qgt10_coalesced = 0;
      std::uint64_t urgent_flushes  = 0;
      double        avg_batch_size  = 0.0;
   };

   // Lockless Vyukov bounded MPSC egress ring buffer + dedicated group-commit flusher.
   // Supports UrgentBarrier immediate-flush bypass for custody shortfall freezes, exits, and anchor seals.
   class LocklessEgressWal
   {
     public:
      static constexpr std::size_t kCapacity     = 8192;
      static constexpr std::size_t kMask         = kCapacity - 1;
      static constexpr std::size_t kMaxSlotBytes = 512;

      struct alignas(64) Slot
      {
         std::atomic<std::uint64_t>           seq{0};
         std::uint32_t                        frame_len = 0;
         bool                                 urgent    = false;
         std::array<std::byte, kMaxSlotBytes> data{};
      };

      LocklessEgressWal(const std::filesystem::path& wal_path, CommitPolicy policy)
          : _path(wal_path), _policy(policy), _slots(kCapacity)
      {
         std::filesystem::create_directories(_path.parent_path());
         _fd = ::open(_path.c_str(), O_CREAT | O_RDWR | O_TRUNC | O_CLOEXEC, 0644);
         if (_fd < 0)
            throw std::runtime_error("Failed to open LocklessEgressWal file");
         for (std::size_t i = 0; i < kCapacity; ++i)
            _slots[i].seq.store(i, std::memory_order_relaxed);
         _flusher = std::thread([this] { flusher_loop(); });
      }

      ~LocklessEgressWal()
      {
         close();
      }

      void close()
      {
         if (!_stopped.exchange(true, std::memory_order_acq_rel))
         {
            _flusher_waiting.store(0, std::memory_order_release);
            _flusher_waiting.notify_one();
            if (_flusher.joinable())
               _flusher.join();
            if (_fd >= 0)
            {
               ::fdatasync(_fd);
               ::close(_fd);
               _fd = -1;
            }
         }
      }

      LocklessEgressWal(const LocklessEgressWal&)            = delete;
      LocklessEgressWal& operator=(const LocklessEgressWal&) = delete;

      // Lockless append into pre-allocated MPSC ring slot.
      // When urgent == true, engages UrgentBarrier: skips Q > 10 coalescing dwell and flushes immediately.
      void append(std::uint16_t              root_id,
                  std::uint64_t              epoch,
                  std::span<const std::byte> key,
                  std::span<const std::byte> val,
                  bool                       urgent = false)
      {
         const std::size_t body_len  = 20u + key.size() + val.size();
         const std::size_t frame_len = 12u + body_len;
         if (frame_len > kMaxSlotBytes)
            throw std::runtime_error("Frame exceeds LocklessEgressWal slot capacity");

         std::uint64_t pos = _tail.load(std::memory_order_relaxed);
         while (true)
         {
            Slot&               slot = _slots[pos & kMask];
            const std::uint64_t seq  = slot.seq.load(std::memory_order_acquire);
            const std::int64_t  diff = static_cast<std::int64_t>(seq) - static_cast<std::int64_t>(pos);
            if (diff == 0)
            {
               if (_tail.compare_exchange_weak(pos, pos + 1, std::memory_order_relaxed))
                  break;
            }
            else if (diff < 0)
            {
               std::this_thread::yield();
               pos = _tail.load(std::memory_order_relaxed);
            }
            else
            {
               pos = _tail.load(std::memory_order_relaxed);
            }
         }

         Slot& slot     = _slots[pos & kMask];
         slot.frame_len = static_cast<std::uint32_t>(frame_len);
         slot.urgent    = urgent;
         std::byte* f   = slot.data.data();
         std::byte* b   = f + 12;

         b[0] = std::byte{1};  // Upsert
         b[1] = std::byte{0};  // ValueTag::Bytes
         std::memcpy(b + 2, &root_id, 2);
         std::memcpy(b + 4, &epoch, 8);
         const auto klen = static_cast<std::uint32_t>(key.size());
         const auto vlen = static_cast<std::uint32_t>(val.size());
         std::memcpy(b + 12, &klen, 4);
         std::memcpy(b + 16, &vlen, 4);
         if (klen > 0)
            std::memcpy(b + 20, key.data(), klen);
         if (vlen > 0)
            std::memcpy(b + 20 + klen, val.data(), vlen);

         const std::uint32_t magic = kWalFrameMagic;
         const auto          blen  = static_cast<std::uint32_t>(body_len);
         const std::uint32_t crc   = crc32_ieee({b, body_len});
         std::memcpy(f + 0, &magic, 4);
         std::memcpy(f + 4, &blen, 4);
         std::memcpy(f + 8, &crc, 4);

         if (urgent)
            _urgent_pending.store(1, std::memory_order_release);

         slot.seq.store(pos + 1, std::memory_order_release);
         std::atomic_thread_fence(std::memory_order_seq_cst);
         if (_flusher_waiting.load(std::memory_order_relaxed) != 0)
         {
            _flusher_waiting.store(0, std::memory_order_release);
            _flusher_waiting.notify_one();
         }

         if (_policy != CommitPolicy::AsyncRingOnly || urgent)
         {
            const std::uint64_t target = pos + 1;
            while (true)
            {
               const std::uint64_t cur = _durable_seq.load(std::memory_order_acquire);
               if (cur >= target)
                  break;
               _durable_seq.wait(cur, std::memory_order_acquire);
            }
         }
      }

      void sync_barrier()
      {
         const std::uint64_t target = _tail.load(std::memory_order_acquire);
         while (true)
         {
            const std::uint64_t cur = _durable_seq.load(std::memory_order_acquire);
            if (cur >= target)
               break;
            _durable_seq.wait(cur, std::memory_order_acquire);
         }
      }

      EgressWalStats stats() const noexcept
      {
         const std::uint64_t flushed = _frames_flushed.load(std::memory_order_relaxed);
         const std::uint64_t syncs   = _fdatasync_calls.load(std::memory_order_relaxed);
         return EgressWalStats{
             .frames_flushed  = flushed,
             .fdatasync_calls = syncs,
             .q1_immediate    = _q1_immediate.load(std::memory_order_relaxed),
             .qgt10_coalesced = _qgt10_coalesced.load(std::memory_order_relaxed),
             .urgent_flushes  = _urgent_flushes.load(std::memory_order_relaxed),
             .avg_batch_size =
                 syncs > 0 ? static_cast<double>(flushed) / static_cast<double>(syncs) : 0.0,
         };
      }

     private:
      static void write_all(int fd, const std::byte* p, std::size_t len)
      {
         std::size_t off = 0;
         while (off < len)
         {
            ssize_t w = ::write(fd, p + off, len - off);
            if (w < 0)
            {
               if (errno == EINTR)
                  continue;
               throw std::runtime_error("LocklessEgressWal write failed");
            }
            off += static_cast<std::size_t>(w);
         }
      }

      void flusher_loop()
      {
         std::vector<std::byte> batch_buf;
         batch_buf.reserve(256 * kMaxSlotBytes);
         std::uint64_t head = 0;

         auto wait_slot_ready = [&](std::uint64_t seq_idx) -> bool
         {
            for (;;)
            {
               if (_slots[seq_idx & kMask].seq.load(std::memory_order_acquire) == seq_idx + 1)
                  return true;
               if (_stopped.load(std::memory_order_acquire))
               {
                  if (_tail.load(std::memory_order_acquire) <= seq_idx)
                     return false;
               }
               std::this_thread::yield();
            }
         };

         while (true)
         {
            if (_slots[head & kMask].seq.load(std::memory_order_acquire) != head + 1)
            {
               if (_stopped.load(std::memory_order_acquire) &&
                   _tail.load(std::memory_order_acquire) <= head)
               {
                  break;
               }
               _flusher_waiting.store(1, std::memory_order_seq_cst);
               if (_slots[head & kMask].seq.load(std::memory_order_acquire) == head + 1 ||
                   _stopped.load(std::memory_order_acquire))
               {
                  _flusher_waiting.store(0, std::memory_order_relaxed);
               }
               else
               {
                  _flusher_waiting.wait(1, std::memory_order_relaxed);
                  continue;
               }
            }

            const std::uint64_t tail_snap = _tail.load(std::memory_order_acquire);
            const std::uint64_t q_depth   = (tail_snap > head) ? (tail_snap - head) : 1;
            bool                saw_urgent = (_urgent_pending.exchange(0, std::memory_order_acq_rel) != 0);

            batch_buf.clear();
            std::size_t batch_count = 0;

            auto pop_one = [&]() -> bool
            {
               if (!wait_slot_ready(head))
                  return false;
               Slot& s = _slots[head & kMask];
               if (s.urgent)
                  saw_urgent = true;
               batch_buf.insert(batch_buf.end(), s.data.data(), s.data.data() + s.frame_len);
               s.urgent = false;
               s.seq.store(head + kCapacity, std::memory_order_release);
               ++head;
               ++batch_count;
               return true;
            };

            if (_policy == CommitPolicy::FixedWindow500us)
            {
               const auto deadline = Clock::now() + std::chrono::microseconds(500);
               while (batch_count < 256)
               {
                  if (_slots[head & kMask].seq.load(std::memory_order_acquire) == head + 1)
                  {
                     pop_one();
                  }
                  else
                  {
                     if (Clock::now() >= deadline || _stopped.load(std::memory_order_acquire))
                        break;
                     std::this_thread::yield();
                  }
               }
            }
            else if (_policy == CommitPolicy::AdaptiveSlidingWindow)
            {
               if (saw_urgent)
               {
                  // UrgentBarrier bypass: drain currently ready frames and flush without waiting
                  const std::uint64_t target = std::min<std::uint64_t>(tail_snap, head + 256);
                  while (head < target &&
                         _slots[head & kMask].seq.load(std::memory_order_acquire) == head + 1)
                  {
                     pop_one();
                  }
                  if (batch_count == 0)
                     pop_one();
                  _urgent_flushes.fetch_add(1, std::memory_order_relaxed);
               }
               else if (q_depth == 1)
               {
                  if (pop_one())
                     _q1_immediate.fetch_add(1, std::memory_order_relaxed);
               }
               else if (q_depth <= 10)
               {
                  const std::uint64_t target = std::min<std::uint64_t>(tail_snap, head + 64);
                  while (head < target)
                  {
                     if (!pop_one())
                        break;
                     if (saw_urgent || _urgent_pending.load(std::memory_order_acquire) != 0)
                     {
                        _urgent_pending.store(0, std::memory_order_release);
                        _urgent_flushes.fetch_add(1, std::memory_order_relaxed);
                        break;
                     }
                  }
               }
               else
               {
                  _qgt10_coalesced.fetch_add(1, std::memory_order_relaxed);
                  const auto deadline = Clock::now() + std::chrono::microseconds(250);
                  while (batch_count < 256)
                  {
                     if (_slots[head & kMask].seq.load(std::memory_order_acquire) == head + 1)
                     {
                        pop_one();
                        if (saw_urgent || _urgent_pending.load(std::memory_order_acquire) != 0)
                        {
                           _urgent_pending.store(0, std::memory_order_release);
                           _urgent_flushes.fetch_add(1, std::memory_order_relaxed);
                           break;
                        }
                     }
                     else
                     {
                        if (Clock::now() >= deadline || _stopped.load(std::memory_order_acquire))
                           break;
                        if (_tail.load(std::memory_order_relaxed) <= head && batch_count >= 16)
                           break;
                        std::this_thread::yield();
                     }
                  }
               }
            }
            else
            {
               while (batch_count < 256 &&
                      _slots[head & kMask].seq.load(std::memory_order_acquire) == head + 1)
               {
                  pop_one();
               }
               if (saw_urgent)
                  _urgent_flushes.fetch_add(1, std::memory_order_relaxed);
            }

            if (batch_count > 0)
            {
               write_all(_fd, batch_buf.data(), batch_buf.size());
               ::fdatasync(_fd);
               _frames_flushed.fetch_add(batch_count, std::memory_order_relaxed);
               _fdatasync_calls.fetch_add(1, std::memory_order_relaxed);
               _durable_seq.store(head, std::memory_order_release);
               _durable_seq.notify_all();
            }
         }
      }

      std::filesystem::path                  _path;
      CommitPolicy                           _policy;
      int                                    _fd = -1;
      std::vector<Slot>                      _slots;
      alignas(64) std::atomic<std::uint64_t> _tail{0};
      alignas(64) std::atomic<std::uint64_t> _durable_seq{0};
      alignas(64) std::atomic<std::uint32_t> _flusher_waiting{0};
      alignas(64) std::atomic<std::uint32_t> _urgent_pending{0};
      alignas(64) std::atomic<bool>          _stopped{false};
      std::atomic<std::uint64_t>             _frames_flushed{0};
      std::atomic<std::uint64_t>             _fdatasync_calls{0};
      std::atomic<std::uint64_t>             _q1_immediate{0};
      std::atomic<std::uint64_t>             _qgt10_coalesced{0};
      std::atomic<std::uint64_t>             _urgent_flushes{0};
      std::thread                            _flusher;
   };

   inline std::size_t verify_wal_crc_records(const std::filesystem::path& path)
   {
      int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
      if (fd < 0)
         return 0;
      const off_t sz = ::lseek(fd, 0, SEEK_END);
      if (sz <= 0)
      {
         ::close(fd);
         return 0;
      }
      std::vector<std::byte> buf(static_cast<std::size_t>(sz));
      if (::pread(fd, buf.data(), buf.size(), 0) != sz)
      {
         ::close(fd);
         return 0;
      }
      ::close(fd);

      std::size_t off   = 0;
      std::size_t count = 0;
      while (off + 12 <= buf.size())
      {
         std::uint32_t magic = 0, blen = 0, crc = 0;
         std::memcpy(&magic, buf.data() + off + 0, 4);
         std::memcpy(&blen, buf.data() + off + 4, 4);
         std::memcpy(&crc, buf.data() + off + 8, 4);
         if (magic != kWalFrameMagic || blen < 20 || off + 12u + blen > buf.size())
            break;
         if (crc32_ieee({buf.data() + off + 12, blen}) != crc)
            break;
         off += 12u + blen;
         ++count;
      }
      return (off == buf.size()) ? count : 0;
   }

   inline bool self_test()
   {
      veritrie::detail::ScopedTempDir dir{"ws4_selftest"};
      const auto                      wal_path = dir.path / "egress.wal";
      {
         LocklessEgressWal        wal{wal_path, CommitPolicy::AdaptiveSlidingWindow};
         std::vector<std::thread> threads;
         for (int t = 0; t < 4; ++t)
         {
            threads.emplace_back([&, t]()
            {
               for (int i = 0; i < 250; ++i)
               {
                  auto k = make_fixed_key16("wal/", static_cast<std::uint64_t>(t * 1000 + i));
                  auto v = make_pattern_bytes(32, static_cast<std::uint64_t>(t * 1000 + i));
                  wal.append(static_cast<std::uint16_t>(t), static_cast<std::uint64_t>(i + 1), k, v,
                             /*urgent=*/(i == 125));
               }
            });
         }
         for (auto& th : threads)
            th.join();
         wal.sync_barrier();
         const auto st = wal.stats();
         if (st.frames_flushed != 1000 || st.urgent_flushes == 0)
            return false;
         wal.close();
      }
      return verify_wal_crc_records(wal_path) == 1000;
   }
}  // namespace muabase_bench::ws4
