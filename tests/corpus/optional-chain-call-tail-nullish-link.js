// A further required link after an optional call reads the intermediate
// result: a present callee whose call or field answers null/undefined
// throws Node's TypeError on the next non-optional member, while an absent
// callee short-circuits the whole tail.
class NullCall {
  /** @type {(() => { p: () => (Date | null) }) | undefined} */
  f = () => ({ p: () => null });
}
class Absent {
  /** @type {(() => { p: () => (Date | null) }) | undefined} */
  f = undefined;
}
class Dated {
  /** @type {(() => { p: () => (Date | null) }) | undefined} */
  f = () => ({ p: () => new Date(1500) });
}
class NullField {
  /** @type {(() => { p: Date | undefined }) | undefined} */
  f = () => ({ p: undefined });
}
class NullResult {
  /** @type {(() => ({ p: Date } | null)) | undefined} */
  f = () => null;
}
class AbsentResult {
  /** @type {(() => ({ p: Date } | null)) | undefined} */
  f = undefined;
}

try {
  console.log(new NullCall().f?.().p().getTime());
} catch (error) {
  console.log("throws", error.name);
}
console.log(new Absent().f?.().p().getTime());
console.log(new Dated().f?.().p().getTime());

try {
  console.log(new NullField().f?.().p.getTime());
} catch (error) {
  console.log("throws", error.name);
}
console.log(new NullField().f?.().p?.getTime());

// The optional call's own result can be the nullish intermediate.
try {
  console.log(new NullResult().f?.().p.getTime());
} catch (error) {
  console.log("throws", error.name);
}
console.log(new AbsentResult().f?.().p.getTime());
