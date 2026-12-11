// querystring.stringify stops at the first lone surrogate: Node's encode()
// throws URIError [ERR_INVALID_URI] inside the loop, before the next key is
// read, so a later getter never runs (and cannot replace the pending error
// with its own). Node is the oracle.
import * as qs from "node:querystring";

const reads: string[] = [];

function report(label: string, stringify: () => string): void {
  reads.length = 0;
  try {
    console.log(label, "ok", stringify(), JSON.stringify(reads));
  } catch (error) {
    const e = error as Error & { code?: string };
    console.log(label, e.name, e.code, JSON.stringify(e.message), JSON.stringify(reads));
  }
}

// A lone surrogate in a value.
report("value", () => {
  const o = {
    a: "\uD800",
    get b() {
      reads.push("b");
      return "2";
    },
  };
  return qs.stringify(o);
});

// A lone surrogate in a key.
report("key", () => {
  const o = {
    "\uD800": "1",
    get b() {
      reads.push("b");
      return "2";
    },
  };
  return qs.stringify(o);
});

// A lone surrogate in the first element of an array value.
report("array", () => {
  const o = {
    a: ["\uD800", "ok"],
    get b() {
      reads.push("b");
      return "2";
    },
  };
  return qs.stringify(o);
});

// A later getter that throws: the URIError stays the one that is reported.
report("throwing", () => {
  const o = {
    a: "\uD800",
    get b(): string {
      reads.push("b");
      throw new Error("boom");
    },
  };
  return qs.stringify(o);
});
