// @normalize-pid
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stats-ctor-"));
const file = path.join(dir, "f.txt");
const link = path.join(dir, "link");
fs.writeFileSync(file, "abc");
fs.symlinkSync("f.txt", link);

const warnings: string[] = [];
process.on("warning", (w: Error & { code?: string }) => {
  warnings.push(`${w.name} ${w.code} ${w.message}`);
});

const plainBeforeStat: any = {};
console.log("plain object before stat", plainBeforeStat instanceof fs.Stats);
const StatsClass = fs.Stats;
const built = new fs.Stats(1, 0o100644, 2, 3, 4, 5, 4096, 6, 7, 8, 11.5, 12, 13, 14);
console.log("typeof", typeof fs.Stats, "instanceof", built instanceof fs.Stats);
console.log(
  "ints",
  built.dev,
  built.mode,
  built.nlink,
  built.uid,
  built.gid,
  built.rdev,
  built.blksize,
  built.ino,
  built.size,
  built.blocks,
);
console.log("times", built.atimeMs, built.mtimeMs, built.ctimeMs, built.birthtimeMs);
console.log(
  "dates",
  built.atime.getTime(),
  built.mtime.getTime(),
  built.ctime.getTime(),
  built.birthtime.getTime(),
);
console.log(
  "file kinds",
  built.isFile(),
  built.isDirectory(),
  built.isSymbolicLink(),
  built.isBlockDevice(),
  built.isCharacterDevice(),
  built.isFIFO(),
  built.isSocket(),
);

const asDir = new fs.Stats(1, 0o040755, 2, 3, 4, 5, 4096, 6, 4096, 8, 0, 0, 0, 0);
const asLink = new fs.Stats(1, 0o120777, 2, 3, 4, 5, 4096, 6, 3, 8, 0, 0, 0, 0);
const asFifo = new fs.Stats(1, 0o010644, 2, 3, 4, 5, 4096, 6, 0, 0, 0, 0, 0, 0);
const negative = new fs.Stats(1, -32768, 2, 3, 4, 5, 4096, 6, 0, 0, 0, 0, 0, 0);
const positive = new fs.Stats(1, 32768, 2, 3, 4, 5, 4096, 6, 0, 0, 0, 0, 0, 0);
console.log("dir", asDir.isDirectory(), asDir.isFile());
console.log("link", asLink.isSymbolicLink(), asLink.isFile(), "fifo", asFifo.isFIFO());
console.log("negative mode", negative.mode, negative.isFile(), negative.isDirectory());
console.log("positive mode", positive.mode, positive.isFile(), positive.isDirectory());

const aliased = new StatsClass(1, 0o100644, 2, 3, 4, 5, 4096, 6, 21, 8, 0, 0, 0, 0);
console.log(
  "alias",
  typeof StatsClass,
  aliased instanceof fs.Stats,
  aliased instanceof StatsClass,
  aliased.size,
  aliased.isFile(),
);
console.log("warnings before the tick", warnings.length);

const api: any = fs;
const converted: fs.Stats = api.statSync(file);
const convertedBig: fs.BigIntStats = api.statSync(file, { bigint: true });
console.log(
  "dyn conversions",
  converted.size,
  converted.isFile(),
  convertedBig.size,
  typeof convertedBig.size,
);

const plain = fs.statSync(file);
const big = fs.statSync(file, { bigint: true });
const linkBig = fs.lstatSync(link, { bigint: true });
console.log("stat", plain instanceof fs.Stats, big instanceof fs.Stats);
console.log("alias stat", plain instanceof StatsClass, big instanceof StatsClass);
console.log("types", typeof plain.size, typeof big.size, typeof big.atimeNs);
console.log("lstat", linkBig instanceof fs.Stats, linkBig.isSymbolicLink(), linkBig.size);

const fd = fs.openSync(file, "r");
const fdStats = fs.fstatSync(fd, { bigint: true });
console.log("fstat", fdStats instanceof fs.Stats, fdStats.size === 3n, fdStats.atimeNs > 0n);
fs.closeSync(fd);

const maybe = fs.statSync(file, { throwIfNoEntry: false });
const missing = fs.statSync(path.join(dir, "absent"), { throwIfNoEntry: false });
console.log("union", maybe instanceof fs.Stats, missing instanceof fs.Stats);
const maybeBig: fs.BigIntStats | undefined = fs.statSync(file, {
  throwIfNoEntry: false,
  bigint: true,
});
console.log("union bigint", maybeBig instanceof fs.Stats, missing instanceof fs.Stats);
const either: fs.Stats | fs.BigIntStats = big;
const eitherPlain: fs.Stats | fs.BigIntStats = plain;
const widened: unknown = 42;
const untyped: any = "text";
console.log(
  "widened",
  either instanceof fs.Stats,
  eitherPlain instanceof fs.Stats,
  widened instanceof fs.Stats,
  untyped instanceof fs.Stats,
);

const dynStats: unknown = api.statSync(file);
const dynBig: any = api.statSync(file, { bigint: true });
console.log(
  "runtime brand",
  dynStats instanceof fs.Stats,
  dynBig instanceof fs.Stats,
  ({} as unknown) instanceof fs.Stats,
  (42 as any) instanceof fs.Stats,
);

const pstat = await fs.promises.stat(file, { bigint: true });
const plstat = await fs.promises.lstat(link, { bigint: true });
console.log("promises", pstat instanceof fs.Stats, pstat.size === 3n, plstat.isSymbolicLink());

fs.stat(file, { bigint: true }, (error, stats) => {
  console.log("callback", error === null, stats instanceof fs.Stats, typeof stats.size);
});
await new Promise<void>((resolve) => setTimeout(resolve, 5));
console.log("warnings", warnings.length, warnings[0]);

const proto = Object.getPrototypeOf(api.statSync(dir));
const fake = Object.create(proto);
const child = Object.create(fake);
const grand = Object.create(child);
const bigProto = Object.getPrototypeOf(api.statSync(dir, { bigint: true }));
const bigFake = Object.create(bigProto);
const bigChild = Object.create(bigFake);
console.log(
  "proto chains",
  fake instanceof fs.Stats,
  child instanceof fs.Stats,
  grand instanceof fs.Stats,
  bigFake instanceof fs.Stats,
  bigChild instanceof fs.Stats,
  Object.create(null) instanceof fs.Stats,
);

fs.rmSync(dir, { recursive: true, force: true });
