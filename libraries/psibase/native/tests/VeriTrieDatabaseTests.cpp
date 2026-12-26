#include <catch2/catch_all.hpp>

#include <psibase/Socket.hpp>
#include <psibase/db.hpp>
#include <veritrie/dax_extent.hpp>
#include <veritrie/detail/temp_dir.hpp>

#include <atomic>
#include <cstring>
#include <span>
#include <string>
#include <string_view>
#include <thread>

using namespace psibase;

namespace
{
   psio::input_stream to_stream(std::string_view s)
   {
      return {s.data(), s.size()};
   }

   std::string from_stream(psio::input_stream s)
   {
      return {s.pos, static_cast<std::size_t>(s.remaining())};
   }

   Checksum256 make_block_id(uint32_t block_num)
   {
      Checksum256 id{};
      id[0] = static_cast<uint8_t>((block_num >> 24) & 0xff);
      id[1] = static_cast<uint8_t>((block_num >> 16) & 0xff);
      id[2] = static_cast<uint8_t>((block_num >> 8) & 0xff);
      id[3] = static_cast<uint8_t>(block_num & 0xff);
      return id;
   }
}  // namespace

TEST_CASE("SharedDatabase nested Delta sessions, rollback, and reopen persistence")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_nested"};
   veritrie::StoreConfig           cfg{.segment_bytes = 256 * 1024, .sync = veritrie::SyncPolicy::Flush};

   {
      SharedDatabase shared{dir.path, cfg, veritrie::OpenMode::Create};
      auto           writer = shared.createWriter();
      Database       db{shared, shared.getHead()};

      auto block = db.startWrite(writer);
      {
         auto tx1 = db.startWrite(writer);
         db.kvPutRaw(DbId::service, to_stream("acct/alice"), to_stream("v1"));
         {
            auto sub1 = db.startWrite(writer);
            db.kvPutRaw(DbId::service, to_stream("acct/bob"), to_stream("v1-bob"));
            sub1.commit();
         }
         {
            auto sub2 = db.startWrite(writer);
            db.kvPutRaw(DbId::service, to_stream("acct/charlie"), to_stream("aborted"));
         }
         // sub2 destructor aborts charlie; keep tx1 aborted at outer boundary too:
         CHECK(from_stream(*db.kvGetRaw(DbId::service, to_stream("acct/bob"))) == "v1-bob");
         CHECK(!db.kvGetRaw(DbId::service, to_stream("acct/charlie")).has_value());
      }
      // tx1 rolled back completely
      CHECK(!db.kvGetRaw(DbId::service, to_stream("acct/alice")).has_value());
      CHECK(!db.kvGetRaw(DbId::service, to_stream("acct/bob")).has_value());

      {
         auto tx2 = db.startWrite(writer);
         db.kvPutRaw(DbId::service, to_stream("acct/alice"), to_stream("committed-alice"));
         {
            auto sub = db.startWrite(writer);
            db.kvPutRaw(DbId::service, to_stream("acct/bob"), to_stream("committed-bob"));
            sub.commit();
         }
         tx2.commit();
      }

      // Check getModifiedRevision snapshot isolation while uncommitted writes sit in pending Delta
      auto mod_snap = db.getModifiedRevision();
      db.kvPutRaw(DbId::service, to_stream("acct/dave"), to_stream("after-snap"));

      Database snap_reader{shared, mod_snap};
      {
         auto rs = snap_reader.startRead();
         CHECK(from_stream(*snap_reader.kvGetRaw(DbId::service, to_stream("acct/alice"))) ==
               "committed-alice");
         CHECK(!snap_reader.kvGetRaw(DbId::service, to_stream("acct/dave")).has_value());
      }

      auto rev = block.writeRevision(make_block_id(1));
      shared.setHead(*writer, rev);
   }

   // Reopen ReadOnly & ReadWrite
   {
      SharedDatabase ro{dir.path, cfg, veritrie::OpenMode::ReadOnly};
      Database       db{ro, ro.getHead()};
      auto           rs = db.startRead();
      CHECK(from_stream(*db.kvGetRaw(DbId::service, to_stream("acct/alice"))) ==
            "committed-alice");
      CHECK(from_stream(*db.kvGetRaw(DbId::service, to_stream("acct/bob"))) == "committed-bob");
      CHECK(from_stream(*db.kvGetRaw(DbId::service, to_stream("acct/dave"))) == "after-snap");
   }
}

TEST_CASE("Merged base+Delta cursors handle inserts, overwrites, tombstones, and matchKeySize")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_cursors"};
   SharedDatabase shared{dir.path, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                         veritrie::OpenMode::Temporary};
   auto           writer = shared.createWriter();
   Database       db{shared, shared.getHead()};

   // Block 1 commits base entries
   {
      auto b1 = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("k/01"), to_stream("base-1"));
      db.kvPutRaw(DbId::service, to_stream("k/03"), to_stream("base-3"));
      db.kvPutRaw(DbId::service, to_stream("k/05"), to_stream("base-5"));
      db.kvPutRaw(DbId::service, to_stream("z/99"), to_stream("other-prefix"));
      shared.setHead(*writer, b1.writeRevision(make_block_id(1)));
   }

   // Block 2 mutates via pending Delta
   auto b2 = db.startWrite(writer);
   db.kvRemoveRaw(DbId::service, to_stream("k/01"));
   db.kvPutRaw(DbId::service, to_stream("k/02"), to_stream("delta-2"));
   db.kvPutRaw(DbId::service, to_stream("k/03"), to_stream("delta-3"));
   db.kvRemoveRaw(DbId::service, to_stream("k/05"));

   auto ge = db.kvGreaterEqualRaw(DbId::service, to_stream("k/00"), 2);
   REQUIRE(ge.has_value());
   CHECK(from_stream(ge->key) == "k/02");
   CHECK(from_stream(ge->value) == "delta-2");

   auto ge_end = db.kvGreaterEqualRaw(DbId::service, to_stream("k/04"), 2);
   CHECK(!ge_end.has_value());

   auto lt = db.kvLessThanRaw(DbId::service, to_stream("k/99"), 2);
   REQUIRE(lt.has_value());
   CHECK(from_stream(lt->key) == "k/03");
   CHECK(from_stream(lt->value) == "delta-3");

   auto mx = db.kvMaxRaw(DbId::service, to_stream("k/"));
   REQUIRE(mx.has_value());
   CHECK(from_stream(mx->key) == "k/03");
   CHECK(from_stream(mx->value) == "delta-3");
}

TEST_CASE("Subjective optimistic commit detects range conflicts and splices disjoint writes")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_subjective"};
   SharedDatabase shared{dir.path, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                         veritrie::OpenMode::Temporary};
   auto           writer1 = shared.createWriter();
   auto           writer2 = shared.createWriter();

   Sockets            sockets{shared};
   SocketAutoCloseSet closing;

   Database db1{shared, shared.getHead()};
   Database db2{shared, shared.getHead()};

   auto w1 = db1.startWrite(writer1);
   auto w2 = db2.startWrite(writer2);

   // Seed key "s/conflict"
   shared.kvPutSubjective(*writer1, DbId::subjective, std::string_view{"s/conflict"},
                          std::string_view{"v0"});

   db1.checkoutSubjective();
   db2.checkoutSubjective();

   // Both read "s/conflict"
   CHECK(from_stream(*db1.kvGetRaw(DbId::subjective, to_stream("s/conflict"))) == "v0");
   CHECK(from_stream(*db2.kvGetRaw(DbId::subjective, to_stream("s/conflict"))) == "v0");

   // db2 writes and commits first
   db2.kvPutRaw(DbId::subjective, to_stream("s/conflict"), to_stream("v2"));
   CHECK(db2.commitSubjective(sockets, closing));

   // db1 attempts to commit its conflicting write -> rejected and rolled back
   db1.kvPutRaw(DbId::subjective, to_stream("s/conflict"), to_stream("v1"));
   CHECK(!db1.commitSubjective(sockets, closing));

   // Now db1 retries cleanly after re-reading updated state on a disjoint key
   CHECK(from_stream(*db1.kvGetRaw(DbId::subjective, to_stream("s/conflict"))) == "v2");
   db1.kvPutRaw(DbId::subjective, to_stream("s/disjoint"), to_stream("ok"));
   CHECK(db1.commitSubjective(sockets, closing));

   CHECK(shared.kvGetSubjective(*writer1, DbId::subjective, std::string_view{"s/conflict"}) ==
         std::vector<char>{'v', '2'});
   CHECK(shared.kvGetSubjective(*writer1, DbId::subjective, std::string_view{"s/disjoint"}) ==
         std::vector<char>{'o', 'k'});
}

TEST_CASE("SharedDatabase::clone preserves independent head and removeRevisions prunes stale forks")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_clone_prune"};
   SharedDatabase shared{dir.path, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                         veritrie::OpenMode::Temporary};
   auto           writer = shared.createWriter();
   Database       db{shared, shared.getHead()};

   // Write block 1 and block 2
   {
      auto b1 = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("k"), to_stream("v1"));
      auto r1 = b1.writeRevision(make_block_id(1));
      shared.setHead(*writer, r1);
   }
   Checksum256 id2 = make_block_id(2);
   {
      auto b2 = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("k"), to_stream("v2"));
      auto r2 = b2.writeRevision(id2);
      shared.setHead(*writer, r2);
   }

   auto forked = shared.clone();
   auto f_head = forked.getHead();
   Database fdb{forked, f_head};
   {
      auto rs = fdb.startRead();
      CHECK(from_stream(*fdb.kvGetRaw(DbId::service, to_stream("k"))) == "v2");
   }

   shared.removeRevisions(*writer, id2);
   CHECK(shared.getRevision(*writer, make_block_id(1)) == nullptr);
   CHECK(shared.getRevision(*writer, id2) != nullptr);
}

TEST_CASE("SharedDatabase serves direct O(log N) state, redacted, and range proofs across revisions")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_direct_proofs"};
   SharedDatabase shared{dir.path, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                         veritrie::OpenMode::Temporary};
   auto           writer = shared.createWriter();
   Database       db{shared, shared.getHead()};

   auto bspan = [](std::string_view s)
   {
      return std::span<const std::byte>{reinterpret_cast<const std::byte*>(s.data()), s.size()};
   };

   ConstRevisionPtr rev1;
   {
      auto w1 = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("acct/01"), to_stream("v1-alice"));
      db.kvPutRaw(DbId::service, to_stream("acct/02"), to_stream("v1-bob"));
      db.kvPutRaw(DbId::native, to_stream("sys/status"), to_stream("ok"));
      rev1 = w1.writeRevision(make_block_id(1));
      shared.setHead(*writer, rev1);
   }

   ConstRevisionPtr rev2;
   {
      auto w2 = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("acct/02"), to_stream("v2-bob"));
      db.kvPutRaw(DbId::service, to_stream("acct/03"), to_stream("v2-carol"));
      db.kvPutRaw(DbId::service, to_stream("acct/04"), to_stream("v2-dave"));
      rev2 = w2.writeRevision(make_block_id(2));
      shared.setHead(*writer, rev2);
   }

   const auto root1_svc = shared.computeStateRoot(rev1, DbId::service);
   const auto root2_svc = shared.computeStateRoot(rev2, DbId::service);
   const auto root2_nat = shared.computeStateRoot(rev2, DbId::native);
   CHECK(root1_svc != root2_svc);
   CHECK(root2_svc != root2_nat);

   // Inclusion + redacted Private-Edge proof + non-inclusion on latest head rev2
   veritrie::BlockHeaderAnchor anchor2{
       .block_num = 2,
       .block_id  = std::string(64, '2'),
       .producer  = "aliph",
   };
   const auto inc_clear = shared.proveState(rev2, DbId::service, bspan("acct/02"), anchor2, false);
   CHECK(inc_clear.anchor.state_root == root2_svc);
   CHECK(!inc_clear.value_redacted);
   CHECK(veritrie::verify_anchored_proof(inc_clear));

   const auto inc_redacted = shared.proveState(rev2, DbId::service, bspan("acct/02"), anchor2, true);
   CHECK(inc_redacted.value_redacted);
   CHECK(inc_redacted.value.empty());
   CHECK(veritrie::verify_anchored_proof(inc_redacted));

   const auto absent = shared.proveState(rev2, DbId::service, bspan("acct/99"), anchor2, true);
   CHECK(!absent.proof.is_inclusion);
   CHECK(!absent.value_redacted);
   CHECK(veritrie::verify_anchored_proof(absent));

   // Historical revision rev1 still proves old value directly without disturbing head rev2
   const auto hist_r1 = shared.proveState(
       rev1, DbId::service, bspan("acct/02"),
       veritrie::BlockHeaderAnchor{.block_num = 1, .block_id = std::string(64, '1')}, false);
   CHECK(hist_r1.anchor.state_root == root1_svc);
   CHECK(std::string(reinterpret_cast<const char*>(hist_r1.value.data()), hist_r1.value.size()) ==
         "v1-bob");
   CHECK(veritrie::verify_anchored_proof(hist_r1));

   // Ordered range proof with pagination & redaction on rev2
   const auto range_page1 =
       shared.proveRange(rev2, DbId::service, bspan("acct/"), bspan("acct0"), 2, anchor2, false);
   CHECK(range_page1.proof.entries.size() == 2);
   CHECK(range_page1.proof.has_more);
   CHECK(veritrie::verify_anchored_range_proof(range_page1));

   const auto range_page2 = shared.proveRange(
       rev2, DbId::service, range_page1.proof.next_key, bspan("acct0"), 0, anchor2, true);
   CHECK(range_page2.proof.entries.size() == 2);
   CHECK(!range_page2.proof.has_more);
   CHECK(range_page2.proof.entries[0].value_redacted);
   CHECK(range_page2.proof.entries[0].value.empty());
   CHECK(veritrie::verify_anchored_range_proof(range_page2));
}

TEST_CASE("SharedDatabase coalesces writeRevision and setHead and flushes standalone revisions on close")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_coalesced_top"};
   const auto                      id1 = make_block_id(1);
   const auto                      id2 = make_block_id(2);

   {
      SharedDatabase shared{dir.path,
                            veritrie::StoreConfig{.segment_bytes = 256 * 1024,
                                                  .sync          = veritrie::SyncPolicy::Flush},
                            veritrie::OpenMode::Create};
      auto           writer = shared.createWriter();
      Database       db{shared, shared.getHead()};

      // Block 1: writeRevision + setHead (coalesced single top-root flush)
      {
         auto ws = db.startWrite(writer);
         db.kvPutRaw(DbId::service, to_stream("k"), to_stream("v1"));
         auto r1 = ws.writeRevision(id1);
         shared.setHead(*writer, r1);
      }

      // Block 2: standalone writeRevision WITHOUT setHead (flushed cleanly on ~SharedDatabaseImpl)
      {
         auto ws = db.startWrite(writer);
         db.kvPutRaw(DbId::service, to_stream("k"), to_stream("v2-fork"));
         (void)ws.writeRevision(id2);
      }
   }

   {
      SharedDatabase reopened{dir.path, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                              veritrie::OpenMode::ReadWrite};
      auto           writer = reopened.createWriter();

      auto headRev = reopened.getHead();
      REQUIRE(headRev != nullptr);
      Database headDb{reopened, headRev};
      {
         auto rs = headDb.startRead();
         CHECK(from_stream(*headDb.kvGetRaw(DbId::service, to_stream("k"))) == "v1");
      }

      auto forkRev = reopened.getRevision(*writer, id2);
      REQUIRE(forkRev != nullptr);
      Database forkDb{reopened, forkRev};
      {
         auto rs = forkDb.startRead();
         CHECK(from_stream(*forkDb.kvGetRaw(DbId::service, to_stream("k"))) == "v2-fork");
      }
   }
}

TEST_CASE("SharedDatabase serves concurrent multi-thread state and redacted range proofs across stripes")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_striped_proofs"};
   SharedDatabase shared{dir.path, veritrie::StoreConfig{.segment_bytes = 512 * 1024},
                         veritrie::OpenMode::Temporary};
   auto           writer = shared.createWriter();
   Database       db{shared, shared.getHead()};

   ConstRevisionPtr rev;
   {
      auto ws = db.startWrite(writer);
      for (int i = 0; i < 64; ++i)
      {
         char keybuf[32];
         std::snprintf(keybuf, sizeof(keybuf), "item/%03d", i);
         db.kvPutRaw(DbId::service, to_stream(keybuf),
                     to_stream("payload-" + std::to_string(i)));
      }
      rev = ws.writeRevision(make_block_id(7));
      shared.setHead(*writer, rev);
   }

   const auto expected_root = shared.computeStateRoot(rev, DbId::service);

   std::atomic<std::size_t> failures{0};
   std::vector<std::thread> threads;
   threads.reserve(8);
   for (int t = 0; t < 8; ++t)
   {
      threads.emplace_back(
          [&, t]()
          {
             auto bspan = [](std::string_view s)
             {
                return std::span<const std::byte>{reinterpret_cast<const std::byte*>(s.data()),
                                                  s.size()};
             };
             veritrie::BlockHeaderAnchor anchor{
                 .block_num = 7,
                 .block_id  = std::string(64, '7'),
                 .producer  = "striped",
             };
             for (int iter = 0; iter < 16; ++iter)
             {
                const int idx = (t * 8 + iter) % 64;
                char      kbuf[32];
                std::snprintf(kbuf, sizeof(kbuf), "item/%03d", idx);
                const bool redact = ((iter & 1) != 0);

                if (shared.computeStateRoot(rev, DbId::service) != expected_root)
                   failures.fetch_add(1);

                const auto p =
                    shared.proveState(rev, DbId::service, bspan(kbuf), anchor, redact);
                if (p.anchor.state_root != expected_root || !veritrie::verify_anchored_proof(p) ||
                    p.value_redacted != redact)
                {
                   failures.fetch_add(1);
                }

                const auto rp = shared.proveRange(rev, DbId::service, bspan("item/010"),
                                                  bspan("item/030"), 8, anchor, redact);
                if (rp.anchor.state_root != expected_root || rp.proof.entries.size() != 8 ||
                    !veritrie::verify_anchored_range_proof(rp))
                {
                   failures.fetch_add(1);
                }
             }
          });
   }
   for (auto& th : threads)
      th.join();

   CHECK(failures.load() == 0);
}

TEST_CASE("SharedDatabase::proveDiff builds verifiable incremental proofs and skips unchanged revisions")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_prove_diff"};
   SharedDatabase shared{dir.path, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                         veritrie::OpenMode::Temporary};
   auto           writer = shared.createWriter();
   Database       db{shared, shared.getHead()};

   ConstRevisionPtr rev1;
   {
      auto ws = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("k/1"), to_stream("v1"));
      rev1 = ws.writeRevision(make_block_id(1));
      shared.setHead(*writer, rev1);
   }

   ConstRevisionPtr rev2;
   {
      auto ws = db.startWrite(writer);
      db.kvPutRaw(DbId::service, to_stream("k/1"), to_stream("v1-updated"));
      db.kvPutRaw(DbId::service, to_stream("k/2"), to_stream("v2"));
      rev2 = ws.writeRevision(make_block_id(2));
      shared.setHead(*writer, rev2);
   }

   veritrie::BlockHeaderAnchor anchor2{
       .block_num = 2,
       .block_id  = std::string(64, '2'),
       .producer  = "alice",
   };
   const auto diff = shared.proveDiff(rev1, rev2, DbId::service, anchor2, true);
   REQUIRE(diff.has_value());
   CHECK(diff->anchor.state_root == shared.computeStateRoot(rev2, DbId::service));
   CHECK(veritrie::verify_anchored_diff_proof(*diff));
   CHECK(diff->proof.mutations.size() == 2);
   CHECK(diff->proof.mutations[0].value_redacted);

   CHECK(!shared.proveDiff(rev2, rev2, DbId::service, anchor2, true).has_value());
}

TEST_CASE("SharedDatabase persists SyncPolicy::Full revisions immediately and archives finalized DAX extents")
{
   veritrie::detail::ScopedTempDir dir{"psibase_veritrie_full_dax"};
   const auto                      store_dir = dir.path / "store";
   const auto                      dax_path  = dir.path / "epoch_1.dax";
   const Checksum256               id1       = make_block_id(1);
   veritrie::Checksum256           expected_root{};

   {
      SharedDatabase shared{store_dir,
                            veritrie::StoreConfig{
                                .segment_bytes = 256 * 1024,
                                .sync          = veritrie::SyncPolicy::Full,
                            },
                            veritrie::OpenMode::Create};
      auto           writer = shared.createWriter();
      Database       db{shared, shared.getHead()};

      ConstRevisionPtr rev1;
      {
         auto ws = db.startWrite(writer);
         db.kvPutRaw(DbId::service, to_stream("hist/a"), to_stream("alpha"));
         db.kvPutRaw(DbId::service, to_stream("hist/b"), to_stream("beta"));
         rev1 = ws.writeRevision(id1);
      }
      expected_root = shared.computeStateRoot(rev1, DbId::service);

      // Active epoch (< 100 epochs finalized) must be rejected
      CHECK_THROWS_AS(shared.archiveFinalizedExtent(rev1, DbId::service, dax_path, 1, 1, 50),
                      std::invalid_argument);
      // Finalized epoch (>= 100 epochs behind head) succeeds and anchors the exact Merkle root
      shared.archiveFinalizedExtent(rev1, DbId::service, dax_path, 1, 1, 101);
   }

   auto dax = veritrie::DaxExtentView::open_readonly(dax_path, true);
   REQUIRE(dax.is_open());
   CHECK(dax.merkle_root() == expected_root);
   const std::string_view ka = "hist/a";
   auto                   va = dax.get_view({reinterpret_cast<const std::byte*>(ka.data()), ka.size()});
   REQUIRE(va.has_value());
   CHECK(std::string_view(reinterpret_cast<const char*>(va->data()), va->size()) == "alpha");

   // Reopen store and confirm rev1 written under SyncPolicy::Full survived without setHead()
   SharedDatabase reopened{store_dir, veritrie::StoreConfig{.segment_bytes = 256 * 1024},
                           veritrie::OpenMode::ReadOnly};
   auto           rw       = reopened.createWriter();
   auto           foundRev = reopened.getRevision(*rw, id1);
   REQUIRE(foundRev != nullptr);
   CHECK(reopened.computeStateRoot(foundRev, DbId::service) == expected_root);
}
