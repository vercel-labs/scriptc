import assert from "node:assert";
import { AssertionError } from "node:assert";

function shown(error: unknown): string {
  const e = error as { name: string; code?: string; message: string; generatedMessage?: boolean; operator?: string };
  return [e.name, e.code, JSON.stringify(e.message), "gen=" + e.generatedMessage, "op=" + e.operator].join(" ");
}

function attempt(label: string, run: () => unknown): void {
  try {
    console.log(label, "passed", typeof run());
  } catch (error) {
    console.log(label, shown(error));
  }
}

interface Box {
  n: number;
}
const box: Box = { n: 1 };
const twin: Box = { n: 1 };
let maybe: Box | undefined = box;
const absent: Box | undefined = undefined;
const nulled: Box | null = null;

attempt("same", () => assert.strictEqual(maybe, box));
attempt("twin", () => assert.strictEqual(maybe, twin));
attempt("absent", () => assert.strictEqual(absent, undefined));
attempt("absent-vs-box", () => assert.strictEqual(absent, box));
attempt("not-twin", () => assert.notStrictEqual(maybe, twin));
attempt("custom", () => assert.strictEqual(absent, box, "custom message"));
const pickBox = (which: number): Box | undefined => (which > 0 ? box : undefined);
attempt("union-pick", () => assert.strictEqual(pickBox(1), pickBox(1)));
attempt("union-one-absent", () => assert.strictEqual(pickBox(1), pickBox(-1)));
attempt("union-null", () => assert.strictEqual(pickBox(1), null));
class Parent {
  n = 1;
}
class Child extends Parent {
  m = 2;
}
const child = new Child();
const asParent: Parent = child;
const firstTagged: Parent | Child | null = asParent;
const secondTagged: Parent | Child | null = child;
attempt("related-arms", () => assert.strictEqual(firstTagged, secondTagged));
attempt("related-arms-not", () => assert.notStrictEqual(firstTagged, secondTagged));
const add = (value: number): number => value + 1;
const nullableFn: ((value: number) => number) | undefined = add;
attempt("callable", () => assert.strictEqual(nullableFn, add));
const pickMixed = (which: number): Box | number | null => {
  if (which === 0) return box;
  return which === 1 ? NaN : which === 2 ? 0 : -0;
};
attempt("mixed-nan", () => assert.strictEqual(pickMixed(1), pickMixed(1)));
attempt("mixed-zero-vs-negative", () => assert.strictEqual(pickMixed(2), pickMixed(3)));
attempt("missing-class-message", () => assert.throws(() => {}, TypeError, "context"));
maybe = undefined;
attempt("reassigned", () => assert.strictEqual(maybe, box));

const order: string[] = [];
const pickNamed = (label: string, value: Box | null): Box | null => {
  order.push(label);
  return value;
};
const orderedMessage = (): string => {
  order.push("message");
  return "ordered";
};
assert.strictEqual(box, pickNamed("right", box), orderedMessage());
console.log("order", order.join(","));
const registeredMessage: any = { toString: () => "registered" };
attempt("registered-message", () => assert.strictEqual(absent, box, registeredMessage));
try {
  assert.strictEqual(nulled, box, new Error("mismatch"));
  console.log("error-message", "passed");
} catch (error) {
  console.log("error-message", (error as Error).name, JSON.stringify((error as Error).message));
}

const Local = AssertionError;
console.log(Local === assert.AssertionError, typeof Local, Local.name);
function build(kind: typeof AssertionError): AssertionError {
  return new kind({ message: "made", actual: 1, expected: 2, operator: "===" });
}
const made = build(AssertionError);
console.log(made.name, made.code, made.operator, made.generatedMessage, made.message);
console.log(made instanceof AssertionError, made instanceof Error);
const isLocal = (value: unknown): boolean => value instanceof Local;
console.log(isLocal(made), isLocal(new Error("plain")));
const generated = new Local({ operator: "strictEqual", actual: 1, expected: 2 });
console.log(generated.message.split("\n")[0], generated.generatedMessage);
try {
  assert.strictEqual(1, 2);
} catch (error) {
  console.log(error instanceof Local, (error as AssertionError).code, (error as Error).name);
}
