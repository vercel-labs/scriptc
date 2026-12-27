import { findPackageJSON } from "node:module";
import { relative } from "node:path";

const dir = import.meta.dirname;
console.log("child", relative(dir, findPackageJSON(".", import.meta.url)), relative(dir, findPackageJSON("leaf", import.meta.url)));
export const here = findPackageJSON(".", import.meta.url);
export const leaf = findPackageJSON("leaf", import.meta.url);

const outcome = (call) => {
  try {
    return call();
  } catch (error) {
    return error.code + " " + error.message;
  }
};
console.log("child no arguments", outcome(() => findPackageJSON()));
console.log(
  "child third argument",
  outcome(() => findPackageJSON("leaf", import.meta.url, console.log("child third evaluated"))),
);
