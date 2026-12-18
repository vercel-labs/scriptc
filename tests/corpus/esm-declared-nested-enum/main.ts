// An ESM module's sibling `.d.mts` declares the enums its runtime object
// holds. The object exists, so every read below evaluates the module's
// value: a numeric member, a string member, deeper nesting, the string
// element form, the numeric reverse entry, and the enum object itself
// (`Object.values`, a parameter, a binding) all answer what Node answers.
// One namespace is named `global`, and one reaches the module's exports
// through an export list rather than an `export` modifier.
import { proto } from "./runtime.mjs";
import { global as scope } from "./globals.mjs";
import { listed } from "./listed.mjs";

console.log(proto.History.Kind.FULL);
console.log(proto.History.Kind.PARTIAL + proto.History.Kind.FULL);
console.log(proto.Status.Name.OK, proto.Status.Name.FAILED);
console.log(proto.deep.a.b.Level.HIGH);
console.log(proto.History.Kind["PARTIAL"]);
console.log(proto.History.Kind[2]);
console.log(Object.values(proto.Status.Name).join(","));
function total(kind: { PARTIAL: number; FULL: number }): number {
  return kind.PARTIAL + kind.FULL;
}
console.log(total(proto.History.Kind));
const Kind = proto.History.Kind;
console.log(Kind.FULL);
const member: string = "FULL";
console.log(proto.History.Kind[member as keyof typeof proto.History.Kind]);

// A namespace the module exports under the name `global`, and one it exports
// through an export list: both are module values, so both reads evaluate.
console.log(scope.Kind.FULL);
console.log(listed.Kind.FULL);
