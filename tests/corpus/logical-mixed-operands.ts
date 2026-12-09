// `a && b`, `a || b` and `a ?? b` whose operands have different types, the
// shape JSX children take (`cond && list.map(…)`, `title || "untitled"`).
// The checker's type settles the pair when the left operand can only be
// truthy or only be falsy: `&&` answers the right operand after a truthy
// left and the left itself after a falsy one, `||` the other way round, and
// the pair is the deciding value itself, never a union of the two types.

const alwaysTrue = true;
const alwaysFalse = false;
const one = 1;
const zero = 0;
const text = "x";
const blank = "";
const notANumber = NaN;
const nothing = null;
const missing = undefined;
type Item = { id: number };
type Child = string | number | boolean | Item | string[] | null | undefined;

const record: Item = { id: 7 };
const numbers = [1, 2, 3];
const names = ["ada", "grace"];

let calls = 0;
function note(label: string): void {
  calls++;
  process.stdout.write(`note:${label}:${calls}\n`);
}
function label(value: string): string {
  note("label");
  return value.toUpperCase();
}
function amount(value: number): number {
  note("amount");
  return value * 2;
}
function upperNames(): string[] {
  note("upperNames");
  return names.map((name) => name.toUpperCase());
}
function noteTrue(): boolean {
  note("left");
  return true;
}

// `&&` answers the falsy left value itself, or the right operand.
console.log(alwaysTrue && "y", alwaysFalse && "y", one && "y", zero && "y");
console.log(text && "y", blank && "y", notANumber && "y", nothing && "y", missing && "y");
console.log(alwaysTrue && 3, alwaysFalse && 3, one && 3, zero && 3, text && 3, blank && 3);
console.log(alwaysTrue && record, alwaysFalse && record, one && record, zero && record, text && record);
console.log(alwaysTrue && numbers, alwaysFalse && numbers, one && numbers, zero && numbers, text && numbers);
console.log(one && numbers.length, zero && numbers.length, text && numbers.length);

// `||` answers the truthy left value itself, or the right operand.
console.log(alwaysTrue || "y", alwaysFalse || "y", one || "y", zero || "y");
console.log(text || "y", blank || "y", notANumber || "y", nothing || "y", missing || "y");
console.log(alwaysTrue || 3, alwaysFalse || 3, one || 3, zero || 3, text || 3, blank || 3);
console.log(alwaysTrue || record, alwaysFalse || record, one || record, zero || record, text || record);
console.log(alwaysTrue || numbers, alwaysFalse || numbers, one || numbers, zero || numbers, text || numbers);

// `??` answers the left unless it is null or undefined.
console.log(alwaysTrue ?? "y", alwaysFalse ?? "y", one ?? "y", zero ?? "y", text ?? "y", blank ?? "y");
console.log(notANumber ?? 3, nothing ?? "y", missing ?? "y", nothing ?? numbers, one ?? numbers);
console.log(alwaysTrue ?? record, nothing ?? record, text ?? record);

// The pair as a JSX-like child value: an array of elements this expression
// produces, with the falsy left keeping its own falsy value in place.
function children(visible: boolean): Child[] {
  return [
    visible && upperNames(),
    alwaysTrue && upperNames(),
    alwaysFalse && upperNames(),
    zero || upperNames(),
    blank || upperNames(),
    one && record,
    nothing ?? "fallback",
  ];
}
console.log(children(true));
console.log(children(false));
console.log(children(1 > 2));

// The pair as a declared value and a function result: the checker's type is
// the answer's type, and the falsy left is that type's falsy value.
function declaredAnd(): string {
  return one && label("and");
}
function declaredOr(): string {
  return blank || label("or");
}
function declaredFalse(): boolean {
  return alwaysFalse && label("never");
}
function declaredZero(): number {
  return zero && amount(5);
}
function declaredNaN(): number {
  return notANumber ?? 9;
}
function declaredChild(): string[] {
  return one && upperNames();
}
console.log(declaredAnd(), declaredOr(), declaredFalse(), declaredZero(), declaredNaN());
console.log(declaredChild());

// Nested pairs: each pair is decided by its own left operand.
console.log(alwaysTrue && (alwaysFalse || upperNames()));
console.log(alwaysFalse || (alwaysTrue && upperNames()));
console.log(one && (zero || "inner") && "outer");
console.log(blank || (zero && "inner") || "outer");
console.log(nothing ?? (missing ?? "deep"));
console.log((alwaysTrue && one && text) || "unused");
console.log((alwaysFalse || zero || blank) && "unreached");
console.log([alwaysTrue && (alwaysFalse || upperNames()), blank || (one && upperNames())]);
console.log(children(true).length, children(false).length);

// Objects and arrays as the left operand are references, always truthy.
console.log(record && "yes", record || "no", numbers && "yes", numbers || "no");
console.log(names.map((name) => name.length) && upperNames());
console.log(record && upperNames(), numbers || upperNames());

// A read the checker declares present but that can be absent at run time
// keeps the absent-aware lowering: the fallback is reachable.
const holes = ["only"];
const absent = holes[3];
console.log(absent && "present", absent || "fallback", absent ?? "nullish");
console.log(holes[3] && "present", holes[3] || "fallback");

// The left operand still runs, once, and the operand the pair does not
// answer never does.
console.log(noteTrue() && label("first"), calls);
console.log(alwaysTrue && label("answered"), calls);
console.log(alwaysFalse || label("answered"), calls);
console.log(alwaysFalse && label("skipped"), alwaysTrue || label("skipped"), calls);
console.log(zero && amount(3), blank || amount(4), calls);
console.log((note("nested"), alwaysTrue) && label("after"), calls);
console.log("done", calls);
