import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { ToolError } from "../core/result";
import { idFromHash } from "./extension-id";

/**
 * The CRX3 container: "Cr24", version 3, the length of a protobuf header, the header, then the
 * extension's zip archive.
 *
 * The header (CrxFileHeader) carries one proof per signing key (field 2 for RSA, field 3 for ECDSA;
 * each a public key and a signature) and `signed_header_data` (field 10000), a SignedData message
 * whose only field is the 16-byte CRX ID. Every signature covers
 * "CRX3 SignedData\0" + uint32le(length of signed_header_data) + signed_header_data + the zip.
 * The extension's own key is the one whose SHA-256 starts with the CRX ID.
 */

const MAGIC = "Cr24";
const SIGNED_DATA_PREFIX = Buffer.from("CRX3 SignedData\0", "latin1");

/**
 * The key the Chrome Web Store adds a proof from to every package it serves, named by its key ID.
 * A CRX without that proof is what Chrome rejects off-store with CRX_REQUIRED_PROOF_MISSING. Read from
 * a Web Store download on 2026-12-26 (where it is the one ECDSA proof); used to label a proof, never
 * to trust a package.
 */
export const WEB_STORE_PUBLISHER_KEY_ID = "gbphpckglpmphemnalmbpocejhmmjlae";

export interface CrxProof {
  algorithm: "rsa" | "ecdsa";
  /** The key's ID in extension-ID spelling. */
  keyId: string;
  /** This proof's key is the one the CRX ID (and so the extension ID) comes from. */
  isExtensionKey: boolean;
  signatureValid: boolean;
  publicKeyDer: Buffer;
}

export interface CrxInfo {
  version: number;
  extensionId: string;
  proofs: CrxProof[];
  /** A proof from the Chrome Web Store's publisher key is present and verifies. */
  hasWebStoreProof: boolean;
  zip: Buffer;
}

function bad(what: string): ToolError {
  return new ToolError(`Chrome extension package: not a readable CRX file (${what}).`, {
    hint: "Expected a CRX3 file as written by Chrome's Pack extension, the Chrome Web Store or chrome_extension_package action=crx.",
  });
}

function varint(n: number): Buffer {
  const out: number[] = [];
  let v = n;
  while (v > 0x7f) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Buffer.from(out);
}

function field(number: number, payload: Uint8Array): Buffer {
  return Buffer.concat([varint(number * 8 + 2), varint(payload.length), payload]);
}

/** Length-delimited fields of one protobuf message; other wire types are skipped. */
function fields(buf: Buffer): { number: number; payload: Buffer }[] {
  const out: { number: number; payload: Buffer }[] = [];
  let p = 0;
  const read = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      if (p >= buf.length) throw bad("truncated header");
      const b = buf[p++];
      value += (b & 0x7f) * scale;
      if (!(b & 0x80)) return value;
      scale *= 128;
    }
  };
  while (p < buf.length) {
    const tag = read();
    const wire = tag % 8;
    const number = Math.floor(tag / 8);
    if (wire === 2) {
      const len = read();
      if (p + len > buf.length) throw bad("truncated header");
      out.push({ number, payload: buf.subarray(p, p + len) });
      p += len;
    } else if (wire === 0) read();
    else if (wire === 1) p += 8;
    else if (wire === 5) p += 4;
    else throw bad("unexpected header encoding");
  }
  return out;
}

export function isCrx(buf: Buffer): boolean {
  return buf.length >= 12 && buf.toString("latin1", 0, 4) === MAGIC;
}

export function parseCrx(buf: Buffer): CrxInfo {
  if (!isCrx(buf)) throw bad("missing Cr24 magic");
  const version = buf.readUInt32LE(4);
  if (version === 2) {
    // CRX2: public key length, signature length, key, signature, zip. Chrome no longer installs these.
    const keyLen = buf.readUInt32LE(8);
    const sigLen = buf.readUInt32LE(12);
    if (16 + keyLen + sigLen > buf.length) throw bad("truncated CRX2 header");
    const publicKeyDer = buf.subarray(16, 16 + keyLen);
    const keyId = idFromHash(createHash("sha256").update(publicKeyDer).digest());
    return {
      version,
      extensionId: keyId,
      proofs: [{ algorithm: "rsa", keyId, isExtensionKey: true, signatureValid: false, publicKeyDer }],
      hasWebStoreProof: false,
      zip: buf.subarray(16 + keyLen + sigLen),
    };
  }
  if (version !== 3) throw bad(`CRX version ${version}`);
  const headerSize = buf.readUInt32LE(8);
  if (12 + headerSize > buf.length) throw bad("truncated header");
  const header = buf.subarray(12, 12 + headerSize);
  const zip = buf.subarray(12 + headerSize);
  const top = fields(header);
  const signedHeaderData = top.find((f) => f.number === 10000)?.payload;
  if (!signedHeaderData) throw bad("no signed header data");
  const crxId = fields(signedHeaderData).find((f) => f.number === 1)?.payload;
  if (crxId?.length !== 16) throw bad("no CRX ID");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signedHeaderData.length);
  const signed = Buffer.concat([SIGNED_DATA_PREFIX, length, signedHeaderData, zip]);

  const proofs: CrxProof[] = [];
  for (const f of top) {
    if (f.number !== 2 && f.number !== 3) continue;
    const parts = fields(f.payload);
    const publicKeyDer = parts.find((x) => x.number === 1)?.payload;
    const signature = parts.find((x) => x.number === 2)?.payload;
    if (!publicKeyDer || !signature) continue;
    const hash = createHash("sha256").update(publicKeyDer).digest();
    let signatureValid = false;
    try {
      const key = createPublicKey({ key: publicKeyDer, format: "der", type: "spki" });
      signatureValid = verify("sha256", signed, key, signature);
    } catch {
      signatureValid = false;
    }
    proofs.push({
      algorithm: f.number === 2 ? "rsa" : "ecdsa",
      keyId: idFromHash(hash),
      isExtensionKey: hash.subarray(0, 16).equals(crxId),
      signatureValid,
      publicKeyDer,
    });
  }
  return {
    version,
    extensionId: idFromHash(crxId),
    proofs,
    hasWebStoreProof: proofs.some((p) => p.keyId === WEB_STORE_PUBLISHER_KEY_ID && p.signatureValid),
    zip,
  };
}

/** Wrap a zip archive in a CRX3 signed with one RSA private key (PEM). */
export function buildCrx3(zip: Uint8Array, privateKeyPem: string): { crx: Buffer; extensionId: string } {
  let privateKey: ReturnType<typeof createPrivateKey>;
  try {
    privateKey = createPrivateKey(privateKeyPem);
  } catch {
    throw new ToolError("Chrome extension key: the PEM file holds no readable private key.", {
      hint: "Use the .pem Chrome wrote when the extension was first packed, or make one with chrome_extension_package action=generate_key. Encrypted keys are not supported.",
    });
  }
  if (privateKey.asymmetricKeyType !== "rsa")
    throw new ToolError(
      `Chrome extension key: a CRX is signed here with an RSA key, and this one is ${privateKey.asymmetricKeyType}.`,
      { hint: "chrome_extension_package action=generate_key writes an RSA-2048 key." },
    );
  const publicKeyDer = createPublicKey(privateKey).export({ type: "spki", format: "der" }) as Buffer;
  const crxId = createHash("sha256").update(publicKeyDer).digest().subarray(0, 16);
  const signedHeaderData = field(1, crxId);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(signedHeaderData.length);
  const signature = sign(
    "sha256",
    Buffer.concat([SIGNED_DATA_PREFIX, length, signedHeaderData, zip]),
    privateKey,
  );
  const header = Buffer.concat([
    field(2, Buffer.concat([field(1, publicKeyDer), field(2, signature)])),
    field(10000, signedHeaderData),
  ]);
  const prefix = Buffer.alloc(12);
  prefix.write(MAGIC, 0, "latin1");
  prefix.writeUInt32LE(3, 4);
  prefix.writeUInt32LE(header.length, 8);
  return { crx: Buffer.concat([prefix, header, zip]), extensionId: idFromHash(crxId) };
}
