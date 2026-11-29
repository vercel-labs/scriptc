// A conditional spread whose literal carries a key the declared target has
// no slot for: Node's object holds that key whenever the condition is
// truthy, and JSON.stringify, Object.keys and console output show it. The
// declared fields stay typed slots.

type StringSchema = {
  type: "string";
  format?: "email" | "uri";
  anyOf?: { format: string }[];
  allOf?: { pattern: string }[];
};
type Refs = { errorMessages: boolean };

// The `&&` form, pushed into a narrower element type (zod3-to-json-schema's
// addFormat / addPattern).
function addFormat(schema: StringSchema, value: "email" | "uri", message: string | undefined, refs: Refs) {
  if (schema.format || schema.anyOf?.some((x) => x.format)) {
    if (!schema.anyOf) schema.anyOf = [];
    if (schema.format) {
      schema.anyOf!.push({ format: schema.format });
      delete schema.format;
    }
    schema.anyOf!.push({
      format: value,
      ...(message && refs.errorMessages && { errorMessage: { format: message } }),
    });
  } else {
    schema.format = value;
  }
}
function addPattern(schema: StringSchema, source: string, message: string | undefined, refs: Refs) {
  if (schema.allOf) {
    schema.allOf.push({
      pattern: source,
      ...(message && refs.errorMessages && { errorMessage: { pattern: message } }),
    });
  } else {
    schema.allOf = [{ pattern: source }];
  }
}
const a: StringSchema = { type: "string" };
addFormat(a, "email", undefined, { errorMessages: false });
addFormat(a, "uri", "bad uri", { errorMessages: true });
addFormat(a, "email", "", { errorMessages: true });
addFormat(a, "uri", "off", { errorMessages: false });
console.log(JSON.stringify(a));
const b: StringSchema = { type: "string" };
addPattern(b, "^a", undefined, { errorMessages: true });
addPattern(b, "b$", "needs b", { errorMessages: true });
addPattern(b, "c", "needs c", { errorMessages: false });
console.log(JSON.stringify(b));
console.log(a.anyOf?.length, a.anyOf?.[1]?.format, b.allOf?.[1]?.pattern);
console.log(Object.keys(a.anyOf![1]!).join(","), Object.keys(a.anyOf![2]!).join(","));

// The ternary form, either arm order, with a declared key beside the extra
// one: the declared key fills its slot, the extra key stays on the object.
type Entry = { name: string; note?: string };
function entry(name: string, flag: boolean): Entry {
  return { name, ...(flag ? { note: "n", extra: 1 } : {}) };
}
function entryElse(name: string, flag: boolean): Entry {
  return { name, ...(flag ? {} : { tag: "t" }) };
}
console.log(JSON.stringify([entry("x", true), entry("y", false)]));
console.log(JSON.stringify([entryElse("x", true), entryElse("y", false)]));
const e1 = entry("z", true);
console.log(e1.note?.toUpperCase(), Object.keys(e1).join(","));
console.log(e1);

// `c ? wide : {}`: the wide record's other keys are kept too.
type Wide = { name: string; extra: number };
type Noted = { note: string; name?: string };
function fromWide(w: Wide, on: boolean): Noted {
  return { note: "first", ...(on ? w : {}) };
}
console.log(JSON.stringify(fromWide({ name: "w", extra: 2 }, true)));
console.log(JSON.stringify(fromWide({ name: "w", extra: 2 }, false) as unknown));

// The condition runs once and before the literal; the literal's values run
// only when the condition is truthy, in source order with the other keys.
const log: string[] = [];
function step<T>(label: string, v: T): T {
  log.push(label);
  return v;
}
type Ordered = { first: number; last: number };
function ordered(on: number): Ordered {
  return {
    first: step("first", 1),
    ...(step("cond", on) && { mid: step("mid", on * 10) }),
    last: step("last", 2),
  };
}
console.log(JSON.stringify(ordered(3)), log.join(","));
log.length = 0;
console.log(JSON.stringify(ordered(0)), log.join(","));

// Typed reads of the declared fields.
const o = ordered(5);
console.log(o.first + o.last);
