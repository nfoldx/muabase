import type { YieldStreamRecord } from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import { assertPositiveInteger } from "../guards.js";
import { MUABASE_SERVICES } from "./slugs.js";

const STREAM_FIELDS = `
  nftId
  tokenId
  halfLifeSeconds
  lastDepositTimestamp
  deposited
  claimed
  vested
  claimable
  unclaimed
`;

export function createYieldsNamespace(rpc: MuabaseRpcTransport) {
  return {
    /**
     * Create a continuous `u128` fixed-point half-life vesting yield stream (`yields::create`).
     * Returns the minted redeemer NFT ID identifying the stream.
     */
    create: async (args: { halfLifeSeconds: number; tokenId: number }): Promise<number> => {
      assertPositiveInteger(args.halfLifeSeconds, "halfLifeSeconds");
      assertPositiveInteger(args.tokenId, "tokenId");
      return rpc.transact<number>(MUABASE_SERVICES.YIELDS, "create", {
        half_life_seconds: args.halfLifeSeconds,
        token_id: args.tokenId,
      });
    },

    /**
     * Deposit tokens into a vesting yield stream (`yields::deposit`).
     */
    deposit: async (args: { nftId: number; amount: { value: number } }) => {
      assertPositiveInteger(args.nftId, "nftId");
      assertPositiveInteger(args.amount?.value, "amount.value");
      return rpc.transact(MUABASE_SERVICES.YIELDS, "deposit", {
        nft_id: args.nftId,
        amount: { value: args.amount.value },
      });
    },

    /**
     * Claim vested tokens from a yield stream held by the caller (`yields::claim`).
     */
    claim: async (args: { nftId: number }): Promise<{ value: number }> => {
      assertPositiveInteger(args.nftId, "nftId");
      return rpc.transact<{ value: number }>(MUABASE_SERVICES.YIELDS, "claim", {
        nft_id: args.nftId,
      });
    },

    /**
     * Delete an empty yield stream (`yields::delete`).
     */
    delete: async (args: { nftId: number }) => {
      assertPositiveInteger(args.nftId, "nftId");
      return rpc.transact(MUABASE_SERVICES.YIELDS, "delete", {
        nft_id: args.nftId,
      });
    },

    /**
     * Query a single vesting stream via `yields` GraphQL (`stream`).
     */
    getStream: async (nftId: number): Promise<YieldStreamRecord | null> => {
      assertPositiveInteger(nftId, "nftId");
      const data = await rpc.query<{ stream: YieldStreamRecord | null }>(
        MUABASE_SERVICES.YIELDS,
        `query GetYieldStream($nftId: Int!) {
          stream(nftId: $nftId) {
            ${STREAM_FIELDS}
          }
        }`,
        { nftId },
      );
      return data.stream ?? null;
    },

    /**
     * List vesting streams via `yields` GraphQL (`streams`).
     */
    listStreams: async (first = 20): Promise<YieldStreamRecord[]> => {
      assertPositiveInteger(first, "first");
      const data = await rpc.query<{
        streams: { edges?: Array<{ node: YieldStreamRecord }> } | null;
      }>(
        MUABASE_SERVICES.YIELDS,
        `query ListYieldStreams($first: Int) {
          streams(first: $first) {
            edges {
              node {
                ${STREAM_FIELDS}
              }
            }
          }
        }`,
        { first },
      );
      return (data.streams?.edges ?? []).map((e) => e.node);
    },
  };
}
