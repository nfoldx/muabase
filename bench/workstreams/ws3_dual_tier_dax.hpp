#pragma once

#include "bench_util.hpp"
#include "ws1_parallel_chunked_merkle.hpp"

#include <veritrie/cow_art.hpp>
#include <veritrie/dax_extent.hpp>
#include <veritrie/proof.hpp>
#include <veritrie/sal.hpp>

#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <memory>
#include <mutex>
#include <optional>
#include <span>
#include <stdexcept>
#include <vector>

namespace muabase_bench::ws3
{
   inline constexpr std::size_t   kDaxPageBytes  = 4096;
   inline constexpr std::uint64_t kDaxExtentMagic = 0x4D55414441583031ull;  // "MUADAX01"

   struct alignas(64) ExtentSuperblock
   {
      std::uint64_t                magic          = kDaxExtentMagic;
      std::uint32_t                version        = 2;
      std::uint32_t                flags          = 0;
      std::uint64_t                epoch_min      = 0;
      std::uint64_t                epoch_max      = 0;
      std::uint64_t                entry_count    = 0;
      std::uint64_t                block_count    = 0;
      std::uint64_t                data_offset    = kDaxPageBytes;
      std::uint64_t                index_offset   = 0;
      std::uint64_t                keys_offset    = 0;
      std::uint64_t                bloom_offset   = 0;
      std::uint64_t                bloom_bits     = 0;
      std::uint64_t                file_bytes     = 0;
      std::array<std::uint8_t, 32> content_sha256{};
      veritrie::Checksum256        merkle_root{};  // Anchored veritrie.state_proof.v1 root digest
   };
   static_assert(sizeof(ExtentSuperblock) <= kDaxPageBytes);

   struct BlockIndexEntry
   {
      std::uint64_t data_off       = 0;
      std::uint32_t data_len       = 0;
      std::uint32_t entry_count    = 0;
      std::uint32_t first_key_off  = 0;
      std::uint16_t first_key_len  = 0;
      std::uint16_t reserved       = 0;
   };
   static_assert(sizeof(BlockIndexEntry) == 24);

   struct PackedKvRef
   {
      std::span<const std::byte> key;
      std::span<const std::byte> value;
   };

   inline int compare_span(std::span<const std::byte> a, std::span<const std::byte> b) noexcept
   {
      const std::size_t n = std::min(a.size(), b.size());
      if (n > 0)
      {
         const int c = std::memcmp(a.data(), b.data(), n);
         if (c != 0)
            return c;
      }
      if (a.size() == b.size())
         return 0;
      return a.size() < b.size() ? -1 : 1;
   }

   inline std::pair<std::uint64_t, std::uint64_t> bloom_hashes(std::span<const std::byte> key) noexcept
   {
      std::uint64_t h1 = 14695981039346656037ull;
      std::uint64_t h2 = 0x9E3779B97F4A7C15ull;
      for (std::byte b : key)
      {
         const auto u = static_cast<std::uint64_t>(b);
         h1 ^= u;
         h1 *= 1099511628211ull;
         h2 = (h2 << 7) | (h2 >> 57);
         h2 ^= u * 0xBF58476D1CE4E5B9ull;
      }
      h1 ^= h1 >> 30;
      h1 *= 0xBF58476D1CE4E5B9ull;
      h2 ^= h2 >> 27;
      h2 *= 0x94D049BB133111EBull;
      return {h1, h2 | 1ull};
   }

   // EROFS+DAX-inspired read-only, 4 KiB page-aligned linear extent file.
   // Preserves canonical sorted KV order and commits the epoch's anchored veritrie state root
   // while stripping mutable SAL headers, 64B padding, and pointer chasing.
   class DaxExtentFile
   {
     public:
      DaxExtentFile() = default;
      ~DaxExtentFile()
      {
         if (_base && _base != MAP_FAILED)
            ::munmap(const_cast<std::byte*>(_base), _size);
         if (_fd >= 0)
            ::close(_fd);
      }

      DaxExtentFile(const DaxExtentFile&)            = delete;
      DaxExtentFile& operator=(const DaxExtentFile&) = delete;

      static std::shared_ptr<DaxExtentFile> compact_and_open(
          const std::filesystem::path&        path,
          std::uint64_t                       epoch_min,
          std::uint64_t                       epoch_max,
          std::span<const veritrie::KvEntry>  sorted_entries,
          const veritrie::Checksum256&        anchored_merkle_root = {})
      {
         struct TempBlock
         {
            std::size_t page_offset = 0;
            std::size_t byte_len    = 0;
            std::size_t first_idx   = 0;
            std::size_t count       = 0;
         };

         std::vector<TempBlock> blocks;
         std::size_t            cur_data_bytes = 0;
         std::size_t            i              = 0;
         while (i < sorted_entries.size())
         {
            const std::size_t blk_start_off = cur_data_bytes;
            const std::size_t first_idx     = i;
            std::size_t       blk_used      = 0;
            std::size_t       blk_cnt       = 0;
            while (i < sorted_entries.size())
            {
               const auto&       e   = sorted_entries[i];
               const std::size_t rec = 8u + e.key.size() + e.value.size();
               if (blk_cnt > 0 && blk_used + rec > kDaxPageBytes)
                  break;
               blk_used += rec;
               ++blk_cnt;
               ++i;
               if (blk_used >= kDaxPageBytes)
                  break;
            }
            const std::size_t padded_blk =
                ((blk_used + kDaxPageBytes - 1) / kDaxPageBytes) * kDaxPageBytes;
            blocks.push_back(TempBlock{
                .page_offset = blk_start_off,
                .byte_len    = blk_used,
                .first_idx   = first_idx,
                .count       = blk_cnt,
            });
            cur_data_bytes += padded_blk;
         }

         const std::size_t data_offset  = kDaxPageBytes;
         const std::size_t index_offset = data_offset + cur_data_bytes;
         const std::size_t index_bytes  = blocks.size() * sizeof(BlockIndexEntry);

         std::vector<std::byte>       first_keys_blob;
         std::vector<BlockIndexEntry> index_entries;
         index_entries.reserve(blocks.size());
         for (const auto& b : blocks)
         {
            const auto&     fk = sorted_entries[b.first_idx].key;
            BlockIndexEntry ie{
                .data_off      = static_cast<std::uint64_t>(data_offset + b.page_offset),
                .data_len      = static_cast<std::uint32_t>(b.byte_len),
                .entry_count   = static_cast<std::uint32_t>(b.count),
                .first_key_off = static_cast<std::uint32_t>(first_keys_blob.size()),
                .first_key_len = static_cast<std::uint16_t>(fk.size()),
            };
            first_keys_blob.insert(first_keys_blob.end(), fk.begin(), fk.end());
            index_entries.push_back(ie);
         }

         const std::size_t keys_offset =
             ((index_offset + index_bytes + 63) / 64) * 64;
         const std::size_t bloom_offset =
             ((keys_offset + first_keys_blob.size() + 63) / 64) * 64;
         const std::size_t bloom_bits =
             std::max<std::size_t>(4096, ((sorted_entries.size() * 10 + 63) / 64) * 64);
         const std::size_t bloom_bytes = bloom_bits / 8;
         const std::size_t file_bytes =
             ((bloom_offset + bloom_bytes + kDaxPageBytes - 1) / kDaxPageBytes) * kDaxPageBytes;

         std::vector<std::byte> image(file_bytes, std::byte{0});

         for (const auto& b : blocks)
         {
            std::byte* p = image.data() + data_offset + b.page_offset;
            for (std::size_t j = 0; j < b.count; ++j)
            {
               const auto&         e    = sorted_entries[b.first_idx + j];
               const auto          klen = static_cast<std::uint16_t>(e.key.size());
               const std::uint16_t res  = 0;
               const auto          vlen = static_cast<std::uint32_t>(e.value.size());
               std::memcpy(p + 0, &klen, 2);
               std::memcpy(p + 2, &res, 2);
               std::memcpy(p + 4, &vlen, 4);
               p += 8;
               if (klen > 0)
               {
                  std::memcpy(p, e.key.data(), klen);
                  p += klen;
               }
               if (vlen > 0)
               {
                  std::memcpy(p, e.value.data(), vlen);
                  p += vlen;
               }
            }
         }

         if (!index_entries.empty())
            std::memcpy(image.data() + index_offset, index_entries.data(), index_bytes);
         if (!first_keys_blob.empty())
            std::memcpy(image.data() + keys_offset, first_keys_blob.data(), first_keys_blob.size());

         std::uint8_t* bloom_ptr = reinterpret_cast<std::uint8_t*>(image.data() + bloom_offset);
         for (const auto& e : sorted_entries)
         {
            auto [h1, h2] = bloom_hashes(e.key);
            for (int probe = 0; probe < 4; ++probe)
            {
               const std::size_t bit = (h1 + static_cast<std::uint64_t>(probe) * h2) % bloom_bits;
               bloom_ptr[bit >> 3] |= static_cast<std::uint8_t>(1u << (bit & 7));
            }
         }

         ExtentSuperblock sb{};
         sb.epoch_min      = epoch_min;
         sb.epoch_max      = epoch_max;
         sb.entry_count    = sorted_entries.size();
         sb.block_count    = blocks.size();
         sb.data_offset    = data_offset;
         sb.index_offset   = index_offset;
         sb.keys_offset    = keys_offset;
         sb.bloom_offset   = bloom_offset;
         sb.bloom_bits     = bloom_bits;
         sb.file_bytes     = file_bytes;
         sb.content_sha256 = ws1::flat_sha256_evp_reused(
             image.data() + data_offset, file_bytes - data_offset);
         sb.merkle_root = anchored_merkle_root;
         std::memcpy(image.data(), &sb, sizeof(sb));

         int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
         if (fd < 0)
            throw std::runtime_error("Failed to create DAX extent file");
         (void)::posix_fallocate(fd, 0, static_cast<off_t>(file_bytes));

         std::size_t written = 0;
         while (written < file_bytes)
         {
            ssize_t w = ::write(fd, image.data() + written, file_bytes - written);
            if (w < 0)
            {
               if (errno == EINTR)
                  continue;
               ::close(fd);
               throw std::runtime_error("Failed writing DAX extent file");
            }
            written += static_cast<std::size_t>(w);
         }
         ::fdatasync(fd);
         ::close(fd);

         return open_readonly(path);
      }

      static std::shared_ptr<DaxExtentFile> open_readonly(const std::filesystem::path& path,
                                                          bool                         madvise_random = false)
      {
         int fd = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
         if (fd < 0)
            throw std::runtime_error("Failed opening DAX extent read-only");
         struct stat st{};
         if (::fstat(fd, &st) != 0 || st.st_size < static_cast<off_t>(kDaxPageBytes))
         {
            ::close(fd);
            throw std::runtime_error("Invalid DAX extent file size");
         }
         const std::size_t sz = static_cast<std::size_t>(st.st_size);

         void* mapped = MAP_FAILED;
         bool  is_dax = false;
#if defined(MAP_SHARED_VALIDATE) && defined(MAP_SYNC)
         mapped = ::mmap(nullptr, sz, PROT_READ, MAP_SHARED_VALIDATE | MAP_SYNC, fd, 0);
         if (mapped != MAP_FAILED)
            is_dax = true;
         else
#endif
         {
            mapped = ::mmap(nullptr, sz, PROT_READ, MAP_SHARED, fd, 0);
         }
         if (mapped == MAP_FAILED)
         {
            ::close(fd);
            throw std::runtime_error("mmap failed on DAX extent");
         }
         ::madvise(mapped, sz, madvise_random ? MADV_RANDOM : MADV_NORMAL);

         auto out     = std::make_shared<DaxExtentFile>();
         out->_fd     = fd;
         out->_base   = static_cast<const std::byte*>(mapped);
         out->_size   = sz;
         out->_is_dax = is_dax;
         std::memcpy(&out->_sb, out->_base, sizeof(ExtentSuperblock));
         if (out->_sb.magic != kDaxExtentMagic)
            throw std::runtime_error("Invalid DAX extent magic");
         return out;
      }

      void drop_page_cache() const noexcept
      {
         if (_base)
            ::madvise(const_cast<std::byte*>(_base), _size, MADV_DONTNEED);
         if (_fd >= 0)
            ::posix_fadvise(_fd, 0, static_cast<off_t>(_size), POSIX_FADV_DONTNEED);
      }

      bool might_contain(std::span<const std::byte> key) const noexcept
      {
         const auto*   bloom = reinterpret_cast<const std::uint8_t*>(_base + _sb.bloom_offset);
         auto [h1, h2]       = bloom_hashes(key);
         for (int probe = 0; probe < 4; ++probe)
         {
            const std::size_t bit = (h1 + static_cast<std::uint64_t>(probe) * h2) % _sb.bloom_bits;
            if ((bloom[bit >> 3] & static_cast<std::uint8_t>(1u << (bit & 7))) == 0)
               return false;
         }
         return true;
      }

      // Zero-copy point lookup directly into mapped page-aligned extent
      std::optional<std::span<const std::byte>> get_view(std::span<const std::byte> key) const noexcept
      {
         if (_sb.block_count == 0 || !might_contain(key))
            return std::nullopt;

         const auto*      idx_arr = reinterpret_cast<const BlockIndexEntry*>(_base + _sb.index_offset);
         const std::byte* kblob   = _base + _sb.keys_offset;

         std::size_t lo = 0;
         std::size_t hi = static_cast<std::size_t>(_sb.block_count);
         while (lo + 1 < hi)
         {
            const std::size_t          mid = lo + (hi - lo) / 2;
            const auto&                e   = idx_arr[mid];
            std::span<const std::byte> fk{kblob + e.first_key_off, e.first_key_len};
            if (compare_span(fk, key) <= 0)
               lo = mid;
            else
               hi = mid;
         }

         const auto&                blk = idx_arr[lo];
         std::span<const std::byte> first_k{kblob + blk.first_key_off, blk.first_key_len};
         if (compare_span(key, first_k) < 0)
            return std::nullopt;

         const std::byte* p = _base + blk.data_off;
         for (std::uint32_t j = 0; j < blk.entry_count; ++j)
         {
            std::uint16_t klen = 0;
            std::uint32_t vlen = 0;
            std::memcpy(&klen, p, 2);
            std::memcpy(&vlen, p + 4, 4);
            p += 8;
            std::span<const std::byte> ek{p, klen};
            const int                  cmp = compare_span(ek, key);
            if (cmp == 0)
               return std::span<const std::byte>{p + klen, vlen};
            if (cmp > 0)
               return std::nullopt;
            p += klen + vlen;
         }
         return std::nullopt;
      }

      // Linear zero-copy scan starting at lower bound up to `limit` entries
      template <typename Visitor>
      std::size_t scan_from(std::span<const std::byte> lower,
                            std::size_t                limit,
                            Visitor&&                  visitor) const
      {
         if (_sb.block_count == 0 || limit == 0)
            return 0;

         const auto*      idx_arr = reinterpret_cast<const BlockIndexEntry*>(_base + _sb.index_offset);
         const std::byte* kblob   = _base + _sb.keys_offset;

         std::size_t lo = 0;
         std::size_t hi = static_cast<std::size_t>(_sb.block_count);
         while (lo + 1 < hi)
         {
            const std::size_t          mid = lo + (hi - lo) / 2;
            const auto&                e   = idx_arr[mid];
            std::span<const std::byte> fk{kblob + e.first_key_off, e.first_key_len};
            if (compare_span(fk, lower) <= 0)
               lo = mid;
            else
               hi = mid;
         }

         std::size_t emitted = 0;
         for (std::size_t b = lo; b < _sb.block_count && emitted < limit; ++b)
         {
            const auto&      blk = idx_arr[b];
            const std::byte* p   = _base + blk.data_off;
            for (std::uint32_t j = 0; j < blk.entry_count && emitted < limit; ++j)
            {
               std::uint16_t klen = 0;
               std::uint32_t vlen = 0;
               std::memcpy(&klen, p, 2);
               std::memcpy(&vlen, p + 4, 4);
               p += 8;
               std::span<const std::byte> ek{p, klen};
               std::span<const std::byte> ev{p + klen, vlen};
               p += klen + vlen;
               if (compare_span(ek, lower) >= 0)
               {
                  visitor(ek, ev);
                  ++emitted;
               }
            }
         }
         return emitted;
      }

      const ExtentSuperblock& superblock() const noexcept { return _sb; }
      std::size_t             file_bytes() const noexcept { return _size; }
      bool                    dax_sync_active() const noexcept { return _is_dax; }

     private:
      int              _fd     = -1;
      const std::byte* _base   = nullptr;
      std::size_t      _size   = 0;
      bool             _is_dax = false;
      ExtentSuperblock _sb{};
   };

   // Extracts all sorted entries from a finalized CowArt root for background compaction.
   inline std::vector<veritrie::KvEntry> extract_sorted_entries(veritrie::CowArt&        art,
                                                                const veritrie::ArtRoot& root)
   {
      std::vector<veritrie::KvEntry> out;
      if (!root)
         return out;
      out.reserve(art.count(root));
      std::vector<std::byte> probe;
      while (true)
      {
         auto cand = art.lower_bound(root, probe, 0);
         if (!cand.has_value())
            break;
         probe = cand->key;
         probe.push_back(std::byte{0x00});
         out.push_back(std::move(*cand));
      }
      return out;
   }

   // Coordinates active mutable CowArt (recent epochs) + immutable finalized DAX extents (>100 epochs old).
   class DualTierStore
   {
     public:
      DualTierStore(const std::filesystem::path& dir, std::uint64_t finalize_lag_epochs = 100)
          : _dir(dir),
            _finalize_lag(finalize_lag_epochs),
            _sal(dir / "sal", veritrie::SalConfig{.segment_bytes = 32ull * 1024 * 1024}),
            _art(_sal),
            _merkle(_art)
      {
         std::filesystem::create_directories(_dir / "extents");
      }

      void put_active(std::span<const std::byte> key, std::span<const std::byte> val)
      {
         std::lock_guard lk{_write_mtx};
         _active_root = _art.upsert(_active_root, key, val);
      }

      void seal_epoch(std::uint64_t epoch, veritrie::ArtRoot epoch_root)
      {
         std::lock_guard lk{_write_mtx};
         _recent_epochs.emplace_back(epoch, std::move(epoch_root));
         while (!_recent_epochs.empty() && epoch >= _finalize_lag &&
                _recent_epochs.front().first <= (epoch - _finalize_lag))
         {
            auto [ep, r] = std::move(_recent_epochs.front());
            _recent_epochs.erase(_recent_epochs.begin());
            compact_epoch_locked(ep, r);
         }
         _art.drain_garbage(4096);
      }

      std::optional<std::vector<std::byte>> get(std::span<const std::byte> key) const
      {
         veritrie::ArtRoot                           act;
         std::vector<std::shared_ptr<DaxExtentFile>> exts;
         {
            std::lock_guard lk{_meta_mtx};
            act  = _active_root;
            exts = _extents;
         }
         if (act)
         {
            if (auto v = _art.get(act, key); v.has_value())
               return v;
         }
         for (auto it = exts.rbegin(); it != exts.rend(); ++it)
         {
            if (auto v = (*it)->get_view(key); v.has_value())
               return std::vector<std::byte>(v->begin(), v->end());
         }
         return std::nullopt;
      }

      std::size_t extent_count() const
      {
         std::lock_guard lk{_meta_mtx};
         return _extents.size();
      }

      veritrie::Checksum256 latest_extent_merkle_root() const
      {
         std::lock_guard lk{_meta_mtx};
         return _extents.empty() ? veritrie::Checksum256{} : _extents.back()->superblock().merkle_root;
      }

      veritrie::CowArt&           active_art() noexcept { return _art; }
      veritrie::SegmentAllocator& sal() noexcept { return _sal; }

     private:
      void compact_epoch_locked(std::uint64_t epoch, const veritrie::ArtRoot& r)
      {
         auto entries = extract_sorted_entries(_art, r);
         if (entries.empty())
            return;
         const auto anchored_root = _merkle.compute_root(r);
         auto       path          = _dir / "extents" / ("epoch_" + std::to_string(epoch) + ".dax");
         auto       ext           = DaxExtentFile::compact_and_open(
             path, epoch, epoch, entries, anchored_root);
         std::lock_guard lk{_meta_mtx};
         _extents.push_back(std::move(ext));
      }

      std::filesystem::path                                    _dir;
      std::uint64_t                                            _finalize_lag = 100;
      veritrie::SegmentAllocator                               _sal;
      veritrie::CowArt                                         _art;
      veritrie::Merkleizer                                     _merkle;
      mutable std::mutex                                       _write_mtx;
      mutable std::mutex                                       _meta_mtx;
      veritrie::ArtRoot                                        _active_root;
      std::vector<std::pair<std::uint64_t, veritrie::ArtRoot>> _recent_epochs;
      std::vector<std::shared_ptr<DaxExtentFile>>              _extents;
   };

   inline bool self_test()
   {
      veritrie::detail::ScopedTempDir dir{"ws3_selftest"};
      veritrie::SegmentAllocator      sal{dir.path / "sal",
                                     veritrie::SalConfig{.segment_bytes = 8 * 1024 * 1024}};
      veritrie::CowArt                art{sal};
      veritrie::Merkleizer            merkle{art};
      veritrie::ArtRoot               root;

      constexpr std::size_t kCount = 2000;
      for (std::uint64_t i = 0; i < kCount; ++i)
      {
         auto k = make_fixed_key16("hist/", i);
         auto v = make_pattern_bytes(256, i + 77);
         root   = art.upsert(root, k, v);
      }

      auto entries       = extract_sorted_entries(art, root);
      auto expected_root = merkle.compute_root(root);
      if (entries.size() != kCount)
         return false;

      auto ext = DaxExtentFile::compact_and_open(
          dir.path / "epoch_0.dax", 0, 99, entries, expected_root);
      if (ext->superblock().merkle_root != expected_root)
         return false;
      for (std::uint64_t i = 0; i < kCount; ++i)
      {
         auto k  = make_fixed_key16("hist/", i);
         auto v1 = art.get(root, k);
         auto v2 = ext->get_view(k);
         if (!v1 || !v2 || v1->size() != v2->size() ||
             std::memcmp(v1->data(), v2->data(), v1->size()) != 0)
         {
            return false;
         }
      }
      for (std::uint64_t i = kCount; i < kCount + 500; ++i)
      {
         auto k = make_fixed_key16("hist/", i);
         if (ext->get_view(k).has_value())
            return false;
      }
      std::size_t scanned = 0;
      auto        start_k = make_fixed_key16("hist/", 500);
      ext->scan_from(start_k, 100, [&](std::span<const std::byte>, std::span<const std::byte>) {
         ++scanned;
      });
      if (scanned != 100)
         return false;

      // DualTierStore compaction boundary (>100 epochs old) + anchored Merkle root preservation
      DualTierStore store{dir.path / "dual", 100};
      for (std::uint64_t ep = 1; ep <= 102; ++ep)
      {
         veritrie::ArtRoot r;
         r = store.active_art().upsert(r, make_fixed_key16("ep/", ep), make_pattern_bytes(64, ep));
         store.seal_epoch(ep, r);
      }
      if (store.extent_count() < 2)
         return false;
      if (!store.get(make_fixed_key16("ep/", 1)).has_value())
         return false;
      const auto z = veritrie::Checksum256{};
      if (store.latest_extent_merkle_root() == z)
         return false;

      // Verify production veritrie::DaxExtentView parity + finalized-epoch guard
      {
         const auto prod_dax_path = dir.path / "prod_epoch_0.dax";
         bool       guarded       = false;
         try
         {
            veritrie::DaxExtentView::compact_from_art(prod_dax_path, art, root, 0, 99, 150);
         }
         catch (const std::invalid_argument&)
         {
            guarded = true;
         }
         if (!guarded)
            return false;

         veritrie::DaxExtentView::compact_from_art(prod_dax_path, art, root, 0, 99, 200);
         auto prod_dax = veritrie::DaxExtentView::open_readonly(prod_dax_path, true);
         if (!prod_dax.is_open() || prod_dax.merkle_root() != expected_root)
            return false;
         auto pv = prod_dax.get_view(make_fixed_key16("hist/", 42));
         if (!pv || pv->size() != 256)
            return false;
         std::size_t prod_scanned = 0;
         prod_dax.scan_range(make_fixed_key16("hist/", 100), {}, 50,
                             [&](std::span<const std::byte>, std::span<const std::byte>)
                             {
                                ++prod_scanned;
                                return true;
                             });
         if (prod_scanned != 50)
            return false;
      }
      return true;
   }
}  // namespace muabase_bench::ws3
