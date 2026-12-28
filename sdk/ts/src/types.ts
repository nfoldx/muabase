import type { TerminologyLocale } from "./i18n.js";
import type {
  CustodyMode,
  FormattedIntentFlowLine,
  IntentBundlePreview,
  IntentFlowLine,
  IntentPreview,
  ReversibilityKind,
} from "./intent.js";

export type {
  TerminologyLocale,
  CustodyMode,
  ReversibilityKind,
  IntentFlowLine,
  FormattedIntentFlowLine,
  IntentPreview,
  IntentBundlePreview,
};

export type MuabaseTransportMode = "subdomain" | "gateway";

export type SettlementTrack = "CUSTODIAL_ATOMIC" | "EXTERNAL_ATTESTED";

export type CompartmentKind =
  | "WADIAH_DEPOSIT"
  | "ZAKAT_TRUST"
  | "WAQF_CORPUS"
  | "TAKAFUL_POOL"
  | "ESCROW_ADL"
  | "OPERATOR_OPS"
  | "CHARITY_SINK";

export type RecoveryKind =
  | "LOST_KEY"
  | "MIRATH_ESTATE"
  | "UNILATERAL_USER_EXIT";

export type SolvencyStatus = "SOLVENT" | "FROZEN_SHORTFALL" | "FROZEN_STALE";

export interface MuabaseConfig {
  endpoint: string; // psinode URL (e.g. http://127.0.0.1:8080 or https://node.muabase.org)
  locale?: TerminologyLocale;
  account?: string;
  /**
   * - `"subdomain"`: Native psinode virtual-hosted GraphQL (`http://<service>.<host>/graphql`).
   * - `"gateway"`: Reverse-proxy path routing (`<endpoint>/api/<service>/graphql`). Defaults to `"gateway"` for backward compatibility.
   */
  transport?: MuabaseTransportMode;
  keyPair?: {
    publicKey: string;
    privateKey?: string;
  };
}

export interface StateProofRequest {
  db?: "service" | "native";
  keyHex?: string;
  keyUtf8?: string;
  prefixHex?: string;
  prefixUtf8?: string;
}

export interface AnchoredMerkleProof {
  version: "veritrie.state_proof.v1";
  anchor: {
    blockNum: number;
    blockId: string;
    producer: string;
    stateRoot: string;
    headerSignature: string;
  };
  valueTag: number;
  valueHex: string;
  proof: {
    isInclusion: boolean;
    emptyTree: boolean;
    singleEntry: boolean;
    targetKeyHex: string;
    rootPrefixHex: string;
    witnessKeyHex: string;
    witnessCoreHash: string;
    steps: Array<{
      edgePrefixHex: string;
      hasTerminal: boolean;
      terminalHash: string;
      siblings: Array<{
        branchByte: number;
        isLeaf: boolean;
        edgePrefixHex: string;
        coreHash: string;
      }>;
    }>;
  };
}

export interface CustodianRecord {
  account: string;
  label: string;
  licenseRegistryHash: string;
  active: boolean;
  registeredAt: string | number;
}

export interface CompartmentRecord {
  custodian: string;
  compartment: CompartmentKind;
  assetId: number;
  totalLiabilities: number;
  maxAttestationAgeSec: number;
  status: SolvencyStatus;
  lastVerifiedReserve: number;
  lastAttestedAt: string | number;
  lastProofHash: string;
}

export interface AccountBalanceRecord {
  custodian: string;
  compartment: CompartmentKind;
  assetId: number;
  owner: string;
  balance: number;
}

export interface CustodyPolicyRecord {
  account: string;
  mode: CustodyMode;
  custodian?: string | null;
  guardianCircleId?: number | null;
  timelockSec: number;
  mirathDirectiveHash?: string | null;
  intentHash: string;
}

export interface RecoveryRequestRecord {
  requestId: number;
  account: string;
  kind: RecoveryKind;
  proposer: string;
  newController: string;
  evidenceHash: string;
  guardianApproved: boolean;
  custodianApproved: boolean;
  userApproved: boolean;
  createdAt: string | number;
  unlockAt: string | number;
  executed: boolean;
}

export interface PrudentialSnapshotRecord {
  custodian: string;
  compartment: CompartmentKind;
  assetId: number;
  solvencyStatus: SolvencyStatus;
  totalLiabilities: number;
  verifiedReserve: number;
  zeroComminglingEnforced: boolean;
  totalPurifiedToCharity: number;
  lastAttestedAt: string | number;
  receiptLeafHash: string;
}

export interface AssetPoolConfig {
  tokenId: number;
  legalWrapperHash: string; // SHA-256 of Series LLC / Trust agreement
  maxHolders: number;
  requiredDomainBadge?: string | null;
  appraiserAccount: string;
  appraiserAttestationHash: string;
  tangibleRatioBps: number; // >= 5100 (tangible_ratio)
  priorityWindowSec: number; // Co-owner Right of First Refusal window in seconds
  custodianAccount: string;
  custodianFeeBps: number;
  charitySinkAccount: string;
}

export interface UsufructLease {
  leaseId: string;
  lessor: string;
  lessee: string;
  tokenId: number;
  nftId?: number;
  durationSec: number;
  grossPayment: number;
  status: "Created" | "Active" | "ReturnedClean" | "Disputed" | "Completed";
  preConditionEvidenceHash: string;
  postConditionEvidenceHash?: string;
  isProgressiveBuyout: boolean;
  buyoutEquityUnits: number;
}

// Tenant-Isolated Verifiable Object Primitives (staged-tx, claims, evals)
export interface ProposeEvidenceAttestationInput {
  namespace: string;
  subjectDigest: string;
  schemaHash?: string | null;
  requiredDomain?: string | null;
  witnessQuorum?: number; // Enforced >= 2
  conflictSet?: string[];
}

export interface AttestEvidenceInput {
  attestationId: number;
  subjectDigest: string;
  domainBadge: string;
}

export interface VerifyEvidenceQuorumInput {
  attestationId: number;
  expectedNamespace: string;
  subjectDigest: string;
}

export interface AttestationReceipt {
  attestationId: number;
  namespace: string;
  subjectDigest: string;
  verifiedWitnesses: string[];
  receiptHash: string;
}

export interface SubmitTriageCaseInput {
  namespace: string;
  evidenceDigests: string[]; // >= 1 non-zero 32-byte SHA-256 digests
  conflictSet?: string[];
  capAmount: { value: number }; // Positive integer in 4-decimal units
  requiredApprovals?: number; // Enforced >= 2
}

export interface VoteTriageCaseInput {
  caseId: number;
  approve: boolean;
  approvedAmount: { value: number }; // 1..=capAmount when approve=true; 0 when reject
}

export interface TriageReceipt {
  caseId: number;
  namespace: string;
  approved: boolean;
  approvedAmount: { value: number };
  evidenceDigests: string[];
  decidingVoters: string[];
  receiptHash: string;
}

export interface CreateRankingRoundInput {
  namespace: string;
  candidateDigests: string[]; // >= 2 distinct non-zero 32-byte SHA-256 artifact digests (never human accounts)
  conflictSet?: string[];
  requiredDomain?: string | null;
}

export interface RecordPairwiseVoteInput {
  roundId: number;
  winnerDigest: string;
  loserDigest: string;
  evidenceDigest?: string | null;
}

export interface AnchorOffchainRankingReceiptInput {
  namespace: string;
  roundId: number;
  receiptHash: string;
  candidateCount: number;
  ballotCount: number;
  verifierQuorumHash: string;
}

export interface RankedCandidateRecord {
  candidateDigest: string;
  rank: number;
  schulzeWins: number;
  pairwiseWins: number;
  pairwiseLosses: number;
}

export interface RankingReceipt {
  roundId: number;
  namespace: string;
  totalBallots: number;
  rankings: RankedCandidateRecord[];
  receiptHash: string;
}

export interface YieldSmoothingBandInput {
  grossRevenueCents: number;
  operatingExpensesCents: number;
  portfolioValuationCents: number;
  targetYieldMinBps: number;
  targetYieldMaxBps: number;
  reserveBalanceCents?: number;
}

export interface YieldSmoothingBandResult {
  grossYieldBps: number;
  netYieldBps: number;
  effectivePayoutBps: number;
  distributableCents: number;
  reserveSurplusAddedCents: number;
  reserveDrawCents: number;
  reserveTotalBalanceCents: number;
}

export interface YieldStreamRecord {
  nftId: number;
  tokenId: number;
  halfLifeSeconds: number;
  lastDepositTimestamp: number | string;
  deposited: string;
  claimed: string;
  vested: string;
  claimable: string;
  unclaimed: string;
}

export interface B2BInvoiceRecord {
  invoiceId: number;
  creditor: string;
  debtor: string;
  tokenId: number;
  grossAmount: { value: number };
  remainingBalance: { value: number };
  dueDate: number | string;
  invoiceHash: string;
  settled: boolean;
}

/**
 * =========================================================================
 * Humanitarian Remittance & Shariah-Compliant Zakat/Sadaqah Corridor Types
 * (NYDFS 23 NYCRR § 200.2(q) Non-Custodial / OFAC GL 6 Personal Remittance)
 * =========================================================================
 */

/**
 * Settlement routing mode for `Payrails` (`"payrails"`):
 * - `"COMMERCIAL_93_4_3"`: Governed commercial lease/bounty split (owner remainder / risk_pool / SaaS <= 5%).
 * - `"ZAKAT_TAMLIK_100"`: 100% direct ownership transfer (*Tamlik*) of `zakatPrincipalAmount` to
 *   `recipientBridgeVault` with 0% fee deduction; optional `sadaqahTipAmount` routes separately.
 */
export type CorridorSplitMode = "COMMERCIAL_93_4_3" | "ZAKAT_TAMLIK_100";

/**
 * Zakat & humanitarian beneficiary eligibility classification (*Asnaf*, Qur'an 9:60).
 */
export type AsnafCategory =
  | "FUQARA"
  | "MASAKIN"
  | "GHARIMIN"
  | "IBN_AL_SABIL"
  | "GENERAL_SADAQAH";

/**
 * Supported non-custodial multi-signature & licensed bridge settlement rails (0 platform keys held).
 */
export type RemittanceSettlementRail =
  | "evm_safe"
  | "bitcoin_taproot"
  | "solana_squads"
  | "bridge_corridor_api";

/**
 * Input to propose a zero-PII `PersonalRemittanceAttestation` on `StagedTx` (`"staged-tx"`).
 */
export interface ProposeRemittanceAttestationInput {
  /** 32-byte SHA-256 salted commitment (`0x` + 64 hex chars) of off-chain encrypted beneficiary KYC/payout packet. */
  recipientCommitmentHash: string;
  /** Licensed bridge-country ISO-3166-1 alpha-2 jurisdiction code (e.g. `"TR"`, `"AE"`, `"UA"`, `"UZ"`). */
  corridorJurisdiction: string;
  /** 32-byte SHA-256 Ricardian text digest confirming non-commercial P2P personal remittance to a non-SDN individual. */
  nonCommercialPersonalDeclarationHash: string;
  /** Optional Zakat *Asnaf* category or `"GENERAL_SADAQAH"`. */
  asnafCategory?: AsnafCategory;
  /** Required independent witness quorum (enforced `>= 2`). Defaults to `2`. */
  witnessQuorum?: number;
}

/**
 * Input for a qualified community verifier holding the soulbound `"humanitarian-verifier"` badge
 * to co-sign a zero-PII beneficiary commitment via `client.stagedTx.attestBeneficiaryCommitment(...)`.
 */
export interface AttestBeneficiaryCommitmentInput {
  /** Monotonic ID of the `PersonalRemittanceAttestation` record in `StagedTx`. */
  attestationId: number;
  /** 32-byte SHA-256 salted commitment (`0x` + 64 hex chars) matching the proposed beneficiary packet. */
  recipientCommitmentHash: string;
  /** Soulbound verifier domain credential. Defaults to `"humanitarian-verifier"`. */
  domainBadge?: string;
}

/**
 * On-chain zero-PII `PersonalRemittanceAttestation` state row in `StagedTx` (`RemittanceAttestationTable`).
 */
export interface PersonalRemittanceAttestation {
  attestationId: number;
  proposer: string;
  recipientCommitmentHash: string;
  corridorJurisdiction: string;
  nonCommercialPersonalDeclarationHash: string;
  asnafCategory?: AsnafCategory | null;
  witnessQuorum: number;
  requiredDomain: string;
  verifiedWitnesses: string[];
  quorumSatisfied: boolean;
  qabdConfirmed?: boolean;
  qabdEvidenceHash?: string | null;
  createdAt: string;
}

/**
 * Input to generate a Zakat *Tamlik* or Humanitarian Corridor split intent on `Payrails` (`"payrails"`).
 */
export interface CreateZakatRemittanceSplitInput {
  /** Verified `PersonalRemittanceAttestation` ID with `witness_quorum >= 2` satisfied. */
  attestationId: number;
  /** Explicit split invariant mode (no silent defaults). */
  mode: CorridorSplitMode;
  /** Client-side multisig or licensed bridge settlement rail. */
  railType: RemittanceSettlementRail;
  /** Licensed bridge-country ISO-3166-1 alpha-2 code (e.g. `"TR"`, `"AE"`, `"UA"`, `"UZ"`). */
  corridorJurisdiction: string;
  /** Non-custodial recipient or licensed bridge Safe / Taproot / Squads settlement vault address. */
  recipientBridgeVault: string;
  /** Separate infrastructure vault receiving `sadaqahTipAmount`. Required (and never `"charity"`) when `sadaqahTipAmount > 0`. */
  infraOpsVault?: string | null;
  /** Zakat principal in integer minor units (e.g. USDC cents or satoshis). Delivered 100% intact in `ZAKAT_TAMLIK_100`. */
  zakatPrincipalAmount: number;
  /** Optional separate donor *Sadaqah* tip funding gas, node ops, or bridge FX spread (`0` if omitted). */
  sadaqahTipAmount?: number;
  /** Protocol fee deduction from principal. MUST be `0` when `mode === "ZAKAT_TAMLIK_100"` or execution reverts. */
  protocolFeeDeduction?: number;
  /** 32-byte SHA-256 salted beneficiary commitment hash (`0x` + 64 hex chars). */
  recipientCommitmentHash: string;
  /** Explicit settlement track (`"CUSTODIAL_ATOMIC"` or `"EXTERNAL_ATTESTED"`). */
  settlementTrack: SettlementTrack;
  /** Canonical pre-flight intent hash (`0x` + 64 hex chars). */
  intentHash: string;
}

/**
 * On-chain `ZakatRemittanceIntent` state row in `Payrails` (`RemittanceIntentTable`).
 */
export interface ZakatRemittanceIntent {
  intentId: number;
  attestationId: number;
  donor: string;
  mode: CorridorSplitMode;
  railType: RemittanceSettlementRail | string;
  corridorJurisdiction: string;
  recipientBridgeVault: string;
  infraOpsVault?: string | null;
  zakatPrincipalAmount: number;
  recipientAmount: number;
  sadaqahTipAmount: number;
  protocolFeeDeducted: number;
  recipientCommitmentHash: string;
  settlementTrack?: SettlementTrack;
  intentHash?: string;
  payloadJson: string;
  externalTxRef?: string | null;
  settlementProofHash?: string | null;
  settled: boolean;
}

/**
 * Input to register a non-custodial licensed bridge-country exchange desk on `Netting` (`"netting"`).
 */
export interface RegisterBridgeLiquidityDeskInput {
  corridorJurisdiction: string;
  deskLabel: string;
  /** 32-byte SHA-256 digest of exchange license / non-custodial attestation. */
  licenseRegistryHash: string;
  evmSafeAddress?: string;
  btcTaprootDescriptor?: string;
  solanaSquadsPda?: string;
  /** Live bridge FX spread in basis points (e.g. `85` = `0.85%`). */
  fxSpreadBps: number;
  maxPerTxUsdcCents: number;
  sadaqahFeeSubsidySupported?: boolean;
}

/**
 * Filter options for `client.netting.listBridgeCorridors(...)`.
 */
export interface ListBridgeCorridorsFilter {
  /** Optional 2-letter ISO bridge code (e.g. `"TR"`, `"AE"`, `"UA"`, `"UZ"`). */
  corridorJurisdiction?: string;
  /** When `true` (default), returns only active liquidity desks. */
  activeOnly?: boolean;
}

/**
 * Registered `BridgeLiquidityDesk` state row in `Netting` (`BridgeLiquidityDeskTable`).
 */
export interface BridgeLiquidityDesk {
  deskId: number;
  operator: string;
  corridorJurisdiction: string;
  deskLabel: string;
  licenseRegistryHash: string;
  evmSafeAddress: string;
  btcTaprootDescriptor: string;
  solanaSquadsPda: string;
  fxSpreadBps: number;
  maxPerTxUsdcCents: number;
  sadaqahFeeSubsidySupported: boolean;
  active: boolean;
  lastUpdated: string | number;
}

export interface CorridorConservation {
  corridorJurisdiction: string;
  settledCount: number;
  totalPrincipalDelivered: number;
  totalSadaqahTips: number;
  totalFeesDeducted: number;
}

export interface CreateEndowmentInput {
  label: string;
  corpusPrincipal: number;
  shurutHash: string;
  scholarAttestationHash: string;
  allowedCategories: string[];
  maxSingleDisbursement: number;
  boardMembers: string[];
  quorumThreshold: number;
  custodianAccount?: string | null;
  intentHash: string;
}

export interface ProposeDisbursementInput {
  endowmentId: number;
  recipient: string;
  category: string;
  amount: number;
  evidenceCommitmentHash: string;
  includeProposerApproval: boolean;
}

export interface AggregateTreasury {
  endowmentCount: number;
  totalCorpusLocked: number;
  totalYieldAvailable: number;
  totalDisbursed: number;
}

export interface RegisterTemplateInput {
  contractKind: "ISTISNA" | "MUDARABAH";
  templateHash: string;
  certificateHash: string;
  standardRef: string;
}

export interface CreateContractInput {
  templateId: number;
  expectedTemplateHash: string;
  contractor: string;
  arbitrators: string[];
  milestoneAmounts: number[];
  termsCommitmentHash: string;
  paymentTokenId: number;
  custodyMode: CustodyMode;
  custodian?: string | null;
  intentHash: string;
}

export interface CastTahkimVoteInput {
  contractId: number;
  rulingKind: "AWARD_CONTRACTOR" | "REFUND_FUNDER" | "SPLIT";
  funderAmount?: number;
  contractorAmount?: number;
}

export interface CreateBountyPayoutSplitInput {
  attestationId: number;
  namespace: string;
  bountyId: number;
  railType: "stripe_connect" | "evm_safe" | "bitcoin_taproot" | "solana_squads" | string;
  recipientVault: string;
  payoutAmountCents: number;
  deliverableDigest: string;
  settlementTrack: SettlementTrack;
  intentHash: string;
}

export interface ConfigurePeriodPolicyInput {
  endowmentId: number;
  periodCapBps: number;
  maxPeriodYieldBps: number;
  trancheCategory: string;
  trancheSinkAccount: string;
  auditorBadgeDomain?: string | null;
  allowAuditorCoAttest: boolean;
  autoReleaseOnAuditorAttest: boolean;
  intentHash: string;
}

export interface ProposeYieldAttestationInput {
  endowmentId: number;
  periodId: string;
  statementHash: string;
  grossYield: number;
  custodyExpenses: number;
  netYield: number;
  autoReleaseTranche: boolean;
  supersedesAttestationId?: number | null;
}

export interface ReleasePeriodTrancheInput {
  endowmentId: number;
  periodId: string;
  amount: number;
  evidenceHash: string;
}

export type CircleLifecycle = "milestone" | "epoch" | "standing" | 0 | 1 | 2;

export interface CreateGroupInput {
  account?: string | null;
  parentGroupId?: number | null;
  label: string;
  charterHash: string;
  requiredDomain?: string | null;
  endsAt?: number | null;
}

export interface AddGroupMemberInput {
  groupId: number;
  member: string;
  role: string;
}

export interface RemoveGroupMemberInput {
  groupId: number;
  member: string;
}

export interface CreateCircleInput {
  parentGroupId?: number | null;
  parentCircleId?: number | null;
  namespace: string;
  label: string;
  mandateHash: string;
  lifecycle?: CircleLifecycle;
  minSize?: number;
  maxSize?: number;
  quorumThreshold?: number;
  requiredDomain?: string | null;
  initialMembers?: string[];
}

export interface AddCircleMemberInput {
  circleId: number;
  member: string;
}

export interface PartitionGroupIntoCirclesInput {
  groupId: number;
  labelPrefix: string;
  mandateHash: string;
  lifecycle?: CircleLifecycle;
  allowedSizes?: number[];
  quorumThreshold?: number;
}

export interface CloseCircleInput {
  circleId: number;
  decisionReceiptHash: string;
}

export interface BindAuthPolicyInput {
  account: string;
  serviceName: string;
  methodName: string;
  circleId: number;
  intentHash: string;
}

export interface ProposeRecallInput {
  groupId: number;
  circleId: number;
  target: string;
  evidenceDigest: string;
  requiredApprovals?: number;
}

export interface VoteRecallInput {
  recallId: number;
}

export interface OpenDelegateSelectionInput {
  circleId: number;
  termEndSec: number;
}

export interface OptInCandidateInput {
  selectionId: number;
  mandateHash: string;
}

export interface VoteDelegateInput {
  selectionId: number;
  candidate: string;
  intentHash: string;
}
