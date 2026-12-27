import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { ToolError } from "../core/result";

/**
 * A small zip reader and writer, enough for extension packages: stored and deflated entries, UTF-8
 * names, no encryption and no zip64. It exists so that packaging and inspecting an extension need
 * neither a shell command nor a dependency, and so the output is byte-for-byte reproducible.
 */

export interface ZipEntry {
  name: string;
  /** Uncompressed size from the central directory. */
  size: number;
  isDirectory: boolean;
  /** Inflates the entry. Refuses anything larger than `maxBytes` (default 64 MiB). */
  data(maxBytes?: number): Buffer;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DEFAULT_MAX_ENTRY = 64 * 1024 * 1024;

function bad(what: string): ToolError {
  return new ToolError(`Chrome extension package: not a readable zip archive (${what}).`, {
    hint: "Rebuild it with chrome_extension_package action=zip, which writes a plain zip with manifest.json at the root.",
  });
}

export function readZip(buf: Buffer): ZipEntry[] {
  // The end-of-central-directory record is the last thing in the file, after an optional comment.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw bad("no end-of-central-directory record");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    throw bad("zip64 archives are not supported");
  if (cdOffset + cdSize > eocd) throw bad("central directory out of range");

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw bad("damaged central directory");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    entries.push({
      name,
      size,
      isDirectory: name.endsWith("/"),
      data(maxBytes = DEFAULT_MAX_ENTRY) {
        if (flags & 1) throw bad(`${name} is encrypted`);
        if (size > maxBytes) throw bad(`${name} is larger than ${maxBytes} bytes`);
        if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL)
          throw bad(`damaged entry ${name}`);
        const start =
          localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
        const raw = buf.subarray(start, start + compressedSize);
        if (raw.length !== compressedSize || (method === 0 && compressedSize !== size))
          throw bad(`inconsistent size for ${name}`);
        if (method === 0) return Buffer.from(raw);
        if (method !== 8) throw bad(`${name} uses unsupported compression method ${method}`);
        try {
          const data = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
          if (data.length !== size) throw bad(`inconsistent size for ${name}`);
          return data;
        } catch {
          throw bad(`${name} does not inflate`);
        }
      },
    });
  }
  return entries;
}

export interface ZipInput {
  /** Forward-slash path relative to the archive root. */
  name: string;
  data: Uint8Array;
}

// 1980-01-01 00:00, the earliest DOS timestamp: the same input always gives the same archive.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const MAX_ARCHIVE = 0xffffffff;

export function writeZip(inputs: ZipInput[]): Buffer {
  if (inputs.length >= 0xffff)
    throw new ToolError(`Chrome extension package: ${inputs.length} files is more than a plain zip holds.`);
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const input of [...inputs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const name = Buffer.from(input.name, "utf8");
    const raw = Buffer.from(input.data.buffer, input.data.byteOffset, input.data.byteLength);
    const deflated = deflateRawSync(raw, { level: 9 });
    const stored = deflated.length >= raw.length;
    const body = stored ? raw : deflated;
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(CENTRAL, 0);
    dir.writeUInt16LE((3 << 8) | 20, 4); // made on Unix, so the mode below is honoured
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(stored ? 0 : 8, 10);
    dir.writeUInt16LE(DOS_TIME, 12);
    dir.writeUInt16LE(DOS_DATE, 14);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(body.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(((0o100644 << 16) >>> 0) as number, 38);
    dir.writeUInt32LE(offset, 42);

    chunks.push(local, name, body);
    central.push(dir, name);
    offset += local.length + name.length + body.length;
    if (offset > MAX_ARCHIVE)
      throw new ToolError("Chrome extension package: larger than 4 GB, which a plain zip cannot hold.");
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(inputs.length, 8);
  end.writeUInt16LE(inputs.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, end]);
}
