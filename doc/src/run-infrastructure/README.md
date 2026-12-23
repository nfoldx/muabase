# Running infrastructure

Muabase nodes (`psinode`) run on the `psibase` runtime in `standalone`, `anchor`, or `bft` mode, allowing teams and communities to self-host applications and verifiable state without centralized intermediaries.

## Ways to run infrastructure

1. **Build `psinode` from source** on Linux, Nix, or macOS via [doc/BUILD_FROM_SOURCE.md](../../BUILD_FROM_SOURCE.md), then launch and manage a node using the [CLI documentation](./cli/README.md).
2. **Use native `VeriTrie` tools & containers:** Tagged releases in [`.github/workflows/release-psinode.yml`](../../../.github/workflows/release-psinode.yml) and [`Dockerfile.psinode`](../../../Dockerfile.psinode) package the standalone `VeriTrie` tools (`veritrie-proof-tool`, `veritrie_bench`, `realtime_fanout_bench`) under `ghcr.io/tseyt/muabase-psinode` and `https://github.com/tseyt/muabase/releases`.

Once `psinode` is installed on your `PATH`, see the [CLI documentation](./cli/README.md) and [Administration](./administration.md) guides to configure execution modes (`standalone`, `anchor`, `bft`) and HTTPS.
