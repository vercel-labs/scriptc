// A crypto options bag is read like any other JavaScript object: an option's
// getter runs with the bag as receiver, an inherited member is found on the
// prototype chain, and a throwing getter's error reaches the caller.
// createHash, Hash.copy, createHmac, crypto.hash and createMac read their
// options this way, once per read.
import { createHash, createHmac, createMac, hash } from "node:crypto";

function attempt(label: string, run: () => unknown): void {
  try {
    console.log(label, run());
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, e.name, e.code, e.message);
  }
}

// options.outputLength through a getter, an inherited member, and a getter
// that answers from the bag itself: a SHAKE digest is as long as it answers.
let reads = 0;
const countedOutputLength = {
  get outputLength(): number {
    reads += 1;
    return 6;
  },
};
console.log("getter outputLength", createHash("shake128", countedOutputLength).digest("hex").length, reads);

const inheritedOutputLength: any = Object.create({ outputLength: 4 });
console.log("inherited outputLength", createHash("shake256", inheritedOutputLength).digest("hex").length);

const receiverBag: any = { size: 5 };
Object.defineProperty(receiverBag, "outputLength", {
  configurable: true,
  get(this: { size: number }): number {
    return this.size;
  },
});
console.log("receiver outputLength", createHash("shake128", receiverBag).digest("hex").length);

const base = createHash("shake128").update("copy");
console.log("copy getter", base.copy({ get outputLength(): number { return 7; } }).digest("hex").length);

// The cSHAKE options are read the same way, so a getter's answer reaches
// Node's digest check instead of reading as an absent option.
attempt("getter functionName", () =>
  createHash("shake128", {
    get functionName(): string {
      return "fn";
    },
  } as any).digest("hex").length,
);

// createHmac reads options.encoding before its key checks: a getter and an
// inherited member both name the key's input encoding.
const hexKey = createHmac("sha256", Buffer.from("6b6579", "hex")).update("x").digest("hex");
console.log("plain encoding", createHmac("sha256", "6b6579", { encoding: "hex" }).update("x").digest("hex") === hexKey);
console.log(
  "getter encoding",
  createHmac("sha256", "6b6579", { get encoding(): "hex" { return "hex"; } }).update("x").digest("hex") === hexKey,
);
const inheritedEncoding: any = Object.create({ encoding: "hex" });
console.log("inherited encoding", createHmac("sha256", "6b6579", inheritedEncoding).update("x").digest("hex") === hexKey);

// crypto.hash reads outputLength, then outputEncoding.
console.log("hash getter outputLength", hash("shake256", "abc", { get outputLength(): number { return 8; } }).length);
const base64Digest = hash("sha256", "abc", "base64");
console.log(
  "hash getter outputEncoding",
  hash("sha256", "abc", { get outputEncoding(): "base64" { return "base64"; } }) === base64Digest,
);
const inheritedEncodingOptions: any = Object.create({ outputEncoding: "base64" });
console.log("hash inherited outputEncoding", hash("sha256", "abc", inheritedEncodingOptions) === base64Digest);

// createMac reads options.digest before the extended options; with neither a
// getter nor an inherited member seen, it has no digest at all.
const key = Buffer.from("secret-key");
const expected = createHmac("sha256", key).update("hello world").digest("hex");
console.log(
  "createMac getter digest",
  createMac("hmac", key, { get digest(): string { return "sha256"; } }).update("hello world").final("hex") ===
    expected,
);
const inheritedDigest: any = Object.create({ digest: "sha256" });
console.log(
  "createMac inherited digest",
  createMac("hmac", key, inheritedDigest).update("hello world").final("hex") === expected,
);
attempt("createMac without digest", () => createMac("hmac", key, {}).update("hello world").final("hex").length);

// A throwing getter's error is the one the caller catches, and the call makes
// no check of its own before it.
attempt("throwing createHash", () =>
  createHash("sha256", {
    get outputLength(): number {
      throw new Error("createHash boom");
    },
  }).digest("hex"),
);
attempt("throwing copy", () =>
  createHash("sha256").update("x").copy({
    get outputLength(): number {
      throw new TypeError("copy boom");
    },
  }).digest("hex"),
);
attempt("throwing createHmac", () =>
  createHmac("sha256", "6b6579", {
    get encoding(): BufferEncoding {
      throw new RangeError("createHmac boom");
    },
  }).update("x").digest("hex"),
);
attempt("throwing hash", () =>
  hash("sha256", "abc", {
    get outputEncoding(): "buffer" {
      throw new Error("hash boom");
    },
  }),
);
attempt("throwing createMac", () =>
  createMac("hmac", key, {
    get digest(): string {
      throw new Error("createMac boom");
    },
  }).update("hello world").final("hex"),
);

// The same exception is catchable beside the call, and an option that reads
// undefined stays absent.
function caught(): string {
  try {
    createHash("sha256", {
      get outputLength(): number {
        throw new Error("inner");
      },
    });
    return "no throw";
  } catch (error) {
    return (error as Error).message;
  }
}
console.log("caught", caught());
console.log("undefined option", createHash("sha256", { outputLength: undefined }).update("x").digest("hex").length);
console.log(
  "undefined getter",
  createHash("sha256", { get outputLength(): number | undefined { return undefined; } }).update("x").digest("hex")
    .length,
);
