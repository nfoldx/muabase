# Table details

# RTransact Table Operations

## Table Operations Overview

```mermaid
graph TD
    subgraph "Functions"
        A[pushTransaction]
        F[onTrx]
        H[onBlock]
        N[next]
        J[getJWTKey]
    end

    subgraph "Tables"
        B[PendingTransactionTable]
        C[TransactionDataTable]
        E[TraceClientTable]
        G[TxSuccessTable]
        G2[TxFailedTable]
        I[ReversibleBlocksTable]
        S[AvailableSequenceTable]
        U[UnappliedTransactionTable]
        JWT[JWTKeyTable]
    end

    A -->|add| B
    A -->|add| C
    A -->|add| E
    A -->|update| S

    F -->|add| G
    F -->|add| G2
    F -->|delete: waitfor=applied| G
    F -->|delete: waitfor=applied| G2

    H -->|add| I
    H -->|delete: waitfor=final| G
    H -->|delete: waitfor=final| G2
    H -->|delete| B
    H -->|delete| C
    H -->|delete| E
    H -->|delete| I

    N -->|update| U
    J -->|add| JWT
```

## RTransact Tables

### PendingTransactionTable

Example:

| id        | expiration           | ctime                | sequence |
| --------- | -------------------- | -------------------- | -------- |
| abc123... | 2023-12-01T00:00:00Z | 2023-11-01T00:00:00Z | 1        |
| def456... | 2023-12-02T00:00:00Z | 2023-11-02T00:00:00Z | 2        |
| ghi789... | 2023-12-03T00:00:00Z | 2023-11-03T00:00:00Z | 3        |

- **Added by:** `pushTransaction` (new pending transaction)
- **Removed by:** `onBlock` (expired transactions)

### TransactionDataTable

Example:

| id        | trx                |
| --------- | ------------------ |
| abc123... | SignedTransaction1 |
| def456... | SignedTransaction2 |
| ghi789... | SignedTransaction3 |

- **Added by:** `pushTransaction` (signed transaction payload)
- **Removed by:** `onBlock` (expired transaction data)

### TxSuccessTable

Example:

| id        | blockNum | trace             |
| --------- | -------- | ----------------- |
| abc123... | 1        | TransactionTrace1 |
| def456... | 2        | TransactionTrace2 |
| ghi789... | 3        | TransactionTrace3 |

Note: Deletion can occur in two places:
- In `onTrx` when `waitfor=applied` (immediate deletion after sending trace)
- In `onBlock` when `waitfor=final` (deletion after transaction becomes irreversible)

- **Added by:** `onTrx` (successful transaction trace)
- **Removed by:** `onTrx` (`waitfor=applied`) or `onBlock` (`waitfor=final`)

### TxFailedTable

Example:

| id        | trace             |
| --------- | ----------------- |
| abc123... | TransactionTrace1 |
| def456... | TransactionTrace2 |
| ghi789... | TransactionTrace3 |

Note: Deletion can occur in two places:
- In `onTrx` when `waitfor=applied` (immediate deletion after sending trace)
- In `onBlock` when `waitfor=final` (deletion after transaction is expired)

- **Added by:** `onTrx` (failed transaction trace)
- **Removed by:** `onTrx` (`waitfor=applied`) or `onBlock` (`waitfor=final`)

### ReversibleBlocksTable

Example:

| blockNum | time                 |
| -------- | -------------------- |
| 1        | 2023-11-01T00:00:00Z |
| 2        | 2023-11-02T00:00:00Z |
| 3        | 2023-11-03T00:00:00Z |

- **Added / removed by:** `onBlock` (tracks new blocks and prunes once irreversible)

### TraceClientTable

| id        | clients                        |
| --------- | ------------------------------ |
| abc123... | [{"socket": 1, "json": true}]  |
| def456... | [{"socket": 2, "json": false}] |
| ghi789... | [{"socket": 3, "json": true}]  |

- **Added by:** `pushTransaction` (registers client waiting for trace)
- **Removed by:** `onBlock` (clears clients after trace delivery)

### AvailableSequenceTable

Example:

| nextSequence |
| ------------ |
| 1001         |
| 1002         |
| 1003         |

- **Updated by:** `pushTransaction` (increments next sequence)

### UnappliedTransactionTable

Example:

| nextSequence |
| ------------ |
| 1000         |
| 1001         |
| 1002         |

- **Updated by:** `next` (advances next unapplied sequence)

### JWTKeyTable

- **Added by:** `getJWTKey` (generates initial key if none exists)
