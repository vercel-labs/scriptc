// A callee the checker types never-nullish makes `?.()` the plain call, so
// its undefined RESULT is not an absent callee: a required member on it
// throws Node's TypeError, and only an optional member yields undefined.
try {
  console.log((() => undefined)?.().x);
} catch (error) {
  console.log("throws", error.name);
}

const f = () => undefined;
try {
  console.log(f?.().x);
} catch (error) {
  console.log("throws", error.name);
}

const o = { m: () => undefined };
try {
  console.log(o.m?.().x);
} catch (error) {
  console.log("throws", error.name);
}
try {
  console.log(o.m?.().x?.y);
} catch (error) {
  console.log("throws", error.name);
}

// A present result still reads normally.
const g = () => ({ x: 1 });
console.log(g?.().x);
console.log(g?.()?.x);

// A nullable callee that is PRESENT is not an absent one either: only an
// absent callee short-circuits, and the present call's undefined result
// still throws on the required member.
/** @type {{ other?: () => undefined }} */
const maybe = { other: () => undefined };
try {
  console.log(maybe.other?.().x);
} catch (error) {
  console.log("throws", error.name);
}
console.log(maybe.other?.()?.x);
/** @type {{ other?: () => undefined }} */
const maybeAbsent = {};
console.log(maybeAbsent.other?.().x);

// The same holds when the guard sits on the callee member rather than on
// the call (`h?.m().x`).
class Holder {
  /** @returns {undefined} */
  m() {
    return undefined;
  }
}
/** @type {Holder | undefined} */
let h = new Holder();
try {
  console.log(h?.m().x);
} catch (error) {
  console.log("throws", error.name);
}
console.log(h?.m()?.x);
h = undefined;
console.log(h?.m().x);
