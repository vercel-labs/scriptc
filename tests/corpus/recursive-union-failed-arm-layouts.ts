// A recursive union with an arm that does not compile (a `BigInt`-typed
// member) is reached through optional members of its own arms. The record
// types holding those members keep the union's real failure: their slots
// are checked-dynamic, and the program behaves as under Node, instead of
// the records keeping a layout with an empty union in it.

type Meta = { title?: string; description?: string };
type StrT = { type: "string"; minLength?: number };
type BigT = { type: "integer"; minimum?: BigInt };
type ArrT = { type: "array"; items?: JT; minItems?: number };
type SetT = { type: "array"; uniqueItems: true; items?: JT };
type ObjT = { type: "object"; additionalProperties?: boolean | JT };
type JT = (StrT | BigT | ArrT | SetT | ObjT) & Meta;

function parse(kind: string, inner: JT | undefined): JT | undefined {
  if (kind === "string") return { type: "string", minLength: 1 };
  if (kind === "array") return arr(inner, 1);
  if (kind === "object") return obj(inner ?? true);
  return undefined;
}
function arr(inner: JT | undefined, min: number | undefined): ArrT {
  const res: ArrT = { type: "array" };
  if (inner) res.items = inner;
  if (min !== undefined) res.minItems = min;
  return res;
}
function obj(extra: boolean | JT): ObjT {
  const result: ObjT = { type: "object" };
  result.additionalProperties = extra;
  return result;
}
function set(inner: JT): SetT {
  return { type: "array", uniqueItems: true, items: inner };
}

const str = parse("string", undefined);
console.log(JSON.stringify(str));
console.log(JSON.stringify(parse("array", str)));
console.log(JSON.stringify(parse("object", parse("array", str))));
console.log(JSON.stringify(parse("object", undefined)));
console.log(JSON.stringify(arr(undefined, undefined)), JSON.stringify(obj(false)));
const s = set({ type: "string", title: "tag" });
console.log(JSON.stringify(s), s.items?.title);
const a = arr(s, 2);
console.log(a.minItems, a.items?.type, Object.keys(a).join(","));
