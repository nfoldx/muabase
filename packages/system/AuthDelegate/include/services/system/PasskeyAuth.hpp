#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstring>
#include <psibase/AccountNumber.hpp>
#include <psibase/Table.hpp>
#include <psibase/block.hpp>
#include <psio/reflect.hpp>
#include <services/system/VerifySig.hpp>
#include <vector>

namespace SystemService
{
   /// Canonical ASN.1 DER SubjectPublicKeyInfo prefix for uncompressed NIST P-256 (`secp256r1`).
   inline constexpr std::size_t              kP256SpkiDerLen = 91;
   inline constexpr std::array<uint8_t, 26>  kP256SpkiPrefix = {
       0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
       0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
   };

   /// Zero-PII WebAuthn P-256 passkey credential scoped to approved services (e.g. `staged-tx`, `evals`).
   struct PasskeyRecord
   {
      psibase::AccountNumber              account;
      psibase::Checksum256                credential_id_hash;
      psibase::Checksum256                rp_id_hash;
      std::vector<char>                   pubkey_spki;
      std::uint32_t                       sign_count = 0;
      std::vector<psibase::AccountNumber> allowed_services;
      psibase::AccountNumber              recovery_account;
      bool                                active = true;

      using Primary =
          psibase::CompositeKey<&PasskeyRecord::account, &PasskeyRecord::credential_id_hash>;
   };
   PSIO_REFLECT(PasskeyRecord,
                account,
                credential_id_hash,
                rp_id_hash,
                pubkey_spki,
                sign_count,
                allowed_services,
                recovery_account,
                active)
   using PasskeyTable = psibase::Table<PasskeyRecord, PasskeyRecord::Primary{}>;
   PSIO_REFLECT_TYPENAME(PasskeyTable)

   inline bool isNonZeroChecksum(const psibase::Checksum256& digest)
   {
      return std::any_of(digest.begin(), digest.end(), [](auto byte) { return byte != 0; });
   }

   inline bool isValidP256Spki(const std::vector<char>& spki)
   {
      if (spki.size() != kP256SpkiDerLen)
         return false;
      if (std::memcmp(spki.data(), kP256SpkiPrefix.data(), kP256SpkiPrefix.size()) != 0)
         return false;
      return static_cast<std::uint8_t>(spki[kP256SpkiPrefix.size()]) == 0x04;
   }

   inline bool matchScopedPasskeyClaim(const PasskeyRecord&              record,
                                       psibase::AccountNumber            target_service,
                                       const std::vector<psibase::Claim>& claims)
   {
      if (!record.active)
         return false;

      bool service_allowed = std::any_of(
          record.allowed_services.begin(), record.allowed_services.end(),
          [target_service](psibase::AccountNumber allowed) { return allowed == target_service; });
      if (!service_allowed)
         return false;

      for (const auto& claim : claims)
      {
         if (claim.service == VerifySig::service &&
             claim.rawData.size() == record.pubkey_spki.size() &&
             std::memcmp(claim.rawData.data(), record.pubkey_spki.data(),
                         record.pubkey_spki.size()) == 0)
         {
            return true;
         }
      }
      return false;
   }
}  // namespace SystemService
