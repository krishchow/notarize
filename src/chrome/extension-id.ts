import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { ToolError } from "../core/result";

/**
 * Chrome extension IDs and keys.
 *
 * An extension's ID is the first 32 hex characters of the SHA-256 of its DER (SubjectPublicKeyInfo)
 * public key, with each hex digit 0-f written as a letter a-p. The `key` field of manifest.json is
 * that same DER public key in base64, which is what pins the ID of an unpacked install.
 */

export function extensionIdFromPublicKeyDer(der: Uint8Array): string {
  return idFromHash(createHash("sha256").update(der).digest());
}

/** The a-p spelling of the first 16 bytes of a key hash (also how a CRX names the key it was signed with). */
export function idFromHash(hash: Uint8Array): string {
  let out = "";
  for (const byte of hash.subarray(0, 16)) {
    out += String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15));
  }
  return out;
}

export function isExtensionId(value: string): boolean {
  return /^[a-p]{32}$/.test(value);
}

/** DER public key from a manifest `key` value (base64, with or without PEM armour and line breaks). */
export function publicKeyDerFromManifestKey(key: string): Buffer {
  const b64 = key.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64))
    throw new ToolError("Chrome extension key: the manifest key is not base64.", {
      hint: "It must be the DER public key in base64 on one line. chrome_extension_package action=generate_key prints one.",
    });
  const der = Buffer.from(b64, "base64");
  try {
    createPublicKey({ key: der, format: "der", type: "spki" });
  } catch {
    throw new ToolError("Chrome extension key: the manifest key is not a DER public key.", {
      hint: "Copy it again from the Developer Dashboard (Package tab, View public key) without the BEGIN/END lines, or generate a new one with chrome_extension_package action=generate_key.",
    });
  }
  return der;
}

/** DER public key from a PEM file, which may hold the private key (as Chrome's packer writes) or the public key. */
export function publicKeyDerFromPem(pem: string): Buffer {
  try {
    return createPublicKey(pem).export({ type: "spki", format: "der" }) as Buffer;
  } catch {
    throw new ToolError("Chrome extension key: the PEM file holds no readable key.", {
      hint: "Expected the .pem Chrome writes next to a packed .crx (an unencrypted PKCS#8 or PKCS#1 RSA private key) or a PEM public key.",
    });
  }
}

export function manifestKeyFromDer(der: Uint8Array): string {
  return Buffer.from(der).toString("base64");
}

/** A new RSA-2048 key, the kind Chrome's own packer generates. The PEM is PKCS#8, unencrypted. */
export function generateExtensionKey(): { privateKeyPem: string; publicKeyDer: Buffer } {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    publicKeyDer: publicKey.export({ type: "spki", format: "der" }) as Buffer,
  };
}
