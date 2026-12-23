# Default apps

Muabase (built on the `psibase` runtime) ships with default system and user applications that bootstrap network functionality.

## System apps

System apps are responsible for core consensus, authorization, and state verification:

- [accounts](accounts.md)
- [auth-sig](auth-sig.md)
- [common-api](common-api.md)
- `cpu-limit` *(docs pending)*
- [events](events.md)
- `producers` *(docs pending)*
- [http-server](http-server.md)
- [setcode](setcode.md)
- [staged-tx](staged-tx.md)
- [transact](transact.md)
- `verify-sig` *(docs pending)*
- `auth-delg` (`AuthDelegate`), `auth-dyn` (`AuthDyn`), `auth-rcovr` (`AuthRecover`), `creds` (`Credentials`) — see [Muabase Specification](../specifications/muabase-spec.md)

## Additional & Muabase protocol apps

- [x-admin](x-admin.md)
- [x-basic](x-basic.md)
- [x-http](x-http.md)
- [x-peers](x-peers.md)
- [docs](docs.md)
- `explorer` *(docs pending)*
- [invite](invite.md)
- `nft` *(docs pending)*
- [sites](sites.md)
- `symbol` *(docs pending)*
- Muabase canonical user protocol services (`claims`, `custody`, `escrow`, `evals`, `groups`, `lease`, `netting`, `payrails`, `riskpool`, `tokens`, `waqf`, `yields`; alongside system services `auth-delg`, `creds`, and `staged-tx` above) — see [Reference Apps & Blueprints](../blueprints/README.md)
