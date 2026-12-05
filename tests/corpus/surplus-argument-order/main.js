// A TypeScript method whose prototype has a (never-run) replacement site, called from an unchecked JavaScript file with a surplus argument that has side effects. JavaScript evaluates every argument left to right; the original-method lane and the native-fallback wrapper must too.
import { Pass, makeLocal } from "./classes.ts";

const log = [];
function check() {
  log.push("check");
  return 1;
}
const pass = new Pass();
pass.m(1, check());
console.log("call", log.join(","));

const log2 = [];
/** @returns {number} */
function auth() {
  log2.push("auth");
  throw new Error("auth threw");
}
/** @returns {number} */
function write() {
  log2.push("write");
  return 2;
}
const local = makeLocal();
try {
  local.go(auth(), write());
} catch (error) {
  log2.push(`caught:${error.message}`);
}
console.log("local", log2.join(","));
