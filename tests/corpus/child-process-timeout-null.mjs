// JavaScript callback exec/execFile with timeout: null. Node's
// validateTimeout accepts a nullish value as no deadline; the callback
// forms must treat it like an omitted timeout, not a number-slot throw.
import { execFile, exec } from "node:child_process";

const a = await new Promise((resolve) => {
  execFile("true", [], { encoding: "utf8", timeout: null }, (error) => resolve(!error));
});
const b = await new Promise((resolve) => {
  exec("true", { encoding: "utf8", timeout: null }, (error) => resolve(!error));
});
console.log("execFile", a, "exec", b);
