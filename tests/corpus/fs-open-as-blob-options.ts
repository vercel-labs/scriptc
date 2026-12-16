// fs.openAsBlob(path[, options]) validates its options record the way Node's
// validateObject and validateString do at the call: an array, a function — and
// a proxy over one — plus null and the primitives are not an options record,
// while the objects typeof cannot separate from one (a Buffer, a typed array,
// a Date, a Map, a promise, a class instance) are. A truthy non-string
// options.type is rejected as a property, with the rejected value's own
// "Received ..." tail: a number's decimal form (Infinity included), a bigint's,
// a symbol's, or the class the value is an instance of. A falsy type is the
// empty type. Both checks answer before the path is opened.
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = fs.mkdtempSync(join(tmpdir(), "scr-open-as-blob-options-"));
const file = join(dir, "data.bin");
fs.writeFileSync(file, "0123456789");

const report = (label: string, error: any): void => {
  console.log(label, error.name, error.code, error.message, error instanceof TypeError);
};

// 1. A rejected options value is named by its own Received tail.
const functionTarget: any = function proxiedOptions() {};
const rejected: [string, any][] = [
  ["array", []],
  ["function declaration", function blobOptions() {}],
  ["function expression", function namedExpression() {}],
  ["proxy over a function", new Proxy(functionTarget, {})],
  ["null", null],
  ["number", 5],
  ["string", "options"],
  ["boolean", true],
  ["symbol", Symbol("opts")],
  ["bigint", 10n],
];
for (const [label, options] of rejected) {
  try {
    await fs.openAsBlob(file, options);
    console.log(label, "accepted");
  } catch (error) {
    report(label, error);
  }
}

// 2. The objects validateObject accepts stay accepted, and one without a type
// member reads the empty type.
class BlobOptions {
  type = "text/plain";
}
const nineBytes = Buffer.from("0123456789");
const accepted: [string, any][] = [
  ["bytes", nineBytes],
  ["typed array", new Uint8Array(4)],
  ["date", new Date(0)],
  ["map", new Map()],
  ["promise", Promise.resolve(1)],
  ["class instance", new BlobOptions()],
  ["proxy over an object", new Proxy({ type: "application/json" }, {})],
];
for (const [label, options] of accepted) {
  try {
    const blob = await fs.openAsBlob(file, options);
    console.log(label, "accepted", blob.size, JSON.stringify(blob.type));
  } catch (error) {
    report(label, error);
  }
}

// 3. A null-prototype object is an options record too, and the type it carries
// is read from it.
{
  const options: any = Object.create(null);
  options.type = "text/x-null-prototype";
  const blob = await fs.openAsBlob(file, options);
  console.log("null prototype", blob.size, JSON.stringify(blob.type));
  const withoutType: any = Object.create(null);
  console.log("null prototype empty", JSON.stringify((await fs.openAsBlob(file, withoutType)).type));
}

// 4. A truthy non-string options.type is rejected as a property with the
// value's own Received tail.
const rejectedTypes: [string, any][] = [
  ["number", 5],
  ["negative number", -1.5],
  ["Infinity", Infinity],
  ["-Infinity", -Infinity],
  ["bigint", 10n],
  ["symbol", Symbol("t")],
  ["array", []],
  ["object", {}],
  ["null prototype object", Object.create(null)],
  ["typed array", new Uint8Array(2)],
  ["buffer", Buffer.from("x")],
  ["function", function typeValue() {}],
  ["class instance", new BlobOptions()],
];
for (const [label, type] of rejectedTypes) {
  try {
    await fs.openAsBlob(file, { type } as any);
    console.log("type", label, "accepted");
  } catch (error) {
    report("type " + label, error);
  }
}

// 5. A falsy type is the empty type, NaN and -0 included.
const falsyTypes: [string, any][] = [
  ["null", null],
  ["undefined", undefined],
  ["false", false],
  ["zero", 0],
  ["negative zero", -0],
  ["NaN", NaN],
  ["empty string", ""],
];
for (const [label, type] of falsyTypes) {
  const blob = await fs.openAsBlob(file, { type } as any);
  console.log("falsy type", label, JSON.stringify(blob.type));
}

// 6. The record is validated before the path: a rejected options value answers
// in place of the file's own error, and so does a rejected type.
const missing = join(dir, "missing.bin");
try {
  await fs.openAsBlob(missing, 5 as any);
  console.log("missing with rejected options", "opened");
} catch (error) {
  report("missing with rejected options", error);
}
try {
  await fs.openAsBlob(missing, { type: 5 } as any);
  console.log("missing with rejected type", "opened");
} catch (error) {
  report("missing with rejected type", error);
}
try {
  await fs.openAsBlob(missing, {});
  console.log("missing", "opened");
} catch (error: any) {
  console.log("missing", error.name, error.code);
}

// 7. A type getter runs before the file is opened, so its exception answers in
// place of the path's.
const throwingType = {
  get type(): string {
    throw new RangeError("type getter");
  },
};
try {
  await fs.openAsBlob(missing, throwingType);
  console.log("missing with throwing type getter", "opened");
} catch (error: any) {
  console.log("missing with throwing type getter", error.name, error.message);
}

fs.rmSync(dir, { recursive: true, force: true });
