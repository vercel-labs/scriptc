import { closeSync, createReadStream, openSync, readSync, rmSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { dirname } from "node:path";
import { StringDecoder } from "node:string_decoder";

/** The longest part readTextParts returns, far below the engine's string
 * limit. */
const TEXT_PART_LENGTH = 64 * 1024 * 1024;

/** A range of a file's bytes. A large build's function texts are written to a
 * temporary file as they are emitted, and only their ranges stay on the heap
 * (function-texts.ts in the LLVM backend). */
export interface FileTextPart {
  readonly file: string;
  /** The range's first byte in `file`. */
  readonly offset: number;
  /** The range's length in bytes. */
  readonly length: number;
  /** The file is a build's temporary copy: `releaseTextParts` removes the
   * directory that holds it once the parts are written. */
  readonly temporary?: boolean;
}

/** One part of compiler text: a string, the UTF-8 bytes of one (which a large
 * build keeps off the V8 heap), or a range of a file (`FileTextPart`). */
export type TextPart = string | Uint8Array | FileTextPart;

/** Whether a part is a range of a file. The check must not read a record
 * member off the union: `(part as FileTextPart).file` is a checked conversion,
 * and probing a byte part that way traps ("not representable in the target
 * union") instead of answering false — the self-built compiler tripped over
 * exactly this when it emitted a large module, and so does a cast to a record
 * with an optional field. A byte part is the only object arm that is a typed
 * array, so exclude it by that test instead. */
export function isFileTextPart(part: TextPart): part is FileTextPart {
  return typeof part === "object" && part !== null && !(part instanceof Uint8Array);
}

/** A file part's bytes. */
export function readPartBytes(part: FileTextPart): Buffer {
  const bytes = Buffer.allocUnsafe(part.length);
  const fd = openSync(part.file, "r");
  try {
    for (let done = 0; done < part.length;) {
      const read = readSync(fd, bytes, done, part.length - done, part.offset + done);
      if (read <= 0)
        throw new Error(
          `text part: ${part.file} ended at byte ${part.offset + done} of ${part.offset + part.length}`,
        );
      done += read;
    }
  } finally {
    closeSync(fd);
  }
  return bytes;
}

/** A part as text: a byte part is its UTF-8 decoding (the emitter writes
 * ASCII, which round-trips exactly), and a file part is its range decoded the
 * same way. */
export function textOfPart(part: TextPart): string {
  if (typeof part === "string") return part;
  if (isFileTextPart(part)) return readPartBytes(part).toString("utf8");
  return Buffer.from(part.subarray(0)).toString("utf8");
}

/** A part's bytes: a string encoded as UTF-8, a byte part as it is, a file
 * part read from its file. */
export function bytesOfPart(part: TextPart): Uint8Array {
  if (typeof part === "string") return Buffer.from(part, "utf8");
  if (isFileTextPart(part)) return readPartBytes(part);
  return part;
}

/** Whether a part's text contains `needle` (ASCII), without decoding a byte
 * part. */
export function partIncludes(part: TextPart, needle: string): boolean {
  if (typeof part === "string") return part.includes(needle);
  if (isFileTextPart(part)) return readPartBytes(part).includes(needle);
  return Buffer.from(part.subarray(0)).includes(needle);
}

/** Tells a part's owner that its directory is being released, and whether the
 * owner still has it: the module that made a temporary directory records it,
 * and a directory that has been released already — or replaced since by
 * another process or a link — is not removed a second time. */
let releaseTemporaryDirectory: (dir: string) => boolean = () => true;

export function setTemporaryDirectoryReleaser(release: (dir: string) => boolean): void {
  releaseTemporaryDirectory = release;
}

/** The directories of the temporary files the parts name, once each. */
export function releaseTextParts(parts: readonly TextPart[]): void {
  const dirs = new Set<string>();
  for (const part of parts)
    if (isFileTextPart(part) && part.temporary === true) dirs.add(dirname(part.file));
  for (const dir of dirs)
    if (releaseTemporaryDirectory(dir)) rmSync(dir, { recursive: true, force: true });
}

/** Text as a part kept off the V8 heap. */
export function bytesOfText(text: string): Uint8Array {
  return Buffer.from(text, "utf8");
}

/** A copy of `text` that owns its characters. A V8 string slice of 13
 * characters or more is a view that keeps its parent alive, and a pass that
 * collects names out of a decoded function's text keeps those names for as
 * long as it runs: a collected name asks for this so it does not pin the text
 * it was cut from. */
export function flatText(text: string): string {
  return Buffer.from(text, "utf8").toString("utf8");
}

/** Writes compiler text artifacts (LLVM, serialized IR) in large batches.
 * Programs past the engine's string limit arrive as many parts, and writing
 * each part separately is several times slower than writing the same bytes in
 * a few large chunks. Batches stay far below the limit. A part that arrives
 * as bytes is written as it is, and a file part is copied from its file
 * range: the temporary file a large build's function texts live in leaves the
 * disk once the parts are written. */
export async function writeTextParts(
  path: string,
  text: TextPart | readonly TextPart[],
  mode = 0o666,
): Promise<void> {
  const file = await open(path, "w", mode);
  // Every file part of one build names the same file, and the ranges are
  // copied one after another: the source stays open while they are written.
  const sources = new Map<string, FileHandle>();
  try {
    const writeBytes = async (bytes: Uint8Array, length = bytes.length): Promise<void> => {
      for (let offset = 0; offset < length;) {
        const { bytesWritten } = await file.write(bytes, offset, length - offset);
        offset += bytesWritten;
      }
    };
    // A range is copied in chunks: a function's text can be large, and the
    // write holds one chunk of it at a time.
    const rangeChunk = 4 * 1024 * 1024;
    const writeRange = async (part: FileTextPart): Promise<void> => {
      let source = sources.get(part.file);
      if (source === undefined) {
        source = await open(part.file, "r");
        sources.set(part.file, source);
      }
      const buffer = Buffer.allocUnsafe(Math.min(part.length, rangeChunk));
      for (let done = 0; done < part.length;) {
        const want = Math.min(buffer.length, part.length - done);
        const { bytesRead } = await source.read(buffer, 0, want, part.offset + done);
        if (bytesRead <= 0)
          throw new Error(
            `text part: ${part.file} ended at byte ${part.offset + done} of ${part.offset + part.length}`,
          );
        await writeBytes(buffer, bytesRead);
        done += bytesRead;
      }
    };
    const write = async (chunk: TextPart): Promise<void> => {
      if (isFileTextPart(chunk)) return await writeRange(chunk);
      await writeBytes(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    };
    if (!Array.isArray(text)) await write(text as TextPart);
    else {
      // A byte part and the newline around it arrive as separate parts, so
      // the batch holds bytes: a string part is encoded into it, and each
      // batch is one write.
      let batch: Uint8Array[] = [];
      let length = 0;
      const flush = async (): Promise<void> => {
        if (batch.length === 0) return;
        await writeBytes(batch.length === 1 ? batch[0]! : Buffer.concat(batch));
        batch = [];
        length = 0;
      };
      for (const part of text) {
        if (isFileTextPart(part)) {
          // The range keeps its place in the file's order: the batch before it
          // is written first.
          await flush();
          await writeRange(part);
          continue;
        }
        const bytes = typeof part === "string" ? Buffer.from(part, "utf8") : part;
        batch.push(bytes);
        length += bytes.byteLength;
        if (length >= 16 * 1024 * 1024) await flush();
      }
      await flush();
    }
  } finally {
    await file.close();
    for (const source of sources.values()) await source.close();
  }
  releaseTextParts(Array.isArray(text) ? text : [text as TextPart]);
}

/** Reads a text artifact as parts of at most `partLength` UTF-16 units:
 * cached LLVM and serialized IR of large programs exceed the engine's
 * string limit as one string. The decoder carries a multi-byte sequence
 * split across reads into the next part, and no part ends inside a
 * surrogate pair, so the parts join to the file's text and each encodes on
 * its own. */
export async function readTextParts(
  path: string,
  partLength = TEXT_PART_LENGTH,
): Promise<string[]> {
  const decoder = new StringDecoder("utf8");
  const parts: string[] = [];
  let pending: string[] = [];
  let pendingLength = 0;
  const flush = (): void => {
    if (pendingLength === 0) return;
    parts.push(pending.join(""));
    pending = [];
    pendingLength = 0;
  };
  const add = (text: string): void => {
    for (let offset = 0; offset < text.length;) {
      let take = Math.min(text.length - offset, partLength - pendingLength);
      // A part never ends inside a surrogate pair: writeTextParts encodes
      // its batches separately.
      const last = text.charCodeAt(offset + take - 1);
      if (take > 1 && last >= 0xd800 && last <= 0xdbff && offset + take < text.length) take--;
      pending.push(text.slice(offset, offset + take));
      pendingLength += take;
      offset += take;
      if (pendingLength >= partLength - 1) flush();
    }
  };
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 }))
    add(decoder.write(chunk as Buffer));
  add(decoder.end());
  flush();
  return parts;
}
