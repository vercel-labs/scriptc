// A minimal reader for the one member `scriptc dev` needs from a Node.js
// release tarball. It never unpacks the archive: it walks the member headers,
// skips every entry it was not asked for, and writes the requested regular
// file to a path the caller owns. A name that escapes the archive, an
// absolute name, a link, a device or a malformed header is an error.

import { open } from "node:fs/promises";

const BLOCK = 512;

/** The largest member a release archive may declare, as in zip.mjs: a corrupt
 * or hostile header cannot make the reader stream gigabytes to the cache. */
export const MAX_MEMBER_BYTES = 512 * 1024 * 1024;

/** Whether an archive member name stays inside its archive. */
export function safeArchiveName(name) {
  if (typeof name !== "string" || name === "") return false;
  if (name.includes("\0") || name.includes("\\")) return false;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return !name.split("/").some((part) => part === "..");
}

function field(buffer, start, length) {
  return buffer
    .subarray(start, start + length)
    .toString("utf8")
    .replace(/\0.*$/s, "");
}

function octal(buffer, start, length) {
  const text = buffer
    .subarray(start, start + length)
    .toString("ascii")
    .replace(/\0.*$/s, "")
    .trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new Error(`invalid tar number '${text}'`);
  return Number.parseInt(text, 8);
}

function checksumMatches(header) {
  const stored = octal(header, 148, 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
  return sum === stored;
}

/** Reads members from `handle` starting at `offset` until the requested one is
 * written. `member` is matched exactly. */
async function walk(handle, member, destination) {
  let position = 0;
  let longName = null;
  let output = null;
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const header = Buffer.alloc(BLOCK);
      const read = await handle.read(header, 0, BLOCK, position);
      if (read.bytesRead === 0) break;
      if (read.bytesRead < BLOCK) throw new Error("truncated tar header");
      position += BLOCK;
      if (header.every((byte) => byte === 0)) break;
      if (!checksumMatches(header)) throw new Error("tar header checksum mismatch");
      const type = String.fromCharCode(header[156] || 0x30);
      const size = octal(header, 124, 12);
      if (size > MAX_MEMBER_BYTES)
        throw new Error(
          `tar entry declares ${size} bytes, over the ${MAX_MEMBER_BYTES}-byte member limit`,
        );
      const prefix = field(header, 345, 155);
      let name =
        longName ?? (prefix === "" ? field(header, 0, 100) : `${prefix}/${field(header, 0, 100)}`);
      longName = null;
      if (type === "L") {
        // GNU long name: the entry's data is the next entry's name.
        if (size > 1024 * 1024) throw new Error("tar long name is too large");
        const nameBytes = Buffer.alloc(size);
        const got = await handle.read(nameBytes, 0, size, position);
        if (got.bytesRead !== size) throw new Error("truncated tar entry");
        position += Math.ceil(size / BLOCK) * BLOCK;
        longName = nameBytes.toString("utf8").replace(/\0.*$/s, "");
        continue;
      }
      if (!safeArchiveName(name)) throw new Error(`tar entry '${name}' escapes the archive`);
      if (name === member) {
        if (type !== "0" && type !== "\0")
          throw new Error(`tar entry '${name}' is not a regular file`);
        output = await open(destination, "wx", 0o600);
        let left = size;
        while (left > 0) {
          const want = Math.min(left, chunk.length);
          const got = await handle.read(chunk, 0, want, position);
          if (got.bytesRead === 0) throw new Error("truncated tar entry");
          await output.write(chunk, 0, got.bytesRead);
          left -= got.bytesRead;
          position += got.bytesRead;
        }
        return true;
      }
      if (type !== "0" && type !== "\0" && type !== "5" && type !== "x" && type !== "g")
        throw new Error(`tar entry '${name}' is not a regular file`);
      position += Math.ceil(size / BLOCK) * BLOCK;
    }
    return false;
  } finally {
    await output?.close();
  }
}

/** Writes the archive's `member` to `destination` (created exclusively).
 * Returns false when the archive has no such member. */
export async function extractTarEntry(archivePath, member, destination) {
  if (!safeArchiveName(member)) throw new Error(`unsafe archive member '${member}'`);
  const handle = await open(archivePath, "r");
  try {
    return await walk(handle, member, destination);
  } finally {
    await handle.close();
  }
}
