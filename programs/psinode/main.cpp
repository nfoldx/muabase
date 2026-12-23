#include <veritrie/live_sql.hpp>
#include <veritrie/node_mode.hpp>
#include <veritrie/pinned_handle.hpp>
#include <veritrie/proof.hpp>
#include <veritrie/realtime_bus.hpp>
#include <psibase/ConfigFile.hpp>
#include <psibase/LogSocket.hpp>
#include <psibase/Mount.hpp>
#include <psibase/OpenSSLProver.hpp>
#include <psibase/PKCS11Prover.hpp>
#include <psibase/RunQueue.hpp>
#include <psibase/Secrets.hpp>
#include <psibase/TransactionContext.hpp>
#include <psibase/fileUtil.hpp>
#include <psibase/http.hpp>
#include <psibase/log.hpp>
#include <psibase/node.hpp>
#include <psibase/prefix.hpp>
#include <psibase/schema.hpp>
#include <psibase/serviceEntry.hpp>
#include <psibase/version.hpp>
#include <psio/finally.hpp>
#include <psio/from_json/map.hpp>
#include <psio/json/any.hpp>
#include <psio/schema.hpp>
#include <psio/to_json.hpp>
#include <psio/to_json/map.hpp>

#include "psinode.hpp"

#include <boost/algorithm/string/replace.hpp>
#include <boost/asio/ssl/host_name_verification.hpp>
#include <boost/asio/steady_timer.hpp>
#include <boost/log/core/core.hpp>
#include <boost/preprocessor/stringize.hpp>
#include <boost/program_options/cmdline.hpp>
#include <boost/program_options/options_description.hpp>
#include <boost/program_options/parsers.hpp>
#include <boost/program_options/variables_map.hpp>

#include <charconv>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <mutex>
#include <thread>

using namespace psibase;
using namespace psibase::net;

using http::listen_spec;

#define PSIBASE_VERSION_STRING \
   BOOST_PP_STRINGIZE(PSIBASE_VERSION_MAJOR) "." BOOST_PP_STRINGIZE(PSIBASE_VERSION_MINOR) "." BOOST_PP_STRINGIZE(PSIBASE_VERSION_PATCH)

struct MountArg
{
   std::string hostPath;
   std::string mountPath;
};

void validate(boost::any& v, const std::vector<std::string>& values, MountArg*, int)
{
   boost::program_options::validators::check_first_occurrence(v);
   const std::string& s = boost::program_options::validators::get_single_string(values);

   auto pos = s.find(':');
   if (pos == std::string::npos)
      v = MountArg{std::string(s), std::string(s)};
   else
      v = MountArg{s.substr(0, pos), s.substr(pos + 1)};
}

struct byte_size
{
   std::size_t value;
};

void validate(boost::any& v, const std::vector<std::string>& values, byte_size*, int)
{
   boost::program_options::validators::check_first_occurrence(v);
   std::string_view s = boost::program_options::validators::get_single_string(values);

   byte_size result;
   auto      err = std::from_chars(s.begin(), s.end(), result.value);
   if (err.ec != std::errc())
   {
      throw boost::program_options::invalid_option_value(std::string(s));
   }
   s = {err.ptr, s.end()};
   if (!s.empty())
   {
      s = s.substr(std::min(s.find_first_not_of(" \t"), s.size()));
      if (s == "B")
      {
      }
      else if (s == "KiB" || s == "K")
      {
         result.value <<= 10;
      }
      else if (s == "MiB" || s == "M")
      {
         result.value <<= 20;
      }
      else if (s == "GiB" || s == "G")
      {
         result.value <<= 30;
      }
      else if (s == "TiB" || s == "T")
      {
         result.value <<= 40;
      }
      else if (s == "KB")
      {
         result.value *= 1000;
      }
      else if (s == "MB")
      {
         result.value *= 1000000;
      }
      else if (s == "GB")
      {
         result.value *= 1000000000;
      }
      else if (s == "TB")
      {
         result.value *= 1000000000000;
      }
      else
      {
         throw boost::program_options::invalid_option_value(std::string(s));
      }
   }
   v = result;
};

struct Timeout
{
   std::chrono::microseconds duration = std::chrono::seconds(-1);
   static Timeout            none() { return {}; }
   friend bool               operator==(const Timeout&, const Timeout&) = default;
};

void validate(boost::any& v, const std::vector<std::string>& values, Timeout*, int)
{
   boost::program_options::validators::check_first_occurrence(v);
   std::string_view s = boost::program_options::validators::get_single_string(values);

   if (s == "" || s == "inf" || s == "off" || s == "no" || s == "false")
   {
      v = Timeout::none();
      return;
   }

   std::uint64_t value   = 0;
   bool          frac    = false;
   std::uint64_t divisor = 1;
   auto          iter    = s.begin();
   auto          end     = s.end();
   for (; iter != end; ++iter)
   {
      char ch = *iter;
      if (ch == '.' && !frac)
      {
         frac = true;
      }
      else if (ch >= '0' && ch <= '9')
      {
         value = value * 10 + (ch - '0');
         if (frac)
            divisor *= 10;
      }
      else
      {
         break;
      }
   }
   s = {iter, end};
   if (!s.empty())
   {
      s = s.substr(std::min(s.find_first_not_of(" \t"), s.size()));
      if (s == "s")
      {
      }
      else if (s == "ms")
      {
         divisor *= 1000;
      }
      else if (s == "us" || s == "µs" || s == "μs")
      {
         divisor *= 1000000;
      }
      else if (s == "ns")
      {
         divisor *= 1000000000;
      }
      else
      {
         throw boost::program_options::invalid_option_value(std::string(s));
      }
   }
   v = Timeout{std::chrono::microseconds{value * 1000000 / divisor}};
};

std::string to_string(const Timeout& timeout)
{
   if (timeout == Timeout::none())
   {
      return "inf";
   }
   auto us = std::chrono::duration_cast<std::chrono::microseconds>(timeout.duration).count();
   if (us % 1000000 == 0)
   {
      return std::to_string(us / 1000000) + " s";
   }
   else if (us % 1000 == 0)
   {
      return std::to_string(us / 1000) + " ms";
   }
   else
   {
      return std::to_string(us) + " us";
   }
}

void to_json(const Timeout& obj, auto& stream)
{
   if (obj != Timeout::none())
   {
      std::int64_t us = std::chrono::duration_cast<std::chrono::microseconds>(obj.duration).count();
      to_json(us, stream);
   }
   else
   {
      stream.write("null", 4);
   }
}

void from_json(Timeout& obj, auto& stream)
{
   std::optional<std::int64_t> us;
   from_json(us, stream);
   if (us)
   {
      obj.duration = std::chrono::microseconds{*us};
   }
   else
   {
      obj = Timeout::none();
   }
}

std::filesystem::path option_path;
ConfigFileOptions     config_options{.expandValue =
                                         [](std::string_view key)
                                     {
                                    // shell commands are processed by the shell. They should not go
                                    // through another round of expansion.
                                    return !key.ends_with(".command");
                                     },
                                     .allowUnregistered = true};
std::filesystem::path parse_path(std::string_view             s,
                                 const std::filesystem::path& context = option_path)
{
   if (s.empty())
   {
      return std::filesystem::path();
   }
   else
   {
      return context / s;
   }
}

std::filesystem::path config_template_path()
{
   return installPrefix() / "share" / "psibase" / "config.in";
}

std::filesystem::path database_template_path()
{
   return installPrefix() / "share" / "psibase" / "services";
}

std::filesystem::path package_path()
{
   return installPrefix() / "share" / "psibase" / "packages";
}

void initialize_database(SystemContext& context, const std::string& template_);

void load_environment(Database& db)
{
   for (const char* const* iter = ::environ; *iter; ++iter)
   {
      std::string_view entry{*iter};
      auto             pos = entry.find('=');
      if (pos != std::string_view::npos)
      {
         EnvRow row{.name  = std::string(entry.substr(0, pos)),
                    .value = std::string{entry.substr(pos + 1)}};
         db.kvPut(EnvRow::db, row.key(), row);
      }
   }
}

namespace psibase
{
   void validate(boost::any&                     v,
                 const std::vector<std::string>& values,
                 std::shared_ptr<Prover>*,
                 int)
   {
      boost::program_options::validators::check_first_occurrence(v);
      const auto& s = boost::program_options::validators::get_single_string(values);
      if (s.starts_with('{'))
      {
         auto                    key = psio::convert_from_json<ClaimKey>(s);
         std::shared_ptr<Prover> result;

         if (key.service.str() == "verify-sig")
         {
            result = std::make_shared<OpenSSLProver>(key.service, key.rawData);
         }
         else
         {
            throw std::runtime_error("Not implemented: keys from service " + key.service.str());
         }
         v = result;
      }
      else
      {
         throw std::runtime_error("Not implemented: Key must be specified using a ClaimKey object");
      }
   }

   namespace http
   {
      void validate(boost::any& v, const std::vector<std::string>& values, listen_spec*, int)
      {
         boost::program_options::validators::check_first_occurrence(v);
         const auto& s = boost::program_options::validators::get_single_string(values);
         try
         {
            v = parse_listen(s);
         }
         catch (std::exception& e)
         {
            throw boost::program_options::invalid_option_value(s);
         }
      }
   }  // namespace http

   namespace pkcs11
   {
      void validate(boost::any& v, const std::vector<std::string>& values, URI*, int)
      {
         boost::program_options::validators::check_first_occurrence(v);
         const auto& s = boost::program_options::validators::get_single_string(values);
         try
         {
            v = URI(s);
         }
         catch (std::exception& e)
         {
            throw boost::program_options::invalid_option_value(s);
         }
      }
   }  // namespace pkcs11
}  // namespace psibase

#define RETHROW_BAD_ALLOC  \
   catch (std::bad_alloc&) \
   {                       \
      throw;               \
   }

#define CATCH_IGNORE \
   catch (...) {}

std::vector<std::string> translate_endpoints(std::vector<std::string> urls)
{
   for (auto& url : urls)
   {
      if (url.find('/') == std::string::npos)
      {
         url = "http://" + url + "/";
      }
   }
   return urls;
}

struct ShutdownArgs
{
   std::optional<std::vector<std::string>> restart;
   bool                                    soft = false;
   std::optional<std::int64_t>             deadline;
};
PSIO_REFLECT(ShutdownArgs, restart, soft, deadline)

// connect,disconnect

struct ConnectRequest
{
   std::string url;
};
PSIO_REFLECT(ConnectRequest, url);

struct DisconnectRequest
{
   peer_id id;
};
PSIO_REFLECT(DisconnectRequest, id);

struct NewKeyRequest
{
   AccountNumber                    service;
   std::optional<std::vector<char>> rawData;
   std::string                      device;
};
PSIO_REFLECT(NewKeyRequest, service, rawData, device);

struct UnlockKeyringRequest
{
   std::string pin;
   std::string device;
};
PSIO_REFLECT(UnlockKeyringRequest, pin, device);

struct LockKeyringRequest
{
   std::string device;
};
PSIO_REFLECT(LockKeyringRequest, device);

struct StateProofRequest
{
   std::string                   db           = "service";
   std::optional<std::string>    keyHex       = {};
   std::optional<std::string>    keyUtf8      = {};
   std::optional<std::string>    prefixHex    = {};
   std::optional<std::string>    prefixUtf8   = {};
   std::optional<std::string>    lowerKeyHex  = {};
   std::optional<std::string>    lowerKeyUtf8 = {};
   std::optional<std::string>    upperKeyHex  = {};
   std::optional<std::string>    upperKeyUtf8 = {};
   std::optional<std::uint32_t>  limit        = {};
   std::optional<bool>           range        = {};
   std::optional<bool>           redactValue  = {};
};
PSIO_REFLECT(StateProofRequest,
             db,
             keyHex,
             keyUtf8,
             prefixHex,
             prefixUtf8,
             lowerKeyHex,
             lowerKeyUtf8,
             upperKeyHex,
             upperKeyUtf8,
             limit,
             range,
             redactValue);

struct RealtimeSseRequest
{
   std::string target      = {};
   std::string lastEventId = {};
};
PSIO_REFLECT(RealtimeSseRequest, target, lastEventId);

struct ActionGatewayEnvelope
{
   std::string     target  = {};
   std::string     account = {};
   psio::json::any body    = {};
};
PSIO_REFLECT(ActionGatewayEnvelope, target, account, body);

struct LiveSqlEnvelope
{
   std::string     target  = {};
   std::string     account = {};
   psio::json::any body    = {};
};
PSIO_REFLECT(LiveSqlEnvelope, target, account, body);

struct InstalledSchemaRow
{
   psibase::AccountNumber account;
   psibase::ServiceSchema schema;
};
PSIO_REFLECT(InstalledSchemaRow, account, schema);

inline std::optional<psibase::ServiceSchema> loadServiceSchema(
    psibase::Database&     db,
    psibase::AccountNumber serviceAcc)
{
   // Packages::Tables index 3 is InstalledSchemaTable (primary index 0 keyed by AccountNumber)
   const auto key = psio::composite_key(psibase::AccountNumber{"packages"}, std::uint16_t{3},
                                        std::uint8_t{0}, serviceAcc);
   auto       raw = db.kvGetRaw(psibase::DbId::service, psio::input_stream{key.data(), key.size()});
   if (!raw)
      return std::nullopt;
   auto row = psio::from_frac<InstalledSchemaRow>(psio::prevalidated{*raw});
   return std::move(row.schema);
}

inline std::string resolveServiceTableName(const psibase::ServiceSchema& schema,
                                           std::uint16_t                 tableNum)
{
   if (schema.database)
   {
      if (auto it = schema.database->find("service"); it != schema.database->end())
      {
         for (const auto& t : it->second)
         {
            if (t.table == tableNum)
               return t.str();
         }
      }
   }
   return std::to_string(tableNum);
}

inline std::optional<std::uint64_t> parseQueryParamU64(std::string_view target,
                                                       std::string_view name) noexcept
{
   const auto q = target.find('?');
   if (q == std::string_view::npos)
      return std::nullopt;
   std::string_view query = target.substr(q + 1);
   std::size_t      pos   = 0;
   while (pos < query.size())
   {
      const auto amp  = query.find('&', pos);
      const auto pair = query.substr(
          pos, amp == std::string_view::npos ? query.size() - pos : amp - pos);
      pos             = (amp == std::string_view::npos) ? query.size() : amp + 1;
      const auto eq   = pair.find('=');
      if (eq == std::string_view::npos)
         continue;
      if (pair.substr(0, eq) == name)
      {
         std::uint64_t val = 0;
         const auto    raw = pair.substr(eq + 1);
         if (raw.empty())
            return std::nullopt;
         auto [ptr, ec] = std::from_chars(raw.data(), raw.data() + raw.size(), val);
         if (ec == std::errc() && ptr == raw.data() + raw.size())
            return val;
         return std::nullopt;
      }
   }
   return std::nullopt;
}

inline std::optional<std::string> parseSqlGatewayService(std::string_view target)
{
   if (const auto q = target.find('?'); q != std::string_view::npos)
      target = target.substr(0, q);
   if (!target.starts_with("/api/") || !target.ends_with("/sql"))
      return std::nullopt;
   const auto slug = target.substr(5, target.size() - 5 - 4);
   if (slug.empty() || slug.find('/') != std::string_view::npos)
      return std::nullopt;
   const psibase::AccountNumber acc{slug};
   if (acc == psibase::AccountNumber{} || acc.str() != slug)
      return std::nullopt;
   return std::string(slug);
}

inline std::optional<veritrie::ActionGatewayRoute> parsePreviewGatewayPath(std::string_view target)
{
   const auto pos = target.find("/preview/");
   if (pos == std::string_view::npos)
      return std::nullopt;
   std::string rewritten;
   rewritten.reserve(target.size());
   rewritten.append(target.substr(0, pos));
   rewritten.append("/action/");
   rewritten.append(target.substr(pos + 9));
   return veritrie::parse_action_gateway_path(rewritten);
}

inline veritrie::StreamPriority classifyStreamPriority(std::string_view service,
                                                       std::string_view method) noexcept
{
   if (service == "custody" &&
       (method.find("withdraw") != std::string_view::npos ||
        method.find("exit") != std::string_view::npos ||
        method.find("Exit") != std::string_view::npos ||
        method.find("Withdraw") != std::string_view::npos ||
        method.find("recover") != std::string_view::npos))
   {
      return veritrie::StreamPriority::ExitCritical;
   }
   if (method.find("qabd") != std::string_view::npos ||
       method.find("Qabd") != std::string_view::npos)
   {
      return veritrie::StreamPriority::ExitCritical;
   }
   return veritrie::StreamPriority::Standard;
}

inline std::string toJsonString(std::string_view s)
{
   std::vector<char>   out;
   psio::vector_stream stream{out};
   psio::to_json(s, stream);
   return std::string(out.begin(), out.end());
}

inline psio::json::any sqlLiteralToJsonAny(const veritrie::SqlLiteral& lit)
{
   using Kind = veritrie::SqlLiteral::Kind;
   switch (lit.kind)
   {
      case Kind::Null:
         return psio::json::any{psio::json::null_t{}};
      case Kind::Bool:
         return psio::json::any{lit.bool_val};
      case Kind::Int64:
         return psio::json::any{lit.i64_val};
      case Kind::Uint64:
         return psio::json::any{static_cast<std::int64_t>(lit.u64_val)};
      case Kind::String:
      case Kind::Hex:
         return psio::json::any{lit.str_val};
      case Kind::Param:
         throw std::runtime_error("Unbound SQL parameter in live_sql view()");
   }
   return psio::json::any{psio::json::null_t{}};
}

inline psio::json::any buildViewArgsJson(const psio::Schema&                    schema,
                                         const psio::schema_types::AnyType&     paramsType,
                                         const std::vector<veritrie::SqlLiteral>& args)
{
   psio::json::any_object obj;
   const auto*            resolved = paramsType.resolve(schema);
   if (!resolved || args.empty())
      return psio::json::any{std::move(obj)};

   auto bindMembers = [&](const std::vector<psio::schema_types::Member>& members)
   {
      if (args.size() > members.size())
         throw std::runtime_error("Too many arguments supplied to SQL view()");
      for (std::size_t i = 0; i < args.size(); ++i)
         obj.push_back(psio::json::entry{members[i].name, sqlLiteralToJsonAny(args[i])});
   };

   if (const auto* o = std::get_if<psio::schema_types::Object>(&resolved->value))
      bindMembers(o->members);
   else if (const auto* s = std::get_if<psio::schema_types::Struct>(&resolved->value))
      bindMembers(s->members);
   return psio::json::any{std::move(obj)};
}

inline std::vector<std::string> splitJsonArrayRows(std::string_view jsonText)
{
   while (!jsonText.empty() && std::isspace(static_cast<unsigned char>(jsonText.front())))
      jsonText.remove_prefix(1);
   while (!jsonText.empty() && std::isspace(static_cast<unsigned char>(jsonText.back())))
      jsonText.remove_suffix(1);
   if (jsonText.empty())
      return {};
   if (jsonText.front() == '{')
      return {std::string(jsonText)};
   if (jsonText.front() != '[' || jsonText.back() != ']')
      return {};

   std::vector<std::string> rows;
   bool                     inStr  = false;
   bool                     escape = false;
   int                      depth  = 0;
   std::size_t              start  = std::string_view::npos;
   for (std::size_t i = 1; i + 1 < jsonText.size(); ++i)
   {
      const char c = jsonText[i];
      if (inStr)
      {
         if (escape)
            escape = false;
         else if (c == '\\')
            escape = true;
         else if (c == '"')
            inStr = false;
         continue;
      }
      if (c == '"')
      {
         inStr = true;
         continue;
      }
      if (c == '{')
      {
         if (depth == 0)
            start = i;
         ++depth;
      }
      else if (c == '}')
      {
         if (depth > 0 && --depth == 0 && start != std::string_view::npos)
         {
            rows.emplace_back(jsonText.substr(start, i - start + 1));
            start = std::string_view::npos;
         }
      }
   }
   return rows;
}

inline bool isPublicSqlTable(const std::vector<std::string>&  publicTables,
                             std::string_view                 service,
                             std::string_view                 tableName,
                             const std::optional<std::string>& rawSchemaName)
{
   if (rawSchemaName && rawSchemaName->starts_with("public:"))
      return true;
   const std::string exact    = std::string(service) + "." + std::string(tableName);
   const std::string wildcard = std::string(service) + ".*";
   for (const auto& entry : publicTables)
   {
      if (entry == exact || entry == wildcard)
         return true;
   }
   return false;
}

inline void sortSqlJsonRows(std::vector<std::string>&                rows,
                            const std::vector<veritrie::SqlOrderBy>& orderBy)
{
   if (orderBy.empty() || rows.size() <= 1)
      return;

   auto parseRow = [](const std::string& row) -> psio::json::any
   {
      std::string             buf = row;
      psio::json_token_stream s(buf.data());
      return psio::from_json<psio::json::any>(s);
   };

   std::vector<std::pair<std::string, psio::json::any>> parsed;
   parsed.reserve(rows.size());
   for (auto& r : rows)
      parsed.emplace_back(std::move(r), parseRow(r));

   auto compareAny = [](const psio::json::any* a, const psio::json::any* b) -> int
   {
      if (!a && !b)
         return 0;
      if (!a)
         return -1;
      if (!b)
         return 1;
      auto getInt = [](const psio::json::any& v) -> std::optional<std::int64_t>
      {
         if (const auto* i64 = v.get_if<std::int64_t>())
            return *i64;
         if (const auto* i32 = v.get_if<std::int32_t>())
            return static_cast<std::int64_t>(*i32);
         return std::nullopt;
      };
      if (auto ia = getInt(*a), ib = getInt(*b); ia && ib)
         return (*ia < *ib) ? -1 : ((*ia > *ib) ? 1 : 0);
      if (const auto* sa = a->get_if<std::string>(), *sb = b->get_if<std::string>(); sa && sb)
         return sa->compare(*sb);
      if (const auto* ba = a->get_if<bool>(), *bb = b->get_if<bool>(); ba && bb)
         return (*ba == *bb) ? 0 : (*ba ? 1 : -1);
      return 0;
   };

   auto findField = [](const psio::json::any& objAny,
                       std::string_view       col) -> const psio::json::any*
   {
      const auto* obj = objAny.get_if<psio::json::any_object>();
      if (!obj)
         return nullptr;
      for (const auto& e : *obj)
         if (e.key == col)
            return &e.value;
      return nullptr;
   };

   std::stable_sort(
       parsed.begin(), parsed.end(),
       [&](const auto& lhs, const auto& rhs)
       {
          for (const auto& clause : orderBy)
          {
             const int cmp = compareAny(findField(lhs.second, clause.column.column),
                                        findField(rhs.second, clause.column.column));
             if (cmp != 0)
                return clause.descending ? (cmp > 0) : (cmp < 0);
          }
          return false;
       });

   rows.clear();
   for (auto& [raw, _] : parsed)
      rows.push_back(std::move(raw));
}

std::vector<char> pkcs11TokenKey(const std::string& uri)
{
   return psio::composite_key(std::uint16_t{0}, std::uint8_t{0}, uri);
}

std::vector<char> pkcs11TokenKey(const pkcs11::token_info& token)
{
   return pkcs11TokenKey(pkcs11::makeURI(token));
}

struct UnlockKeyringRow
{
   std::string device;
   std::string pin;
};
PSIO_REFLECT(UnlockKeyringRow, device, pin);

struct PKCS11TokenInfo
{
   std::string name;
   std::string id;
   bool        unlocked;
};
PSIO_REFLECT(PKCS11TokenInfo, name, id, unlocked);

struct RestartInfo
{
   // If the server stops for any reason other than an explicit
   // shutdown request, then all the other parameters should be ignored.
   std::optional<ShutdownArgs> args;
   // We need to track these to filter command line arguments on restart
   bool keysChanged   = false;
   bool configChanged = false;
};
PSIO_REFLECT(RestartInfo, shouldRestart);

struct ThreadInfo
{
   pid_t       id;
   std::string group;
   uint64_t    user;
   uint64_t    system;
   uint64_t    pageFaults;
   uint64_t    read;
   uint64_t    written;
};
PSIO_REFLECT(ThreadInfo, id, group, user, system, pageFaults, read, written)

struct MemStats
{
   uint64_t database;
   uint64_t code;
   uint64_t data;
   uint64_t wasmMemory;
   uint64_t wasmCode;
   uint64_t unclassified;
};
PSIO_REFLECT(MemStats, database, code, data, wasmMemory, wasmCode, unclassified)

struct Perf
{
   std::int64_t            timestamp;
   MemStats                memory;
   std::vector<ThreadInfo> tasks;
};
PSIO_REFLECT(Perf, timestamp, memory, tasks)

void write_om_descriptor(std::string_view name,
                         std::string_view type,
                         std::string_view unit,
                         std::string_view help,
                         auto&            stream)
{
   stream.write("# TYPE ", 7);
   stream.write(name.data(), name.size());
   stream.write(' ');
   stream.write(type.data(), type.size());
   stream.write('\n');

   if (!unit.empty())
   {
      stream.write("# UNIT ", 7);
      stream.write(name.data(), name.size());
      stream.write(' ');
      stream.write(unit.data(), unit.size());
      stream.write('\n');
   }

   stream.write("# HELP ", 7);
   stream.write(name.data(), name.size());
   stream.write(' ');
   stream.write(help.data(), help.size());
   stream.write('\n');
}

void write_om_mem(std::string_view name, std::int64_t v, auto& stream)
{
   std::string_view prefix = "psinode_memory_bytes{category=";
   stream.write(prefix.data(), prefix.size());
   to_json(name, stream);
   stream.write("} ", 2);
   auto value = std::to_string(v);
   stream.write(value.data(), value.size());
   stream.write('\n');
}

void write_om_mem(const Perf& perf, auto& stream)
{
   write_om_descriptor("psinode_memory_bytes", "gauge", "bytes", "Resident Memory", stream);
   write_om_mem("database", perf.memory.database, stream);
   write_om_mem("code", perf.memory.code, stream);
   write_om_mem("data", perf.memory.data, stream);
   write_om_mem("wasm_code", perf.memory.wasmCode, stream);
   write_om_mem("wasm_memory", perf.memory.wasmMemory, stream);
   write_om_mem("unclassified", perf.memory.unclassified, stream);
}

std::string usec_as_sec(std::int64_t time)
{
   return std::to_string(time) + "e-6";
}

void write_om_sample(std::string_view name, std::string_view value, auto& stream)
{
   stream.write(name.data(), name.size());
   stream.write(' ');
   stream.write(value.data(), value.size());
   stream.write('\n');
}

void write_om_task_sample(std::string_view  name,
                          const ThreadInfo& task,
                          std::string_view  value,
                          auto&             stream)
{
   stream.write(name.data(), name.size());
   stream.write("{group=", 7);
   to_json(task.group, stream);
   stream.write(",task=", 6);
   to_json(std::to_string(task.id), stream);
   stream.write("} ", 2);
   stream.write(value.data(), value.size());
   stream.write('\n');
}

void write_om_tasks(const Perf& perf, auto& stream)
{
   write_om_descriptor("psinode_cpu_user_seconds", "counter", "seconds", "CPU Time (User)", stream);
   for (const auto& task : perf.tasks)
   {
      write_om_task_sample("psinode_cpu_user_seconds_total", task, usec_as_sec(task.user), stream);
   }
   write_om_descriptor("psinode_cpu_system_seconds", "counter", "seconds", "CPU Time (System)",
                       stream);
   for (const auto& task : perf.tasks)
   {
      write_om_task_sample("psinode_cpu_system_seconds_total", task, usec_as_sec(task.system),
                           stream);
   }
   write_om_descriptor("psinode_page_faults", "counter", "", "Page Faults", stream);
   for (const auto& task : perf.tasks)
   {
      write_om_task_sample("psinode_page_faults_total", task, std::to_string(task.pageFaults),
                           stream);
   }
   write_om_descriptor("psinode_read_bytes", "counter", "bytes", "Bytes Read", stream);
   for (const auto& task : perf.tasks)
   {
      write_om_task_sample("psinode_read_bytes_total", task, std::to_string(task.read), stream);
   }
   write_om_descriptor("psinode_written_bytes", "counter", "bytes", "Bytes Written", stream);
   for (const auto& task : perf.tasks)
   {
      write_om_task_sample("psinode_written_bytes_total", task, std::to_string(task.written),
                           stream);
   }
}

template <typename S>
void to_openmetrics_text(const Perf& perf, S& stream)
{
   write_om_mem(perf, stream);
   write_om_tasks(perf, stream);
   stream.write("# EOF\n", 6);
}

std::int64_t read_as_microseconds(std::istream& is, long clk_tck)
{
   std::int64_t value;
   is >> value;
   return value / clk_tck * 1000000 + (value % clk_tck) * 1000000 / clk_tck;
}

ThreadInfo getThreadInfo(const std::filesystem::path& name, long clk_tck)
{
   ThreadInfo result = {};
   {
      std::ifstream in(name / "stat");
      in >> result.id;
      std::string tmp;
      for (int i = 0; i < 10; ++i)
      {
         in >> tmp;
      }
      // (12) majflt
      in >> result.pageFaults;
      in >> tmp;
      // (14) utime
      result.user = read_as_microseconds(in, clk_tck);
      // (15) stime
      result.system = read_as_microseconds(in, clk_tck);
   }
   if (result.id == getpid())
   {
      result.group = "chain";
   }
   else
   {
      std::ifstream in(name / "comm");
      char          buf[17] = {};
      in.read(buf, 16);
      std::string_view thread_name(buf);
      if (thread_name.starts_with("http"))
      {
         result.group = "http";
      }
      else if (thread_name.starts_with("swap"))
      {
         result.group = "database";
      }
   }
   {
      std::ifstream in(name / "io");
      std::string   line;
      auto          split = [](std::string_view line)
      {
         auto pos = line.find(": ");
         if (pos == std::string_view::npos)
         {
            return std::pair{std::string_view{}, std::string_view{}};
         }
         else
         {
            return std::pair{line.substr(0, pos), line.substr(pos + 2)};
         }
      };
      auto parse_int = [](std::string_view s)
      {
         std::int64_t result = 0;
         std::from_chars(s.begin(), s.end(), result);
         return result;
      };
      while (std::getline(in, line))
      {
         auto [key, value] = split(line);
         if (key == "read_bytes")
         {
            result.read = parse_int(value);
         }
         else if (key == "write_bytes")
         {
            result.written = parse_int(value);
         }
      }
   }
   return result;
}

struct MappingInfo
{
   std::uintptr_t begin;
   std::uintptr_t end;
   std::size_t    rss;
   bool           executable;
   bool           anonymous;
   bool           special;
};

bool parse_map_line(const char* begin, const char* end, MappingInfo& mapping)
{
   auto res = std::from_chars(begin, end, mapping.begin, 16);
   if (res.ec != std::errc())
      return false;
   begin = res.ptr;
   if (begin == end || *begin != '-')
      return false;
   ++begin;
   res = std::from_chars(begin, end, mapping.end, 16);
   if (res.ec != std::errc())
      return false;
   begin = res.ptr;

   auto read_field = [&]
   {
      while (begin != end && *begin == ' ')
      {
         ++begin;
      }
      const char* start = begin;
      while (begin != end && *begin != ' ')
      {
         ++begin;
      }
      return std::string_view{start, begin};
   };
   auto flags         = read_field();
   mapping.executable = flags.find('x') != std::string_view::npos;
   auto offset        = read_field();
   auto dev           = read_field();
   auto inode         = read_field();
   auto pathname      = read_field();
   mapping.anonymous  = pathname == "";
   mapping.special    = pathname.starts_with('[') && pathname.ends_with(']');
   return true;
}

bool parse_mapping_field(std::string_view line, std::size_t& value)
{
   auto pos = line.find(':');
   if (pos == std::string_view::npos)
      return false;
   pos      = line.find_first_not_of(' ', pos + 1);
   auto res = std::from_chars(line.begin() + pos, line.end(), value);
   if (res.ec != std::errc())
      return false;
   if (std::string_view(res.ptr, line.end()) != " kB")
      return false;
   value *= 1024;
   return true;
}

std::istream& operator>>(std::istream& is, MappingInfo& info)
{
   std::string line;
   if (!std::getline(is, line))
      return is;
   if (!parse_map_line(line.data(), line.data() + line.size(), info))
      throw std::runtime_error("Failed to parse mapping");
   info.rss = 0;
   while (std::getline(is, line))
   {
      if (line.starts_with("VmFlags:"))
         break;
      else if (line.starts_with("Rss:"))
      {
         if (!parse_mapping_field(line, info.rss))
            throw std::runtime_error("Failed to parse Rss");
      }
   }
   return is;
}

enum class RegionGroup
{
   unknown,
   database,
   wasmMemory,
   wasmCode,
};

struct RegionInfo
{
   struct Region
   {
      std::uintptr_t begin;
      std::uintptr_t end;
      RegionGroup    group;
   };
   // Returns the first region that intersects the given range
   RegionGroup get(std::uintptr_t begin, std::uintptr_t end)
   {
      auto pos = std::partition_point(regions.begin(), regions.end(),
                                      [begin](const auto& r) { return r.end <= begin; });
      if (pos != regions.end() && pos->begin < end)
         return pos->group;
      return RegionGroup::unknown;
   }
   void add(std::span<const char> range, RegionGroup group)
   {
      regions.push_back({reinterpret_cast<std::uintptr_t>(range.data()),
                         reinterpret_cast<std::uintptr_t>(range.data() + range.size()), group});
   }
   void prepare()
   {
      std::sort(regions.begin(), regions.end(),
                [](const auto& lhs, const auto& rhs) { return lhs.begin < rhs.begin; });
   }
   std::vector<Region> regions;
};

MemStats getMemStats(const SharedState& state)
{
   RegionInfo regions;
   for (auto span : state.dbSpan())
   {
      regions.add(span, RegionGroup::database);
   }
   for (auto span : state.codeSpan())
   {
      regions.add(span, RegionGroup::wasmCode);
   }
   for (auto span : state.linearMemorySpan())
   {
      regions.add(span, RegionGroup::wasmMemory);
   }
   regions.prepare();
   MemStats result = {};
   {
      std::ifstream in("/proc/self/smaps");
      MappingInfo   info;
      while (in >> info)
      {
         switch (regions.get(info.begin, info.end))
         {
            case RegionGroup::database:
               result.database += info.rss;
               break;
            case RegionGroup::wasmCode:
               result.wasmCode += info.rss;
               break;
            case RegionGroup::wasmMemory:
               result.wasmMemory += info.rss;
               break;
            default:
            {
               if (info.executable)
               {
                  result.code += info.rss;
               }
               else if (!info.anonymous && !info.special)
               {
                  result.data += info.rss;
               }
               else
               {
                  result.unclassified += info.rss;
               }
               break;
            }
         }
      }
   }
   return result;
}

Perf get_perf(const SharedState& state)
{
   long clk_tck = ::sysconf(_SC_CLK_TCK);
   Perf result;
   result.timestamp = std::chrono::duration_cast<std::chrono::microseconds>(
                          std::chrono::steady_clock::now().time_since_epoch())
                          .count();
   result.memory    = getMemStats(state);
   for (const auto& entry : std::filesystem::directory_iterator("/proc/self/task"))
   {
      result.tasks.push_back(getThreadInfo(entry, clk_tck));
   }
   return result;
}

inline constexpr std::size_t ceil_log2(std::size_t v)
{
   std::size_t result = 0;
   while ((std::size_t(1) << result) < v)
   {
      ++result;
   }
   return result;
}

veritrie::SyncPolicy parse_sync_policy(std::string_view s, veritrie::NodeExecutionMode mode)
{
   if (s.empty())
   {
      switch (mode)
      {
         case veritrie::NodeExecutionMode::Bft:
            return veritrie::SyncPolicy::Full;
         case veritrie::NodeExecutionMode::Anchor:
            return veritrie::SyncPolicy::Flush;
         case veritrie::NodeExecutionMode::Standalone:
            return veritrie::SyncPolicy::None;
      }
   }
   if (s == "none")
      return veritrie::SyncPolicy::None;
   if (s == "flush")
      return veritrie::SyncPolicy::Flush;
   if (s == "full")
      return veritrie::SyncPolicy::Full;
   throw std::runtime_error("Invalid --database-sync value '" + std::string(s) +
                            "' (expected none, flush, or full)");
}

struct TLSConfig
{
   std::string              certificate;
   std::string              key;
   std::vector<std::string> trustfiles;
};
PSIO_REFLECT(TLSConfig, certificate, key, trustfiles)

struct ExtraConfigField
{
   std::variant<std::string, std::vector<std::string>> value;
};

void to_json(const ExtraConfigField& field, auto& stream)
{
   std::visit([&](auto& v) { to_json(v, stream); }, field.value);
}

void from_json(ExtraConfigField& field, auto& stream)
{
   auto t = stream.peek_token();
   switch (t.get().type)
   {
      case psio::json_token_type::type_bool:
         field.value = stream.get_bool() ? "true" : "false";
         break;
      case psio::json_token_type::type_string:
         field.value = std::string(stream.get_string());
         break;
      case psio::json_token_type::type_start_array:
      {
         std::vector<std::string> values;
         stream.eat_token();
         while (!stream.get_end_array_pred())
         {
            // bool or string
            auto t = stream.peek_token();
            if (t.get().type == psio::json_token_type::type_bool)
            {
               values.push_back(stream.get_bool() ? "true" : "false");
            }
            else
            {
               values.push_back(std::string(stream.get_string()));
            }
         }
         field.value = std::move(values);
         break;
      }
      default:
         throw std::runtime_error("Expected string or array");
         break;
   }
}

using ExtraConfigFields = std::map<std::string, ExtraConfigField>;

ExtraConfigFields extraConfig(const std::vector<boost::program_options::option>& opts)
{
   ExtraConfigFields result;
   for (const auto& option : opts)
   {
      if (!option.unregistered || option.value.empty())
         continue;
      std::string_view prefix{"service."};
      std::string_view key{option.string_key};
      if (key.starts_with(prefix))
         key.remove_prefix(prefix.size());
      auto [pos, inserted] = result.try_emplace(std::string(key), option.value);
      if (!inserted)
      {
         auto& value = std::get<std::vector<std::string>>(pos->second.value);
         value.insert(value.end(), option.value.begin(), option.value.end());
      }
   }
   return result;
}

struct PsinodeServiceConfig
{
   std::vector<std::string> argv;
   ExtraConfigFields        config;
   PSIO_REFLECT(PsinodeServiceConfig, argv, config)
};

struct PsinodeConfig
{
   AccountNumber            producer;
   std::vector<std::string> pkcs11_modules;
   std::vector<listen_spec> listen;
   TLSConfig                tls;
   Timeout                  http_timeout;
   std::size_t              service_threads;
   psibase::loggers::Config loggers;

   static bool isNative(std::string_view name)
   {
      constexpr std::string_view opts[] = {
          "producer",
          "pkcs11-modules",
          "listen",
          "tls-key",
          "tls-cert",
          "tls-trustfile",
          "http-timeout",
          "service-threads",
          "key",
          "mode",
          "anchor-interval",
          "database-sync",
          "database-cache-size",
          "database-delta-quota",
          "database-auto-compact",
          "mount",
          "passphrase-file"};
      return std::ranges::find(opts, name) != std::end(opts) || name.starts_with("logger.") ||
             name.starts_with("service.");
   }
};
PSIO_REFLECT(PsinodeConfig,
             producer,
             pkcs11_modules,
             listen,
#ifdef PSIBASE_ENABLE_SSL
             tls,
#endif
             http_timeout,
             service_threads,
             loggers);

void to_config(const PsinodeConfig& config, ConfigFile& file)
{
   if (config.producer != AccountNumber())
   {
      file.set("", "producer", config.producer.str(), "The name to use for block production");
   }
   if (!config.pkcs11_modules.empty())
   {
      file.set(
          "", "pkcs11-module", config.pkcs11_modules,
          [](std::string_view text) { return std::string(text); }, "PKCS #11 modules to load");
   }
   if (!config.listen.empty())
   {
      std::vector<std::string> listen;
      for (const auto& l : config.listen)
      {
         listen.push_back(to_string(l));
      }
      file.set(
          "", "listen", listen, [](std::string_view text) { return std::string(text); },
          "TCP or local socket endpoint on which the server accepts connections");
   }
#ifdef PSIBASE_ENABLE_SSL
   if (!config.tls.certificate.empty())
   {
      file.set("", "tls-cert", config.tls.certificate,
               "A file containing the server's certificate chain");
   }
   if (!config.tls.key.empty())
   {
      file.set("", "tls-key", config.tls.key,
               "A file containing the key corresponding to tls-cert");
   }
   if (!config.tls.trustfiles.empty())
   {
      file.set(
          "", "tls-trustfile", config.tls.trustfiles, [](std::string_view text)
          { return std::string(text); }, "A file containing trusted certificate authorities");
   }
#endif
   if (config.http_timeout != Timeout::none())
   {
      file.set("", "http-timeout", to_string(config.http_timeout),
               "The maximum time for HTTP clients to send or receive a message");
   }
   file.set("", "service-threads", std::to_string(config.service_threads),
            "The number of threads that run async actions posted by services");

   // TODO: Not implemented yet.  Sign needs some thought,
   // because it's probably a bad idea to reveal the
   // private keys.
   file.keep("", "key");
   file.keep("", "mode");
   file.keep("", "anchor-interval");
   file.keep("", "database-sync");
   file.keep("", "database-cache-size");
   file.keep("", "database-delta-quota");
   file.keep("", "database-auto-compact");
   file.keep("", "database-dax-archive");
   file.keep("", "public-table");
   file.keep("", "mount");
   file.keep("", "passphrase-file");
   //
   to_config(config.loggers, file);
}

struct PsinodeCombinedConfig
{
   PsinodeConfig        host;
   PsinodeServiceConfig service;
   PSIO_REFLECT(PsinodeCombinedConfig, host, service)
};

void to_config(const PsinodeCombinedConfig& config, ConfigFile& file)
{
   to_config(config.host, file);
   for (const auto& [key, value] : config.service.config)
   {
      std::string_view section = PsinodeConfig::isNative(key) ? "service" : "";
      if (auto* s = std::get_if<std::string>(&value.value))
         file.set(section, key, *s, "Service defined option");
      else if (auto* v = std::get_if<std::vector<std::string>>(&value.value))
         file.set(
             section, key, *v, [](std::string_view text) { return std::string(text); },
             "Service defined option");
   }
}

HostConfigRow toHostConfig(const PsinodeConfig& config, const PsinodeServiceConfig& extra)
{
   HostConfigRow result{
       .hostVersion = "psinode-" PSIBASE_VERSION_STRING,
   };
   std::vector<char>   configText;
   psio::vector_stream stream(configText);
   psio::to_json(PsinodeCombinedConfig{config, extra}, stream);
   result.config = std::string(configText.begin(), configText.end());
   return result;
}

// Asio's timers are not usable for shutdown because they keep the io_context alive
struct ShutdownTimer
{
   void setDeadline(boost::asio::io_context& ctx, const std::optional<std::int64_t>& newDeadline)
   {
      {
         std::lock_guard l{mutex};
         if (newDeadline)
         {
            auto tp = std::chrono::steady_clock::time_point(MicroSeconds{*newDeadline});
            if (!deadline || tp < *deadline)
               cond.notify_one();
            deadline = tp;
         }
         else
         {
            deadline.reset();
         }
      }
      if (!worker.joinable())
      {
         worker = std::jthread{
             [this, &ctx]
             {
                while (!done && (!deadline || std::chrono::steady_clock::now() < *deadline))
                {
                   std::unique_lock l{mutex};
                   if (deadline)
                      cond.wait_until(l, *deadline);
                   else
                      cond.wait(l);
                }
                ctx.stop();
             }};
      }
   }
   ~ShutdownTimer()
   {
      std::lock_guard l{mutex};
      done = true;
      cond.notify_one();
   }
   std::condition_variable                              cond;
   std::mutex                                           mutex;
   bool                                                 done = false;
   std::optional<std::chrono::steady_clock::time_point> deadline;
   std::jthread                                         worker;
};

void run(const std::string&              db_path,
         const std::string&              db_template,
         const veritrie::StoreConfig&    db_conf,
         veritrie::NodeExecutionMode     node_mode,
         std::uint64_t                   anchor_interval,
         const std::vector<std::string>& public_tables,
         const std::string&              db_dax_archive,
         AccountNumber                   producer,
         std::shared_ptr<CompoundProver> prover,
         std::string_view                passphrase,
         std::vector<std::string>&       pkcs11_modules,
         std::vector<listen_spec>        listen,
         std::vector<MountArg>&          mountpoints,
         Timeout&                        http_timeout,
         std::size_t&                    service_threads,
         std::vector<std::string>        root_ca,
         std::string                     tls_cert,
         std::string                     tls_key,
         const PsinodeServiceConfig&     extra_options,
         RestartInfo&                    runResult)
{
   ExecutionContext::registerHostFunctions();

   // TODO: configurable WasmCache size
   auto sharedState = std::make_shared<psibase::SharedState>(
       SharedDatabase{db_path, db_conf, veritrie::OpenMode::Resize}, WasmCache{128});
   auto system      = sharedState->getSystemContext();

   Secrets secrets{std::filesystem::path(db_path) / "secrets", passphrase};

   if (system->sharedDatabase.isSlow())
   {
      PSIBASE_LOG(psibase::loggers::generic::get(), warning)
          << "database background garbage reclamation is queued deep for " << db_path << ".";
   }

   {
      for (const auto& [hostpath, mountpath] : mountpoints)
      {
         PSIBASE_LOG(psibase::loggers::generic::get(), info)
             << "Mounting " << hostpath << " at " << mountpath;
         system->mountpoints->mount(hostpath, mountpath);
      }
   }

   // If the server's config file doesn't exist yet, create it
   {
      auto config_path = std::filesystem::path(db_path) / "config";
      if (!std::filesystem::exists(config_path))
      {
         auto template_path = config_template_path();
         if (std::filesystem::is_regular_file(template_path))
         {
            std::filesystem::copy_file(template_path, config_path);
         }
      }
   }

   {
      auto writer = system->sharedDatabase.createWriter();
      system->sockets->set(*writer, SocketRow::log, makeLogSocket());

      Database           db{system->sharedDatabase, system->sharedDatabase.emptyRevision()};
      SocketAutoCloseSet autoClose;
      auto               session = db.startWrite(std::move(writer));
      db.checkoutSubjective();
      load_environment(db);
      HostConfigRow hostConfig = toHostConfig(
          PsinodeConfig{
              .producer       = producer,
              .pkcs11_modules = pkcs11_modules,
              .listen         = listen,
#ifdef PSIBASE_ENABLE_SSL
              .tls =
                  {
                      .certificate = tls_cert,
                      .key         = tls_key,
                      .trustfiles  = root_ca,
                  },
#endif
              .http_timeout    = http_timeout,
              .service_threads = service_threads,
              .loggers         = loggers::Config::get(),
          },
          extra_options);
      db.kvPut(hostConfig.db, hostConfig.key(), hostConfig);
      if (!db.commitSubjective(*system->sockets, autoClose))
      {
         throw std::runtime_error("Failed to initialize database");
      }
   }
   // If this is a new database, initialize subjective services
   initialize_database(*system, db_template);

   // Manages the session and and unlinks all keys from prover on destruction
   struct PKCS11SessionManager
   {
      PKCS11SessionManager(const std::shared_ptr<pkcs11::pkcs11_library>& lib,
                           pkcs11::slot_id_t                              slot)
          : session(std::make_shared<pkcs11::session>(lib, slot)),
            sessionProver(std::make_shared<CompoundProver>())
      {
      }
      ~PKCS11SessionManager() { unlink(); }
      void unlink()
      {
         if (baseProver)
         {
            baseProver->remove(sessionProver);
            baseProver.reset();
         }
      }
      void clear()
      {
         sessionProver->provers.clear();
         unlink();
      }
      pkcs11::session*                 operator->() const { return session.get(); }
      std::shared_ptr<pkcs11::session> session;
      std::shared_ptr<CompoundProver>  baseProver;
      std::shared_ptr<CompoundProver>  sessionProver;
   };
   auto loadSessionKeys = [&prover](PKCS11SessionManager& session)
   {
      loadPKCS11Keys(session.session, *session.sessionProver);
      session.unlink();
      prover->add(session.sessionProver);
      session.baseProver = prover;
   };

   using PKCS11LibInfo = std::pair<std::shared_ptr<pkcs11::pkcs11_library>,
                                   std::map<pkcs11::slot_id_t, PKCS11SessionManager>>;

   std::map<std::string, PKCS11LibInfo> pkcs11Libs;
   auto setPKCS11Libs = [&pkcs11Libs](const std::vector<std::string>& new_modules)
   {
      std::map<std::string, PKCS11LibInfo> newLibs;
      std::vector<std::string>             added;
      for (const std::string& path : new_modules)
      {
         if (auto node = pkcs11Libs.extract(path))
         {
            newLibs.insert(std::move(node));
         }
         else
         {
            added.push_back(path);
         }
      }
      // Unload modules first to avoid issues if the old configuration and the
      // new configuration include the same module under different names. Loading
      // the same module more than once is a Bad Idea (TM). Note that deduplicating
      // on the handle before calling C_Initialize is not sufficient, because
      // some modules (p11-kit-proxy) can load others.
      for (auto& [path, module] : pkcs11Libs)
      {
         PSIBASE_LOG(psibase::loggers::generic::get(), info)
             << "Unloading PKCS #11 module: " << path;
         module.second.clear();
         module.first.reset();
      }
      pkcs11Libs = std::move(newLibs);
      for (const std::string& path : added)
      {
         PSIBASE_LOG(psibase::loggers::generic::get(), info) << "Loading PKCS #11 module: " << path;
         try
         {
            pkcs11Libs.insert({path, {std::make_shared<pkcs11::pkcs11_library>(path.c_str()), {}}});
         }
         catch (std::exception& e)
         {
            PSIBASE_LOG(psibase::loggers::generic::get(), warning) << e.what();
         }
      }
   };
   setPKCS11Libs(pkcs11_modules);

   auto getPKCS11Slot = [&pkcs11Libs](std::string_view uri)
   {
      pkcs11::URI                              token(uri);
      std::optional<pkcs11::slot_id_t>         found;
      std::shared_ptr<pkcs11::pkcs11_library>* foundLib      = nullptr;
      PKCS11LibInfo::second_type*              foundSessions = nullptr;
      for (auto& [k, v] : pkcs11Libs)
      {
         auto& [lib, sessions] = v;
         if (token.matches(lib->GetInfo()))
         {
            for (auto slot : lib->GetSlotList(true))
            {
               if (token.matches(slot, lib->GetSlotInfo(slot)) &&
                   token.matches(lib->GetTokenInfo(slot)))
               {
                  check(!found, "Multiple tokens match URI");
                  found         = slot;
                  foundLib      = &lib;
                  foundSessions = &sessions;
               }
            }
         }
      }
      check(!!found, "No token matches URI");
      return std::tuple{*foundLib, *found, foundSessions};
   };

   // Unlock cryptographic devices that we have known keys for
   for (auto& [k, v] : pkcs11Libs)
   {
      auto& [lib, sessions] = v;
      for (auto slot : lib->GetSlotList(true))
      {
         auto key = pkcs11TokenKey(lib->GetTokenInfo(slot));
         if (auto row = secrets.get(key))
         {
            auto pin = psio::view<const UnlockKeyringRow>(*row).pin();

            auto pos = sessions.try_emplace(slot, lib, slot).first;
            pos->second->Login(std::string_view{pin.data(), pin.size()});
            loadSessionKeys(pos->second);
         }
      }
   }

   // http_config must live until server shutdown which happens when chainContext
   // is destroyed.
   auto http_config = std::make_shared<http::http_config>();

   RunQueue                runQueue{sharedState};
   boost::asio::io_context chainContext;

   auto shutdown_sockets = psio::finally{[&system] { system->sockets->shutdown(); }};

   auto server_work = boost::asio::make_work_guard(chainContext);

#ifdef PSIBASE_ENABLE_SSL
   http_config->tls_context =
       std::make_shared<boost::asio::ssl::context>(boost::asio::ssl::context::tlsv13);
   boost::asio::ssl::context& sslContext(*http_config->tls_context);
   if (root_ca.empty())
   {
      sslContext.set_default_verify_paths();
   }
   else
   {
      for (const auto& ca : root_ca)
      {
         sslContext.load_verify_file(ca);
      }
   }
   if (!tls_cert.empty())
   {
      sslContext.use_certificate_chain_file(tls_cert);
      sslContext.use_private_key_file(tls_key, boost::asio::ssl::context::pem);
   }
#endif

   using node_type = psinode;
   node_type node(chainContext, system.get(), prover);
   node.set_producer_id(producer);
   node.load_producers();

   // The callback is *not* posted to chainContext. It can run concurrently.
   node.chain().onChangeRunQueue([&] { runQueue.notify(); });

   auto realtimeBus   = std::make_shared<veritrie::RealtimeEventBus>(1024);
   auto commitSeq     = std::make_shared<std::atomic<std::uint64_t>>(0);
   auto prevRevMutex  = std::make_shared<std::mutex>();
   auto prevRevPtr    = std::make_shared<ConstRevisionPtr>(system->sharedDatabase.getHead());
   auto archiveRing   = std::make_shared<std::deque<std::pair<BlockNum, ConstRevisionPtr>>>();
   auto archiveMutex  = std::make_shared<std::mutex>();

   node.chain().onCommit(
       [sharedState, node_mode, anchor_interval, db_dax_archive, realtimeBus, commitSeq,
        prevRevMutex, prevRevPtr, archiveRing, archiveMutex](BlockHeaderState* state)
       {
          if (!state || !state->revision)
             return;
          const auto seq = commitSeq->fetch_add(1, std::memory_order_relaxed) + 1;
          const bool emit_checkpoint =
              (node_mode == veritrie::NodeExecutionMode::Bft) ||
              (node_mode == veritrie::NodeExecutionMode::Anchor && anchor_interval > 0 &&
               (seq % anchor_interval) == 0);
          const bool has_subscribers = realtimeBus->subscriber_count() > 0;

          ConstRevisionPtr prevRev;
          {
             std::lock_guard lk{*prevRevMutex};
             prevRev     = *prevRevPtr;
             *prevRevPtr = state->revision;
          }

          ConstRevisionPtr archiveCandidate;
          BlockNum         archiveBlockNum = 0;
          if (!db_dax_archive.empty())
          {
             std::lock_guard lk{*archiveMutex};
             archiveRing->emplace_back(state->info.header.blockNum, state->revision);
             while (archiveRing->size() > 256)
                archiveRing->pop_front();
             if (emit_checkpoint && !archiveRing->empty() &&
                 archiveRing->front().first + 100 <= state->info.header.blockNum)
             {
                archiveBlockNum  = archiveRing->front().first;
                archiveCandidate = archiveRing->front().second;
                archiveRing->pop_front();
             }
          }

          if (!has_subscribers && !emit_checkpoint && !archiveCandidate)
             return;

          auto          sys = sharedState->getSystemContext();
          psio::finally returnSys{[&]() { sharedState->addSystemContext(std::move(sys)); }};

          veritrie::BlockHeaderAnchor anchor{
              .block_num = state->info.header.blockNum,
              .block_id  = veritrie::bytes_to_hex(
                  {reinterpret_cast<const std::byte*>(state->info.blockId.data()),
                   state->info.blockId.size()}),
              .producer = state->info.header.producer.str(),
          };

          std::optional<veritrie::AnchoredDiffProof> diffOpt;
          if (has_subscribers && prevRev)
             diffOpt = sys->sharedDatabase.proveDiff(prevRev, state->revision, DbId::service, anchor,
                                                     true);

          if (diffOpt && !diffOpt->proof.mutations.empty())
          {
             const std::string stateRootHex =
                 veritrie::checksum_to_hex(diffOpt->anchor.state_root);
             const std::string diffJson = veritrie::anchored_diff_proof_to_json(*diffOpt);

             struct TableBucket
             {
                std::uint64_t       account = 0;
                std::uint16_t       table   = 0;
                veritrie::ChangeSet changes;
             };
             std::map<std::pair<std::uint64_t, std::uint16_t>, TableBucket> buckets;
             for (const auto& mut : diffOpt->proof.mutations)
             {
                if (mut.key.size() < 11 || mut.key[10] != std::byte{0})
                   continue;
                std::uint64_t accRaw = 0;
                for (std::size_t i = 0; i < 8; ++i)
                   accRaw = (accRaw << 8) | std::to_integer<std::uint8_t>(mut.key[i]);
                const std::uint16_t tableNum = static_cast<std::uint16_t>(
                    (std::to_integer<std::uint16_t>(mut.key[8]) << 8) |
                    std::to_integer<std::uint16_t>(mut.key[9]));
                auto [it, _] = buckets.try_emplace(
                    std::pair{accRaw, tableNum},
                    TableBucket{.account = accRaw, .table = tableNum, .changes = {}});
                it->second.changes.on_write(
                    std::span<const std::byte>(mut.key.data() + 11, mut.key.size() - 11));
             }

             if (!buckets.empty())
             {
                Database db{sys->sharedDatabase, state->revision};
                auto     rs = db.startRead();
                std::map<std::uint64_t, std::optional<ServiceSchema>> schemaCache;
                for (const auto& [keyPair, bucket] : buckets)
                {
                   const AccountNumber svcAcc{bucket.account};
                   auto                sIt = schemaCache.find(bucket.account);
                   if (sIt == schemaCache.end())
                   {
                      sIt = schemaCache
                                .emplace(bucket.account, loadServiceSchema(db, svcAcc))
                                .first;
                   }
                   std::string tableName = sIt->second
                                               ? resolveServiceTableName(*sIt->second, bucket.table)
                                               : std::to_string(bucket.table);
                   realtimeBus->publish_commit(state->info.header.blockNum, svcAcc.str(),
                                               std::move(tableName), bucket.changes, stateRootHex,
                                               diffJson);
                }
             }
          }

          if (archiveCandidate)
          {
             try
             {
                const auto extPath = std::filesystem::path(db_dax_archive) /
                                     ("block_" + std::to_string(archiveBlockNum) + ".dax");
                sys->sharedDatabase.archiveFinalizedExtent(archiveCandidate, DbId::service, extPath,
                                                           archiveBlockNum, archiveBlockNum,
                                                           state->info.header.blockNum);
                PSIBASE_LOG(psibase::loggers::generic::get(), info)
                    << "Archived finalized DAX extent block=" << archiveBlockNum
                    << " head=" << state->info.header.blockNum << " path=" << extPath.string();
             }
             catch (const std::exception& e)
             {
                PSIBASE_LOG(psibase::loggers::generic::get(), warning)
                    << "DAX extent archival skipped for block=" << archiveBlockNum << ": "
                    << e.what();
             }
          }

          if (emit_checkpoint)
          {
             const auto root =
                 diffOpt ? diffOpt->anchor.state_root
                         : sys->sharedDatabase.computeStateRoot(state->revision, DbId::service);
             const auto hex = veritrie::checksum_to_hex(root);
             PSIBASE_LOG(psibase::loggers::generic::get(), info)
                 << "Anchored Merkle checkpoint mode=" << veritrie::node_mode_to_string(node_mode)
                 << " commit=" << seq << " block=" << state->info.header.blockNum
                 << " state_root=" << hex;
          }
       });

   // This needs to be declared so the host config change handler can reference it,
   // but we can't safely start any threads until after all the node state
   // is initialized.
   WasmThreadPool tpool{runQueue, 0};

   ShutdownTimer shutdownTimer;

   // Used for outgoing connections
   boost::asio::ip::tcp::resolver resolver(chainContext);

   node.chain().onValidateHostConfig(
       [](std::span<const char> value)
       {
          auto view   = psio::view<const HostConfigRow>(value);
          auto config = psio::convert_from_json<PsinodeConfig>(view.config().unpack());
       });
   node.chain().onChangeHostConfig(
       [&chainContext, &node, &db_path, &runResult, &http_config, &http_timeout, &service_threads,
        &tpool, &tls_cert, &tls_key, &root_ca, &pkcs11_modules, &system, setPKCS11Libs]
       {
          boost::asio::post(
              chainContext,
              [&chainContext, &node, &db_path, &runResult, &http_config, &http_timeout,
               &service_threads, &tpool, &tls_cert, &tls_key, &root_ca, &pkcs11_modules, &system,
               setPKCS11Libs]
              {
                 auto writer = system->sharedDatabase.createWriter();
                 auto row    = system->sharedDatabase.kvGetSubjective(
                     *writer, HostConfigRow::db, psio::convert_to_key(hostConfigKey()));
                 auto hostConfig = psio::from_frac<HostConfigRow>(row.value());
                 auto combinedConfig =
                     psio::convert_from_json<PsinodeCombinedConfig>(hostConfig.config);
                 auto& config = combinedConfig.host;

                 setPKCS11Libs(config.pkcs11_modules);
                 node.set_producer_id(config.producer);
                 pkcs11_modules  = config.pkcs11_modules;
                 http_timeout    = config.http_timeout;
                 service_threads = config.service_threads;
#ifdef PSIBASE_ENABLE_SSL
                 tls_cert = config.tls.certificate;
                 tls_key  = config.tls.key;
                 root_ca  = config.tls.trustfiles;
#endif
                 loggers::configure(config.loggers);
                 {
                    std::lock_guard l{http_config->mutex};
                    http_config->listen          = config.listen;
                    http_config->idle_timeout_us = http_timeout.duration.count();
                 }
                 tpool.setNumThreads(service_threads);
                 {
                    auto       path = std::filesystem::path(db_path) / "config";
                    ConfigFile file{config_options};
                    {
                       std::ifstream in(path);
                       file.parse(in);
                    }
                    to_config(combinedConfig, file);
                    {
                       std::ofstream out(path);
                       file.write(out);
                    }
                    runResult.configChanged = true;
                 }
              });
       });

   node.chain().onChangeShutdown(
       [&chainContext, &node, &system, &http_config, &shutdownTimer, &runResult, &server_work]
       {
          boost::asio::post(
              chainContext,
              [&chainContext, &node, &system, &http_config, &shutdownTimer, &runResult,
               &server_work]
              {
                 auto writer = system->sharedDatabase.createWriter();
                 auto row    = system->sharedDatabase.kvGetSubjective(
                     *writer, PendingShutdownRow::db, psio::convert_to_key(pendingShutdownKey()));
                 if (!row)
                    return;
                 auto shutdown  = psio::from_frac<PendingShutdownRow>(row.value());
                 runResult.args = psio::convert_from_json<ShutdownArgs>(shutdown.args);

                 shutdownTimer.setDeadline(chainContext, runResult.args->deadline);

                 atomic_set_field(http_config->status,
                                  [](auto& status) { status.shutdown = true; });
                 boost::asio::use_service<http::server_service>(
                     static_cast<boost::asio::execution_context&>(chainContext))
                     .async_close(runResult.args->restart.has_value(),
                                  [&chainContext, &server_work]()
                                  {
                                     boost::asio::post(chainContext,
                                                       [&server_work]() { server_work.reset(); });
                                  });
                 node.consensus().async_shutdown();
              });
       });

   auto stop_threads =
       psio::finally{[&chainContext, &tpool]
                     {
                        tpool.setNumThreads(0);
                        auto& ectx = static_cast<boost::asio::execution_context&>(chainContext);
                        if (boost::asio::has_service<http::server_service>(ectx))
                           boost::asio::use_service<http::server_service>(ectx).stop();
                     }};

   if (!listen.empty())
   {
      // TODO: command-line options
      http_config->num_threads      = 4;
      http_config->max_request_size = 20 * 1024 * 1024;
      http_config->idle_timeout_us  = http_timeout.duration.count();
      http_config->listen           = listen;
      http_config->status           = http::http_status{
          .slow = system->sharedDatabase.isSlow(), .startup = 1, .needgenesis = 1};

      http_config->push_boot_async =
          [&chainContext, &node](std::vector<char>               packed_signed_transactions,
                                 http::push_transaction_callback callback)
      {
         boost::asio::post(chainContext,
                           [&node, callback = std::move(callback),
                            transactions = psio::from_frac<std::vector<SignedTransaction>>(
                                packed_signed_transactions)] mutable
                           {
                              TransactionTrace trace;
                              try
                              {
                                 node.push_boot(std::move(transactions), trace);
                              }
                              RETHROW_BAD_ALLOC
                              catch (std::exception& e)
                              {
                                 callback(e.what());
                                 return;
                              }
                              callback(std::move(trace));
                           });
      };

      http_config->get_perf = [sharedState](auto callback)
      {
         callback(
             [result = get_perf(*sharedState)]() mutable
             {
                std::vector<char>   json;
                psio::vector_stream stream(json);
                to_json(result, stream);
                return json;
             });
      };

      http_config->get_metrics = [sharedState](auto callback)
      {
         callback(
             [result = get_perf(*sharedState)]() mutable
             {
                std::vector<char>   data;
                psio::vector_stream stream(data);
                to_openmetrics_text(result, stream);
                return data;
             });
      };

      http_config->get_keys = [&chainContext, &prover](auto callback)
      {
         boost::asio::post(chainContext,
                           [&prover, callback = std::move(callback)]()
                           {
                              std::vector<Claim> result;
                              prover->get(result);
                              callback(
                                  [result = std::move(result)]() mutable
                                  {
                                     std::vector<char>   json;
                                     psio::vector_stream stream(json);
                                     to_json(result, stream);
                                     return json;
                                  });
                           });
      };

      http_config->new_key = [&chainContext, &node, &prover, &db_path, &runResult, getPKCS11Slot](
                                 std::vector<char> json, auto callback)
      {
         json.push_back('\0');
         psio::json_token_stream stream(json.data());
         auto                    key = psio::from_json<NewKeyRequest>(stream);
         if (key.service.str() != "verify-sig")
         {
            throw std::runtime_error("Not implemented for native signing: " + key.service.str());
         }
         boost::asio::post(
             chainContext,
             [&node, &prover, &db_path, &runResult, getPKCS11Slot, callback = std::move(callback),
              key = std::move(key)]() mutable
             {
                try
                {
                   std::shared_ptr<Prover> result;
                   bool                    storeConfig = true;
                   if (!key.device.empty())
                   {
                      auto [lib, slot, sessions] = getPKCS11Slot(key.device);
                      auto pos                   = sessions->find(slot);
                      check(pos != sessions->end(), "Device locked");
                      if (key.rawData)
                      {
                         result = std::make_shared<PKCS11Prover>(pos->second.session, key.service,
                                                                 *key.rawData);
                      }
                      else
                      {
                         result = std::make_shared<PKCS11Prover>(pos->second.session, key.service);
                      }
                      pos->second.sessionProver->add(result);
                      node.on_key_update();
                      storeConfig = false;
                   }
                   else if (key.service == AccountNumber{"verify-sig"})
                   {
                      if (key.rawData)
                      {
                         result = std::make_shared<OpenSSLProver>(key.service, *key.rawData);
                      }
                      else
                      {
                         result = std::make_shared<OpenSSLProver>(key.service);
                      }
                   }
                   else
                   {
                      check(false,
                            "should not get here, because service should have been checked "
                            "already");
                   }
                   std::vector<Claim> claim;
                   result->get(claim);
                   // Check for duplicates
                   if (storeConfig)
                   {
                      std::vector<Claim> existing;
                      prover->get(existing);
                      if (claim.empty() || std::ranges::find(existing, claim[0]) != existing.end())
                      {
                         storeConfig = false;
                      }
                   }
                   if (storeConfig)
                   {
                      prover->add(std::move(result));

                      auto       path = std::filesystem::path(db_path) / "config";
                      ConfigFile file{config_options};
                      {
                         std::ifstream in(path);
                         file.parse(in);
                      }
                      std::vector<ClaimKey> allKeys;
                      prover->get(allKeys);
                      std::vector<std::string> stringKeys;
                      for (const auto& k : allKeys)
                      {
                         stringKeys.push_back(psio::convert_to_json(k));
                      }
                      file.set(
                          "", "key", stringKeys, [](std::string_view s) { return std::string(s); },
                          "");
                      {
                         std::ofstream out(path);
                         file.write(out, true);
                      }
                      node.on_key_update();
                      runResult.keysChanged = true;
                   }
                   callback(
                       [result = std::move(claim)]() mutable
                       {
                          std::vector<char>   json;
                          psio::vector_stream stream(json);
                          to_json(result, stream);
                          return json;
                       });
                }
                catch (std::exception& e)
                {
                   callback(e.what());
                }
             });
      };

      http_config->unlock_keyring = [&chainContext, &node, loadSessionKeys, getPKCS11Slot,
                                     &secrets](std::vector<char> json, auto callback)
      {
         json.push_back('\0');
         psio::json_token_stream stream(json.data());
         auto                    pin = psio::from_json<UnlockKeyringRequest>(stream);
         boost::asio::post(chainContext,
                           [&node, getPKCS11Slot, &secrets, loadSessionKeys,
                            callback = std::move(callback), pin = std::move(pin)]() mutable
                           {
                              try
                              {
                                 auto [lib, slot, sessions] = getPKCS11Slot(pin.device);
                                 auto pos = sessions->try_emplace(slot, lib, slot).first;
                                 pos->second->Login(pin.pin);
                                 loadSessionKeys(pos->second);
                                 node.on_key_update();
                                 UnlockKeyringRow row{
                                     .device = pkcs11::makeURI(lib->GetTokenInfo(slot)),
                                     .pin    = std::move(pin.pin)};
                                 secrets.put(pkcs11TokenKey(row.device), psio::to_frac(row));
                                 callback(std::nullopt);
                              }
                              catch (std::exception& e)
                              {
                                 callback(e.what());
                              }
                           });
      };

      http_config->lock_keyring =
          [&chainContext, getPKCS11Slot, &secrets](std::vector<char> json, auto callback)
      {
         json.push_back('\0');
         psio::json_token_stream stream(json.data());
         auto                    id = psio::from_json<LockKeyringRequest>(stream);
         boost::asio::post(
             chainContext,
             [getPKCS11Slot, &secrets, callback = std::move(callback), id = std::move(id)]() mutable
             {
                try
                {
                   auto [lib, slot, sessions] = getPKCS11Slot(id.device);
                   auto pos                   = sessions->find(slot);
                   check(pos != sessions->end(), "Not logged in");
                   pos->second->Logout();
                   pos->second.clear();
                   secrets.remove(pkcs11TokenKey(lib->GetTokenInfo(slot)));
                   callback(std::nullopt);
                }
                catch (std::exception& e)
                {
                   callback(e.what());
                }
             });
      };

      http_config->get_pkcs11_tokens = [&chainContext, &pkcs11Libs](auto callback)
      {
         boost::asio::post(chainContext,
                           [&pkcs11Libs, callback = std::move(callback)]() mutable
                           {
                              try
                              {
                                 std::vector<PKCS11TokenInfo> result;
                                 for (const auto& [k, v] : pkcs11Libs)
                                 {
                                    const auto& [lib, sessions] = v;
                                    for (const auto& slot : lib->GetSlotList(true))
                                    {
                                       auto tinfo = lib->GetTokenInfo(slot);
                                       // We don't provide initialization, so skip uninitialized
                                       // tokens.
                                       if (!(tinfo.flags & pkcs11::token_initialized))
                                          continue;
                                       std::string_view label = pkcs11::getString(tinfo.label);
                                       std::string      id    = pkcs11::makeURI(tinfo);
                                       auto             session_pos = sessions.find(slot);
                                       bool             unlocked =
                                           session_pos != sessions.end() &&
                                           session_pos->second->GetSessionInfo().state ==
                                               pkcs11::state_t::rw_user_functions;
                                       result.push_back({.name     = std::string(label),
                                                         .id       = std::move(id),
                                                         .unlocked = unlocked});
                                    }
                                 }
                                 callback(
                                     [result = std::move(result)]() mutable
                                     {
                                        std::vector<char>   json;
                                        psio::vector_stream stream(json);
                                        to_json(result, stream);
                                        return json;
                                     });
                              }
                              catch (std::exception& e)
                              {
                                 callback(e.what());
                              }
                           });
      };

      http_config->get_state_proof = [sharedState](std::vector<char> json, auto callback)
      {
         try
         {
            json.push_back('\0');
            psio::json_token_stream stream(json.data());
            auto                    req = psio::from_json<StateProofRequest>(stream);

            DbId targetDb = DbId::service;
            if (req.db == "service" || req.db.empty())
               targetDb = DbId::service;
            else if (req.db == "native")
               targetDb = DbId::native;
            else
               throw std::runtime_error("Unsupported db (expected 'service' or 'native')");

            auto decode_opt_bytes =
                [](const std::optional<std::string>& hex,
                   const std::optional<std::string>& utf8,
                   const char*                       field_label) -> std::optional<std::vector<std::byte>>
            {
               if (hex.has_value())
               {
                  if (hex->empty())
                     return std::vector<std::byte>{};
                  auto decoded = veritrie::hex_to_bytes(*hex);
                  if (!decoded)
                     throw std::runtime_error(std::string("Invalid ") + field_label + "Hex");
                  return decoded;
               }
               if (utf8.has_value())
               {
                  std::vector<std::byte> out(utf8->size());
                  if (!out.empty())
                     std::memcpy(out.data(), utf8->data(), out.size());
                  return out;
               }
               return std::nullopt;
            };

            const bool hasRangeBounds =
                req.lowerKeyHex.has_value() || req.lowerKeyUtf8.has_value() ||
                req.upperKeyHex.has_value() || req.upperKeyUtf8.has_value();
            const bool isRange = req.range.value_or(false) || hasRangeBounds ||
                                 (!req.keyHex.has_value() && !req.keyUtf8.has_value() &&
                                  (req.prefixHex.has_value() || req.prefixUtf8.has_value()));

            auto          system = sharedState->getSystemContext();
            psio::finally returnSystem{[&]() { sharedState->addSystemContext(std::move(system)); }};

            auto rev = system->sharedDatabase.getHead();
            std::optional<StatusRow> status;
            {
               Database db{system->sharedDatabase, rev};
               auto     session = db.startRead();
               status           = db.kvGet<StatusRow>(DbId::native, statusKey());
            }

            veritrie::BlockHeaderAnchor anchor{};
            if (status && status->head)
            {
               anchor.block_num = status->head->header.blockNum;
               anchor.block_id  = veritrie::bytes_to_hex(
                   {reinterpret_cast<const std::byte*>(status->head->blockId.data()),
                    status->head->blockId.size()});
               anchor.producer = status->head->header.producer.str();
            }

            const bool  redact = req.redactValue.value_or(false);
            std::string body;
            if (isRange)
            {
               auto lowerOpt  = decode_opt_bytes(req.lowerKeyHex, req.lowerKeyUtf8, "lowerKey");
               auto upperOpt  = decode_opt_bytes(req.upperKeyHex, req.upperKeyUtf8, "upperKey");
               auto prefixOpt = decode_opt_bytes(req.prefixHex, req.prefixUtf8, "prefix");

               std::vector<std::byte> lowerKey = lowerOpt.value_or(std::vector<std::byte>{});
               std::vector<std::byte> upperKey = upperOpt.value_or(std::vector<std::byte>{});
               if (!lowerOpt && !upperOpt && prefixOpt)
               {
                  lowerKey = *prefixOpt;
                  upperKey = *prefixOpt;
                  while (!upperKey.empty() && upperKey.back() == std::byte{0xff})
                     upperKey.pop_back();
                  if (!upperKey.empty())
                  {
                     upperKey.back() = static_cast<std::byte>(
                         std::to_integer<std::uint8_t>(upperKey.back()) + 1);
                  }
               }

               auto rangeBundle = system->sharedDatabase.proveRange(
                   rev, targetDb, lowerKey, upperKey, static_cast<std::size_t>(req.limit.value_or(0)),
                   std::move(anchor), redact);
               body = veritrie::anchored_range_proof_to_json(rangeBundle);
            }
            else
            {
               auto targetKey = decode_opt_bytes(req.keyHex, req.keyUtf8, "key");
               if (!targetKey)
                  throw std::runtime_error("keyHex or keyUtf8 is required");
               auto bundle = system->sharedDatabase.proveState(
                   rev, targetDb, *targetKey, std::move(anchor), redact);
               body = veritrie::anchored_proof_to_json(bundle);
            }

            callback(
                [body = std::move(body)]() mutable
                { return std::vector<char>(body.begin(), body.end()); });
         }
         catch (std::exception& e)
         {
            callback(e.what());
         }
      };

      http_config->get_realtime_sse = [realtimeBus, &chainContext](std::vector<char> json, auto callback)
      {
         try
         {
            json.push_back('\0');
            psio::json_token_stream stream(json.data());
            auto                    req = psio::from_json<RealtimeSseRequest>(stream);

            std::optional<std::uint64_t> header_last_id;
            if (!req.lastEventId.empty())
            {
               std::uint64_t parsedId = 0;
               auto [ptr, ec]         = std::from_chars(
                   req.lastEventId.data(), req.lastEventId.data() + req.lastEventId.size(), parsedId);
               if (ec != std::errc() || ptr != req.lastEventId.data() + req.lastEventId.size())
                  throw std::runtime_error("{\"ok\":false,\"error\":\"Invalid Last-Event-ID header\"}");
               header_last_id = parsedId;
            }

            auto filter = veritrie::parse_realtime_query(req.target, header_last_id);
            if (!filter)
               throw std::runtime_error(
                   "{\"ok\":false,\"error\":\"Invalid SSE query (service and table required)\"}");

            auto                waitMsOpt = parseQueryParamU64(req.target, "waitMs");
            const std::uint64_t waitMs    = waitMsOpt ? std::min<std::uint64_t>(*waitMsOpt, 30000) : 0;

            auto events = realtimeBus->poll_since(*filter);
            if (!events.empty() || waitMs == 0)
            {
               std::string body = ": connected\n\n";
               for (const auto& ev : events)
                  body += veritrie::format_sse_frame(ev, filter->include_proof);

               callback(
                   [body = std::move(body)]() mutable
                   { return std::vector<char>(body.begin(), body.end()); });
               return;
            }

            boost::asio::post(
                chainContext,
                [realtimeBus, &chainContext, filter = std::move(*filter), waitMs,
                 callback = std::move(callback)]() mutable
                {
                   struct SseWaitState : std::enable_shared_from_this<SseWaitState>
                   {
                      boost::asio::steady_timer        timer;
                      veritrie::SubscriptionHandle     sub;
                      std::atomic<bool>                completed{false};
                      bool                             includeProof = false;
                      std::decay_t<decltype(callback)> cb;

                      SseWaitState(boost::asio::io_context&         ctx,
                                   bool                             incProof,
                                   std::decay_t<decltype(callback)> callbackFn)
                          : timer(ctx), includeProof(incProof), cb(std::move(callbackFn))
                      {
                      }
                   };

                   auto state = std::make_shared<SseWaitState>(
                       chainContext, filter.include_proof, std::move(callback));
                   std::weak_ptr<SseWaitState> weak = state;

                   state->sub = realtimeBus->subscribe(
                       filter,
                       [weak, &chainContext](const veritrie::TableChangeEvent& ev)
                       {
                          auto s = weak.lock();
                          if (!s || s->completed.exchange(true, std::memory_order_acq_rel))
                             return;
                          std::string body =
                              ": connected\n\n" + veritrie::format_sse_frame(ev, s->includeProof);
                          boost::asio::post(
                              chainContext,
                              [s = std::move(s), body = std::move(body)]() mutable
                              {
                                 s->timer.cancel();
                                 s->sub.cancel();
                                 s->cb(
                                     [body = std::move(body)]() mutable
                                     { return std::vector<char>(body.begin(), body.end()); });
                              });
                       });

                   if (auto missed = realtimeBus->poll_since(filter); !missed.empty())
                   {
                      if (!state->completed.exchange(true, std::memory_order_acq_rel))
                      {
                         state->sub.cancel();
                         std::string body = ": connected\n\n";
                         for (const auto& ev : missed)
                            body += veritrie::format_sse_frame(ev, state->includeProof);
                         state->cb(
                             [body = std::move(body)]() mutable
                             { return std::vector<char>(body.begin(), body.end()); });
                      }
                      return;
                   }

                   state->timer.expires_after(std::chrono::milliseconds(waitMs));
                   state->timer.async_wait(
                       [state](const boost::system::error_code&)
                       {
                          if (!state->completed.exchange(true, std::memory_order_acq_rel))
                          {
                             state->sub.cancel();
                             std::string body = ": connected\n: heartbeat\n\n";
                             state->cb(
                                 [body = std::move(body)]() mutable
                                 { return std::vector<char>(body.begin(), body.end()); });
                          }
                       });
                });
         }
         catch (std::exception& e)
         {
            callback(e.what());
         }
      };

      struct PreviewPoolOwner
      {
         veritrie::SegmentAllocator sal;
         veritrie::CowArt           art;
         veritrie::PinnedStatePool  pool;

         explicit PreviewPoolOwner(const std::filesystem::path& scratchDir)
             : sal(scratchDir, veritrie::SalConfig{.segment_bytes = 256 * 1024}),
               art(sal),
               pool(veritrie::PinnedPoolConfig{
                   .arena_capacity_bytes      = 64 * 1024,
                   .max_standard_handles      = 256,
                   .max_exit_critical_handles = 64,
                   .max_cached_arenas         = 256,
               })
         {
         }
      };
      auto previewPool = std::make_shared<PreviewPoolOwner>(
          std::filesystem::path(db_path) / ".preview_sal");

      http_config->preview_action_gateway =
          [sharedState, previewPool](std::vector<char> json, auto callback)
      {
         try
         {
            json.push_back('\0');
            psio::json_token_stream stream(json.data());
            auto                    env   = psio::from_json<ActionGatewayEnvelope>(stream);
            auto                    route = parsePreviewGatewayPath(env.target);
            if (!route)
            {
               callback(veritrie::format_action_revert_json(
                   "unknown", "unknown", "Invalid preview gateway path"));
               return;
            }

            const AccountNumber serviceAcc{route->service};
            if (serviceAcc == AccountNumber{} || serviceAcc.str() != route->service)
            {
               callback(veritrie::format_action_revert_json(
                   route->service, route->method, "Invalid target service account"));
               return;
            }

            AccountNumber senderAcc = serviceAcc;
            if (!env.account.empty())
            {
               senderAcc = AccountNumber{env.account};
               if (senderAcc == AccountNumber{} || senderAcc.str() != env.account)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Invalid X-Psibase-Account header"));
                  return;
               }
            }

            const auto priority = classifyStreamPriority(route->service, route->method);
            std::optional<veritrie::PinnedStateHandle> handle;
            try
            {
               handle.emplace(
                   previewPool->pool.acquire(previewPool->art, veritrie::ArtRoot{}, priority));
            }
            catch (const veritrie::PinnedQuotaExceeded&)
            {
               if (priority == veritrie::StreamPriority::ExitCritical)
               {
                  previewPool->pool.evict_standard_under_pressure(4);
                  handle.emplace(
                      previewPool->pool.acquire(previewPool->art, veritrie::ArtRoot{}, priority));
               }
               else
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method,
                      "Preview pool saturated; retry or prioritize ExitCritical action"));
                  return;
               }
            }
            psio::finally abortHandle{[&]()
                                      {
                                         if (handle)
                                            handle->abort();
                                      }};

            Action act{
                .sender  = senderAcc,
                .service = serviceAcc,
                .method  = MethodNumber{route->method},
                .rawData = {},
            };

            auto          system = sharedState->getSystemContext();
            psio::finally returnSystem{[&]() { sharedState->addSystemContext(std::move(system)); }};

            auto rev = system->sharedDatabase.getHead();
            {
               Database db{system->sharedDatabase, rev};
               auto     session = db.startRead();
               auto     code    = db.kvGet<CodeRow>(CodeRow::db, codeKey(serviceAcc));
               if (!code)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Target service account not found"));
                  return;
               }
               auto schema = loadServiceSchema(db, serviceAcc);
               if (!schema)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Service schema not found in packages registry"));
                  return;
               }
               auto actIt = schema->actions.find(route->method);
               if (actIt == schema->actions.end())
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Action method not found in service schema"));
                  return;
               }
               psio::schema_types::CompiledSchema cschema{
                   schema->types, psibase_types(), {&actIt->second.params}};
               const auto* resolved = actIt->second.params.resolve(schema->types);
               const auto* cty      = resolved ? cschema.get(resolved) : nullptr;
               if (!cty)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Failed to compile action parameter schema"));
                  return;
               }
               psio::json::any bodyVal = env.body.get_if<psio::json::null_t>()
                                             ? psio::json::any{psio::json::any_object{}}
                                             : env.body;
               psio::vector_stream vs{act.rawData};
               psio::schema_types::to_frac(*cty, bodyVal, vs, cschema.builtin);
            }

            // Record speculative preview key in bounded mmap arena (quota-checked, O(1) abort)
            const std::string arenaKey = route->service + "/" + route->method;
            handle->put({reinterpret_cast<const std::byte*>(arenaKey.data()), arenaKey.size()},
                        {reinterpret_cast<const std::byte*>(act.rawData.data()),
                         act.rawData.size()});

            // Non-mutating speculative Wasm execution (enableUndo=true, commit=false)
            BlockContext previewBc{*system, rev, system->sharedDatabase.createWriter(), true};
            previewBc.start(previewBc.getHeadBlockTime() + Seconds(1));
            Transaction trx;
            trx.tapos.expiration =
                std::chrono::time_point_cast<Seconds>(previewBc.current.header.time) + Seconds(10);
            trx.tapos.flags = Tapos::do_not_broadcast_flag;
            trx.actions.push_back(act);
            SignedTransaction strx{.transaction = std::move(trx)};
            TransactionTrace  trace;
            try
            {
               previewBc.exec(strx, trace, std::nullopt, true, false);
            }
            catch (const std::exception& e)
            {
               callback(veritrie::format_action_revert_json(
                   route->service, route->method, trace.error.value_or(std::string(e.what()))));
               return;
            }
            if (trace.error)
            {
               callback(veritrie::format_action_revert_json(
                   route->service, route->method, *trace.error));
               return;
            }

            const std::string canonicalIntent =
                "{\"version\":\"muabase.intent.v1\",\"service\":" + toJsonString(route->service) +
                ",\"method\":" + toJsonString(route->method) +
                ",\"account\":" + toJsonString(senderAcc.str()) +
                ",\"rawDataHex\":" +
                toJsonString(veritrie::bytes_to_hex(
                    {reinterpret_cast<const std::byte*>(act.rawData.data()),
                     act.rawData.size()})) +
                "}";
            const auto intentDigest = sha256(canonicalIntent.data(), canonicalIntent.size());
            const auto intentHashHex = veritrie::bytes_to_hex(
                {reinterpret_cast<const std::byte*>(intentDigest.data()), intentDigest.size()});

            std::string ok_body =
                "{\"ok\":true,\"status\":200,\"version\":\"muabase.intent.v1\",\"preview\":true,"
                "\"service\":" +
                toJsonString(route->service) + ",\"method\":" + toJsonString(route->method) +
                ",\"account\":" + toJsonString(senderAcc.str()) + ",\"priority\":" +
                toJsonString(priority == veritrie::StreamPriority::ExitCritical ? "exit_critical"
                                                                                : "standard") +
                ",\"intentHash\":" + toJsonString(intentHashHex) + "}";
            callback(
                [ok_body = std::move(ok_body)]() mutable
                { return std::vector<char>(ok_body.begin(), ok_body.end()); });
         }
         catch (const std::exception& e)
         {
            callback(veritrie::format_action_revert_json("gateway", "preview", e.what()));
         }
      };

      http_config->dispatch_action_gateway =
          [sharedState, &chainContext, &node, node_mode](std::vector<char> json, auto callback)
      {
         try
         {
            json.push_back('\0');
            psio::json_token_stream stream(json.data());
            auto                    env   = psio::from_json<ActionGatewayEnvelope>(stream);
            auto                    route = veritrie::parse_action_gateway_path(env.target);
            if (!route)
            {
               callback(veritrie::format_action_revert_json(
                   "unknown", "unknown", "Invalid action gateway path"));
               return;
            }
            if (node_mode != veritrie::NodeExecutionMode::Standalone)
            {
               callback(veritrie::format_action_revert_json(
                   route->service, route->method,
                   "Unsigned gateway dispatch is disabled in anchor/bft mode; use "
                   "/api/<service>/preview/<method> for IntentPreview or submit a signed "
                   "transaction"));
               return;
            }

            const AccountNumber serviceAcc{route->service};
            if (serviceAcc == AccountNumber{} || serviceAcc.str() != route->service)
            {
               callback(veritrie::format_action_revert_json(
                   route->service, route->method, "Invalid target service account"));
               return;
            }

            AccountNumber senderAcc = serviceAcc;
            if (!env.account.empty())
            {
               senderAcc = AccountNumber{env.account};
               if (senderAcc == AccountNumber{} || senderAcc.str() != env.account)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Invalid X-Psibase-Account header"));
                  return;
               }
            }

            Action act{
                .sender  = senderAcc,
                .service = serviceAcc,
                .method  = MethodNumber{route->method},
                .rawData = {},
            };
            if (act.method == MethodNumber{} || act.method.str() != route->method)
            {
               callback(veritrie::format_action_revert_json(
                   route->service, route->method, "Invalid action method name"));
               return;
            }

            {
               auto          system = sharedState->getSystemContext();
               psio::finally returnSystem{[&]() { sharedState->addSystemContext(std::move(system)); }};

               auto     rev = system->sharedDatabase.getHead();
               Database db{system->sharedDatabase, rev};
               auto     session = db.startRead();
               auto     code    = db.kvGet<CodeRow>(CodeRow::db, codeKey(serviceAcc));
               if (!code)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Target service account not found"));
                  return;
               }

               auto schema = loadServiceSchema(db, serviceAcc);
               if (!schema)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Service schema not found in packages registry"));
                  return;
               }

               auto actIt = schema->actions.find(route->method);
               if (actIt == schema->actions.end())
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Action method not found in service schema"));
                  return;
               }

               psio::schema_types::CompiledSchema cschema{
                   schema->types, psibase_types(), {&actIt->second.params}};
               const auto* resolved = actIt->second.params.resolve(schema->types);
               const auto* cty      = resolved ? cschema.get(resolved) : nullptr;
               if (!cty)
               {
                  callback(veritrie::format_action_revert_json(
                      route->service, route->method, "Failed to compile action parameter schema"));
                  return;
               }

               psio::json::any bodyVal = env.body.get_if<psio::json::null_t>()
                                             ? psio::json::any{psio::json::any_object{}}
                                             : env.body;
               psio::vector_stream vs{act.rawData};
               psio::schema_types::to_frac(*cty, bodyVal, vs, cschema.builtin);
            }

            boost::asio::post(
                chainContext,
                [&node, route = *route, senderStr = senderAcc.str(), act = std::move(act),
                 callback = std::move(callback)]() mutable
                {
                   auto* bc = node.chain().getBlockContext();
                   if (!bc || bc->needGenesisAction)
                   {
                      callback(veritrie::format_action_revert_json(
                          route.service, route.method,
                          "Node has no active block production context"));
                      return;
                   }

                   Transaction trx;
                   trx.tapos.expiration =
                       std::chrono::time_point_cast<Seconds>(bc->current.header.time) + Seconds(10);
                   if (bc->current.header.blockNum > 0)
                   {
                      std::memcpy(&trx.tapos.refBlockSuffix,
                                  bc->current.header.previous.data() +
                                      bc->current.header.previous.size() -
                                      sizeof(trx.tapos.refBlockSuffix),
                                  sizeof(trx.tapos.refBlockSuffix));
                      trx.tapos.refBlockIndex =
                          static_cast<std::uint8_t>((bc->current.header.blockNum - 1) & 0x7f);
                   }
                   trx.actions.push_back(std::move(act));

                   SignedTransaction strx{.transaction = std::move(trx)};
                   const auto        txId =
                       sha256(strx.transaction.data(), strx.transaction.size());
                   const auto txIdHex = veritrie::bytes_to_hex(
                       {reinterpret_cast<const std::byte*>(txId.data()), txId.size()});
                   TransactionTrace trace;
                   try
                   {
                      bc->pushTransaction(std::move(strx), trace, std::nullopt, true, true);
                   }
                   catch (const std::exception& e)
                   {
                      callback(veritrie::format_action_revert_json(
                          route.service, route.method, trace.error.value_or(std::string(e.what()))));
                      return;
                   }
                   if (trace.error)
                   {
                      callback(veritrie::format_action_revert_json(
                          route.service, route.method, *trace.error));
                      return;
                   }

                   std::string ok_body =
                       "{\"ok\":true,\"status\":200,\"service\":" + toJsonString(route.service) +
                       ",\"method\":" + toJsonString(route.method) +
                       ",\"account\":" + toJsonString(senderStr) +
                       ",\"blockNum\":" + std::to_string(bc->current.header.blockNum) +
                       ",\"transactionId\":" + toJsonString(txIdHex) + "}";
                   callback(
                       [ok_body = std::move(ok_body)]() mutable
                       { return std::vector<char>(ok_body.begin(), ok_body.end()); });
                });
         }
         catch (std::exception& e)
         {
            callback(veritrie::format_action_revert_json("gateway", "dispatch", e.what()));
         }
      };

      http_config->query_live_sql =
          [sharedState, public_tables](std::vector<char> json, auto callback)
      {
         try
         {
            json.push_back('\0');
            psio::json_token_stream stream(json.data());
            auto                    env     = psio::from_json<LiveSqlEnvelope>(stream);
            auto                    svcSlug = parseSqlGatewayService(env.target);
            if (!svcSlug)
            {
               callback("{\"ok\":false,\"status\":422,\"error\":\"Invalid SQL gateway path\"}");
               return;
            }

            std::string sqlText;
            if (const auto* s = env.body.get_if<std::string>())
            {
               sqlText = *s;
            }
            else if (const auto* obj = env.body.get_if<psio::json::any_object>())
            {
               for (const auto& entry : *obj)
               {
                  if (entry.key == "version")
                  {
                     const auto* v = entry.value.get_if<std::string>();
                     if (!v || *v != veritrie::kLiveSqlVersion)
                     {
                        callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                                 "\"error\":\"Unsupported live_sql protocol version\"}");
                        return;
                     }
                  }
                  else if (entry.key == "sql")
                  {
                     if (const auto* sv = entry.value.get_if<std::string>())
                        sqlText = *sv;
                  }
               }
            }
            if (sqlText.empty())
            {
               callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                        "\"error\":\"Request body must include non-empty sql string\"}");
               return;
            }

            auto parsed = veritrie::parse_live_sql(sqlText);
            if (!parsed.query)
            {
               callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                        "\"error\":" +
                        toJsonString(parsed.error) + "}");
               return;
            }
            if (!parsed.query->joins.empty())
            {
               callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                        "\"error\":\"Only single-source read-only SELECT or view() queries are supported\"}");
               return;
            }

            auto          system = sharedState->getSystemContext();
            psio::finally returnSystem{[&]() { sharedState->addSystemContext(std::move(system)); }};

            auto                rev    = system->sharedDatabase.getHead();
            const AccountNumber svcAcc{*svcSlug};
            const std::uint64_t offset = parsed.query->offset.value_or(0);
            const std::uint64_t limit =
                std::min<std::uint64_t>(parsed.query->limit.value_or(100), 1000);

            std::optional<ServiceSchema> schema;
            {
               Database db{system->sharedDatabase, rev};
               auto     session = db.startRead();
               schema           = loadServiceSchema(db, svcAcc);
            }
            if (!schema)
            {
               callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                        "\"error\":\"Service schema not found in packages registry\"}");
               return;
            }

            std::string              sourceLabel = parsed.query->source_name;
            std::vector<std::string> matchedRows;

            if (parsed.query->source_kind == veritrie::LiveSqlSourceKind::View)
            {
               AccountNumber callerAcc = svcAcc;
               if (!env.account.empty())
               {
                  callerAcc = AccountNumber{env.account};
                  if (callerAcc == AccountNumber{} || callerAcc.str() != env.account)
                  {
                     callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                              "\"error\":\"Invalid X-Psibase-Account header\"}");
                     return;
                  }
               }

               auto actIt = schema->actions.find(parsed.query->source_name);
               if (actIt == schema->actions.end() || !actIt->second.result)
               {
                  callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":" +
                           toJsonString("View function not found in service schema: " +
                                        parsed.query->source_name) +
                           "}");
                  return;
               }

               psio::schema_types::CompiledSchema cschema{
                   schema->types,
                   psibase_types(),
                   {&actIt->second.params, &*actIt->second.result}};
               const auto* paramResolved = actIt->second.params.resolve(schema->types);
               const auto* paramCty      = paramResolved ? cschema.get(paramResolved) : nullptr;
               const auto* resResolved   = actIt->second.result->resolve(schema->types);
               const auto* resCty        = resResolved ? cschema.get(resResolved) : nullptr;
               if (!paramCty || !resCty)
               {
                  callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":\"Failed to compile SQL view schema\"}");
                  return;
               }

               Action act{
                   .sender  = callerAcc,
                   .service = svcAcc,
                   .method  = MethodNumber{parsed.query->source_name},
                   .rawData = {},
               };
               psio::json::any     viewArgs = buildViewArgsJson(
                   schema->types, actIt->second.params, parsed.query->view_args);
               psio::vector_stream vs{act.rawData};
               psio::schema_types::to_frac(*paramCty, viewArgs, vs, cschema.builtin);

               BlockContext      viewBc{*system, rev};
               SignedTransaction trx;
               TransactionTrace  trace;
               auto&             atrace = trace.actionTraces.emplace_back();
               TransactionContext tc{viewBc, trx, trace, DbMode::rpc()};
               tc.execNonTrxAction(0, act, atrace);
               if (atrace.error)
               {
                  callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":" +
                           toJsonString(*atrace.error) + "}");
                  return;
               }

               std::vector<char>              retJsonVec;
               psio::vector_stream            retStream{retJsonVec};
               psio::schema_types::FracParser parser{
                   psio::FracStream{std::span<const char>{atrace.rawRetval}}, resCty,
                   cschema.builtin};
               psio::schema_types::to_json(parser, retStream);
               const std::string_view retView(retJsonVec.data(), retJsonVec.size());
               for (auto& rowJson : splitJsonArrayRows(retView))
               {
                  if (veritrie::matches_json_row(*parsed.query, rowJson))
                     matchedRows.push_back(std::move(rowJson));
               }
            }
            else
            {
               if (!schema->database)
               {
                  callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":\"Service database schema not found in packages registry\"}");
                  return;
               }

               const TableInfo* tableInfo = nullptr;
               if (auto dbIt = schema->database->find("service"); dbIt != schema->database->end())
               {
                  const auto& targetName = parsed.query->source_name;
                  const auto  suffix     = "::" + targetName;
                  for (const auto& t : dbIt->second)
                  {
                     const auto tName = t.str();
                     if (tName == targetName || (t.name && t.name->ends_with(suffix)))
                     {
                        tableInfo = &t;
                        break;
                     }
                  }
               }
               if (!tableInfo)
               {
                  callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":" +
                           toJsonString("Table not found in service schema: " +
                                        parsed.query->source_name) +
                           "}");
                  return;
               }

               sourceLabel = tableInfo->str();
               if (!isPublicSqlTable(public_tables, *svcSlug, sourceLabel, tableInfo->name))
               {
                  callback("{\"ok\":false,\"status\":403,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":" +
                           toJsonString("TableAccessGate: direct read of private table '" +
                                        sourceLabel +
                                        "' is denied; query an explicit #[view] or opt the table "
                                        "into --public-table") +
                           "}");
                  return;
               }

               psio::schema_types::CompiledSchema cschema{
                   schema->types, psibase_types(), {&tableInfo->type}};
               const auto* resolved = tableInfo->type.resolve(schema->types);
               const auto* cty      = resolved ? cschema.get(resolved) : nullptr;
               if (!cty)
               {
                  callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                           "\"error\":\"Failed to compile table row schema\"}");
                  return;
               }

               Database          db{system->sharedDatabase, rev};
               auto              session = db.startRead();
               const auto        prefix = psio::composite_key(svcAcc, tableInfo->table, std::uint8_t{0});
               std::vector<char> cursor = prefix;
               std::size_t       scanned = 0;
               constexpr std::size_t kMaxSqlScanRows = 65536;
               const bool            hasOrderBy      = !parsed.query->order_by.empty();

               while (scanned < kMaxSqlScanRows &&
                      (hasOrderBy || matchedRows.size() < offset + limit))
               {
                  auto kv = db.kvGreaterEqualRaw(
                      DbId::service, psio::input_stream{cursor.data(), cursor.size()},
                      prefix.size());
                  if (!kv)
                     break;
                  ++scanned;
                  cursor.assign(kv->key.pos, kv->key.end);
                  cursor.push_back('\0');

                  std::vector<char>           rowJsonVec;
                  psio::vector_stream         rowStream{rowJsonVec};
                  const std::span<const char> valSpan{
                      kv->value.pos, static_cast<std::size_t>(kv->value.end - kv->value.pos)};
                  psio::schema_types::FracParser parser{
                      psio::FracStream{valSpan}, cty, cschema.builtin};
                  psio::schema_types::to_json(parser, rowStream);
                  std::string rowJson(rowJsonVec.begin(), rowJsonVec.end());

                  if (!veritrie::matches_json_row(*parsed.query, rowJson))
                     continue;
                  matchedRows.push_back(std::move(rowJson));
               }
            }

            sortSqlJsonRows(matchedRows, parsed.query->order_by);
            const std::size_t startIdx =
                static_cast<std::size_t>(std::min<std::uint64_t>(offset, matchedRows.size()));
            const std::size_t endIdx = static_cast<std::size_t>(
                std::min<std::uint64_t>(startIdx + limit, matchedRows.size()));

            std::string body =
                "{\"ok\":true,\"version\":\"muabase.live_sql.v1\",\"service\":" +
                toJsonString(*svcSlug) + ",\"source\":" + toJsonString(sourceLabel) +
                ",\"table\":" + toJsonString(sourceLabel) +
                ",\"count\":" + std::to_string(endIdx - startIdx) + ",\"rows\":[";
            for (std::size_t i = startIdx; i < endIdx; ++i)
            {
               if (i > startIdx)
                  body.push_back(',');
               body += matchedRows[i];
            }
            body += "]}";

            callback(
                [body = std::move(body)]() mutable
                { return std::vector<char>(body.begin(), body.end()); });
         }
         catch (std::exception& e)
         {
            callback("{\"ok\":false,\"status\":422,\"version\":\"muabase.live_sql.v1\","
                     "\"error\":" +
                     toJsonString(e.what()) + "}");
         }
      };

      auto& service =
          boost::asio::make_service<http::server_service>(chainContext, http_config, sharedState);
      node.chain().onSocketOpen(service.get_connector());
      node.chain().onSocketP2P(
          [&node, &chainContext](const std::shared_ptr<psibase::net::connection_base>& conn)
          { boost::asio::post(chainContext, [&node, conn] { node.add_connection(conn); }); });

      // startSession should run after all callbacks are set up
      // so that it can safely call anything, but before any other
      // threads are started, so that it is guaranteed to happen
      // before http requests or queued actions.
      {
         Action act{.service = proxyServiceNum,
                    .method  = MethodNumber{"startSession"},
                    .rawData = psio::to_frac(std::tuple())};

         BlockContext bc{*system, system->sharedDatabase.getHead(),
                         system->sharedDatabase.createWriter(), true};

         bc.execAsyncAction(std::move(act));
      }

      // This starts threads that can run wasm, so it isn't safe to run
      // until after all the node.chain().onXXX callbacks are set up.
      service.start();
   }
   else
   {
      PSIBASE_LOG(loggers::generic::get(), notice)
          << "The server is not configured to accept connections on any interface. Use --listen "
             "<port> to add a listener.";
      boost::asio::post(chainContext, [&server_work] { server_work.reset(); });
   }

   tpool.setNumThreads(service_threads);

   node.set_producer_id(producer);
   {
      atomic_set_field(http_config->status, [](auto& status) { status.startup = false; });
   }

   chainContext.run();
}

const char usage[] = "USAGE: psinode database [OPTIONS]";

int main(int argc, char* argv[])
{
   // Must run before any additional threads are started
   {
      auto prefix = installPrefix();
      ::setenv("PREFIX", prefix.c_str(), 1);
      ::setenv("PSIBASE_DATADIR", (prefix / "share" / "psibase").c_str(), 1);
   }

   std::string              db_template;
   std::string              producer        = {};
   std::string              mode_str        = "anchor";
   std::uint64_t            anchor_interval = 64;
   auto                     keys            = std::make_shared<CompoundProver>();
   std::string              passphrase;
   std::vector<std::string> pkcs11_modules;
   std::vector<std::string> public_tables;
   std::vector<listen_spec> listen;
   std::vector<MountArg>    mountpoints;
   std::vector<std::string> root_ca;
   std::string              tls_cert;
   std::string              tls_key;
   std::string              db_sync_str;
   std::string              db_dax_archive;
   byte_size                db_cache_size;
   byte_size                db_delta_quota;
   byte_size                db_auto_compact;
   Timeout                  http_timeout;
   std::size_t              service_threads;
   PsinodeServiceConfig     extra_options;

   namespace po = boost::program_options;

   po::options_description desc("psinode");
   po::options_description common_opts("Options");
   auto                    opt = common_opts.add_options();
   opt("mode", po::value<std::string>(&mode_str)->default_value("anchor")->value_name("mode"),
       "Execution mode: standalone | anchor | bft");
   opt("anchor-interval",
       po::value<std::uint64_t>(&anchor_interval)->default_value(64)->value_name("commits"),
       "Commit interval between Merkle checkpoint emissions in anchor mode");
   opt("producer,p", po::value<std::string>(&producer)->default_value("")->value_name("name"),
       "Name of this producer");
   opt("key,k", po::value(&keys->provers)->default_value({}, ""),
       "A private key to use for block production");
   opt("passphrase-file",
       po::value<std::string>()->default_value("")->notifier(
           [&](const std::string& filename)
           {
              if (filename != "")
              {
                 auto                       contents = readWholeFile(filename);
                 constexpr std::string_view nl_chars{"\r\n"};
                 while (!contents.empty() && nl_chars.contains(contents.back()))
                    contents.pop_back();
                 passphrase = std::string(contents.data(), contents.size());
              }
              else
              {
                 if (const char* var = std::getenv("PSIBASE_PASSPHRASE"))
                 {
                    passphrase = var;
                 }
                 else
                 {
                    passphrase = "";
                 }
              }
           }),
       "A file containing a passphrase used to encrypt secrets");
   opt("listen,l", po::value(&listen)->default_value({}, "")->value_name("endpoint"),
       "TCP or local socket endpoint on which the server accepts connections");
   opt("mount",
       po::value(&mountpoints)
           ->composing()
           ->default_value({}, "")
           ->value_name("hostpath[:mountpath]"),
       "Makes files available to services");
   opt("database-template", po::value(&db_template)->default_value("XDefault", ""),
       "Template to install when initializing a new database");
   opt("database-sync",
       po::value<std::string>(&db_sync_str)->default_value("")->value_name("policy"),
       "VeriTrie persistence sync policy: none | flush | full (defaults to full in bft mode, flush "
       "in anchor mode, none in standalone)");
   opt("database-cache-size",
       po::value(&db_cache_size)->default_value({std::size_t(1) << 33}, "8 GiB"),
       "Maximum resident hot-tier segment RAM budget in bytes before spilling sealed segments to "
       "segments.cold (0 = unbounded).");
   opt("database-delta-quota",
       po::value(&db_delta_quota)->default_value({std::size_t(64) << 20}, "64 MiB"),
       "Maximum speculative Delta overlay byte quota per write session (0 = unbounded).");
   opt("database-auto-compact",
       po::value(&db_auto_compact)->default_value({std::size_t(256) << 20}, "256 MiB"),
       "VeriTrie WAL byte threshold triggering automatic checkpointing and compaction (0 = "
       "manual).");
   opt("database-dax-archive",
       po::value<std::string>(&db_dax_archive)->default_value("")->value_name("dir"),
       "Optional directory for read-only DaxExtentView archival of finalized epochs (>= 100 "
       "blocks behind head).");
   opt("public-table",
       po::value(&public_tables)->composing()->default_value({}, "")->value_name("service.table"),
       "Explicitly opt a service table into direct muabase.live_sql.v1 reads (all tables are "
       "private by default and require #[view] queries unless opted in)");
#ifdef PSIBASE_ENABLE_SSL
   opt("tls-trustfile", po::value(&root_ca)->default_value({}, "")->value_name("path"),
       "A list of trusted Certification Authorities in PEM format");
   opt("tls-cert", po::value(&tls_cert)->default_value("")->value_name("path"),
       "The file containing the server's certificate in PEM format");
   opt("tls-key", po::value(&tls_key)->default_value("")->value_name("path"),
       "The file containing the private key corresponding to --tls-cert in PEM format");
#endif
   opt("pkcs11-module",
       po::value(&pkcs11_modules)->composing()->default_value({}, "")->value_name("path"),
       "Path to a PKCS #11 module to load");
   opt("http-timeout", po::value(&http_timeout)->default_value({}, "")->value_name("seconds"),
       "The maximum time for HTTP clients to send or receive a message");
   opt("service-threads", po::value(&service_threads)->default_value(1, "")->value_name("num"),
       "The number of threads that run async actions posted by services");
   desc.add(common_opts);
   opt = desc.add_options();
   // These should be usable on the command line and shown in help
   auto add_cmdonly = [](auto& opts)
   { opts.add_options()("help,h", "Show this message")("version,V", "Print version information"); };
   add_cmdonly(desc);

   // Options that are only allowed in the config file
   po::options_description cfg_opts("psinode");
   cfg_opts.add(common_opts);
   cfg_opts.add_options()("logger.*", po::value<std::string>(), "Log configuration");

   std::optional<std::string_view> database;
   std::vector<std::string>        args;
   if (argc >= 2 && argv[1][0] != '-')
   {
      database = argv[1];
      args     = {argv + 2, argv + argc};
   }
   else
   {
      args = {argv + 1, argv + argc};
   }

   auto parse_args = [&desc, &cfg_opts, &extra_options, &database](
                         const std::vector<std::string>& args, po::variables_map& vm)
   {
      option_path        = std::filesystem::current_path();
      auto parsed        = po::command_line_parser(args).options(desc).allow_unregistered().run();
      extra_options.argv = po::collect_unrecognized(parsed.options, po::include_positional);
      po::store(parsed, vm);
      if (database)
      {
         auto db_root     = std::filesystem::path(*database);
         option_path      = option_path / db_root;
         auto config_path = db_root / "config";
         if (std::filesystem::is_regular_file(config_path))
         {
            std::ifstream in(config_path);
            auto parsed = psibase::parse_config_file(in, cfg_opts, config_options, config_path);
            extra_options.config = extraConfig(parsed.options);
            po::store(parsed, vm);
         }
         else if (!exists(config_path))
         {
            auto template_path = config_template_path();
            if (std::filesystem::is_regular_file(template_path))
            {
               std::ifstream in(template_path);
               auto parsed = psibase::parse_config_file(in, cfg_opts, config_options, config_path);
               extra_options.config = extraConfig(parsed.options);
               po::store(parsed, vm);
            }
         }
      }
      else
      {
         throw std::runtime_error("database is required");
      }
      po::notify(vm);
   };

   po::variables_map vm;
   try
   {
      parse_args(args, vm);
   }
   catch (std::exception& e)
   {
      if (!vm.count("help") && !vm.count("version"))
      {
         std::cerr << e.what() << "\n";
         return 1;
      }
   }

   if (vm.count("help"))
   {
      add_cmdonly(common_opts);
      std::cerr << usage << "\n\n";
      std::cerr << common_opts << "\n";
      return 1;
   }

   if (vm.count("version"))
   {
      std::cerr << "psinode " << PSIBASE_VERSION_MAJOR << "." << PSIBASE_VERSION_MINOR << "."
                << PSIBASE_VERSION_PATCH << "\n";
      return 1;
   }

   auto parsed_mode = veritrie::parse_node_mode(mode_str);
   if (!parsed_mode)
   {
      std::cerr << "Invalid --mode '" << mode_str
                << "' (expected standalone, anchor, or bft)\n";
      return 1;
   }
   if (*parsed_mode != veritrie::NodeExecutionMode::Bft)
   {
      if (producer.empty())
         producer = "local";
      if (listen.empty())
         listen.push_back(http::parse_listen("127.0.0.1:8080"));
   }
   veritrie::SyncPolicy sync_policy = veritrie::SyncPolicy::None;
   try
   {
      sync_policy = parse_sync_policy(db_sync_str, *parsed_mode);
      veritrie::validate_node_mode_config(veritrie::NodeModeConfig{
          .mode                    = *parsed_mode,
          .anchor_interval_commits = anchor_interval,
          .validator_count         = *parsed_mode == veritrie::NodeExecutionMode::Bft ? 4u : 1u,
          .producer_name           = producer.empty() ? std::string("bft-node") : producer,
      });
   }
   catch (const std::exception& e)
   {
      std::cerr << e.what() << "\n";
      return 1;
   }

   std::string db_path{*database};

   try
   {
      psibase::loggers::set_path(db_path);
      psibase::loggers::configure(vm);
      PSIBASE_LOG(psibase::loggers::generic::get(), info)
          << "Starting psinode in " << veritrie::node_mode_to_string(*parsed_mode)
          << " mode (anchor_interval=" << anchor_interval << ")";
      veritrie::StoreConfig store_cfg{
          .segment_bytes             = 32ull * 1024 * 1024,
          .sync                      = sync_policy,
          .default_delta_quota_bytes = db_delta_quota.value,
          .hot_cache_budget_bytes    = db_cache_size.value,
          .auto_compact_bytes        = db_auto_compact.value,
      };
      RestartInfo restart;
      while (true)
      {
         restart.args.reset();
         run(db_path, db_template, store_cfg, *parsed_mode, anchor_interval, public_tables,
             db_dax_archive, AccountNumber{producer}, keys, passphrase, pkcs11_modules, listen,
             mountpoints, http_timeout, service_threads, root_ca, tls_cert, tls_key, extra_options,
             restart);
         if (!restart.args || !restart.args->restart)
         {
            PSIBASE_LOG(psibase::loggers::generic::get(), info) << "Shutdown";
            break;
         }
         else
         {
            // Forward the command line, but remove any arguments that were
            // written to the config file.
            std::vector<std::string> newArgs;
            auto                     original_args =
                po::command_line_parser(args).options(desc).allow_unregistered().run();
            auto keep_opt = [&restart](const auto& opt)
            {
               if (opt.string_key == "key")
                  return !restart.keysChanged;
               else
                  return !restart.configChanged && !opt.unregistered;
            };
            for (const auto& opt : original_args.options)
            {
               if (keep_opt(opt))
               {
                  for (const auto& s : opt.original_tokens)
                  {
                     newArgs.push_back(s);
                  }
               }
            }

            if (restart.args && restart.args->restart)
            {
               newArgs.insert(newArgs.end(), restart.args->restart->begin(),
                              restart.args->restart->end());
            }

            if (restart.args && restart.args->soft)
            {
               PSIBASE_LOG(psibase::loggers::generic::get(), info) << "Soft restart";
               po::variables_map tmp;
               // Reload the config file
               parse_args(newArgs, tmp);
            }
            else
            {
               std::vector<const char*> cArgs;
               cArgs.push_back(argv[0]);
               cArgs.push_back(db_path.c_str());
               for (const std::string& s : newArgs)
                  cArgs.push_back(s.c_str());
               cArgs.push_back(nullptr);
               PSIBASE_LOG(psibase::loggers::generic::get(), info) << "Restart";
               // Cleanup that would normally happen in exit()
               boost::log::core::get()->remove_all_sinks();
               std::fflush(stdout);
               std::fflush(stderr);
               ::execvp(argv[0], const_cast<char**>(cArgs.data()));
               break;
            }
         }
      }
      return 0;
   }
   catch (consensus_failure&)
   {
      PSIBASE_LOG(psibase::loggers::generic::get(), critical)
          << "Exiting because of consensus failure";
   }
   catch (std::exception& e)
   {
      PSIBASE_LOG(psibase::loggers::generic::get(), error) << e.what();
   }
   return 1;
}
