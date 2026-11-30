/* A `.ts` file with no `import`/`export`, `import.meta` or top-level await
 * is CommonJS to Node: it gets the wrapper's require, module, exports,
 * __filename and __dirname, and top-level `this` is module.exports. */
const dep = require("./dep.ts");
console.log("dep", dep.value, dep.extra);

console.log("this", this === module.exports);
console.log("paths", __filename.endsWith("main.ts"), __dirname.endsWith("ts-cjs-module-mode"));

exports.tag = "main";
console.log("tag", module.exports.tag);
