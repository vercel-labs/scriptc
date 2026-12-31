// A `sorted` comparison function that throws while a getter's result renders:
// Node formats that result inside the getter's try, so the accessor answers
// `[Getter: <Inspection threw (...)>]` and the inspection goes on with the
// next property. A render that failed outside a getter runs no more of the
// program's code, so the error reaches the caller as the one the comparison
// threw, and no getter behind the failed entry runs. Node is the oracle.
import { inspect } from "node:util";

const boom = new Error("comparator threw");

function compare(): number {
  throw boom;
}

function compareText(): number {
  throw "comparison failed";
}

// The comparison fails in a Map key's own frame, so the value behind it
// renders no getter.
let getterRuns = 0;
const value = {
  get p(): number {
    getterRuns++;
    return 1;
  },
};
const byKey = new Map<unknown, unknown>([[{ b: 1, a: 2 }, value]]);
try {
  console.log("getter", inspect(byKey, { sorted: compare, getters: true }));
} catch (error) {
  console.log("getter", "threw", error === boom, getterRuns);
}

// A getter whose result's own render fails: the failure is contained, so the
// inspect call answers text.
const contained = {
  get first(): unknown {
    return new Map<unknown, unknown>([[{ b: 1, a: 2 }, 1]]);
  },
};
console.log(
  "contained",
  inspect(new Map<string, unknown>([["k", contained]]), {
    sorted: compareText,
    getters: true,
    depth: 6,
  }),
);

// Contained per getter: the next value's getter still runs, and the Map's own
// frame then sorts and reports its comparison's error.
let laterRuns = 0;
const failingValue = {
  get one(): unknown {
    return new Map<unknown, unknown>([[{ b: 1, a: 2 }, 1]]);
  },
};
const laterValue = {
  get two(): number {
    laterRuns++;
    return 7;
  },
};
try {
  inspect(new Map<string, unknown>([["a", failingValue], ["b", laterValue]]), {
    sorted: compareText,
    getters: true,
    depth: 6,
  });
} catch (error) {
  console.log("continued", error === "comparison failed", laterRuns);
}

// A DataView's [buffer] entry renders the backing ArrayBuffer, whose frame
// sorts as well.
try {
  console.log("dataview", inspect(new DataView(new ArrayBuffer(4)), { sorted: compare }));
} catch (error) {
  console.log("dataview", "threw", error === boom);
}
