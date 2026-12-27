// A local value the checker types by a dynamic import's namespace (`typeof
// actual`) is not the module: the module's declarations name `z` with no
// declaration of their own, but the binding here holds an object literal, so
// the read is refused instead of compiling to the module's export.
const actual = await import("./lib.js");
const lib: typeof actual = {
  z: { string: () => "local" },
  default: { string: () => "local-default" },
};
console.log(lib.z.string());
