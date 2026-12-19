// Every argument of an assertion is evaluated, including one whose static
// type is null, undefined or void: a call whose result is void, the `void`
// operator and a comma expression can all carry effects. The comparison
// fast paths read no runtime value from such an operand, so they must run
// its expression once, in argument order, on the passing path too, and the
// failures they report keep Node's operator, message and recorded values.
import assert from "node:assert";

const order: string[] = [];
function note(label: string): void {
  order.push(label);
}
function undef(label: string): undefined {
  note(label);
  return undefined;
}
function nothing(label: string): void {
  note(label);
}
function boom(label: string): undefined {
  note(label);
  throw new RangeError(`boom:${label}`);
}
function flush(label: string): void {
  console.log(label, order.join(","));
  order.length = 0;
}

interface Box {
  n: number;
}
const box: Box = { n: 1 };
const nulled: Box | null = null;
function pick(which: number): Box | undefined {
  const found = which > 0 ? box : undefined;
  order.push(found === undefined ? "pick:none" : "pick:box");
  return found;
}

// The recorded values of a failed assertion, by type and field rather than
// by a stringified form: an object compares as its fields.
function describe(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "object") return JSON.stringify(value);
  return `${typeof value}:${String(value)}`;
}

function shown(e: unknown): string {
  const error = e as {
    name: string;
    code?: string;
    operator?: string;
    message: string;
    actual?: unknown;
    expected?: unknown;
    generatedMessage?: boolean;
  };
  return [
    error.name,
    error.code,
    error.operator === undefined ? "no-operator" : error.operator,
    JSON.stringify(error.message),
    "actual=" + describe(error.actual),
    "expected=" + describe(error.expected),
    "generated=" + String(error.generatedMessage),
  ].join(" | ");
}

function attempt(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "passed");
  } catch (e) {
    console.log(label, shown(e));
  }
}

// strictEqual against a nullable composite: the unit side is an argument
// that has effects, on either side of the comparison, and the union side
// runs once, at its own position.
assert.strictEqual(pick(-1), undef("strict-pass-right"));
flush("strict-pass-right");
assert.strictEqual(undef("strict-pass-left"), pick(-1));
flush("strict-pass-left");
assert.strictEqual(pick(-1), (note("strict-pass-comma"), undefined));
flush("strict-pass-comma");
assert.strictEqual(pick(-1), nothing("strict-pass-void"));
flush("strict-pass-void");
assert.strictEqual(pick(-1), void note("strict-pass-void-expr"));
flush("strict-pass-void-expr");
assert.strictEqual(nulled, (note("strict-pass-null"), null));
flush("strict-pass-null");

// The failing path evaluates the same operands once, in the same order,
// before it reports.
attempt("strict-fail-right", () => assert.strictEqual(pick(1), undef("strict-fail-right")));
flush("strict-fail-right");
attempt("strict-fail-left", () => assert.strictEqual((note("strict-fail-left"), undefined), pick(1)));
flush("strict-fail-left");
attempt("strict-fail-void", () => assert.strictEqual(pick(1), nothing("strict-fail-void")));
flush("strict-fail-void");
attempt("strict-not", () => assert.notStrictEqual(pick(-1), (note("strict-not"), undefined)));
flush("strict-not");
attempt("strict-not-pass", () => assert.notStrictEqual(pick(1), undef("strict-not-pass")));
flush("strict-not-pass");

// deepStrictEqual between two unit-typed operands: neither reads a value,
// so both still run, left to right, and the negated form reports Node's
// operator, message, actual and expected.
assert.deepStrictEqual(undef("deep-a"), undef("deep-b"));
flush("deep-undefined");
assert.deepStrictEqual((note("deep-c"), undefined), (note("deep-d"), undefined));
flush("deep-comma");
assert.deepStrictEqual(null, (note("deep-e"), null));
flush("deep-null");
assert.deepStrictEqual(nothing("deep-f"), nothing("deep-g"));
flush("deep-void");
assert.deepStrictEqual(void note("deep-h"), void note("deep-i"));
flush("deep-void-expr");
attempt("deep-not", () => assert.notDeepStrictEqual((note("deep-j"), undefined), (note("deep-k"), undefined)));
flush("deep-not");
attempt("deep-not-void", () => assert.notDeepStrictEqual(nothing("deep-l"), nothing("deep-m")));
flush("deep-not-void");
attempt("deep-not-null", () => assert.notDeepStrictEqual((note("deep-n"), null), (note("deep-o"), null)));
flush("deep-not-null");

// assert.ifError's passing form evaluates its null, undefined or void
// argument before it passes quietly.
assert.ifError(undef("iferror-undefined"));
flush("iferror-undefined");
assert.ifError((note("iferror-comma"), undefined));
flush("iferror-comma");
assert.ifError((note("iferror-null"), null));
flush("iferror-null");
assert.ifError(nothing("iferror-void"));
flush("iferror-void");
assert.ifError(void note("iferror-void-expr"));
flush("iferror-void-expr");

// The same operands in the neighbouring forms: two unit operands compared
// directly, the loose and partial deep comparisons, and assert.ok over a
// unit expression.
assert.strictEqual((note("pair-left"), undefined), (note("pair-right"), undefined));
flush("pair");
attempt("pair-not", () =>
  assert.notStrictEqual((note("pair-not-left"), null), (note("pair-not-right"), null)),
);
flush("pair-not");
assert.deepEqual((note("loose-left"), undefined), undef("loose-right"));
flush("loose");
attempt("loose-not", () =>
  assert.notDeepEqual((note("loose-not-left"), undefined), undef("loose-not-right")),
);
flush("loose-not");
assert.partialDeepStrictEqual((note("partial-left"), undefined), (note("partial-right"), undefined));
flush("partial");
attempt("partial-mixed", () =>
  assert.partialDeepStrictEqual((note("partial-null"), null), (note("partial-undef"), undefined)),
);
flush("partial-mixed");
attempt("ok-unit", () => assert.ok((note("ok-unit"), undefined)));
flush("ok-unit");
attempt("ok-message", () => assert.ok((note("ok-true"), true), (note("ok-message"), "msg")));
flush("ok-message");

// assert.ok's message is an argument too: a message that runs an assertion
// of its own leaves the outer failure's operator and expected intact.
function nestedMessage(tag: string): string {
  note(`${tag}:message`);
  try {
    assert.ok(false, "inner");
  } catch {
    note(`${tag}:caught`);
  }
  return "outer message";
}
attempt("ok-nested", () => assert.ok(nothing("ok-task"), nestedMessage("ok-nested")));
flush("ok-nested");
const zero = 0;
attempt("ok-nested-falsy", () => assert.ok(zero, nestedMessage("ok-nested-falsy")));
flush("ok-nested-falsy");

// assert.ok reads its value before the message runs: a message that
// reassigns the variable changes neither the verdict nor the recorded actual.
let okActual = Boolean(zero);
attempt("ok-rebind", () => assert.ok(okActual, (okActual = true, "rebound")));
flush("ok-rebind");
let okNumber = zero;
attempt("ok-rebind-value", () => assert.ok(okNumber, (okNumber = 7, new Error("ok-value"))));
flush("ok-rebind-value");
let okLater = !Boolean(zero);
attempt("ok-rebind-pass", () => assert.ok(okLater, (okLater = false, "unused")));
flush("ok-rebind-pass");
console.log("ok-rebind-after", okActual, okNumber, okLater);

// The typed deep comparisons decide after every argument ran, the message
// included, so a message that mutates an operand changes the verdict.
const looseMessageTarget: Box = { n: 1 };
const looseMessageOther: Box = { n: 1 };
attempt("loose-message-mutation", () =>
  assert.deepEqual(
    looseMessageTarget,
    looseMessageOther,
    (looseMessageTarget.n = 2, new Error("loose-mutation")),
  ),
);
flush("loose-message-mutation");
attempt("loose-message-repair", () =>
  assert.deepEqual(
    looseMessageTarget,
    looseMessageOther,
    (looseMessageTarget.n = 1, new Error("loose-repair")),
  ),
);
flush("loose-message-repair");
attempt("loose-message-string", () =>
  assert.notDeepEqual(looseMessageTarget, looseMessageOther, (looseMessageTarget.n = 3, "str")),
);
flush("loose-message-string");
const partialMessageTarget: Box = { n: 1 };
const partialMessageOther: Box = { n: 1 };
attempt("partial-message-mutation", () =>
  assert.partialDeepStrictEqual(
    partialMessageTarget,
    partialMessageOther,
    (partialMessageTarget.n = 2, new Error("partial-mutation")),
  ),
);
flush("partial-message-mutation");
attempt("partial-message-repair", () =>
  assert.partialDeepStrictEqual(
    partialMessageTarget,
    partialMessageOther,
    (partialMessageTarget.n = 1, new Error("partial-repair")),
  ),
);
flush("partial-message-repair");
attempt("partial-message-string", () =>
  assert.partialDeepStrictEqual(
    partialMessageTarget,
    partialMessageOther,
    (partialMessageOther.n = 5, "str"),
  ),
);
flush("partial-message-string");

// The comparison can run user code: a getter reached through a typed
// record's unknown field. A getter that runs an assertion with its own Error
// message leaves the outer message in place, so the failing outer comparison
// throws the outer Error.
interface Holder {
  label: string;
  data: unknown;
}
function reentrantData(tag: string, y: number): unknown {
  return {
    get y(): number {
      note(`${tag}:getter`);
      try {
        assert.ok(false, new Error(`${tag}:inner`));
      } catch (e) {
        note(`${tag}:caught:${(e as Error).message}`);
      }
      return y;
    },
  };
}
const reentrantHolder: Holder = { label: "h", data: reentrantData("partial-getter", 1) };
const reentrantExpected: Holder = { label: "h", data: { y: 2 } };
attempt("partial-getter", () =>
  assert.partialDeepStrictEqual(
    reentrantHolder,
    reentrantExpected,
    (note("partial-getter:message"), new Error("partial-getter:outer")),
  ),
);
flush("partial-getter");
const reentrantMatch: Holder = { label: "h", data: { y: 1 } };
attempt("partial-getter-pass", () =>
  assert.partialDeepStrictEqual(
    reentrantHolder,
    reentrantMatch,
    (note("partial-getter-pass:message"), new Error("partial-getter-pass:outer")),
  ),
);
flush("partial-getter-pass");

// The same getter on top-level checked-dynamic operands: the comparison runs
// it with the outer message held, and an Error message is thrown before the
// failure renders the operands.
const dynamicActual: unknown = reentrantData("dyn-strict", 1);
const dynamicExpected: unknown = { y: 2 };
attempt("dyn-strict-getter", () =>
  assert.deepStrictEqual(dynamicActual, dynamicExpected, new Error("dyn-strict:outer")),
);
flush("dyn-strict-getter");
const dynamicPartial: unknown = reentrantData("dyn-partial", 1);
attempt("dyn-partial-getter", () =>
  assert.partialDeepStrictEqual(dynamicPartial, dynamicExpected, new Error("dyn-partial:outer")),
);
flush("dyn-partial-getter");
const dynamicLoose: unknown = reentrantData("dyn-loose", 1);
attempt("dyn-loose-getter", () =>
  assert.deepEqual(dynamicLoose, dynamicExpected, new Error("dyn-loose:outer")),
);
flush("dyn-loose-getter");
const dynamicMatch: unknown = { y: 1 };
attempt("dyn-strict-getter-pass", () =>
  assert.deepStrictEqual(
    reentrantData("dyn-pass", 1),
    dynamicMatch,
    new Error("dyn-pass:outer"),
  ),
);
flush("dyn-strict-getter-pass");
// A comparison that throws leaves no message behind for a later failure.
const throwingActual: unknown = {
  get y(): number {
    throw new RangeError("getter threw");
  },
};
attempt("dyn-strict-throws", () =>
  assert.deepStrictEqual(throwingActual, dynamicExpected, new Error("dyn-throws:outer")),
);
attempt("dyn-strict-after-throw", () => assert.deepStrictEqual(dynamicMatch, dynamicExpected));

// deepStrictEqual over typed operands compares after the message ran.
const strictMessageTarget: Box = { n: 1 };
const strictMessageOther: Box = { n: 1 };
attempt("strict-deep-message-mutation", () =>
  assert.deepStrictEqual(
    strictMessageTarget,
    strictMessageOther,
    (strictMessageTarget.n = 2, new Error("strict-deep-mutation")),
  ),
);
flush("strict-deep-message-mutation");
attempt("strict-deep-message-repair", () =>
  assert.deepStrictEqual(
    strictMessageTarget,
    strictMessageOther,
    (strictMessageTarget.n = 1, "strict-deep-repair"),
  ),
);
flush("strict-deep-message-repair");
attempt("not-strict-deep-message", () =>
  assert.notDeepStrictEqual(
    strictMessageTarget,
    strictMessageOther,
    (strictMessageOther.n = 3, "not-strict-deep"),
  ),
);
flush("not-strict-deep-message");
const bytesTarget = new Uint8Array([1, 2]);
const bytesOther = new Uint8Array([1, 2]);
attempt("bytes-deep-message-mutation", () =>
  assert.deepStrictEqual(bytesTarget, bytesOther, ((bytesTarget[0] = 9), "bytes-mutation")),
);
flush("bytes-deep-message-mutation");

// A later operand that mutates an earlier one is rendered as Node renders
// it: the recorded copy is made after every argument ran.
const partialTarget: Box = { n: 1 };
attempt("partial-mutation", () =>
  assert.partialDeepStrictEqual(partialTarget, (partialTarget.n = 2, undefined)),
);
flush("partial-mutation");
const looseTarget: Box = { n: 1 };
attempt("loose-mutation", () => assert.deepEqual(looseTarget, (looseTarget.n = 2, undefined)));
flush("loose-mutation");

// An argument that throws ends the assertion before it decides anything,
// with the earlier argument's effects already done.
attempt("strict-abrupt", () => assert.strictEqual(pick(-1), boom("strict-abrupt")));
flush("strict-abrupt");
attempt("deep-abrupt", () =>
  assert.deepStrictEqual(note("deep-abrupt-left"), boom("deep-abrupt-right")),
);
flush("deep-abrupt");
attempt("iferror-abrupt", () => assert.ifError(boom("iferror-abrupt")));
flush("iferror-abrupt");
attempt("ok-abrupt", () => assert.ok(boom("ok-abrupt")));
flush("ok-abrupt");

// The passing path keeps its effects in source order across the arguments
// the comparison does read.
assert.strictEqual(pick(-1), (note("mixed-1"), undefined), (note("mixed-2"), "message"));
flush("mixed");
assert.deepStrictEqual((note("mixed-3"), undefined), (note("mixed-4"), undefined));
flush("mixed-deep");
console.log("done");
