"use strict";
function attempt(label, run) {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error) {
    console.log(label, error.constructor.name + ": " + error.message);
  }
}

attempt("reflect primitive as date prototype", () => {
  const prototype = Reflect.getPrototypeOf(/** @type {Date} */ (/** @type {any} */ (3)));
  return prototype === Number.prototype;
});
attempt("object primitive as date prototype", () => {
  const prototype = Object.getPrototypeOf(/** @type {Date} */ (/** @type {any} */ (3)));
  return prototype === Number.prototype;
});
attempt("reflect set prototype", () => {
  const prototype = Reflect.getPrototypeOf(new Set([1]));
  return [typeof prototype, typeof prototype.add];
});
attempt("reflect number prototype", () => Reflect.getPrototypeOf(3) === Number.prototype);

attempt("date absent", () => Reflect.deleteProperty(new Date(0), "absent"));
attempt("date member", () => Reflect.deleteProperty(new Date(0), "getTime"));
attempt("date strict absent", () => {
  delete new Date(0).absent;
  return "reached";
});
attempt("regexp absent", () => Reflect.deleteProperty(/a/g, "absent"));
attempt("regexp member", () => Reflect.deleteProperty(/a/g, "exec"));
attempt("regexp lastIndex", () => Reflect.deleteProperty(/a/g, "lastIndex"));
attempt("regexp strict lastIndex", () => {
  delete /a/g.lastIndex;
  return "reached";
});
attempt("regexp parenthesized lastIndex", () => {
  delete (/a/g.lastIndex);
  return "reached";
});
attempt("date delete through globalThis reflect", () =>
  globalThis.Reflect.deleteProperty(new Date(0), "getTime"),
);
attempt("map delete through aliased reflect", () => {
  const R = Reflect;
  return R.deleteProperty(new Map(), "absent");
});
attempt("date delete through element reflect", () => Reflect["deleteProperty"](new Date(0), "getTime"));
attempt("date delete through deep aliased reflect", () => {
  const R1 = Reflect;
  const R2 = R1;
  const R3 = R2;
  const R4 = R3;
  const R5 = R4;
  const R6 = R5;
  const R7 = R6;
  const R8 = R7;
  const R9 = R8;
  const R10 = R9;
  const R11 = R10;
  return [R11.deleteProperty(new Date(0), "getTime"), Reflect.deleteProperty(new Date(0), "absent")];
});
attempt("date delete through a reassigned reflect alias", () => {
  let R = Reflect;
  R = { deleteProperty: () => false };
  return R.deleteProperty(new Date(0), "getTime");
});
attempt("map absent", () => Reflect.deleteProperty(new Map(), "absent"));
attempt("set absent", () => Reflect.deleteProperty(new Set([1]), "absent"));
attempt("arraybuffer absent", () => Reflect.deleteProperty(new ArrayBuffer(2), "absent"));
