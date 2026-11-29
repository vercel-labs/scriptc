// @env: NODE_NO_WARNINGS=1
// Node reads options.mode, options.sourceMap and options.sourceUrl through
// the options object's prototype chain, and an options literal sets that
// chain with `__proto__`, so an inherited option answers like an own one. A
// compiled program strips at build time and reads the same chain; the checks
// run in Node's order, mode before sourceMap.
const { stripTypeScriptTypes } = require("node:module");
const show = (label, run) => {
  try { console.log(label, JSON.stringify(run())); } catch (e) { console.log(label, e.code ?? "", JSON.stringify(e.message)); }
};
show("null-proto", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: null }));
show("inherited-sourceUrl", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: { sourceUrl: "u" } }));
show("inherited-mode", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: { mode: "strip" }, sourceUrl: "z" }));
show("inherited-unknown", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: { other: 1 } }));
show("two-levels", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: { __proto__: { sourceUrl: "d" } } }));
show("own-wins", () => stripTypeScriptTypes("const x: number = 1;", { mode: "strip", __proto__: { mode: "transform" } }));
show("null-proto-nope", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: null, mode: "nope" }));
show("inherited-map", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: { sourceMap: true } }));
show("order", () => stripTypeScriptTypes("const x: number = 1;", { sourceMap: true, mode: "bogus" }));
// An undefined value is the option's default, wherever the chain answers it.
show("undefined-sourceUrl", () => stripTypeScriptTypes("const x: number = 1;", { sourceUrl: undefined }));
show("undefined-map", () => stripTypeScriptTypes("const x: number = 1;", { sourceMap: undefined }));
show("inherited-undefined-mode", () => stripTypeScriptTypes("const x: number = 1;", { __proto__: { mode: undefined } }));
