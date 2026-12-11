// A `const` alias of process.stdin widened to unknown still names the stream
// at run time: typeof, `in` presence probes, and the guarded ref/unref and
// isPaused reads answer as the piped stdin object does, while the program
// compiles without a dynamic operation.
const input: unknown = process.stdin

console.log("typeof", typeof input)
if (typeof input !== "object" || input === null) throw new Error("stdin is not an object")
console.log("presence", "ref" in input, "unref" in input, "isPaused" in input)
if ("ref" in input && typeof input.ref === "function") input.ref()
if ("unref" in input && typeof input.unref === "function") input.unref()
if ("isPaused" in input && typeof input.isPaused === "function")
  console.log("paused", input.isPaused())
console.log("done")
