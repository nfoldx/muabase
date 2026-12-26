import { assertValidSha256Commitment } from "./guards.js";
import {
  fingerprintArtifact,
  sealSelectiveDisclosureEnvelope,
  type SelectiveDisclosureEnvelope,
} from "./privacy.js";

/**
 * Zero-dependency verifiable S3 / Cloudflare R2 blob upload & download helpers.
 * Raw blobs stay strictly off-chain (Private Edge); on-chain Wasm actions receive
 * only the deterministic 32-byte `fingerprintArtifact` SHA-256 commitment.
 */

export interface VerifiedBlobUploadResult {
  sha256Commitment: string;
  objectKey: string;
  contentLength: number;
  contentType: string;
  integrityVerified: true;
}

export interface EncryptedBlobUploadResult {
  envelope: SelectiveDisclosureEnvelope;
  blobCommitment: string;
  plaintextCommitment: string;
  objectKey: string;
  contentLength: number;
  integrityVerified: true;
}

const textEncoder = new TextEncoder();

function toBytes(data: Uint8Array | string): Uint8Array<ArrayBuffer> {
  const raw = typeof data === "string" ? textEncoder.encode(data) : data;
  if (!(raw instanceof Uint8Array) || raw.byteLength === 0) {
    throw new Error("Blob payload must be a non-empty string or Uint8Array");
  }
  const out = new Uint8Array(new ArrayBuffer(raw.byteLength));
  out.set(raw);
  return out;
}

/**
 * Computes `fingerprintArtifact` SHA-256 commitment, uploads bytes via S3/R2 presigned PUT
 * with `x-amz-content-sha256`, and returns a Zone-1-ready `Hex32` commitment.
 */
export async function uploadVerifiedBlob(params: {
  presignedUrl: string;
  data: Uint8Array | string;
  contentType?: string;
  fetchImpl?: typeof fetch;
}): Promise<VerifiedBlobUploadResult> {
  const url = typeof params.presignedUrl === "string" ? params.presignedUrl.trim() : "";
  if (!url) {
    throw new Error("presignedUrl must be non-empty");
  }
  const bytes = toBytes(params.data);
  const sha256Commitment = assertValidSha256Commitment(
    await fingerprintArtifact(bytes, true),
    "sha256Commitment",
  );
  const cleanHex = sha256Commitment.slice(2);
  const contentType = params.contentType?.trim() || "application/octet-stream";
  const doFetch = params.fetchImpl ?? globalThis.fetch;

  const res = await doFetch(url, {
    method: "PUT",
    headers: {
      "content-type": contentType,
      "x-amz-content-sha256": cleanHex,
    },
    body: bytes,
  });
  if (!res.ok) {
    throw new Error(`Blob upload failed with HTTP ${res.status}`);
  }

  return {
    sha256Commitment,
    objectKey: `blobs/${cleanHex}`,
    contentLength: bytes.byteLength,
    contentType,
    integrityVerified: true,
  };
}

/**
 * Encrypts sensitive PII/document plaintext into a `SelectiveDisclosureEnvelope` (AES-256-GCM)
 * before uploading ciphertext to S3/R2, so the object store never sees plaintext.
 */
export async function uploadEncryptedBlob(params: {
  presignedUrl: string;
  plaintext: string;
  viewers: Array<{ viewerId: string; secret: Uint8Array }>;
  fetchImpl?: typeof fetch;
}): Promise<EncryptedBlobUploadResult> {
  const envelope = await sealSelectiveDisclosureEnvelope(params.plaintext, params.viewers);
  const envelopeJson = JSON.stringify(envelope);
  const uploaded = await uploadVerifiedBlob({
    presignedUrl: params.presignedUrl,
    data: envelopeJson,
    contentType: "application/json",
    fetchImpl: params.fetchImpl,
  });
  return {
    envelope,
    blobCommitment: uploaded.sha256Commitment,
    plaintextCommitment: envelope.commitmentHex,
    objectKey: uploaded.objectKey,
    contentLength: uploaded.contentLength,
    integrityVerified: true,
  };
}

/**
 * Downloads a blob and verifies its SHA-256 digest against the on-chain `expectedCommitment`.
 * Fails closed on any byte mismatch.
 */
export async function fetchVerifiedBlob(params: {
  url: string;
  expectedCommitment: string;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array> {
  const expected = assertValidSha256Commitment(params.expectedCommitment, "expectedCommitment");
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const res = await doFetch(params.url, { method: "GET" });
  if (!res.ok) {
    throw new Error(`Blob download failed with HTTP ${res.status}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const actual = await fingerprintArtifact(bytes, true);
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(
      `Blob integrity verification failed: expected ${expected}, got ${actual}`,
    );
  }
  return bytes;
}
