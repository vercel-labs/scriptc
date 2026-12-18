// node:module's SourceMap findEntry and findOrigin convert their arguments with
// ToNumber in argument order, and an argument whose conversion throws ends the
// call at once: the next argument is not converted (so its valueOf never runs
// and its own error cannot replace the first one) and no answer object is
// built. The calls go through a dynamic receiver so the arguments reach the
// method as values.
import { SourceMap } from "node:module";
import type { SourceMapping, SourceOrigin } from "node:module";

const map = new SourceMap({
  version: 3,
  file: "out.js",
  sourceRoot: "",
  sources: ["a.ts"],
  sourcesContent: ["let a = 1;"],
  names: ["a"],
  mappings: "AAAAA",
});
const dynamic = map as any;

// The first argument throws, so the second one's conversion never runs: a
// BigInt would otherwise report its own error and replace the Symbol's.
try {
  dynamic.findEntry(Symbol("point"), 1n);
  console.log("symbol then bigint answered");
} catch (error) {
  const typeError = error instanceof TypeError;
  const message = error instanceof Error ? error.message : String(error);
  console.log("symbol then bigint throws", typeError, message);
}

try {
  dynamic.findOrigin(Symbol("point"), 1n);
  console.log("origin symbol then bigint answered");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log("origin symbol then bigint throws", message);
}

// The first argument's valueOf throws, so the second one's valueOf never runs.
let calls = 0;
const second = {
  valueOf() {
    calls++;
    return 0;
  },
};

try {
  dynamic.findOrigin(
    {
      valueOf() {
        throw new Error("first");
      },
    },
    second,
  );
  console.log("origin first answered");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log("origin first throws", message, calls);
}

// A throwing valueOf accessor ends the conversion at its getter: the toString
// accessor never runs (its error would replace the first one), and neither
// does the second argument's conversion.
const reads = { valueOf: 0, toString: 0 };
const throwingGetters = {
  get valueOf() {
    reads.valueOf++;
    throw new Error("getter error");
  },
  get toString() {
    reads.toString++;
    throw new Error("toString getter error");
  },
};

try {
  dynamic.findEntry(throwingGetters, 1n);
  console.log("getter findEntry answered");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log("getter findEntry throws", message, reads.valueOf, reads.toString);
}

reads.valueOf = 0;
reads.toString = 0;
try {
  dynamic.findOrigin(throwingGetters, 1n);
  console.log("getter findOrigin answered");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log("getter findOrigin throws", message, reads.valueOf, reads.toString);
}

// The pending exception clears with the catch: later calls answer normally.
const entry = map.findEntry(0, 0) as SourceMapping;
console.log(
  "entry",
  entry.generatedLine,
  entry.generatedColumn,
  entry.originalSource,
  entry.originalLine,
  entry.originalColumn,
);
const origin = map.findOrigin(1, 1) as SourceOrigin;
console.log("origin", origin.name, origin.fileName, origin.lineNumber, origin.columnNumber);
console.log("second calls", calls);

// A second argument that throws on its own still reports its error.
try {
  dynamic.findEntry(0, {
    valueOf() {
      throw new Error("second");
    },
  });
  console.log("second argument answered");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.log("second argument throws", message);
}

const after = map.findOrigin(1, 1) as SourceOrigin;
console.log("after", after.fileName, after.lineNumber, after.columnNumber);
