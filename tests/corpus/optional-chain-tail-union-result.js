// A member on the tail of a chain guarded by an optional call reads the
// call's RESULT: when a present callee answers a nullish union arm, a
// required member throws Node's TypeError and an optional one yields
// undefined. An absent callee still short-circuits the whole tail.
/** @type {{ s?: () => (string | null), r?: () => ({ x: number } | null), u?: () => (string | undefined), n?: () => (number | null), a?: () => (number[] | null) }} */
const nullish = {
  s: () => null,
  r: () => null,
  u: () => undefined,
  n: () => null,
  a: () => null,
};

try {
  console.log(nullish.s?.().toUpperCase());
} catch (error) {
  console.log("throws", error.name);
}
console.log(nullish.s?.()?.toUpperCase());

try {
  console.log(nullish.r?.().x);
} catch (error) {
  console.log("throws", error.name);
}
console.log(nullish.r?.()?.x);

try {
  console.log(nullish.u?.().toUpperCase());
} catch (error) {
  console.log("throws", error.name);
}
console.log(nullish.u?.()?.toUpperCase());

try {
  console.log(nullish.n?.().toFixed(2));
} catch (error) {
  console.log("throws", error.name);
}
console.log(nullish.n?.()?.toFixed(2));

try {
  console.log(nullish.a?.().length);
} catch (error) {
  console.log("throws", error.name);
}
console.log(nullish.a?.()?.length);

// Present results read normally through both the required and the optional
// tail.
/** @type {{ s?: () => (string | null), r?: () => ({ x: number } | null) }} */
const present = { s: () => "ok", r: () => ({ x: 1 }) };
console.log(present.s?.().toUpperCase(), present.s?.()?.toUpperCase());
console.log(present.r?.().x, present.r?.()?.x);

// An absent callee short-circuits: neither the member read nor the call
// runs, and both spellings answer undefined.
/** @type {{ s?: () => (string | null) }} */
const absent = {};
console.log(absent.s?.().toUpperCase());
console.log(absent.s?.()?.toUpperCase());
