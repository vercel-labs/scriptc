// An event name folded from its literal type still evaluates before the
// listener registers: helpers that return "resize" or a stdin event run
// their side effects (or throw) as in Node, through the direct and stored
// stdio paths alike.
import process from "node:process";

const events: string[] = [];

function resizeName(): "resize" {
  events.push("resize");
  return "resize";
}
function onceName(): "resize" {
  events.push("once");
  return "resize";
}
function deniedName(): "resize" {
  events.push("denied");
  throw new Error("resize denied");
}
function endName(): "end" {
  events.push("end");
  return "end";
}
function errorName(): "error" {
  events.push("error");
  return "error";
}

const out = process.stdout;
out.on(resizeName(), () => {});
process.stdout.once(onceName(), () => {});
try {
  process.stdout.on(deniedName(), () => {});
  console.log("resize denied", "returned");
} catch (error) {
  console.log("resize denied", (error as Error).message);
}

const input = process.stdin;
input.on(endName(), () => {});
process.stdin.once(errorName(), () => {});
console.log("events", events.join(","));
