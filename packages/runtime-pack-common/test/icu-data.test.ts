import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  filterIcuData,
  icuDataItemDropped,
  icuDataItems,
  icuDataMatchesPin,
  publishBytes,
  readVerifiedArchive,
} from "../scripts/icu-data.mjs";
import {
  DARWIN_ICU_DATA_DROPPED,
  DARWIN_PACK_DATA_SHA256,
  DARWIN_PACK_DATA_SIZE,
} from "../scripts/icu-inputs.mjs";

/** A common data file in ICU's layout: a 32-byte header with the 0xda27
 * magic, the table of contents, the names, and each item at a 16-byte
 * boundary (padded with 0xaa, as ICU's tools pad). */
function dataFile(items: [string, string][]): Buffer {
  const header = Buffer.alloc(32);
  header.writeUInt16LE(32, 0);
  header[2] = 0xda;
  header[3] = 0x27;
  const names = Buffer.concat(items.map(([name]) => Buffer.from(`${name}\0`, "latin1")));
  const tocSize = 4 + items.length * 8;
  const toc = Buffer.alloc(tocSize);
  toc.writeUInt32LE(items.length, 0);
  let nameOffset = tocSize;
  let offset = (tocSize + names.length + 15) & ~15;
  const body: Buffer[] = [];
  items.forEach(([name, contents], i) => {
    toc.writeUInt32LE(nameOffset, 4 + i * 8);
    toc.writeUInt32LE(offset, 8 + i * 8);
    nameOffset += name.length + 1;
    const padded = Buffer.alloc((contents.length + 15) & ~15, 0xaa);
    padded.write(contents, "latin1");
    body.push(padded);
    offset += padded.length;
  });
  const lead = Buffer.alloc(((tocSize + names.length + 15) & ~15) - tocSize - names.length, 0xaa);
  return Buffer.concat([header, toc, names, lead, ...body]);
}

const items: [string, string][] = [
  ["icudt78l/brkitr/word.brk", "word rules"],
  ["icudt78l/coll/de.res", "collation"],
  ["icudt78l/curr/de.res", "currencies"],
  ["icudt78l/de.res", "locale"],
  ["icudt78l/ibm-1047_P100-1995.cnv", "converter"],
  ["icudt78l/translit/de.res", "transliterators"],
  ["icudt78l/zone/de.res", "zone names"],
  ["icudt78l/zoneinfo64.res", "time zones"],
];

test("the dropped categories match trees and root-level converters only", () => {
  const dropped = items.map(([name]) => icuDataItemDropped(name));
  expect(dropped).toEqual([false, true, false, false, true, true, false, false]);
  expect(icuDataItemDropped("icudt78l/brkitr/x.cnv")).toBe(false);
});

test("the darwin cut keeps every locale bundle and region's other items move", () => {
  const names = [
    "icudt78l/de.res",
    "icudt78l/curr/de.res",
    "icudt78l/brkitr/word.brk",
    "icudt78l/coll/de.res",
    "icudt78l/zone/de.res",
    "icudt78l/brkitr/x.cnv",
    "icudt78l/ibm-1047_P100-1995.cnv",
    "icudt78l/unames.icu",
  ];
  const kept = names.filter((name) => !icuDataItemDropped(name, DARWIN_ICU_DATA_DROPPED));
  // Every locale bundle survives; the trees Apple's libicucore serves do not.
  expect(kept).toEqual(["icudt78l/de.res", "icudt78l/curr/de.res"]);
  for (const name of names.slice(0, 2))
    expect(icuDataItemDropped(name, DARWIN_ICU_DATA_DROPPED)).toBe(false);
});

test("the darwin pack's data is pinned to the R artifact", () => {
  // The build filters the pinned icudt78l.dat and refuses any other result, so
  // the darwin pack ships exactly this file: 6.94 MiB, all locales, the trees
  // in DARWIN_ICU_DATA_DROPPED left out.
  expect(DARWIN_PACK_DATA_SIZE).toBe(7_279_152);
  expect(DARWIN_PACK_DATA_SHA256).toBe(
    "b31fab10af32fe0e70864665e7b4adc178af4a8f17bbe9baf74b1af926532570",
  );
  const bytes = Buffer.from("darwin pack data");
  const hash = createHash("sha256").update(bytes).digest("hex");
  expect(icuDataMatchesPin(bytes, bytes.length, hash)).toBe(true);
  // A pin for other bytes, a short file and a long one are all refused.
  expect(icuDataMatchesPin(bytes, bytes.length, "0".repeat(64))).toBe(false);
  expect(icuDataMatchesPin(bytes, bytes.length + 1, hash)).toBe(false);
  expect(icuDataMatchesPin(Buffer.concat([bytes, Buffer.from("x")]), bytes.length, hash)).toBe(
    false,
  );
});

test("a filtered file keeps the accepted items' names, order and bytes", () => {
  const file = dataFile(items);
  const filtered = filterIcuData(file, (name) => !icuDataItemDropped(name));
  expect(filtered.subarray(0, 32).equals(file.subarray(0, 32))).toBe(true);
  const kept = icuDataItems(filtered);
  expect(kept.map((item) => item.name)).toEqual([
    "icudt78l/brkitr/word.brk",
    "icudt78l/curr/de.res",
    "icudt78l/de.res",
    "icudt78l/zone/de.res",
    "icudt78l/zoneinfo64.res",
  ]);
  for (const item of kept) {
    const [, contents] = items.find(([name]) => name === item.name)!;
    expect(item.bytes.subarray(0, contents.length).toString("latin1")).toBe(contents);
  }
  for (const [i, item] of kept.entries())
    expect(filtered.readUInt32LE(32 + 8 + i * 8) % 16, item.name).toBe(0);
});

test("keeping every item reproduces each item", () => {
  const file = dataFile(items);
  const same = icuDataItems(filterIcuData(file, () => true));
  const original = icuDataItems(file);
  expect(same.length).toBe(original.length);
  for (const [i, item] of same.entries()) {
    expect(item.name).toBe(original[i]!.name);
    expect(item.bytes.subarray(0, 10).equals(original[i]!.bytes.subarray(0, 10))).toBe(true);
  }
});

test("a file without ICU's magic is refused", () => {
  expect(() => icuDataItems(Buffer.alloc(64))).toThrow("not an ICU data file");
});

test("a published archive is never observed partially written", async () => {
  const directory = await mkdtemp(join(tmpdir(), "scriptc-icu-publish-"));
  try {
    const path = join(directory, "icu4c-78.3-sources.tgz");
    const payload = Buffer.alloc(4 * 1024 * 1024, 0x5a);
    let observing = true;
    const reader = (async () => {
      const lengths: number[] = [];
      while (observing) {
        try {
          lengths.push((await readFile(path)).length);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      return lengths;
    })();
    for (let round = 0; round < 5; round++) {
      payload[0] = round;
      await publishBytes(path, payload);
    }
    observing = false;
    const lengths = await reader;
    expect(lengths.length).toBeGreaterThan(0);
    // Every read that found the file found all of it: the rename publishes
    // the complete bytes, so a concurrent reader never sees a prefix.
    for (const length of lengths) expect(length).toBe(payload.length);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a partial cached archive is refused by name before any extraction", async () => {
  const directory = await mkdtemp(join(tmpdir(), "scriptc-icu-verify-"));
  try {
    const path = join(directory, "icu4c-78.3-sources.tgz");
    await writeFile(path, Buffer.from("not the whole archive"));
    const pin = {
      url: "https://example.invalid/icu4c-78.3-sources.tgz",
      size: 27_977_255,
      expectedSha256: "0".repeat(64),
      label: "ICU source tarball",
    };
    await expect(readVerifiedArchive(path, pin)).rejects.toThrow("ICU source tarball at");
    await expect(readVerifiedArchive(path, pin)).rejects.toThrow("expected 27977255 bytes");
    // A complete file that does not match the pin is refused the same way.
    const matching = { ...pin, size: Buffer.byteLength("not the whole archive") };
    await expect(readVerifiedArchive(path, matching)).rejects.toThrow("sha256");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
