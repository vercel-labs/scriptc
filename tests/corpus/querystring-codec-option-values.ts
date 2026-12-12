// node:querystring's function-valued codec options over typed values: the
// encoder runs once per key and once per value in Node's own order and its
// throw stops stringify, and a decoder that throws falls back to the lenient
// unescape. A live separator hook reads the record as the loop reaches it.
import * as qs from "node:querystring";

function attempt(label: string, fn: () => unknown): void {
  try {
    console.log(label, "ok", JSON.stringify(fn()));
  } catch (e) {
    const err = e as Error;
    console.log(label, "ERR", err.name, err.message);
  }
}

const entries = (p: ReturnType<typeof qs.parse>): string => JSON.stringify(Object.entries(p));
const record: { list: string[]; n: number; flag: boolean; empty: string } = { list: ["a b", "c"], n: 1e21, flag: true, empty: "" };
const calls: string[] = [];
const encode = (text: string): string => (calls.push(text), text.toUpperCase());
console.log("encode", qs.stringify(record, undefined, undefined, { encodeURIComponent: encode }), JSON.stringify(calls));
attempt("encode throws", () =>
  qs.stringify({ a: "1", b: "2" }, undefined, undefined, {
    encodeURIComponent: (text: string) => {
      if (text === "b") throw new RangeError("encoder");
      return text;
    },
  }),
);
attempt("encode not a function", () =>
  qs.stringify({ a: "x y" }, undefined, undefined, { encodeURIComponent: 5 as unknown as (s: string) => string }),
);
const live: { a: string; b: string; c: string } = { a: "1", b: "2", c: "3" };
const mutatingSep: any = { toString: () => ((live.c = "4"), "&") };
console.log("record live sep", qs.stringify(live, mutatingSep), JSON.stringify(live));
const liveList: { list: string[]; tail: string } = { list: ["1", "2"], tail: "t" };
const growingSep: any = { toString: () => (liveList.list.length === 2 && liveList.list.push("3"), "&") };
console.log("record live array", qs.stringify(liveList, growingSep), JSON.stringify(liveList));
const replaced: Record<string, string[]> = { a: ["x", "y"] };
const replacingEq: any = { toString: () => ((replaced.a = ["NEW"]), "=") };
console.log("dict eq replace", qs.stringify(replaced, "&", replacingEq), JSON.stringify(replaced));
const encoded: Record<string, string[]> = { a: ["1"], b: ["x", "y"] };
const shrinker = (text: string): string => (encoded.b!.pop(), text);
console.log("dict encode shrink", qs.stringify(encoded, "&", "=", { encodeURIComponent: shrinker }), JSON.stringify(encoded));
const decoded: string[] = [];
const upper = (text: string): string => (decoded.push(text), text.toUpperCase());
console.log("decode", entries(qs.parse("a+b=c%20d&e=&=f", undefined, undefined, { decodeURIComponent: upper })), JSON.stringify(decoded));
attempt("decode throws", () =>
  entries(
    qs.parse("a%20b=c%zz", undefined, undefined, {
      decodeURIComponent: () => {
        throw new RangeError("decoder");
      },
    }),
  ),
);
