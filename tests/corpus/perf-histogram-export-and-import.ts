import * as perf_hooks from "node:perf_hooks";

type AnyErr = Error & { code?: string };

const hex = (data: Uint8Array): string => {
  let out = "";
  for (const byte of data) out += (byte < 16 ? "0" : "") + byte.toString(16);
  return out;
};

function histoBytes(
  lowest: number,
  highest: number,
  figures: number,
  total: number,
  min: number,
  max: number,
  countsLen: number,
  pairs: number[],
): Uint8Array {
  const out: number[] = [];
  const head = (major: number, n: number): void => {
    if (n < 24) {
      out.push(major * 32 + n);
    } else if (n < 0x100) {
      out.push(major * 32 + 24);
      out.push(n);
    } else if (n < 0x10000) {
      out.push(major * 32 + 25);
      out.push(n >> 8);
      out.push(n & 0xff);
    } else {
      out.push(major * 32 + 26);
      for (let shift = 24; shift >= 0; shift -= 8) out.push(Math.floor(n / 2 ** shift) & 0xff);
    }
  };
  const field = (key: number, value: number): void => {
    head(0, key);
    head(0, value);
  };
  head(5, 11);
  field(0, 1);
  field(1, lowest);
  field(2, highest);
  field(3, figures);
  field(4, total);
  field(5, min);
  field(6, max);
  field(7, 0);
  head(0, 8);
  out.push(0xfb, 0x3f, 0xf0, 0, 0, 0, 0, 0, 0);
  field(9, countsLen);
  head(0, 10);
  head(4, pairs.length);
  for (const value of pairs) head(0, value);
  return Uint8Array.from(out);
}

function attempt(label: string, fn: () => unknown): void {
  try {
    const value = fn() as { count?: number };
    console.log(label, "ok", typeof value === "object" ? value.count : value);
  } catch (error) {
    const e = error as AnyErr;
    console.log(label, e.name, e.code, JSON.stringify(e.message));
  }
}

const empty = perf_hooks.createHistogram();
console.log("empty export", empty.export().constructor === Uint8Array, empty.export().length, hex(empty.export()));

const counted = perf_hooks.createHistogram();
for (const value of [1, 5, 100]) counted.record(value);
console.log("counted export", hex(counted.export()));

const custom = perf_hooks.createHistogram({ lowest: 10, highest: 1000, figures: 2 });
custom.record(20);
console.log("custom export", hex(custom.export()));

const back = perf_hooks.importHistogram(counted.export());
console.log(
  "imported",
  back.count,
  back.min,
  back.max,
  back.mean,
  back.stddev,
  back.percentile(50),
  back.percentiles.get(50),
  String(back.percentileBigInt(50)),
  String(back.countBigInt),
);
console.log("imported percentiles", JSON.stringify([...back.percentiles]));
console.log("re-export", hex(back.export()) === hex(counted.export()));
console.log("empty import", perf_hooks.importHistogram(empty.export()).count);

const single = perf_hooks.createHistogram({ lowest: 10, highest: 1000, figures: 2 });
single.record(1);
console.log("single export", hex(single.export()));
const singleBack = perf_hooks.importHistogram(single.export());
console.log("single import", singleBack.count, singleBack.min, singleBack.max, singleBack.mean);
console.log("single re-export", hex(singleBack.export()) === hex(single.export()));

const repeated = perf_hooks.importHistogram(histoBytes(10, 1000, 2, 5, 0, 0, 256, [3, 1, 0, 4, 1, 1]));
console.log("repeat bucket", repeated.count, repeated.min, repeated.max, hex(repeated.export()));
console.log("repeat percentiles", JSON.stringify([...repeated.percentiles]));

const zeroBucket = perf_hooks.importHistogram(histoBytes(10, 1000, 2, 2, 0, 0, 256, [0, 1, 0, 2]));
console.log("zero bucket", zeroBucket.count, hex(zeroBucket.export()), JSON.stringify([...zeroBucket.percentiles]));

const trailing = new Uint8Array(counted.export().length + 3);
trailing.set(counted.export());
console.log("trailing bytes", perf_hooks.importHistogram(trailing).count);

const arrayBufferArg: any = new ArrayBuffer(4);
attempt("arraybuffer", () => perf_hooks.importHistogram(arrayBufferArg));
const undefinedArg: any = Array.prototype.at.call([], 0);
attempt("undefined", () => perf_hooks.importHistogram(undefinedArg));
const numberArg: any = 5;
attempt("number", () => perf_hooks.importHistogram(numberArg));
const stringArg: any = "abc";
attempt("string", () => perf_hooks.importHistogram(stringArg));
const uint16Arg: any = new Uint16Array([1, 2]);
attempt("uint16", () => perf_hooks.importHistogram(uint16Arg));
const dataViewArg: any = new DataView(new ArrayBuffer(4));
attempt("dataview", () => perf_hooks.importHistogram(dataViewArg));

attempt("empty bytes", () => perf_hooks.importHistogram(new Uint8Array(0)));
attempt("empty map", () => perf_hooks.importHistogram(new Uint8Array([0xa0])));
attempt("truncated", () => perf_hooks.importHistogram(empty.export().slice(0, 10)));

const pairHeader = repeated.export();
let pairAt = pairHeader.length - 1;
while (pairAt >= 0 && (pairHeader[pairAt]! & 0xe0) !== 0x80) pairAt--;
const hugeCount = Uint8Array.from([...pairHeader.slice(0, pairAt), 0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
attempt("huge pair count", () => perf_hooks.importHistogram(hugeCount));

const floatOne = [0xfb, 0x3f, 0xf0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
const flat = [...counted.export()];
let floatAt = -1;
for (let i = 0; i + floatOne.length <= flat.length; i++) {
  if (floatOne.every((byte, k) => flat[i + k] === byte)) {
    floatAt = i;
    break;
  }
}
const nestedValue: number[] = [];
for (let i = 0; i < 200; i++) nestedValue.push(0x81);
const deep = Uint8Array.from([...flat.slice(0, floatAt), ...nestedValue, ...flat.slice(floatAt + floatOne.length)]);
attempt("deep nesting", () => perf_hooks.importHistogram(deep));
attempt("garbage", () => perf_hooks.importHistogram(new Uint8Array([1, 2, 3])));

const versionBytes = new Uint8Array(empty.export());
versionBytes[2] = 2;
attempt("version 2", () => perf_hooks.importHistogram(versionBytes));

const lengthBytes = new Uint8Array(empty.export());
for (let i = 0; i + 1 < lengthBytes.length; i++) {
  if (lengthBytes[i] === 0x09 && lengthBytes[i + 1] === 0x19) {
    lengthBytes[i + 2] = 0xb1;
    break;
  }
}
attempt("counts length", () => perf_hooks.importHistogram(lengthBytes));

const oddPairs = new Uint8Array(histoBytes(10, 1000, 2, 1, 0, 0, 256, [3]));
attempt("odd pairs", () => perf_hooks.importHistogram(oddPairs));

const pastLength = new Uint8Array(histoBytes(10, 1000, 2, 1, 0, 0, 256, [256, 1]));
attempt("index past length", () => perf_hooks.importHistogram(pastLength));

const pairBytes = new Uint8Array(counted.export());
pairBytes[pairBytes.length - 1] = 0x00;
attempt("zero count pair", () => perf_hooks.importHistogram(pairBytes));

const interval = perf_hooks.monitorEventLoopDelay({ resolution: 1 });
const emptyExport = interval.export();
const emptyRestored = perf_hooks.importHistogram(emptyExport);
console.log("interval empty", JSON.stringify([...interval.percentiles]), interval.percentile(50), hex(emptyExport));
console.log("interval empty import", emptyRestored.count, hex(emptyRestored.export()) === hex(emptyExport));
interval.enable();
await new Promise<void>((resolve) => setTimeout(resolve, 30));
interval.disable();
const keys = [...interval.percentiles.keys()];
console.log(
  "interval percentiles",
  interval.count > 0,
  keys[0] === 0,
  keys[keys.length - 1] === 100,
  keys.length >= 5,
  interval.percentiles.get(50) !== undefined,
);
const at = interval.percentilesAt([50, 99]);
console.log("interval percentilesAt", at.size, [...at.keys()].join(","), typeof at.get(50), typeof at.get(99));
const exported = interval.export();
console.log("interval export", exported.constructor === Uint8Array, exported.length > 40, hex(exported).slice(0, 34));
const restored = perf_hooks.importHistogram(exported);
console.log(
  "interval import",
  restored.count === interval.count,
  restored.min === interval.min,
  restored.max === interval.max,
  hex(restored.export()) === hex(exported),
);
console.log("done");
