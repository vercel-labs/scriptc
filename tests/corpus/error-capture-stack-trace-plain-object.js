// Error.captureStackTrace on an object that is not an error: its own `stack`
// is the object's heading and the frames current at the capture, formatted
// when first read. Error.prepareStackTrace is program state read at that same
// format point, not at capture: a formatter installed before the capture but
// restored before the first read leaves the native format, and a stack that
// already holds a value answers it without running a formatter.
function frames(stack) {
  const lines = (stack ?? "").split("\n");
  const wanted = ["inner", "middle", "capture"];
  const names = lines.slice(1).map((line) => line.trim().split(" ")[1] ?? "");
  return `${lines[0]} | ${names.filter((name) => wanted.includes(name)).join(",")}`;
}

function inner(target) {
  Error.captureStackTrace(target);
  return target;
}
function middle(target) {
  return inner(target);
}
function capture(target) {
  return middle(target);
}

console.log("both", frames(capture({ name: "Report", message: "boom" }).stack));
console.log("plain", frames(capture({}).stack));
console.log("name", frames(capture({ name: "Only" }).stack));
console.log("message", frames(capture({ message: "text" }).stack));
console.log("empty name", frames(capture({ name: "", message: "m" }).stack));

const saved = Error.prepareStackTrace;

// A formatter installed after the first read does not reformat a cached stack.
const cached = capture({ name: "Cached", message: "c" });
const first = cached.stack;
Error.prepareStackTrace = (error, sites) => "custom";
console.log("cached", cached.stack === first, frames(cached.stack));

// A formatter installed at capture time and restored before the first read
// formats nothing: the stack is the native one.
const late = capture({ name: "Late", message: "l" });
Error.prepareStackTrace = saved;
console.log("late", frames(late.stack));

// A non-callable value is Node's own formatter.
Error.prepareStackTrace = undefined;
console.log("undefined", frames(capture({ name: "Numeric", message: "n" }).stack));
Error.prepareStackTrace = saved;

// Assignment replaces the captured stack and no formatter runs.
Error.prepareStackTrace = (error, sites) => "custom";
const assigned = capture({ name: "Assigned", message: "a" });
assigned.stack = "assigned-stack";
console.log("assigned", assigned.stack);
Error.prepareStackTrace = saved;

const limit = Error.stackTraceLimit;
Error.stackTraceLimit = 0;
console.log("limit", JSON.stringify(capture({ name: "Limited", message: "l" }).stack));
Error.stackTraceLimit = limit;
