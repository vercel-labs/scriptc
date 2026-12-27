// @env: NODE_NO_WARNINGS=1
// The TypeScript twin of module-strip-typescript-types/main.cjs: the strip
// answers and Node's strip-mode refusals from a typed source, with the code
// and options written literally. The JavaScript program keeps the values a
// typed source cannot pass (42 as the code, "nope" as the mode, a computed
// options object) and the transform-mode refusal.
import { stripTypeScriptTypes } from "node:module";

const show = (label: string, run: () => string): void => {
  try {
    console.log(label, JSON.stringify(run()));
  } catch (error) {
    const failed = error as { name: string; code?: string; message: string };
    console.log(label, failed.name, failed.code, JSON.stringify(failed.message));
  }
};

const stripped: string = stripTypeScriptTypes("const x: number = 1;");
console.log("plain", JSON.stringify(stripped));
console.log("mode", JSON.stringify(stripTypeScriptTypes("let a = 1;", { mode: "strip" })));
console.log("sourceUrl", JSON.stringify(stripTypeScriptTypes("let a = 1;", { sourceUrl: "file.ts" })));
console.log("map-false", JSON.stringify(stripTypeScriptTypes("let a = 1;", { sourceMap: false })));
show("map-true", () => stripTypeScriptTypes("let a = 1;", { sourceMap: true }));
show("enum", () => stripTypeScriptTypes("enum E { A }"));
show("angle", () => stripTypeScriptTypes("const v = <string>someValue;"));
show("override", () => stripTypeScriptTypes("class C { override m() {} }"));
show("parameter property", () => stripTypeScriptTypes("class C { constructor(private x: number) {} }"));
console.log(
  "modifiers",
  JSON.stringify(stripTypeScriptTypes("class C { public a = 1; readonly c = 3; static d = 4; }")),
);
console.log("declare enum", JSON.stringify(stripTypeScriptTypes("declare enum E { A }\nconst x = 1;")));
console.log(
  "import type",
  JSON.stringify(stripTypeScriptTypes("// leading\nimport type { A } from './m';\nconst z = 1;")),
);
console.log(
  "typedef",
  JSON.stringify(stripTypeScriptTypes("import { type A, b } from './m';\nconsole.log(b);")),
);
console.log("overload", JSON.stringify(stripTypeScriptTypes("function f(a: string): void;\nfunction f(a: any) {}\nf('x');")));
