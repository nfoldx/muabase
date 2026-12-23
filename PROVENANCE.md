# Muabase (`nfoldx/muabase`) Provenance & Component Pins

## 1. Fresh-History Origin

`nfoldx/muabase` is initialized with a **clean single-commit root history (`main`)**—severing all 12,943 upstream `gofractally/psibase` and legacy `triedent` git history, branches (`sync/psibase-*`), and upstream remotes—while preserving the runnable Muabase protocol, all 15 canonical Wasm services, `spec/protocol-manifest.json`, `sdk/headless-sdk`, and `tools/*`.

| Field | Value |
| :--- | :--- |
| **Source Snapshot Repository** | `git@github.com:tseyt/muabase.git` (`muabase`) |
| **Source Snapshot SHA** | `8da6d0d10887fe6141f426f8c47587bfc456d898` |
| **Target Repository** | `git@github.com:nfoldx/muabase.git` (`main`) |
| **Upstream `psibase` / `triedent` Git History** | Removed (fresh orphan root commit) |
| **Excluded Upstream Paths** | `libraries/veritrie/` (externalized to `nfoldx/veritrie`), `package-templates/` (NTFS-invalid `|` filenames from upstream cargo-generate templates) |

## 2. Pinned `nfoldx/*` Modular Infrastructure Dependencies

| Component | Repository | Pinned Commit SHA | Integration Status |
| :--- | :--- | :--- | :--- |
| **VeriTrie** | `https://github.com/nfoldx/veritrie.git` | `63d8f9ef2bb70628d8ff1bfe5ffabe5778064350` | **Active** — wired in `libraries/CMakeLists.txt` (`MUABASE_USE_LOCAL_VERITRIE` auto-uses sibling `../veritrie` in `nfoldx/` workspace, else `FetchContent` at exact SHA) |
| **VeriVM** | `https://github.com/nfoldx/verivm.git` | `73a498317bb18ed70bcd6bb2fd81de66e1baf342` | **Incubating** — opt-in replacement for `eos-vm` behind `psibase::ExecutionContext` once Gates A1–A5 pass |
| **VeriPack** | `https://github.com/nfoldx/veripack.git` | `f05254a4078ada52a6061d8d672d5ef2a43ccd5a` | **Incubating** — opt-in SSZ + EIP-7495/7916 codec & `valueRedacted` Merkleizer once Gates B1–B4 pass |

## 3. External Submodule Reference Pins (from `tseyt/muabase@8da6d0d1`)

- `external/Catch2`: `2b60af89e23d28eefc081bc930831ee9d45ea58b`
- `external/eos-vm`: `1c8814448ea3cacf6c345579745f06343642f553` (temporary until `nfoldx/verivm` passes Gates A1–A5)
- `external/rapidjson`: `663f076c7b44ce96526d1acfda3fa46971c8af31`
