// ZlibBase reads its members from the option bag it was given, after Brotli
// has read `params` and `dictionary`. A dictionary getter can pass that bag
// through a typed-record cast, which adopts the bag in place as the native
// record (the bag's own members stay reachable through the record's source
// view). The reads that follow must see the bag's current representation:
// maxOutputLength still bounds the output, and rejectGarbageAfterEnd still
// rejects trailing bytes.
import * as zlib from "node:zlib";

function limit(bag: { maxOutputLength: number }): number {
  return bag.maxOutputLength;
}

function attempt(label: string, run: () => number): void {
  try {
    console.log(label, "ok", run());
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, e.name, e.code, JSON.stringify(e.message));
  }
}

const text = Buffer.from("adopted options bag ".repeat(64));
const compressed = zlib.brotliCompressSync(text);
const junk = Buffer.concat([compressed, Buffer.from("trailing junk")]);

// The second holder keeps the bag shared, so the cast adopts it in place.
const limited: any = {
  maxOutputLength: 16,
  get dictionary(): any {
    limit(limited as { maxOutputLength: number });
    return undefined;
  },
};
const limitedAlias = limited;
console.log("limit bag aliased", limitedAlias === limited);
attempt("limit after adoption", () => zlib.brotliDecompressSync(compressed, limited).length);

const strict: any = {
  maxOutputLength: 1 << 20,
  rejectGarbageAfterEnd: true,
  get dictionary(): any {
    limit(strict as { maxOutputLength: number });
    return undefined;
  },
};
const strictAlias = strict;
console.log("strict bag aliased", strictAlias === strict);
attempt("junk after adoption", () => zlib.brotliDecompressSync(junk, strict).length);
