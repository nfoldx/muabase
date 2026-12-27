import type {
  AttestationReceipt,
  AttestBeneficiaryCommitmentInput,
  AttestEvidenceInput,
  CustodyMode,
  IntentFlowLine,
  IntentPreview,
  PersonalRemittanceAttestation,
  ProposeEvidenceAttestationInput,
  ProposeRemittanceAttestationInput,
  VerifyEvidenceQuorumInput,
} from "../types.js";
import type { MuabaseRpcTransport } from "../transport.js";
import {
  assertNamespace,
  assertPositiveInteger,
  assertValidCorridorJurisdiction,
  assertValidSha256Commitment,
  assertWitnessQuorum,
} from "../guards.js";
import { previewIntent } from "../intent.js";
import { MUABASE_SERVICES } from "./slugs.js";

export interface StagedActionSpec {
  sender: string;
  service: string;
  method: string;
  rawData: unknown;
}

export function createStagedTxNamespace(rpc: MuabaseRpcTransport) {
  const previewProposeExplicit = (args: {
    actions: StagedActionSpec[];
    autoExec: boolean;
    acceptOnPropose: boolean;
    custodyMode?: CustodyMode;
    flows?: IntentFlowLine[];
  }): IntentPreview => {
    if (!Array.isArray(args.actions) || args.actions.length === 0) {
      throw new Error("actions must contain at least one staged action");
    }
    if (typeof args.autoExec !== "boolean") {
      throw new Error("autoExec boolean is required");
    }
    if (typeof args.acceptOnPropose !== "boolean") {
      throw new Error("acceptOnPropose boolean is required");
    }
    return previewIntent({
      service: MUABASE_SERVICES.STAGED_TX,
      action: "proposeExplicit",
      custodyMode: args.custodyMode ?? "SHURA_CO_CUSTODY",
      reversibility: args.autoExec ? "TIMELOCKED_MIGRATION" : "REVERSIBLE",
      params: {
        accept_on_propose: String(args.acceptOnPropose),
        action_count: String(args.actions.length),
        auto_exec: String(args.autoExec),
      },
      flows: args.flows ?? [],
      systemGuarantees: [
        "Staged transaction cannot execute until explicit Shura / threshold consensus is recorded.",
        "Intent hash binds exact action batch and proposer acceptance semantics.",
      ],
      userChoices: [
        "Proposer sets autoExec, acceptOnPropose, and staged action list.",
      ],
    });
  };

  return {
    previewProposeExplicit,

    /**
     * Propose an explicit staged transaction with canonical intent commitment (`staged-tx::proposeExplicit`).
     */
    proposeExplicit: async (args: {
      actions: StagedActionSpec[];
      autoExec: boolean;
      acceptOnPropose: boolean;
      intentHash: string;
    }) => {
      if (!Array.isArray(args.actions) || args.actions.length === 0) {
        throw new Error("actions must contain at least one staged action");
      }
      if (typeof args.autoExec !== "boolean") {
        throw new Error("Explicit Parameter Required (staged-tx::proposeExplicit): autoExec boolean is required");
      }
      if (typeof args.acceptOnPropose !== "boolean") {
        throw new Error("Explicit Parameter Required (staged-tx::proposeExplicit): acceptOnPropose boolean is required");
      }
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "proposeExplicit", {
        actions: args.actions,
        auto_exec: args.autoExec,
        accept_on_propose: args.acceptOnPropose,
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    /**
     * Propose a Ricardian contract staged transaction gated by independent witnesses (`staged-tx::proposeRicardian`).
     */
    proposeRicardian: async (args: {
      actions: StagedActionSpec[];
      autoExec: boolean;
      acceptOnPropose: boolean;
      ricardianHash: string;
      requiredWitnesses: number;
      requiredDomain?: string | null;
      intentHash: string;
    }) => {
      if (!Array.isArray(args.actions) || args.actions.length === 0) {
        throw new Error("actions must contain at least one staged action");
      }
      if (typeof args.autoExec !== "boolean" || typeof args.acceptOnPropose !== "boolean") {
        throw new Error("autoExec and acceptOnPropose booleans are required");
      }
      assertPositiveInteger(args.requiredWitnesses, "requiredWitnesses");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "proposeRicardian", {
        actions: args.actions,
        auto_exec: args.autoExec,
        accept_on_propose: args.acceptOnPropose,
        ricardian_hash: assertValidSha256Commitment(args.ricardianHash, "ricardianHash"),
        required_witnesses: args.requiredWitnesses,
        required_domain: args.requiredDomain ?? null,
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    /**
     * Propose a chained Ricardian staged transaction linked to parent txid (`staged-tx::proposeChainedRicardian`).
     */
    proposeChainedRicardian: async (args: {
      actions: StagedActionSpec[];
      autoExec: boolean;
      acceptOnPropose: boolean;
      ricardianHash: string;
      requiredWitnesses: number;
      requiredDomain?: string | null;
      parentTxid: string;
      intentHash: string;
    }) => {
      if (!Array.isArray(args.actions) || args.actions.length === 0) {
        throw new Error("actions must contain at least one staged action");
      }
      if (typeof args.autoExec !== "boolean" || typeof args.acceptOnPropose !== "boolean") {
        throw new Error("autoExec and acceptOnPropose booleans are required");
      }
      assertPositiveInteger(args.requiredWitnesses, "requiredWitnesses");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "proposeChainedRicardian", {
        actions: args.actions,
        auto_exec: args.autoExec,
        accept_on_propose: args.acceptOnPropose,
        ricardian_hash: assertValidSha256Commitment(args.ricardianHash, "ricardianHash"),
        required_witnesses: args.requiredWitnesses,
        required_domain: args.requiredDomain ?? null,
        parent_txid: assertValidSha256Commitment(args.parentTxid, "parentTxid"),
        intent_hash: assertValidSha256Commitment(args.intentHash, "intentHash"),
      });
    },

    attestWitness: async (args: { id: number; txid: string; domainBadge?: string | null }) => {
      assertPositiveInteger(args.id, "id");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "attestWitness", {
        id: args.id,
        txid: assertValidSha256Commitment(args.txid, "txid"),
        domain_badge: args.domainBadge ?? null,
      });
    },

    accept: async (args: { id: number; txid: string }) => {
      assertPositiveInteger(args.id, "id");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "accept", {
        id: args.id,
        txid: assertValidSha256Commitment(args.txid, "txid"),
      });
    },

    reject: async (args: { id: number; txid: string }) => {
      assertPositiveInteger(args.id, "id");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "reject", {
        id: args.id,
        txid: assertValidSha256Commitment(args.txid, "txid"),
      });
    },

    execute: async (args: { id: number; txid: string }) => {
      assertPositiveInteger(args.id, "id");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "execute", {
        id: args.id,
        txid: assertValidSha256Commitment(args.txid, "txid"),
      });
    },

    /**
     * Propose a tenant-isolated, domain-agnostic 2-witness Bayyinah evidence attestation.
     * Wasm Service: "staged-tx", Action: "proposeEvidenceAttestation"
     */
    proposeEvidenceAttestation: async (
      input: ProposeEvidenceAttestationInput,
    ): Promise<{ attestationId: number }> => {
      const namespace = assertNamespace(input.namespace);
      const subjectDigest = assertValidSha256Commitment(input.subjectDigest, "subjectDigest");
      const schemaHash = input.schemaHash
        ? assertValidSha256Commitment(input.schemaHash, "schemaHash")
        : null;
      const witnessQuorum = assertWitnessQuorum(input.witnessQuorum ?? 2);

      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "proposeEvidenceAttestation", {
        namespace,
        subject_digest: subjectDigest,
        schema_hash: schemaHash,
        required_domain: input.requiredDomain ?? null,
        witness_quorum: witnessQuorum,
        conflict_set: input.conflictSet ?? [],
      });
    },

    /**
     * Co-sign a tenant-isolated EvidenceAttestation as an independent witness outside conflictSet.
     * Wasm Service: "staged-tx", Action: "attestEvidence"
     */
    attestEvidence: async (input: AttestEvidenceInput) => {
      const attestationId = assertPositiveInteger(input.attestationId, "attestationId");
      const subjectDigest = assertValidSha256Commitment(input.subjectDigest, "subjectDigest");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "attestEvidence", {
        attestation_id: attestationId,
        subject_digest: subjectDigest,
        domain_badge: input.domainBadge,
      });
    },

    /**
     * Verify that an EvidenceAttestation belongs to expectedNamespace, matches subjectDigest,
     * and has satisfied witnessQuorum >= 2.
     * Wasm Service: "staged-tx", Action: "verifyEvidenceQuorum"
     */
    verifyEvidenceQuorum: async (input: VerifyEvidenceQuorumInput): Promise<boolean> => {
      const attestationId = assertPositiveInteger(input.attestationId, "attestationId");
      const expectedNamespace = assertNamespace(input.expectedNamespace);
      const subjectDigest = assertValidSha256Commitment(input.subjectDigest, "subjectDigest");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "verifyEvidenceQuorum", {
        attestation_id: attestationId,
        expected_namespace: expectedNamespace,
        subject_digest: subjectDigest,
      });
    },

    /**
     * Fetch the immutable pull-based AttestationReceipt once quorum is satisfied.
     * Wasm Service: "staged-tx", Action: "getAttestationReceipt"
     */
    getAttestationReceipt: async (attestationId: number): Promise<AttestationReceipt | null> => {
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "getAttestationReceipt", {
        attestation_id: assertPositiveInteger(attestationId, "attestationId"),
      });
    },

    /**
     * Propose a zero-PII `PersonalRemittanceAttestation` Ricardian record (OFAC GL 6 / Non-Commercial P2P).
     * Wasm Service: `"staged-tx"`, Action: `"proposeRemittanceAttestation"`
     */
    proposeRemittanceAttestation: async (
      input: ProposeRemittanceAttestationInput,
    ): Promise<{ attestationId: number }> => {
      const recipientCommitmentHash = assertValidSha256Commitment(
        input.recipientCommitmentHash,
        "recipientCommitmentHash",
      );
      const nonCommercialPersonalDeclarationHash = assertValidSha256Commitment(
        input.nonCommercialPersonalDeclarationHash,
        "nonCommercialPersonalDeclarationHash",
      );
      const corridorJurisdiction = assertValidCorridorJurisdiction(input.corridorJurisdiction);
      const witnessQuorum = assertWitnessQuorum(input.witnessQuorum ?? 2);

      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "proposeRemittanceAttestation", {
        recipient_commitment_hash: recipientCommitmentHash,
        corridor_jurisdiction: corridorJurisdiction,
        non_commercial_personal_declaration_hash: nonCommercialPersonalDeclarationHash,
        asnaf_category: input.asnafCategory ?? null,
        witness_quorum: witnessQuorum,
      });
    },

    /**
     * Co-sign a zero-PII beneficiary commitment as an independent witness holding an active
     * soulbound `domain_badge` (`"humanitarian-verifier"`).
     * Wasm Service: `"staged-tx"`, Action: `"attestBeneficiaryCommitment"`
     */
    attestBeneficiaryCommitment: async (
      input: AttestBeneficiaryCommitmentInput,
    ): Promise<{ attestationId: number; quorumSatisfied?: boolean }> => {
      const recipientCommitmentHash = assertValidSha256Commitment(
        input.recipientCommitmentHash,
        "recipientCommitmentHash",
      );
      const domainBadge = input.domainBadge ?? "humanitarian-verifier";

      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "attestBeneficiaryCommitment", {
        attestation_id: input.attestationId,
        recipient_commitment_hash: recipientCommitmentHash,
        domain_badge: domainBadge,
      });
    },

    /**
     * Record constructive/actual recipient possession confirmation (Qabd) for a remittance attestation.
     * Wasm Service: `"staged-tx"`, Action: `"confirmQabdReceipt"`
     */
    confirmQabdReceipt: async (input: {
      attestationId: number;
      recipientCommitmentHash: string;
      qabdEvidenceHash: string;
    }) => {
      const attestationId = assertPositiveInteger(input.attestationId, "attestationId");
      return rpc.transact(MUABASE_SERVICES.STAGED_TX, "confirmQabdReceipt", {
        attestation_id: attestationId,
        recipient_commitment_hash: assertValidSha256Commitment(
          input.recipientCommitmentHash,
          "recipientCommitmentHash",
        ),
        qabd_evidence_hash: assertValidSha256Commitment(
          input.qabdEvidenceHash,
          "qabdEvidenceHash",
        ),
      });
    },

    /**
     * Verify whether Qabd receipt has been confirmed for a remittance attestation.
     * Wasm Service: `"staged-tx"`, Action: `"verifyQabdConfirmed"`
     */
    verifyQabdConfirmed: async (input: {
      attestationId: number;
      recipientCommitmentHash: string;
    }): Promise<boolean> => {
      const attestationId = assertPositiveInteger(input.attestationId, "attestationId");
      return rpc.transact<boolean>(MUABASE_SERVICES.STAGED_TX, "verifyQabdConfirmed", {
        attestation_id: attestationId,
        recipient_commitment_hash: assertValidSha256Commitment(
          input.recipientCommitmentHash,
          "recipientCommitmentHash",
        ),
      });
    },

    /**
     * Query a single `PersonalRemittanceAttestation` quorum state record via GraphQL.
     * Wasm Query Service: `"staged-tx"` (`RemittanceAttestationTable`)
     */
    getRemittanceAttestation: async (
      attestationId: number,
    ): Promise<PersonalRemittanceAttestation | null> => {
      const data = await rpc.query<{
        remittanceAttestation: PersonalRemittanceAttestation | null;
      }>(
        MUABASE_SERVICES.STAGED_TX,
        `query GetRemittanceAttestation($attestationId: Int!) {
          remittanceAttestation(attestationId: $attestationId) {
            attestationId
            proposer
            recipientCommitmentHash
            corridorJurisdiction
            nonCommercialPersonalDeclarationHash
            asnafCategory
            witnessQuorum
            requiredDomain
            verifiedWitnesses
            quorumSatisfied
            qabdEvidenceHash
            qabdConfirmed
            createdAt
          }
        }`,
        { attestationId },
      );
      return data.remittanceAttestation ?? null;
    },
  };
}
