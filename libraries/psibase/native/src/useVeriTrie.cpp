#include <psibase/db.hpp>

#include <boost/filesystem/operations.hpp>
#include <psibase/Socket.hpp>
#include <psibase/nativeTables.hpp>
#include <veritrie/dax_extent.hpp>

#include <algorithm>
#include <array>
#include <cassert>
#include <cstring>
#include <functional>
#include <memory>
#include <mutex>
#include <ranges>
#include <span>
#include <stdexcept>
#include <thread>
#include <vector>

namespace psibase
{
   static constexpr uint8_t revisionHeadPrefix = 0;
   static constexpr uint8_t revisionByIdPrefix = 1;
   static constexpr uint8_t subjectivePrefix   = 2;

   static const char revisionHeadKey[] = {revisionHeadPrefix};
   static const char subjectiveKey[]   = {subjectivePrefix};

   static constexpr std::size_t maxSubjectiveTransactionDepth = 8;

   static auto revisionById(const Checksum256& blockId)
   {
      std::array<char, std::tuple_size<Checksum256>() + 1> result;
      result[0] = revisionByIdPrefix;
      std::memcpy(result.data() + 1, blockId.data(), blockId.size());
      return result;
   }

   namespace
   {
      void prepare(DbChangeSet& changes)
      {
         std::ranges::sort(changes.ranges, {}, &DbChangeSet::Range::lower);
         auto pos = changes.ranges.begin();
         auto end = changes.ranges.end();
         if (pos != end)
         {
            auto out = pos;
            ++pos;
            for (; pos != end; ++pos)
            {
               if (out->upper.empty())
               {
                  out->write = out->write || std::any_of(pos, end, [](auto& r) { return r.write; });
                  break;
               }
               else if (pos->lower <= out->upper)
               {
                  out->write |= pos->write;
                  if (out->upper < pos->upper || pos->upper.empty())
                     out->upper = std::move(pos->upper);
               }
               else
               {
                  ++out;
                  *out = std::move(*pos);
               }
            }
            ++out;
            changes.ranges.erase(out, changes.ranges.end());
         }
      }

      std::vector<unsigned char> keyExact(std::span<const char> key)
      {
         return {key.begin(), key.end()};
      }

      std::vector<unsigned char> keyNext(std::span<const char> key)
      {
         std::vector<unsigned char> result;
         result.reserve(key.size() + 1);
         result.insert(result.end(), key.begin(), key.end());
         result.push_back(0);
         return result;
      }

      std::vector<unsigned char> keyNextPrefix(std::span<const char> key)
      {
         auto result = keyExact(key);
         while (!result.empty() && result.back() == 0xffu)
            result.pop_back();
         if (!result.empty())
            ++result.back();
         return result;
      }

      std::span<const char> dbKey(const std::vector<unsigned char>& v)
      {
         return {reinterpret_cast<const char*>(v.data()), v.size()};
      }

      bool isIndependent(DbId db)
      {
         return db >= DbId::beginIndependent && db < DbId::endIndependent;
      }

      std::uint32_t independentIndex(DbId db)
      {
         assert(isIndependent(db));
         return static_cast<std::uint32_t>(db) - static_cast<std::uint32_t>(DbId::beginIndependent);
      }

      // Chain DBs buffered via veritrie::Delta during block/transaction writes (0..4);
      // DbId::prevAuthServices (5), independent DBs (64..67), and DbId::temporary (68)
      // operate directly on ArtRoot handles.
      static constexpr std::size_t   numDeltaChainDbs    = static_cast<std::size_t>(DbId::prevAuthServices);
      static constexpr std::uint64_t kFoldThresholdBytes = 256ull * 1024 * 1024;

      bool isDeltaChainDb(DbId db) noexcept
      {
         return static_cast<std::uint32_t>(db) < numDeltaChainDbs;
      }
   }  // namespace

   void DbChangeSet::onRead(std::span<const char> key)
   {
      ranges.push_back({.lower = keyExact(key), .upper = keyNext(key)});
   }
   void DbChangeSet::onGreaterEqual(std::span<const char> key,
                                    std::size_t           prefixLen,
                                    bool                  found,
                                    std::span<const char> result)
   {
      ranges.push_back(
          {keyExact(key), found ? keyNext(result) : keyNextPrefix(key.subspan(0, prefixLen))});
   }
   void DbChangeSet::onLessThan(std::span<const char> key,
                                std::size_t           prefixLen,
                                bool                  found,
                                std::span<const char> result)
   {
      ranges.push_back(
          {found ? keyExact(result) : keyExact(key.subspan(0, prefixLen)), keyExact(key)});
   }
   void DbChangeSet::onMax(std::span<const char> key, bool found, std::span<const char> result)
   {
      ranges.push_back({found ? keyExact(result) : keyExact(key), keyNextPrefix(key)});
   }
   void DbChangeSet::onWrite(std::span<const char> key)
   {
      ranges.push_back({.lower = keyExact(key), .upper = keyNext(key), .write = true});
   }

   struct Revision
   {
      veritrie::ArtRoot roots[numChainDatabases];

      Revision()                           = default;
      Revision(const Revision&)            = delete;
      Revision(Revision&&)                 = default;
      Revision& operator=(const Revision&) = delete;
      Revision& operator=(Revision&&)      = default;

      std::shared_ptr<Revision> clone() const
      {
         auto result = std::make_shared<Revision>();
         for (std::size_t i = 0; i < numChainDatabases; ++i)
            result->roots[i] = roots[i];
         return result;
      }
   };

   static std::shared_ptr<Revision> loadRevision(veritrie::WriteSession&  s,
                                                 const veritrie::ArtRoot& topRoot,
                                                 std::span<const char>    key,
                                                 bool                     nullIfNotFound = false)
   {
      auto                           revision = std::make_shared<Revision>();
      std::vector<veritrie::ArtRoot> roots;
      if (s.get(topRoot, key, nullptr, &roots))
      {
         check(roots.size() == numChainDatabases, "wrong number of roots in database");
         for (std::size_t i = 0; i < roots.size(); ++i)
            revision->roots[i] = std::move(roots[i]);
      }
      else if (nullIfNotFound)
      {
         return nullptr;
      }
      return revision;
   }

   struct SharedDatabaseImpl
   {
      std::shared_ptr<veritrie::Store> store;

      DatabaseCallbacks* callbacks = nullptr;

      std::mutex        topMutex;
      veritrie::ArtRoot topRoot;
      bool              topRootDirty = false;

      std::mutex                      headMutex;
      std::shared_ptr<const Revision> head;

      std::mutex          subjectiveMutex;
      IndependentRevision subjective;

      static constexpr std::size_t kMaxMerkleStripes     = 8;
      static constexpr std::size_t kMaxStripeMemoEntries = 65536;
      struct alignas(64) MerkleStripe
      {
         std::mutex           mutex;
         veritrie::Merkleizer merkle;

         explicit MerkleStripe(veritrie::CowArt& art) : merkle(art) {}
      };
      struct MerklePool
      {
         std::vector<std::unique_ptr<MerkleStripe>> stripes;
         explicit MerklePool(veritrie::CowArt& art)
         {
            const std::size_t hw =
                static_cast<std::size_t>(std::thread::hardware_concurrency());
            const std::size_t count =
                std::clamp<std::size_t>(hw == 0 ? 4 : hw, 1, kMaxMerkleStripes);
            stripes.reserve(count);
            for (std::size_t i = 0; i < count; ++i)
               stripes.push_back(std::make_unique<MerkleStripe>(art));
         }
      };
      std::shared_ptr<MerklePool> merklePool;

      template <typename Fn>
      decltype(auto) withMerkleizer(Fn&& fn)
      {
         const std::size_t count = merklePool->stripes.size();
         const std::size_t home  = std::hash<std::thread::id>{}(std::this_thread::get_id()) % count;
         auto run_bounded = [&](MerkleStripe& stripe) -> decltype(auto)
         {
            struct CacheGuard
            {
               veritrie::Merkleizer& m;
               ~CacheGuard()
               {
                  if (m.cache_size() > kMaxStripeMemoEntries)
                     m.clear_cache();
               }
            } guard{stripe.merkle};
            return fn(stripe.merkle);
         };
         for (std::size_t probe = 0; probe < count; ++probe)
         {
            auto&            stripe = *merklePool->stripes[(home + probe) % count];
            std::unique_lock lk{stripe.mutex, std::try_to_lock};
            if (lk.owns_lock())
               return run_bounded(stripe);
         }
         auto&           home_stripe = *merklePool->stripes[home];
         std::lock_guard lk{home_stripe.mutex};
         return run_bounded(home_stripe);
      }

      static constexpr auto numPersistentDatabases =
          static_cast<std::uint32_t>(DbId::endPersistent) -
          static_cast<std::uint32_t>(DbId::beginIndependent);

      SharedDatabaseImpl(const std::filesystem::path& dir,
                         const veritrie::StoreConfig& config,
                         veritrie::OpenMode           mode)
      {
         store      = std::make_shared<veritrie::Store>(dir, config, mode);
         merklePool = std::make_shared<MerklePool>(store->art());
         auto s     = store->start_write_session();
         topRoot    = s->get_top_root();
         head       = loadRevision(*s, topRoot, revisionHeadKey);

         std::vector<veritrie::ArtRoot> roots;
         if (s->get(topRoot, subjectiveKey, nullptr, &roots))
         {
            check(roots.size() == numPersistentDatabases, "Wrong number of subjective databases");
            for (std::size_t i = 0; i < numPersistentDatabases; ++i)
               subjective[i] = std::move(roots[i]);
         }
      }

      SharedDatabaseImpl(const SharedDatabaseImpl& other)
          : store(other.store),
            topRoot(other.topRoot),
            head(other.head),
            subjective(other.subjective),
            merklePool(other.merklePool)
      {
      }

      ~SharedDatabaseImpl()
      {
         try
         {
            std::lock_guard lock{topMutex};
            if (store && topRootDirty)
            {
               auto ws = store->start_write_session();
               ws->set_top_root(topRoot);
               topRootDirty = false;
            }
         }
         catch (...)
         {
         }
      }

      auto getTopRoot()
      {
         std::lock_guard lock{topMutex};
         return topRoot;
      }

      auto getNativeSubjective(DbId db = DbId::nativeSubjective)
      {
         std::lock_guard l{subjectiveMutex};
         return subjective[independentIndex(db)];
      }

      veritrie::ArtRoot resolveProofRoot(const ConstRevisionPtr& revision, DbId db)
      {
         const auto idx = static_cast<std::uint32_t>(db);
         if (idx < numChainDatabases)
            return revision ? revision->roots[idx] : veritrie::ArtRoot{};
         if (isIndependent(db))
            return getNativeSubjective(db);
         throw std::runtime_error("Unsupported DbId for VeriTrie Merkle proof");
      }

      auto getHead()
      {
         std::lock_guard<std::mutex> lock(headMutex);
         return head;
      }

      void setHead(veritrie::WriteSession& session, std::shared_ptr<const Revision> r)
      {
         {
            std::lock_guard lock{topMutex};
            session.upsert_roots(topRoot, revisionHeadKey, r->roots);
            session.set_top_root(topRoot);
            topRootDirty = false;
         }

         std::lock_guard<std::mutex> lock(headMutex);
         head = std::move(r);
      }

      void writeRevision(veritrie::WriteSession& session,
                         const Checksum256&      blockId,
                         const Revision&         r)
      {
         std::lock_guard lock{topMutex};
         session.upsert_roots(topRoot, revisionById(blockId), r.roots);
         if (store && store->config().sync == veritrie::SyncPolicy::Full)
         {
            session.set_top_root(topRoot);
            topRootDirty = false;
         }
         else
         {
            topRootDirty = true;
         }
      }

      std::span<DbPtr> persistent()
      {
         return std::span{subjective}.subspan(0, numPersistentDatabases);
      }
      std::span<DbPtr> session() { return std::span{subjective}.subspan(numPersistentDatabases); }
   };  // SharedDatabaseImpl

   SharedDatabase::SharedDatabase(const std::filesystem::path& dir,
                                  const veritrie::StoreConfig& config,
                                  veritrie::OpenMode           mode)
       : impl{std::make_shared<SharedDatabaseImpl>(dir, config, mode)}
   {
   }

   SharedDatabase SharedDatabase::clone() const
   {
      SharedDatabase result{*this};
      result.impl = std::make_shared<SharedDatabaseImpl>(*impl);
      for (auto& sessionRoot : result.impl->session())
      {
         sessionRoot.reset();
      }
      return result;
   }

   ConstRevisionPtr SharedDatabase::getHead()
   {
      return impl->getHead();
   }

   ConstRevisionPtr SharedDatabase::emptyRevision()
   {
      return std::make_shared<Revision>();
   }

   WriterPtr SharedDatabase::createWriter()
   {
      return impl->store->start_write_session();
   }

   void SharedDatabase::setHead(Writer& writer, ConstRevisionPtr revision)
   {
      return impl->setHead(writer, std::move(revision));
   }

   ConstRevisionPtr SharedDatabase::getRevision(Writer& writer, const Checksum256& blockId)
   {
      return loadRevision(writer, impl->getTopRoot(), revisionById(blockId), true);
   }

   void SharedDatabase::removeRevisions(Writer& writer, const Checksum256& irreversible)
   {
      auto              nativeSubjective = impl->getNativeSubjective();
      std::lock_guard   lock{impl->topMutex};
      std::vector<char> key{revisionByIdPrefix};
      std::vector<char> tmpKey;
      bool              hasIrreversible = false;

      while (writer.get_greater_equal(impl->topRoot, key, 0, &key, nullptr, nullptr))
      {
         if (key.size() != 1 + irreversible.size() || key[0] != revisionByIdPrefix ||
             std::memcmp(key.data() + 1, irreversible.data(), sizeof(BlockNum)) > 0)
            break;
         Checksum256 id;
         std::memcpy(id.data(), key.data() + 1, id.size());
         if (id == irreversible)
         {
            hasIrreversible = true;
         }
         else
         {
            tmpKey.clear();
            psio::vector_stream stream{tmpKey};
            psio::to_key(snapshotKey(id), stream);
            if (!writer.get(nativeSubjective, tmpKey))
               writer.remove(impl->topRoot, key);
         }
         key.push_back(0);
      }

      if (hasIrreversible)
      {
         std::vector<veritrie::ArtRoot> roots;
         std::vector<char>              statusBytes;
         auto                           sk = psio::convert_to_key(statusKey());
         while (writer.get_greater_equal(impl->topRoot, key, 0, &key, nullptr, &roots))
         {
            if (key.size() != 1 + irreversible.size() || key[0] != revisionByIdPrefix)
               break;
            check(roots.size() == numChainDatabases, "wrong number of roots in fork");
            if (!writer.get(roots[(int)StatusRow::db], sk, &statusBytes, nullptr))
               throw std::runtime_error("Status row missing in fork");
            auto status = psio::from_frac<StatusRow>(psio::prevalidated{statusBytes});
            if (!status.head)
               throw std::runtime_error("Status row is missing head information in fork");
            if (!writer.get(impl->topRoot, revisionById(status.head->header.previous), nullptr,
                            nullptr))
               writer.remove(impl->topRoot, key);
            key.push_back(0);
         }
      }

      writer.set_top_root(impl->topRoot);
      impl->topRootDirty = false;
   }  // removeRevisions

   void SharedDatabase::kvPutSubjective(Writer&               writer,
                                        DbId                  db,
                                        std::span<const char> key,
                                        std::span<const char> value)
   {
      std::lock_guard l{impl->subjectiveMutex};
      writer.upsert(impl->subjective[independentIndex(db)], key, value);
      std::lock_guard lock{impl->topMutex};
      writer.upsert_roots(impl->topRoot, subjectiveKey, impl->persistent());
      writer.set_top_root(impl->topRoot);
      impl->topRootDirty = false;
   }

   void SharedDatabase::kvRemoveSubjective(Writer& writer, DbId db, std::span<const char> key)
   {
      std::lock_guard l{impl->subjectiveMutex};
      writer.remove(impl->subjective[independentIndex(db)], key);
      std::lock_guard lock{impl->topMutex};
      writer.upsert_roots(impl->topRoot, subjectiveKey, impl->persistent());
      writer.set_top_root(impl->topRoot);
      impl->topRootDirty = false;
   }

   std::optional<std::vector<char>> SharedDatabase::kvGetSubjective(Writer&               reader,
                                                                    DbId                  db,
                                                                    std::span<const char> key)
   {
      auto root = impl->getNativeSubjective(db);
      return reader.get(root, key);
   }

   IndependentRevision SharedDatabase::getSubjective()
   {
      std::lock_guard l{impl->subjectiveMutex};
      return impl->subjective;
   }

   bool SharedDatabase::commitSubjective(Writer&                writer,
                                         IndependentRevision&   original,
                                         IndependentRevision    updated,
                                         IndependentChangeSet&& changes,
                                         SocketChangeSet&&      socketChanges,
                                         Sockets&               sockets,
                                         SocketAutoCloseSet&    closing)
   {
      bool hasChange = !socketChanges.empty();
      for (std::size_t i = 0; i < numIndependentDatabases; ++i)
      {
         prepare(changes[i]);
         hasChange =
             hasChange || std::ranges::any_of(changes[i].ranges, [](auto& r) { return r.write; });
      }
      if (hasChange)
      {
         std::lock_guard l{impl->subjectiveMutex};
         for (std::size_t i = 0; i < numIndependentDatabases; ++i)
         {
            for (const auto& r : changes[i].ranges)
            {
               if (!writer.is_equal_weak(original[i], impl->subjective[i], dbKey(r.lower),
                                         dbKey(r.upper)))
               {
                  original = impl->subjective;
                  return false;
               }
            }
         }
         if (!sockets.applyChanges(std::move(socketChanges), &closing, impl->callbacks))
         {
            original = impl->subjective;
            return false;
         }
         for (std::size_t i = 0; i < numIndependentDatabases; ++i)
         {
            for (const auto& r : changes[i].ranges)
            {
               if (r.write)
                  writer.splice(impl->subjective[i], updated[i], dbKey(r.lower), dbKey(r.upper));
            }
         }
         std::lock_guard lock{impl->topMutex};
         writer.upsert_roots(impl->topRoot, subjectiveKey, impl->persistent());
         writer.set_top_root(impl->topRoot);
         impl->topRootDirty = false;
      }
      return true;
   }

   bool SharedDatabase::isSlow() const
   {
      return impl->store->is_slow();
   }

   std::vector<std::span<const char>> SharedDatabase::span() const
   {
      return impl->store->memory_spans();
   }

   void SharedDatabase::setCallbacks(DatabaseCallbacks* callbacks)
   {
      impl->callbacks = callbacks;
   }

   DatabaseCallbacks* SharedDatabase::getCallbacks() const
   {
      return impl->callbacks;
   }

   veritrie::Checksum256 SharedDatabase::computeStateRoot(const ConstRevisionPtr& revision, DbId db)
   {
      const auto root = impl->resolveProofRoot(revision, db);
      return impl->withMerkleizer([&](veritrie::Merkleizer& merkle)
                                  { return merkle.compute_root(root); });
   }

   veritrie::AnchoredMerkleProof SharedDatabase::proveState(
       const ConstRevisionPtr&     revision,
       DbId                        db,
       std::span<const std::byte>  key,
       veritrie::BlockHeaderAnchor anchor,
       bool                        redact_value)
   {
      const auto root = impl->resolveProofRoot(revision, db);
      return impl->withMerkleizer(
          [&](veritrie::Merkleizer& merkle)
          {
             anchor.state_root = merkle.compute_root(root);

             veritrie::ValueTag tag = veritrie::ValueTag::Bytes;
             auto               val = impl->store->art().get(root, key, &tag);

             veritrie::AnchoredMerkleProof bundle;
             bundle.anchor = std::move(anchor);
             if (val.has_value())
             {
                std::vector<std::byte> logical_val = std::move(*val);
                if (tag == veritrie::ValueTag::Subtree &&
                    logical_val.size() == sizeof(std::uint32_t))
                {
                   std::uint32_t sub_raw = 0;
                   std::memcpy(&sub_raw, logical_val.data(), sizeof(sub_raw));
                   veritrie::ArtRoot sub_root{
                       &impl->store->allocator(), veritrie::PtrAddress{sub_raw}, false};
                   const auto sub_digest = merkle.compute_root(sub_root);
                   logical_val.assign(
                       reinterpret_cast<const std::byte*>(sub_digest.data()),
                       reinterpret_cast<const std::byte*>(sub_digest.data()) + sub_digest.size());
                }

                bundle.value_tag = tag;
                bundle.proof     = merkle.prove_inclusion(root, key);
                if (redact_value)
                {
                   bundle.value_redacted = true;
                   bundle.entry_hash     = veritrie::Merkleizer::hash_entry(key, tag, logical_val);
                }
                else
                {
                   bundle.value = std::move(logical_val);
                }
             }
             else
             {
                bundle.proof = merkle.prove_non_inclusion(root, key);
             }
             return bundle;
          });
   }

   veritrie::AnchoredRangeProof SharedDatabase::proveRange(
       const ConstRevisionPtr&     revision,
       DbId                        db,
       std::span<const std::byte>  lower_key,
       std::span<const std::byte>  upper_key,
       std::size_t                 limit,
       veritrie::BlockHeaderAnchor anchor,
       bool                        redact_values)
   {
      const auto root = impl->resolveProofRoot(revision, db);
      return impl->withMerkleizer(
          [&](veritrie::Merkleizer& merkle)
          {
             anchor.state_root = merkle.compute_root(root);

             veritrie::AnchoredRangeProof bundle;
             bundle.anchor = std::move(anchor);
             bundle.proof =
                 merkle.prove_range(root, lower_key, upper_key, limit, redact_values);
             return bundle;
          });
   }

   std::optional<veritrie::AnchoredDiffProof> SharedDatabase::proveDiff(
       const ConstRevisionPtr&     prevRevision,
       const ConstRevisionPtr&     postRevision,
       DbId                        db,
       veritrie::BlockHeaderAnchor anchor,
       bool                        redact_values)
   {
      const auto pre_root  = impl->resolveProofRoot(prevRevision, db);
      const auto post_root = impl->resolveProofRoot(postRevision, db);
      if (pre_root.address() == post_root.address())
         return std::nullopt;
      return impl->withMerkleizer(
          [&](veritrie::Merkleizer& merkle)
          {
             return merkle.prove_diff_roots(
                 pre_root, post_root, std::move(anchor), redact_values);
          });
   }

   void SharedDatabase::archiveFinalizedExtent(const ConstRevisionPtr&      revision,
                                               DbId                         db,
                                               const std::filesystem::path& path,
                                               std::uint64_t                epochMin,
                                               std::uint64_t                epochMax,
                                               std::uint64_t                headEpoch)
   {
      const auto root = impl->resolveProofRoot(revision, db);
      veritrie::DaxExtentView::compact_from_art(
          path, impl->store->art(), root, epochMin, epochMax, headEpoch);
   }

   struct SubjectiveRevision
   {
      std::array<std::size_t, numIndependentDatabases> changeSetPos;
      std::size_t                                      socketChangePos;
      IndependentRevision                              db;
      DbPtr                                            temporaryDb;
   };

   std::array<std::size_t, numIndependentDatabases> getChangeSetPos(
       std::span<const DbChangeSet, numIndependentDatabases> changes)
   {
      std::array<std::size_t, numIndependentDatabases> result;
      for (std::size_t i = 0; i < numIndependentDatabases; ++i)
      {
         result[i] = changes[i].ranges.size();
      }
      return result;
   }

   struct DatabaseImpl
   {
      struct WriteFrame
      {
         std::shared_ptr<Revision>                         rev;
         std::array<veritrie::Delta::Mark, numDeltaChainDbs> marks{};
      };

      SharedDatabase                            shared;
      std::shared_ptr<const Revision>           baseRevision;
      std::shared_ptr<veritrie::WriteSession>   writeSession;
      std::shared_ptr<veritrie::ReadSession>    readSession;
      std::vector<WriteFrame>                   writeFrames;
      std::array<veritrie::Delta, numDeltaChainDbs> pending;
      std::shared_ptr<const Revision>           readOnlyRevision;
      std::vector<char>                         keyBuffer;
      std::vector<char>                         valueBuffer;

      DbPtr                           temporaryDb;
      IndependentChangeSet            subjectiveChanges;
      std::vector<SocketChange>       socketChanges;
      std::vector<SubjectiveRevision> subjectiveRevisions;
      std::size_t                     subjectiveLimit = 0;
      DatabaseCallbacks::Flags        callbackFlags   = {};

      auto db(auto& revision, DbId db) -> decltype((revision.roots[(int)db]))
      {
         if (isIndependent(db))
         {
            check(!subjectiveRevisions.empty(),
                  "subjectiveCheckout is required to access the subjective database");
            return subjectiveRevisions.back().db[independentIndex(db)];
         }
         else if (db == DbId::temporary)
         {
            if (!subjectiveRevisions.empty())
               return subjectiveRevisions.back().temporaryDb;
            else
               return temporaryDb;
         }
         else
         {
            return revision.roots[(int)db];
         }
      }

      veritrie::Delta* activeDelta(DbId dbId) noexcept
      {
         if (!readOnlyRevision && !writeFrames.empty() && isDeltaChainDb(dbId))
            return &pending[static_cast<std::size_t>(dbId)];
         return nullptr;
      }

      DbChangeSet* getChangeSet(DbId db)
      {
         if (isIndependent(db))
            return &subjectiveChanges[independentIndex(db)];
         else
            return nullptr;
      }

      void maybeFoldTopFrame()
      {
         if (writeFrames.size() != 1 || !writeSession)
            return;
         std::uint64_t total = 0;
         for (const auto& d : pending)
            total += d.bytes();
         if (total < kFoldThresholdBytes)
            return;
         auto& rev = *writeFrames[0].rev;
         for (std::size_t i = 0; i < numDeltaChainDbs; ++i)
         {
            if (!pending[i].empty())
            {
               writeSession->apply(rev.roots[i], pending[i]);
               pending[i].clear();
            }
         }
      }

      template <typename F>
      auto read(F f)
      {
         const auto& revision = [this]() -> const Revision&
         {
            if (readOnlyRevision)
               return *readOnlyRevision;
            check(!writeFrames.empty(), "no database sessions active");
            return *writeFrames.back().rev;
         }();

         if (readSession)
            return f(*readSession, revision);
         else if (writeSession)
            return f(*writeSession, revision);
         else
            throw std::runtime_error("no database sessions active");
      }

      template <typename F>
      auto write(F f)
      {
         check(writeSession && !writeFrames.empty(), "no database write sessions active");
         return f(*writeSession, *writeFrames.back().rev);
      }

      void setRevision(ConstRevisionPtr revision)
      {
         check(writeFrames.empty() && !readOnlyRevision, "setRevision: database session is active");
         check(revision != nullptr, "null revision");
         baseRevision = std::move(revision);
      }

      void startRead()
      {
         check(writeFrames.empty() && !readOnlyRevision,
               "startRead: database session already active");
         if (!readSession && !writeSession)
            readSession = shared.impl->store->start_read_session();
         readOnlyRevision = baseRevision;
      }

      void startWrite(WriterPtr writer)
      {
         check(!readOnlyRevision, "startWrite: can't mix read and write revisions");
         check(writer != nullptr, "startWrite: writer is null");
         writeSession = std::move(writer);
         readSession  = nullptr;
         if (writeFrames.empty())
         {
            const auto quota = shared.impl->store->config().default_delta_quota_bytes;
            for (auto& d : pending)
            {
               d.clear();
               d.set_quota_bytes(quota);
            }
            writeFrames.push_back(WriteFrame{.rev = baseRevision->clone(), .marks = {}});
         }
         else
         {
            std::array<veritrie::Delta::Mark, numDeltaChainDbs> marks{};
            for (std::size_t i = 0; i < numDeltaChainDbs; ++i)
               marks[i] = pending[i].save();
            writeFrames.push_back(WriteFrame{.rev = writeFrames.back().rev->clone(), .marks = marks});
         }
      }

      void commit()
      {
         if (readOnlyRevision)
         {
            readOnlyRevision = nullptr;
         }
         else if (writeFrames.size() == 1)
         {
            throw std::runtime_error("final commit needs writeRevision()");
         }
         else if (writeFrames.size() > 1)
         {
            writeFrames[writeFrames.size() - 2].rev = std::move(writeFrames.back().rev);
            writeFrames.pop_back();
            if (writeFrames.size() == 1)
            {
               for (auto& d : pending)
                  d.commit_all_marks();
               maybeFoldTopFrame();
            }
         }
         else
         {
            throw std::runtime_error("mismatched commit");
         }
      }

      ConstRevisionPtr writeRevision(const Checksum256& blockId)
      {
         check((bool)writeSession, "writeSession is missing");
         check(writeFrames.size() == 1, "not final commit");
         auto rev = std::move(writeFrames.back().rev);
         for (std::size_t i = 0; i < numDeltaChainDbs; ++i)
         {
            if (!pending[i].empty())
            {
               writeSession->apply(rev->roots[i], pending[i]);
               pending[i].clear();
            }
         }
         shared.impl->writeRevision(*writeSession, blockId, *rev);
         baseRevision = std::move(rev);
         writeFrames.pop_back();
         return baseRevision;
      }

      ConstRevisionPtr getModifiedRevision()
      {
         if (writeFrames.empty())
            return baseRevision;
         bool anyPending = false;
         for (const auto& d : pending)
         {
            if (!d.empty())
            {
               anyPending = true;
               break;
            }
         }
         if (!anyPending)
            return writeFrames.back().rev;

         auto snap   = writeFrames.back().rev->clone();
         auto writer = writeSession ? writeSession : shared.impl->store->start_write_session();
         for (std::size_t i = 0; i < numDeltaChainDbs; ++i)
         {
            if (!pending[i].empty())
               writer->apply(snap->roots[i], pending[i]);
         }
         return snap;
      }

      void abort()
      {
         if (readOnlyRevision)
         {
            readOnlyRevision = nullptr;
         }
         else if (writeFrames.size() > 1)
         {
            for (std::size_t i = 0; i < numDeltaChainDbs; ++i)
               pending[i].restore(writeFrames.back().marks[i]);
            writeFrames.pop_back();
            if (writeFrames.size() == 1)
            {
               for (auto& d : pending)
                  d.commit_all_marks();
            }
         }
         else if (writeFrames.size() == 1)
         {
            for (auto& d : pending)
               d.clear();
            writeFrames.pop_back();
         }
      }

      void checkoutEmptySubjective()
      {
         check(subjectiveRevisions.empty(),
               "Checking out specific subjective content is only possible at the top level");
         subjectiveRevisions.resize(2);
         callbackFlags = 0;
      }

      void checkoutSubjective()
      {
         check(subjectiveRevisions.size() <= maxSubjectiveTransactionDepth,
               "checkoutSubjective nesting exceeded limit");
         if (subjectiveRevisions.empty())
         {
            subjectiveRevisions.push_back({{}, 0, shared.getSubjective(), temporaryDb});
            callbackFlags = 0;
         }
         subjectiveRevisions.push_back({getChangeSetPos(subjectiveChanges), socketChanges.size(),
                                        subjectiveRevisions.back().db,
                                        subjectiveRevisions.back().temporaryDb});
      }

      bool commitSubjective(Sockets& sockets, SocketAutoCloseSet& closing)
      {
         check(subjectiveRevisions.size() > subjectiveLimit,
               "commitSubjective requires checkoutSubjective");
         if (subjectiveRevisions.size() > 2)
         {
            subjectiveRevisions[subjectiveRevisions.size() - 2].db =
                std::move(subjectiveRevisions.back().db);
            subjectiveRevisions[subjectiveRevisions.size() - 2].temporaryDb =
                std::move(subjectiveRevisions.back().temporaryDb);
            subjectiveRevisions.pop_back();
         }
         else
         {
            assert(subjectiveRevisions.size() == 2);
            if (writeSession)
            {
               if (!shared.commitSubjective(
                       *writeSession, subjectiveRevisions.front().db, subjectiveRevisions.back().db,
                       std::move(subjectiveChanges), std::move(socketChanges), sockets, closing))
               {
                  subjectiveRevisions[1].db              = subjectiveRevisions[0].db;
                  subjectiveRevisions[1].temporaryDb     = subjectiveRevisions[0].temporaryDb;
                  subjectiveRevisions[0].changeSetPos    = {};
                  subjectiveRevisions[0].socketChangePos = 0;
                  subjectiveRevisions[1].changeSetPos    = {};
                  subjectiveRevisions[1].socketChangePos = 0;
                  for (auto& change : subjectiveChanges)
                     change.ranges.clear();
                  socketChanges.clear();
                  return false;
               }
               temporaryDb = std::move(subjectiveRevisions.back().temporaryDb);
               if (callbackFlags && shared.impl->callbacks)
               {
                  shared.impl->callbacks->run(callbackFlags);
               }
            }
            subjectiveRevisions.clear();
            for (auto& change : subjectiveChanges)
               change.ranges.clear();
            socketChanges.clear();
         }
         return true;
      }

      void abortSubjective()
      {
         check(subjectiveRevisions.size() > subjectiveLimit,
               "abortSubjective requires checkoutSubjective");
         if (subjectiveRevisions.size() > 2)
         {
            for (std::size_t i = 0; i < numIndependentDatabases; ++i)
               assert(subjectiveRevisions.back().changeSetPos[i] <=
                      subjectiveChanges[i].ranges.size());
            assert(subjectiveRevisions.back().socketChangePos <= socketChanges.size());
            for (std::size_t i = 0; i < numIndependentDatabases; ++i)
               subjectiveChanges[i].ranges.resize(subjectiveRevisions.back().changeSetPos[i]);
            socketChanges.resize(subjectiveRevisions.back().socketChangePos);
            subjectiveRevisions.pop_back();
         }
         else
         {
            assert(subjectiveRevisions.size() == 2);
            subjectiveRevisions.clear();
            for (auto& change : subjectiveChanges)
               change.ranges.clear();
            socketChanges.clear();
         }
      }

      std::int32_t socketSetFlags(std::int32_t        socket,
                                  std::uint32_t       mask,
                                  std::uint32_t       value,
                                  Sockets&            sockets,
                                  SocketAutoCloseSet& closing)
      {
         return sockets.setFlags(socket, mask, value, &closing,
                                 subjectiveRevisions.empty() ? nullptr : &socketChanges);
      }

      std::int32_t socketEnableP2P(std::int32_t        socket,
                                   Sockets&            sockets,
                                   SocketAutoCloseSet& closing)
      {
         const auto* callbacks = shared.getCallbacks();
         if (!callbacks || !callbacks->socketP2P)
            abortMessage("P2P not supported");
         return sockets.enableP2P(socket, &closing,
                                  subjectiveRevisions.empty() ? nullptr : &socketChanges,
                                  callbacks->socketP2P);
      }

      std::size_t saveSubjective()
      {
         auto result     = subjectiveLimit;
         subjectiveLimit = subjectiveRevisions.size();
         return result;
      }

      void restoreSubjective(std::size_t depth)
      {
         check(depth <= subjectiveLimit, "Wrong subjective depth");
         if (subjectiveLimit == 0)
         {
            subjectiveRevisions.clear();
            for (auto& change : subjectiveChanges)
               change.ranges.clear();
            socketChanges.clear();
         }
         else if (subjectiveLimit < subjectiveRevisions.size())
         {
            for (std::size_t i = 0; i < numIndependentDatabases; ++i)
               subjectiveChanges[i].ranges.resize(
                   subjectiveRevisions[subjectiveLimit].changeSetPos[i]);
            socketChanges.resize(subjectiveRevisions[subjectiveLimit].socketChangePos);
            subjectiveRevisions.resize(subjectiveLimit);
         }
         subjectiveLimit = depth;
      }

      void clearTemporary()
      {
         check(subjectiveRevisions.empty(),
               "Cannot clear subjective db while a subjective transaction is pending");
         temporaryDb.reset();
      }
   };  // DatabaseImpl

   Database::Database(SharedDatabase shared, ConstRevisionPtr revision)
   {
      check(shared.impl != nullptr, "SharedDatabase is null");
      check(revision != nullptr, "Revision is null");
      impl = std::make_unique<DatabaseImpl>(DatabaseImpl{std::move(shared), std::move(revision)});
   }

   Database::~Database() {}

   void Database::setRevision(ConstRevisionPtr revision)
   {
      impl->setRevision(std::move(revision));
   }

   ConstRevisionPtr Database::getBaseRevision()
   {
      return impl->baseRevision;
   }

   ConstRevisionPtr Database::getModifiedRevision()
   {
      return impl->getModifiedRevision();
   }

   Database::Session Database::startRead()
   {
      impl->startRead();
      return {this};
   }

   Database::Session Database::startWrite(WriterPtr writer)
   {
      impl->startWrite(std::move(writer));
      return {this};
   }

   void Database::commit(Database::Session&)
   {
      impl->commit();
   }

   ConstRevisionPtr Database::writeRevision(Database::Session&, const Checksum256& blockId)
   {
      return impl->writeRevision(blockId);
   }

   void Database::abort(Database::Session&)
   {
      impl->abort();
   }

   ConstRevisionPtr Database::getPrevAuthServices()
   {
      return impl->read(
          [&](auto& session, auto& revision) -> ConstRevisionPtr
          {
             auto        index  = static_cast<std::uint32_t>(DbId::prevAuthServices);
             auto        native = static_cast<std::uint32_t>(DbId::native);
             const auto& root   = revision.roots[index];
             if (!session.is_empty(root, {}, {}))
             {
                auto result           = std::make_shared<Revision>();
                result->roots[native] = root;
                return result;
             }
             return nullptr;
          });
   }

   void Database::setPrevAuthServices(ConstRevisionPtr revision)
   {
      impl->write(
          [&](auto&, auto& writeRevision)
          {
             auto index  = static_cast<std::uint32_t>(DbId::prevAuthServices);
             auto native = static_cast<std::uint32_t>(DbId::native);
             if (revision)
                writeRevision.roots[index] = revision->roots[native];
             else
                writeRevision.roots[index] = nullptr;
          });
   }

   void Database::checkoutEmptySubjective()
   {
      impl->checkoutEmptySubjective();
   }
   void Database::checkoutSubjective()
   {
      impl->checkoutSubjective();
   }
   bool Database::commitSubjective(Sockets& sockets, SocketAutoCloseSet& closing)
   {
      return impl->commitSubjective(sockets, closing);
   }
   void Database::abortSubjective()
   {
      impl->abortSubjective();
   }
   std::int32_t Database::socketSetFlags(std::int32_t        socket,
                                         std::uint32_t       mask,
                                         std::uint32_t       value,
                                         Sockets&            sockets,
                                         SocketAutoCloseSet& closing)
   {
      return impl->socketSetFlags(socket, mask, value, sockets, closing);
   }
   std::int32_t Database::socketEnableP2P(std::int32_t        socket,
                                          Sockets&            sockets,
                                          SocketAutoCloseSet& closing)
   {
      return impl->socketEnableP2P(socket, sockets, closing);
   }
   std::size_t Database::saveSubjective()
   {
      return impl->saveSubjective();
   }
   void Database::restoreSubjective(std::size_t depth)
   {
      impl->restoreSubjective(depth);
   }
   void Database::clearTemporary()
   {
      impl->clearTemporary();
   }

   void Database::kvPutRaw(DbId db, psio::input_stream key, psio::input_stream value)
   {
      impl->write(
          [&](auto& session, auto& revision)
          {
             if (auto* changes = impl->getChangeSet(db))
                changes->onWrite(key.string_view());
             if (auto* delta = impl->activeDelta(db))
             {
                session.require_writable();
                delta->put(key.string_view(), value.string_view());
                if (impl->writeFrames.size() == 1)
                   impl->maybeFoldTopFrame();
             }
             else
             {
                session.upsert(impl->db(revision, db), key.string_view(), value.string_view());
             }
          });
   }

   void Database::kvRemoveRaw(DbId db, psio::input_stream key)
   {
      impl->write(
          [&](auto& session, auto& revision)
          {
             if (auto* changes = impl->getChangeSet(db))
                changes->onWrite(key.string_view());
             if (auto* delta = impl->activeDelta(db))
             {
                session.require_writable();
                delta->erase(key.string_view());
                if (impl->writeFrames.size() == 1)
                   impl->maybeFoldTopFrame();
             }
             else
             {
                session.remove(impl->db(revision, db), key.string_view());
             }
          });
   }

   std::optional<psio::input_stream> Database::kvGetRaw(DbId db, psio::input_stream key)
   {
      return impl->read(
          [&](auto& session, auto& revision) -> std::optional<psio::input_stream>
          {
             if (auto* changes = impl->getChangeSet(db))
                changes->onRead(key.string_view());

             bool found = false;
             if (auto* delta = impl->activeDelta(db))
                found = session.get(impl->db(revision, db), *delta, key.string_view(),
                                    &impl->valueBuffer, nullptr);
             else
                found = session.get(impl->db(revision, db), key.string_view(), &impl->valueBuffer,
                                    nullptr);

             if (!found)
                return {};

             return {{impl->valueBuffer}};
          });
   }

   std::optional<Database::KVResult> Database::kvGreaterEqualRaw(DbId               db,
                                                                 psio::input_stream key,
                                                                 size_t             matchKeySize)
   {
      return impl->read(
          [&](auto& session, auto& revision) -> std::optional<Database::KVResult>
          {
             const auto        sv        = key.string_view();
             const std::size_t prefixLen = std::min(matchKeySize, sv.size());
             bool              found     = false;
             if (auto* delta = impl->activeDelta(db))
                found = session.get_greater_equal(impl->db(revision, db), *delta, sv, prefixLen,
                                                  &impl->keyBuffer, &impl->valueBuffer, nullptr);
             else
                found = session.get_greater_equal(impl->db(revision, db), sv, prefixLen,
                                                  &impl->keyBuffer, &impl->valueBuffer, nullptr);

             if (found && (impl->keyBuffer.size() < matchKeySize ||
                           (matchKeySize &&
                            std::memcmp(impl->keyBuffer.data(), key.pos, matchKeySize))))
                found = false;

             if (auto* changes = impl->getChangeSet(db))
                changes->onGreaterEqual(sv, matchKeySize, found, impl->keyBuffer);

             if (!found)
                return {};

             return {{{impl->keyBuffer}, {impl->valueBuffer}}};
          });
   }

   std::optional<Database::KVResult> Database::kvLessThanRaw(DbId               db,
                                                             psio::input_stream key,
                                                             size_t             matchKeySize)
   {
      return impl->read(
          [&](auto& session, auto& revision) -> std::optional<Database::KVResult>
          {
             const auto        sv        = key.string_view();
             const std::size_t prefixLen = std::min(matchKeySize, sv.size());
             bool              found     = false;
             if (auto* delta = impl->activeDelta(db))
                found = session.get_less_than(impl->db(revision, db), *delta, sv, prefixLen,
                                              &impl->keyBuffer, &impl->valueBuffer, nullptr);
             else
                found = session.get_less_than(impl->db(revision, db), sv, prefixLen,
                                              &impl->keyBuffer, &impl->valueBuffer, nullptr);

             if (found && (impl->keyBuffer.size() < matchKeySize ||
                           (matchKeySize &&
                            std::memcmp(impl->keyBuffer.data(), key.pos, matchKeySize))))
                found = false;

             if (auto* changes = impl->getChangeSet(db))
                changes->onLessThan(sv, matchKeySize, found, impl->keyBuffer);

             if (!found)
                return {};

             return {{{impl->keyBuffer}, {impl->valueBuffer}}};
          });
   }

   std::optional<Database::KVResult> Database::kvMaxRaw(DbId db, psio::input_stream key)
   {
      return impl->read(
          [&](auto& session, auto& revision) -> std::optional<Database::KVResult>
          {
             const auto sv    = key.string_view();
             bool       found = false;
             if (auto* delta = impl->activeDelta(db))
                found = session.get_max(impl->db(revision, db), *delta, sv, &impl->keyBuffer,
                                        &impl->valueBuffer, nullptr);
             else
                found = session.get_max(impl->db(revision, db), sv, &impl->keyBuffer,
                                        &impl->valueBuffer, nullptr);

             if (auto* changes = impl->getChangeSet(db))
                changes->onMax(sv, found, impl->keyBuffer);

             if (!found)
                return {};

             return {{{impl->keyBuffer}, {impl->valueBuffer}}};
          });
   }

   void Database::setCallbackFlags(DatabaseCallbacks::Flags flags)
   {
      impl->callbackFlags |= flags;
   }

}  // namespace psibase
