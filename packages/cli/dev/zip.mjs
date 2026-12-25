// A minimal reader for the one member `scriptc dev` needs from a Node.js
// Windows zip. It reads the central directory, refuses encrypted and zip64
// entries, and inflates exactly the requested file. The archive is only read
// from disk; nothing else in it is written.

import { readFile, writeFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { safeArchiveName } from "./tar.mjs";

/** The largest member a release archive may declare. A Node binary is tens of
 * megabytes; the limit bounds the work and memory a corrupt or hostile
 * archive can ask for before any of its bytes are written. */
export const MAX_MEMBER_BYTES = 512 * 1024 * 1024;

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function findEnd(buffer) {
  for (
    let offset = buffer.length - 22;
    offset >= 0 && offset >= buffer.length - 22 - 0xffff;
    offset--
  )
    if (buffer.readUInt32LE(offset) === END_SIGNATURE) return offset;
  throw new Error("zip has no end-of-central-directory record");
}

/** Writes the zip's `member` to `destination` (created exclusively).
 * Returns false when the archive has no such member. */
export async function extractZipEntry(archivePath, member, destination) {
  if (!safeArchiveName(member)) throw new Error(`unsafe archive member '${member}'`);
  const buffer = await readFile(archivePath);
  const end = findEnd(buffer);
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE)
      throw new Error("zip central directory is malformed");
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (!safeArchiveName(name)) throw new Error(`zip entry '${name}' escapes the archive`);
    if (name === member) {
      if ((flags & 0x1) !== 0) throw new Error("zip entry is encrypted");
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff)
        throw new Error("zip64 archives are not supported");
      // The declared size is the archive's word, so it is held to a ceiling
      // before anything is inflated: a member that claims gigabytes would
      // otherwise be expanded in full only for the size check below to reject
      // it, which is the memory a hostile archive asks for.
      if (uncompressedSize > MAX_MEMBER_BYTES)
        throw new Error(
          `zip entry declares ${uncompressedSize} bytes, over the ${MAX_MEMBER_BYTES}-byte member limit`,
        );
      if (buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE)
        throw new Error("zip local header is malformed");
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.subarray(dataStart, dataStart + compressedSize);
      let content;
      if (method === 0) content = data;
      else if (method === 8) content = inflateRawSync(data, { maxOutputLength: uncompressedSize });
      else throw new Error(`zip entry uses unsupported compression method ${method}`);
      if (content.length !== uncompressedSize)
        throw new Error("zip entry has the wrong uncompressed size");
      await writeFile(destination, content, { mode: 0o600, flag: "wx" });
      return true;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return false;
}
