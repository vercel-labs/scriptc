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

function show(parsed: ReturnType<typeof qs.parse>): string {
  return JSON.stringify(Object.entries(parsed));
}

const record: { list: string[]; n: number; flag: boolean; empty: string } = {
  list: ["a b", "c"],
  n: 1e21,
  flag: true,
  empty: "",
};

const calls: string[] = [];
console.log(
  "encode",
  qs.stringify(record, undefined, undefined, {
    encodeURIComponent: (text: string) => {
      calls.push(text);
      return text.toUpperCase();
    },
  }),
  JSON.stringify(calls),
);

attempt("encode throws", () =>
  qs.stringify({ a: "1", b: "2" }, undefined, undefined, {
    encodeURIComponent: (text: string) => {
      if (text === "b") throw new RangeError("encoder");
      return text;
    },
  }),
);
attempt("encode not a function", () =>
  qs.stringify({ a: "x y" }, undefined, undefined, {
    encodeURIComponent: 5 as unknown as (input: string) => string,
  }),
);

const liveRecord: { a: string; b: string; c: string } = { a: "1", b: "2", c: "3" };
const mutatingSep: any = {
  toString: () => {
    liveRecord.c = "4";
    return "&";
  },
};
console.log("record live sep", qs.stringify(liveRecord, mutatingSep), JSON.stringify(liveRecord));

const liveList: { list: string[]; tail: string } = { list: ["1", "2"], tail: "t" };
let pushes = 0;
const growingSep: any = {
  toString: () => {
    if (pushes++ === 0) liveList.list.push("3");
    return "&";
  },
};
console.log("record live array", qs.stringify(liveList, growingSep), JSON.stringify(liveList));

const replaced: Record<string, string[]> = { a: ["x", "y"] };
const replacingEq: any = {
  toString: () => {
    replaced.a = ["NEW"];
    return "=";
  },
};
console.log(
  "dict eq replace",
  qs.stringify(replaced, "&", replacingEq),
  JSON.stringify(replaced),
);

const encoded: Record<string, string[]> = { a: ["1"], b: ["x", "y"] };
console.log(
  "dict encode shrink",
  qs.stringify(encoded, "&", "=", {
    encodeURIComponent: (text: string) => {
      encoded.b!.pop();
      return text;
    },
  }),
  JSON.stringify(encoded),
);


const decoded: string[] = [];
console.log(
  "decode",
  show(
    qs.parse("a+b=c%20d&e=&=f", undefined, undefined, {
      decodeURIComponent: (text: string) => {
        decoded.push(text);
        return text.toUpperCase();
      },
    }),
  ),
  JSON.stringify(decoded),
);
attempt("decode throws", () =>
  show(
    qs.parse("a%20b=c%zz", undefined, undefined, {
      decodeURIComponent: () => {
        throw new RangeError("decoder");
      },
    }),
  ),
);
