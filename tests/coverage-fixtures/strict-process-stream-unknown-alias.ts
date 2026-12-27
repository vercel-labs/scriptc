// A `const` alias of process.stdin widened to unknown still compiles
// statically: typeof, `in` presence, and the guarded method reads answer from
// the stream model without a dynamic operation.
const input: unknown = process.stdin

if (typeof input !== "object" || input === null) throw new Error("stdin is not an object")
if ("ref" in input && typeof input.ref === "function") input.ref()
if ("unref" in input && typeof input.unref === "function") input.unref()
if ("isPaused" in input && typeof input.isPaused === "function")
  console.log("paused", input.isPaused())
