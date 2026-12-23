#pragma once

#include "bench_util.hpp"

#include <veritrie/cow_art.hpp>
#include <veritrie/pinned_handle.hpp>
#include <veritrie/proof.hpp>
#include <veritrie/sal.hpp>
#include <veritrie/tx_session.hpp>

#include <sys/mman.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <stdexcept>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace muabase_bench::ws2
{
   struct ArenaQuotaExceeded : std::runtime_error
   {
      explicit ArenaQuotaExceeded(const char* msg) : std::runtime_error(msg) {}
   };

   enum class StreamPriority : std::uint8_t
   {
      Standard     = 0,
      ExitCritical = 1,  // custody::withdraw / UNILATERAL_USER_EXIT / IntentPreview exits under FROZEN_SHORTFALL
   };

   // Fixed-cap demand-paged anonymous mmap arena bound to a client stream lifecycle.
   // Prevents OOM DOS attacks via hard per-connection byte ceiling.
   class PinnedArena
   {
     public:
      explicit PinnedArena(std::size_t capacity_bytes = 1024 * 1024)
      {
         const std::size_t ps = 4096;
         _capacity            = ((std::max<std::size_t>(capacity_bytes, ps) + ps - 1) / ps) * ps;
         _requested_cap       = capacity_bytes;
         void* mem = ::mmap(nullptr, _capacity, PROT_READ | PROT_WRITE,
                            MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
         if (mem == MAP_FAILED)
            throw std::bad_alloc();
         _base = static_cast<std::byte*>(mem);
      }

      ~PinnedArena()
      {
         if (_base)
            ::munmap(_base, _capacity);
      }

      PinnedArena(const PinnedArena&)            = delete;
      PinnedArena& operator=(const PinnedArena&) = delete;

      PinnedArena(PinnedArena&& other) noexcept
          : _base(other._base),
            _capacity(other._capacity),
            _requested_cap(other._requested_cap),
            _used(other._used)
      {
         other._base = nullptr;
         other._used = 0;
      }

      PinnedArena& operator=(PinnedArena&& other) noexcept
      {
         if (this != &other)
         {
            if (_base)
               ::munmap(_base, _capacity);
            _base          = other._base;
            _capacity      = other._capacity;
            _requested_cap = other._requested_cap;
            _used          = other._used;
            other._base    = nullptr;
            other._used    = 0;
         }
         return *this;
      }

      std::byte* alloc_bytes(std::size_t n, std::size_t align = 8)
      {
         const std::size_t aligned_off = (_used + align - 1) & ~(align - 1);
         if (aligned_off + n > _requested_cap)
            throw ArenaQuotaExceeded("PinnedArena per-connection memory quota exceeded");
         std::byte* p = _base + aligned_off;
         _used        = aligned_off + n;
         return p;
      }

      void reset(bool release_pages = false) noexcept
      {
         if (release_pages && _base && _used > 0)
         {
            const std::size_t dirty_pages = ((_used + 4095) / 4096) * 4096;
            ::madvise(_base, dirty_pages, MADV_DONTNEED);
         }
         _used = 0;
      }

      std::size_t used_bytes() const noexcept { return _used; }
      std::size_t capacity_bytes() const noexcept { return _requested_cap; }
      std::size_t mmap_bytes() const noexcept { return _capacity; }

     private:
      std::byte*  _base          = nullptr;
      std::size_t _capacity      = 0;
      std::size_t _requested_cap = 0;
      std::size_t _used          = 0;
   };

   // Refcounted speculative handle bound to a client session stream.
   // Zero base-store allocations or lock acquisitions during speculative execution;
   // auto-reclaims arena on abort/stream-drop in O(1) without dirtying SAL or CowArt.
   class PinnedStateHandle
   {
     public:
      struct SpecEntry
      {
         std::uint64_t            key_hash = 0;
         std::span<const std::byte> key;
         std::span<const std::byte> val;
         bool                     tombstone = false;
      };

      PinnedStateHandle(std::uint64_t             stream_id,
                        std::uint64_t             pinned_epoch,
                        veritrie::CowArt&         art,
                        veritrie::ArtRoot         base_root,
                        std::size_t               arena_cap_bytes = 1024 * 1024,
                        std::chrono::milliseconds ttl      = std::chrono::milliseconds(5000),
                        StreamPriority            priority = StreamPriority::Standard)
          : _stream_id(stream_id),
            _pinned_epoch(pinned_epoch),
            _priority(priority),
            _art(art),
            _base_root(std::move(base_root)),
            _arena(arena_cap_bytes),
            _expires_at(Clock::now() + ttl)
      {
      }

      ~PinnedStateHandle() = default;

      PinnedStateHandle(const PinnedStateHandle&)            = delete;
      PinnedStateHandle& operator=(const PinnedStateHandle&) = delete;

      void retain() noexcept { _refcount.fetch_add(1, std::memory_order_relaxed); }

      bool release_ref() noexcept
      {
         return _refcount.fetch_sub(1, std::memory_order_acq_rel) == 1;
      }

      std::uint32_t ref_count() const noexcept
      {
         return _refcount.load(std::memory_order_acquire);
      }

      bool           is_evicted() const noexcept { return _evicted.load(std::memory_order_acquire); }
      bool           is_expired(Clock::time_point now) const noexcept { return now >= _expires_at; }
      std::uint64_t  stream_id() const noexcept { return _stream_id; }
      std::uint64_t  pinned_epoch() const noexcept { return _pinned_epoch; }
      StreamPriority priority() const noexcept { return _priority; }
      void           set_priority(StreamPriority p) noexcept { _priority = p; }
      std::size_t    arena_used_bytes() const noexcept { return _arena.used_bytes(); }
      std::size_t    arena_cap_bytes() const noexcept { return _arena.capacity_bytes(); }

      void evict() noexcept
      {
         _evicted.store(true, std::memory_order_release);
         _entries.clear();
         _arena.reset(true);
      }

      void touch(std::chrono::milliseconds ttl = std::chrono::milliseconds(5000)) noexcept
      {
         _expires_at = Clock::now() + ttl;
      }

      void upsert(std::span<const std::byte> key, std::span<const std::byte> val)
      {
         check_active();
         const std::uint64_t h = fnv1a(key);
         for (auto& e : _entries)
         {
            if (e.key_hash == h && bytes_eq(e.key, key))
            {
               std::byte* vbuf = _arena.alloc_bytes(val.size(), 8);
               if (!val.empty())
                  std::memcpy(vbuf, val.data(), val.size());
               e.val       = {vbuf, val.size()};
               e.tombstone = false;
               return;
            }
         }
         std::byte* kbuf = _arena.alloc_bytes(key.size(), 8);
         std::byte* vbuf = _arena.alloc_bytes(val.size(), 8);
         if (!key.empty())
            std::memcpy(kbuf, key.data(), key.size());
         if (!val.empty())
            std::memcpy(vbuf, val.data(), val.size());
         _entries.push_back(SpecEntry{
             .key_hash  = h,
             .key       = {kbuf, key.size()},
             .val       = {vbuf, val.size()},
             .tombstone = false,
         });
      }

      void remove(std::span<const std::byte> key)
      {
         check_active();
         const std::uint64_t h = fnv1a(key);
         for (auto& e : _entries)
         {
            if (e.key_hash == h && bytes_eq(e.key, key))
            {
               e.val       = {};
               e.tombstone = true;
               return;
            }
         }
         std::byte* kbuf = _arena.alloc_bytes(key.size(), 8);
         if (!key.empty())
            std::memcpy(kbuf, key.data(), key.size());
         _entries.push_back(SpecEntry{
             .key_hash  = h,
             .key       = {kbuf, key.size()},
             .val       = {},
             .tombstone = true,
         });
      }

      std::optional<std::vector<std::byte>> get(std::span<const std::byte> key) const
      {
         check_active();
         const std::uint64_t h = fnv1a(key);
         for (const auto& e : _entries)
         {
            if (e.key_hash == h && bytes_eq(e.key, key))
            {
               if (e.tombstone)
                  return std::nullopt;
               return std::vector<std::byte>(e.val.begin(), e.val.end());
            }
         }
         return _art.get(_base_root, key);
      }

      // Zero-cost O(1) rollback: drops arena contents without touching CowArt or SAL
      void abort() noexcept
      {
         _entries.clear();
         _arena.reset(false);
         _aborted = true;
      }

      // Resets an existing stream handle for the next speculative transaction without unmapping/remapping
      void reset_for_next_tx(veritrie::ArtRoot         new_base,
                             std::uint64_t             new_epoch,
                             std::chrono::milliseconds ttl = std::chrono::milliseconds(5000)) noexcept
      {
         _entries.clear();
         _arena.reset(false);
         _aborted      = false;
         _base_root    = std::move(new_base);
         _pinned_epoch = new_epoch;
         _expires_at   = Clock::now() + ttl;
      }

      // Materializes surviving speculative mutations onto target ArtRoot (used only on commit)
      veritrie::ArtRoot commit_onto(veritrie::ArtRoot target_root)
      {
         check_active();
         for (const auto& e : _entries)
         {
            if (e.tombstone)
               target_root = _art.remove(target_root, e.key).first;
            else
               target_root = _art.upsert(target_root, e.key, e.val);
         }
         _entries.clear();
         _arena.reset(false);
         return target_root;
      }

      std::size_t speculative_entry_count() const noexcept { return _entries.size(); }

     private:
      void check_active() const
      {
         if (_evicted.load(std::memory_order_acquire))
            throw std::runtime_error("PinnedStateHandle evicted due to stalled stream / epoch lag");
         if (_aborted)
            throw std::runtime_error("PinnedStateHandle already aborted");
      }

      static std::uint64_t fnv1a(std::span<const std::byte> s) noexcept
      {
         std::uint64_t h = 14695981039346656037ull;
         for (std::byte b : s)
         {
            h ^= static_cast<std::uint8_t>(b);
            h *= 1099511628211ull;
         }
         return h;
      }

      static bool bytes_eq(std::span<const std::byte> a, std::span<const std::byte> b) noexcept
      {
         return a.size() == b.size() && (a.empty() || std::memcmp(a.data(), b.data(), a.size()) == 0);
      }

      std::atomic<std::uint32_t> _refcount{1};
      std::atomic<bool>          _evicted{false};
      bool                       _aborted      = false;
      std::uint64_t              _stream_id    = 0;
      std::uint64_t              _pinned_epoch = 0;
      StreamPriority             _priority     = StreamPriority::Standard;
      veritrie::CowArt&          _art;
      veritrie::ArtRoot          _base_root;
      PinnedArena                _arena;
      std::vector<SpecEntry>     _entries;
      Clock::time_point          _expires_at;
   };

   // Coordinator preventing head-of-line blocking when client streams stall:
   // bounds max pinned epoch lag & idle TTL across active connections while protecting
   // ExitCritical streams (custody::withdraw / UNILATERAL_USER_EXIT under FROZEN_SHORTFALL).
   class PinnedHandleManager
   {
     public:
      explicit PinnedHandleManager(std::size_t   max_bytes_per_conn = 1024 * 1024,
                                   std::uint64_t max_epoch_lag      = 32)
          : _max_bytes_per_conn(max_bytes_per_conn), _max_epoch_lag(max_epoch_lag)
      {
      }

      std::shared_ptr<PinnedStateHandle> open_stream(
          std::uint64_t             stream_id,
          std::uint64_t             epoch,
          veritrie::CowArt&         art,
          veritrie::ArtRoot         base_root,
          std::chrono::milliseconds ttl      = std::chrono::milliseconds(5000),
          StreamPriority            priority = StreamPriority::Standard)
      {
         auto h = std::make_shared<PinnedStateHandle>(stream_id, epoch, art, std::move(base_root),
                                                      _max_bytes_per_conn, ttl, priority);
         std::lock_guard lk{_mtx};
         _handles[stream_id] = h;
         return h;
      }

      void close_stream(std::uint64_t stream_id)
      {
         std::shared_ptr<PinnedStateHandle> h;
         {
            std::lock_guard lk{_mtx};
            auto            it = _handles.find(stream_id);
            if (it != _handles.end())
            {
               h = std::move(it->second);
               _handles.erase(it);
            }
         }
         if (h)
            h->abort();
      }

      std::size_t evict_stalled(std::uint64_t current_epoch, Clock::time_point now)
      {
         std::vector<std::shared_ptr<PinnedStateHandle>> to_evict;
         {
            std::lock_guard lk{_mtx};
            for (auto it = _handles.begin(); it != _handles.end();)
            {
               const auto& h   = it->second;
               const bool  lag = (current_epoch > h->pinned_epoch()) &&
                                ((current_epoch - h->pinned_epoch()) > _max_epoch_lag);
               if (lag || h->is_expired(now))
               {
                  to_evict.push_back(h);
                  it = _handles.erase(it);
               }
               else
               {
                  ++it;
               }
            }
         }
         for (auto& h : to_evict)
            h->evict();
         return to_evict.size();
      }

      // Asymmetric FROZEN_SHORTFALL exit-path isolation: sheds excess Standard-priority
      // speculative / reverting-inflow streams while guaranteeing ExitCritical streams survive.
      std::size_t evict_non_exit_under_pressure(std::size_t max_non_exit_streams)
      {
         std::vector<std::pair<std::uint64_t, std::shared_ptr<PinnedStateHandle>>> std_cands;
         std::vector<std::shared_ptr<PinnedStateHandle>>                           to_evict;
         {
            std::lock_guard lk{_mtx};
            for (const auto& [sid, h] : _handles)
            {
               if (h->priority() == StreamPriority::Standard)
                  std_cands.emplace_back(h->pinned_epoch(), h);
            }
            if (std_cands.size() <= max_non_exit_streams)
               return 0;
            std::sort(std_cands.begin(), std_cands.end(),
                      [](const auto& a, const auto& b)
                      {
                         if (a.first != b.first)
                            return a.first < b.first;
                         return a.second->stream_id() < b.second->stream_id();
                      });
            const std::size_t drop = std_cands.size() - max_non_exit_streams;
            for (std::size_t i = 0; i < drop; ++i)
            {
               _handles.erase(std_cands[i].second->stream_id());
               to_evict.push_back(std::move(std_cands[i].second));
            }
         }
         for (auto& h : to_evict)
            h->evict();
         return to_evict.size();
      }

      std::size_t active_streams() const
      {
         std::lock_guard lk{_mtx};
         return _handles.size();
      }

     private:
      std::size_t                                                     _max_bytes_per_conn;
      std::uint64_t                                                   _max_epoch_lag;
      mutable std::mutex                                              _mtx;
      std::unordered_map<std::uint64_t, std::shared_ptr<PinnedStateHandle>> _handles;
   };

   inline bool self_test()
   {
      veritrie::detail::ScopedTempDir dir{"ws2_selftest"};
      veritrie::SegmentAllocator      sal{dir.path / "sal",
                                     veritrie::SalConfig{.segment_bytes = 4 * 1024 * 1024}};
      veritrie::CowArt                art{sal};
      veritrie::ArtRoot               base;
      for (std::uint64_t i = 0; i < 100; ++i)
      {
         auto k = make_fixed_key16("acct/", i);
         auto v = make_pattern_bytes(64, i + 1);
         base   = art.upsert(base, k, v);
      }
      art.drain_garbage(4096);
      const std::size_t live_before = sal.stats().live_objects;

      // 1. Read-your-own-writes + tombstone + O(1) abort leaves base SAL live_objects untouched
      PinnedHandleManager mgr(/*max_bytes_per_conn=*/64 * 1024, /*max_epoch_lag=*/10);
      auto                h1 = mgr.open_stream(1, 100, art, base);
      auto                k0 = make_fixed_key16("acct/", 0);
      auto                k1 = make_fixed_key16("acct/", 1);
      auto                v_new = make_pattern_bytes(64, 9999);
      h1->upsert(k0, v_new);
      h1->remove(k1);
      if (h1->get(k0) != v_new)
         return false;
      if (h1->get(k1).has_value())
         return false;
      mgr.close_stream(1);
      art.drain_garbage(4096);
      if (sal.stats().live_objects != live_before)
         return false;
      if (!art.get(base, k1).has_value())
         return false;

      // 2. Hard per-connection cap prevents OOM DOS
      auto h2    = mgr.open_stream(2, 100, art, base);
      bool threw = false;
      try
      {
         auto big = make_pattern_bytes(40 * 1024, 1);
         h2->upsert(make_fixed_key16("dos/", 1), big);
         h2->upsert(make_fixed_key16("dos/", 2), big);  // > 64 KiB cap
      }
      catch (const ArenaQuotaExceeded&)
      {
         threw = true;
      }
      if (!threw)
         return false;

      // 3. Asymmetric FROZEN_SHORTFALL exit-path isolation trims Standard while sparing ExitCritical
      auto h_std1 = mgr.open_stream(3, 101, art, base, std::chrono::milliseconds(5000),
                                    StreamPriority::Standard);
      auto h_std2 = mgr.open_stream(4, 102, art, base, std::chrono::milliseconds(5000),
                                    StreamPriority::Standard);
      auto h_exit = mgr.open_stream(5, 101, art, base, std::chrono::milliseconds(5000),
                                    StreamPriority::ExitCritical);
      if (mgr.evict_non_exit_under_pressure(1) != 2)
         return false;
      if (h_exit->is_evicted() || (!h2->is_evicted() && !h_std1->is_evicted()))
         return false;
      if (h_std2->is_evicted())
         return false;

      // 4. Stalled client eviction prevents head-of-line blocking
      if (mgr.evict_stalled(120, Clock::now()) != 2)
         return false;
      if (!h_std2->is_evicted() || !h_exit->is_evicted() || mgr.active_streams() != 0)
         return false;

      // 5. Verify production veritrie::PinnedStatePool quota + ExitCritical isolation
      {
         veritrie::PinnedStatePool pool(veritrie::PinnedPoolConfig{
             .arena_capacity_bytes      = 64 * 1024,
             .max_standard_handles      = 8,
             .max_exit_critical_handles = 4,
             .max_cached_arenas         = 8,
         });
         auto ph_std = pool.acquire(art, base, veritrie::StreamPriority::Standard, 16 * 1024);
         auto ph_ext = pool.acquire(art, base, veritrie::StreamPriority::ExitCritical, 64 * 1024);
         ph_std.put(k0, v_new);
         if (ph_std.get(k0) != std::optional<std::vector<std::byte>>(v_new))
            return false;
         bool pool_threw = false;
         try
         {
            auto big = make_pattern_bytes(20 * 1024, 2);
            ph_std.put(make_fixed_key16("dos/", 9), big);
         }
         catch (const veritrie::PinnedQuotaExceeded&)
         {
            pool_threw = true;
         }
         if (!pool_threw)
            return false;
         if (pool.evict_standard_under_pressure(1) != 1 || !ph_std.is_evicted() ||
             ph_ext.is_evicted())
         {
            return false;
         }
         ph_ext.put(k0, v_new);
         ph_ext.abort();
         art.drain_garbage(4096);
         if (sal.stats().live_objects != live_before)
            return false;
      }
      return true;
   }
}  // namespace muabase_bench::ws2
