// A zlib options bag is read like any other JavaScript object: an option's
// getter runs with the bag as receiver, an inherited member is found on the
// prototype chain, a throwing getter's error reaches the caller, and
// `options.dictionary` takes an ArrayBuffer or a SharedArrayBuffer as the
// bytes it holds. The getters run in Node's order: the dictionary is copied
// before the ZlibBase reads, and DeflateRaw's windowBits rewrite is a
// property assignment.
import * as zlib from "node:zlib";

const data = Buffer.from("hello hello hello");
const dictionary = new TextEncoder().encode("hello");
const shared = new SharedArrayBuffer(dictionary.byteLength);
new Uint8Array(shared).set(dictionary);

function attempt(label: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, e.name, e.code === undefined ? e.message : e.code);
  }
}

function roundtrip(label: string, buffer: ArrayBuffer | SharedArrayBuffer): void {
  const packed = zlib.deflateSync(data, { dictionary: buffer } as any);
  const plain = zlib.inflateSync(packed, { dictionary: buffer } as any);
  console.log(label, packed.length, plain.toString());
}

roundtrip("dictionary arraybuffer", dictionary.buffer);
roundtrip("dictionary sharedarraybuffer", shared);

// The default level and a getter that answers 0 compress the same input to
// different lengths. A getter may answer the dictionary too.
const byDefault = zlib.deflateSync(data).length;
const byGetter = zlib.deflateSync(data, {
  get level() {
    return 0;
  },
} as any).length;
const byDictionaryGetter = zlib.deflateSync(data, {
  get dictionary() {
    return dictionary;
  },
} as any).length;
console.log("getter level", byDefault, byGetter, byDictionaryGetter);

// A member the bag inherits is read as well, and the getter runs.
let reads = 0;
const counted: any = Object.create({ level: 0 });
Object.defineProperty(counted, "memLevel", {
  configurable: true,
  get() {
    reads += 1;
    return 8;
  },
});
console.log(
  "inherited level",
  zlib.deflateSync(data, Object.create({ level: 0 }) as any).length,
  zlib.deflateSync(data, counted).length,
  reads > 0,
);

// The getter runs with the bag as its receiver: `this.level` is 6, so the
// strategy it answers is out of range.
function strategyFromLevel(this: any): number {
  return this.level;
}
const receiverBag: any = { level: 6 };
Object.defineProperty(receiverBag, "strategy", { configurable: true, get: strategyFromLevel });
attempt("receiver strategy", () => {
  zlib.deflateSync(data, receiverBag);
});

attempt("throwing getter", () => {
  zlib.deflateSync(data, {
    get level() {
      throw new Error("boom");
    },
  } as any);
});

attempt("dictionary number", () => {
  zlib.deflateSync(data, { dictionary: 5 } as any);
});

// The native init copies the dictionary before ZlibBase reads chunkSize, so
// a chunkSize getter that rewrites the dictionary's bytes changes nothing.
function mutated(label: string, view: Uint8Array, source: Uint8Array | ArrayBuffer | SharedArrayBuffer): void {
  const reference = zlib.deflateSync(data, { dictionary: new TextEncoder().encode("hello") });
  const packed = zlib.deflateSync(data, {
    dictionary: source,
    get chunkSize() {
      view.fill(0x58);
      return undefined;
    },
  } as any);
  console.log(label, packed.equals(reference), new TextDecoder().decode(view));
}
const mutatedView = new TextEncoder().encode("hello");
mutated("mutated view dictionary", mutatedView, mutatedView);
const mutatedBuffer = new TextEncoder().encode("hello");
mutated("mutated arraybuffer dictionary", mutatedBuffer, mutatedBuffer.buffer);
const mutatedShared = new SharedArrayBuffer(dictionary.byteLength);
const mutatedSharedView = new Uint8Array(mutatedShared);
mutatedSharedView.set(dictionary);
mutated("mutated sharedarraybuffer dictionary", mutatedSharedView, mutatedShared);

// DeflateRaw assigns windowBits 9 over 8 on the caller's bag: a setter sees
// the write and a getter-only member refuses it.
let assigned: unknown;
let stored = 8;
const withSetter: any = {
  get windowBits() {
    return stored;
  },
  set windowBits(value: number) {
    assigned = value;
    stored = value;
  },
};
const raw = zlib.deflateRawSync(data, withSetter);
console.log("deflateRaw setter", assigned, stored, zlib.inflateRawSync(raw).toString());
const plain: any = { windowBits: 8 };
zlib.deflateRawSync(data, plain);
console.log("deflateRaw data property", plain.windowBits);
const typedRawBag: zlib.ZlibOptions = { windowBits: 8 };
const rawStream = zlib.createDeflateRaw(typedRawBag);
console.log("createDeflateRaw typed bag", typedRawBag.windowBits);
rawStream.destroy();
try {
  zlib.deflateRawSync(data, {
    get windowBits() {
      return 8;
    },
  } as any);
  console.log("deflateRaw getter only", "no error");
} catch (error) {
  console.log("deflateRaw getter only", (error as Error).name);
}

// The order the getters run in decides which error is reported: Brotli's
// init reads no base option, so its chunkSize getter runs before its
// rejectGarbageAfterEnd getter.
attempt("brotli getter order", () => {
  zlib.brotliCompressSync(data, {
    get chunkSize(): number {
      throw new Error("chunkSize");
    },
    get rejectGarbageAfterEnd(): boolean {
      throw new Error("rejectGarbageAfterEnd");
    },
  } as any);
});

// Zlib() reads rejectGarbageAfterEnd for the native init, after the
// dictionary; ZlibBase then reads its own members and checks
// rejectGarbageAfterEnd again after maxOutputLength.
function traced(keys: string[]): { bag: any; order: string[] } {
  const order: string[] = [];
  const bag: any = {};
  for (const key of keys) {
    Object.defineProperty(bag, key, {
      configurable: true,
      get() {
        order.push(key);
        return key === "rejectGarbageAfterEnd" ? false : undefined;
      },
    });
  }
  return { bag, order };
}
const base = ["chunkSize", "flush", "finishFlush", "maxOutputLength", "rejectGarbageAfterEnd", "info"];
const brotliTrace = traced(base);
zlib.brotliCompressSync(data, brotliTrace.bag);
console.log("brotli read order", brotliTrace.order.join(" "));
const deflateTrace = traced(["windowBits", "level", "memLevel", "strategy", "dictionary", ...base]);
zlib.deflateSync(data, deflateTrace.bag);
console.log("deflate read order", deflateTrace.order.join(" "));
const inflateTrace = traced(["windowBits"]);
zlib.inflateSync(zlib.deflateSync(data), inflateTrace.bag);
console.log("inflate read order", inflateTrace.order.join(" "));

// An enumerable getter is read again when ZlibBase spreads `{ autoDestroy: true, ...opts }`
// for Transform, so returning a valid value first and throwing on the second read throws.
let enumerableReads = 0;
const enumerableThrowBag = {
  get level(): number {
    enumerableReads += 1;
    if (enumerableReads > 1) throw new Error("second read");
    return 0;
  },
};
attempt("enumerable throwing second read", () => {
  zlib.deflateSync(data, enumerableThrowBag);
});
console.log("enumerable throwing reads", enumerableReads);

const enumOrder: string[] = [];
const enumBag: any = {};
for (const key of ["windowBits", "level", "chunkSize", "info", "rejectGarbageAfterEnd"]) {
  Object.defineProperty(enumBag, key, {
    enumerable: true,
    configurable: true,
    get() {
      enumOrder.push(key);
      return key === "rejectGarbageAfterEnd" ? false : undefined;
    },
  });
}
zlib.deflateSync(data, enumBag);
console.log("deflate enumerable read order", enumOrder.join(" "));

// The typed `info: true` overload parses options once and shares them between the
// returned engine and compression, so a non-enumerable getter runs once.
let infoLevelReads = 0;
const infoTypedBag: zlib.ZlibOptions & { info: true } = { info: true };
Object.defineProperty(infoTypedBag, "level", {
  configurable: true,
  get() {
    infoLevelReads += 1;
    if (infoLevelReads > 1) throw new Error("second info level read");
    return 0;
  },
});
const infoTypedResult = zlib.deflateSync(data, infoTypedBag) as {
  buffer: Buffer;
  engine: zlib.Deflate;
};
console.log(
  "info typed non-enumerable getter",
  infoLevelReads,
  infoTypedResult.buffer.length,
  infoTypedResult.engine.bytesWritten,
);
