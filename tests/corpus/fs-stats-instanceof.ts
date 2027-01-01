import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stats-instanceof-"));
const file = path.join(dir, "f.txt");
const link = path.join(dir, "link");
fs.writeFileSync(file, "abc");
fs.symlinkSync("f.txt", link);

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
console.log("union bigint", maybeBig instanceof fs.Stats);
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

await new Promise<void>((resolve) => {
  fs.stat(file, { bigint: true }, (error, stats) => {
    console.log("callback", error === null, stats instanceof fs.Stats, typeof stats.size);
    resolve();
  });
});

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

const overridden = Object.create(api.statSync(file));
console.log("inherited", overridden instanceof fs.Stats);
overridden.size = Infinity;
overridden.mode = 1.25;
const narrowed: fs.Stats = overridden;
console.log("override", narrowed.size, narrowed.mode, narrowed.isFile(), narrowed.isDirectory());

console.log("proxy", new Proxy(api.statSync(file), {}) instanceof fs.Stats);
const trapped = new Proxy(
  {},
  {
    getPrototypeOf(_target: any): any {
      throw new RangeError("trap");
    },
  },
);
try {
  console.log("trap", trapped instanceof fs.Stats);
} catch (error) {
  console.log("trap", error instanceof RangeError, (error as Error).message);
}

fs.rmSync(dir, { recursive: true, force: true });
