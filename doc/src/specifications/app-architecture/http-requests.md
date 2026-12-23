# HTTP requests

```mermaid
flowchart TD
   200[200 OK]
   404[404 Not Found]
   422[422 Action Reverted]
   308[308 Permanent Redirect]

   A[HTTP Request]
   B[psinode / psibase_http]
   SSE["GET /events/sse (RealtimeEventBus)"]
   ACT["POST /api/:svc/action/:method"]
   PRF["POST /native/proof/state"]
   X[x-http service]
   C[http-server service]
   sites[sites service's serveSys action]
   serveSys{{serveSys handles request?}}

   A --> B
   B -->|"/events/sse or /events"| SSE --> 200
   B -->|"/api/:svc/action/:method"| ACT
   ACT -->|committed| 200
   ACT -->|reverted| 422
   B -->|"/native/proof/state"| PRF --> 200
   B -->|standard subdomain / GraphQL| X --> C
   sites --> E{{was site data found?}} -->|yes| 200
   E -->|no| 404
   C --> R{{root host / no subdomain?}}
   R -->|yes| homeRedir[redirect to homepage subdomain] --> 308
   R -->|no| SR{{subdomain has HttpServer redirect?}}
   SR -->|yes| sibRedir[308 redirect to sibling subdomain] --> 308
   SR -->|no| G{{target begins with '/common/'?}}
   G -->|yes| common['common-api' service's serveSys action] --> serveSys
   G -->|no| J{{Has registered server?}}
   J -->|yes| L[registered server's serveSys action] --> serveSys
   J -->|no| sites
   serveSys -->|yes| 200
   serveSys -->|no| sites
```

## Native Realtime Push (`/events/sse` & `/events`)

`psinode` exposes native table-change subscriptions powered by `veritrie::RealtimeEventBus`, which filters committed `ChangeSet` write intervals (`AccessRange::is_write`) against subscribed `(service, table, prefix)` filters:

- **SSE endpoint:** `GET /events/sse?service=<slug>&table=<table>[&prefix=<utf8>][&includeProof=true][&lastEventId=<seq>]`
- **Event frame:** `id: <seqId>\nevent: tableUpdate\ndata: {"event":"tableUpdate","seqId":...,"blockNum":...,"service":...,"table":...,"writtenRanges":...}`
- **Reconnect semantics (`Last-Event-ID`):** Clients reconnecting with a `Last-Event-ID` header (or `lastEventId` query parameter) replay missed events strictly greater than that sequence ID in ascending order from the bounded event ring buffer without duplicates.

## Native Action Gateway (`/api/<service>/action/<method>`)

`POST /api/<service>/action/<method>` validates the canonical route syntax via `parse_action_gateway_path` (rejecting path traversal or malformed slugs), forwards optional `X-Psibase-Account` attribution, and returns:
- `200 OK` (`application/json`) when committed
- `422 Unprocessable Entity` (`{"ok":false,"status":422,"code":"ACTION_REVERTED","service":...,"method":...,"error":...}`) when an action reverts, emitting zero realtime events.

## Query Service

Each subdomain can have a query service which provides a `serveSys` action. The services run in RPC mode; this prevents them from writing to the database, but allows them to read data they normally can't.

## Sites

[SystemService::Sites] provides web hosting for static content. It allows uploading files and managing a limited set of headers. In addition, a subdomain can be configured for a single page application or can mirror content from another subdomain.

## Redirects

The root host (no subdomain) redirects to the homepage subdomain. If a subdomain owner configured [SystemService::HttpServer::setRedirect], all requests to that subdomain get a permanent redirect to the destination subdomain (path and query preserved).

## Common

The [common-api service](../../default-apps/common-api.md) handles endpoints which start with the `/common*` path across all domains. It handles RPC requests and serves files.

## XHttp

The local [x-http](../../default-apps/x-http.md) service handles dispatching of local service subdomains. Node operators can also configure it to intercept any request. Requests which start with `/native`, e.g. `/native/admin/status` have special processing in `psinode` and are not allowed on most subdomains.

## CORS

psinode accepts CORS preflight requests by default, because almost all queries are read-only—user services are not even allowed to write mutable state in queries. This can be overridden by explicitly handling `OPTIONS` requests in the few system services that need it (`push_transaction` being the most notable). CORS headers can be set by services and most of the convenience functions include them.

## Authentication

When a user logs in to an app, the client-side infrastructure signs a login request and sends it to the [login endpoint](../../default-apps/transact.md#login) to get a JWT. This token is set as a cookie on the app's domain and also sent in an `Authorization` for any HTTP requests made by plugins. HttpServer extracts the username from the token and passes it to query services.
