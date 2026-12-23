#include <psibase/dispatch.hpp>
#include <psibase/serveGraphQL.hpp>
#include <psibase/serveSimpleUI.hpp>
#include <services/system/AuthDelegate.hpp>
#include <services/system/RAuthDelegate.hpp>

using namespace psibase;
using namespace std;

namespace SystemService
{
   struct Query
   {
      /// Get the accounts that are owned by the specified account
      auto owned(AccountNumber account) const
      {
         return AuthDelegate::Tables{AuthDelegate::service}
             .open<AuthDelegateTable>()
             .getIndex<1>()
             .subindex<AccountNumber>(account);
      }

      /// Get the owner of the specified account
      auto owner(AccountNumber account) const
      {
         return AuthDelegate::Tables{AuthDelegate::service}
             .open<AuthDelegateTable>()
             .getIndex<0>()
             .get(account);
      }

      /// Get the endowment (Waqf corpus lock) policy for the specified account
      auto endowmentPolicy(AccountNumber account) const
      {
         return AuthDelegate::Tables{AuthDelegate::service}
             .open<EndowmentPolicyTable>()
             .getIndex<0>()
             .get(account);
      }

      /// Get pending or executed endowment target migration for the specified account
      auto endowmentMigration(AccountNumber account) const
      {
         return AuthDelegate::Tables{AuthDelegate::service}
             .open<EndowmentMigrationTable>()
             .getIndex<0>()
             .get(account);
      }

      /// Get registered zero-PII WebAuthn P-256 passkeys for the specified account
      auto passkeys(AccountNumber account) const
      {
         return AuthDelegate::Tables{AuthDelegate::service}
             .open<PasskeyTable>()
             .getIndex<0>()
             .subindex<AccountNumber>(account);
      }
   };
   PSIO_REFLECT(Query,                               //
                method(owned, account),              //
                method(owner, account),              //
                method(endowmentPolicy, account),    //
                method(endowmentMigration, account), //
                method(passkeys, account)            //
                                                     //
   );

   std::optional<HttpReply> RAuthDelegate::serveSys(HttpRequest request)
   {
      if (auto result = serveGraphQL(request, Query{}))
         return result;

      if (auto result = serveSimpleUI<AuthDelegate, false>(request))
         return result;

      return std::nullopt;

   }  // serveSys
}  // namespace SystemService

PSIBASE_DISPATCH(SystemService::RAuthDelegate)
