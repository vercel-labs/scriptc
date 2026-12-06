// getColorDepth/hasColors and 'resize' registration on process streams held
// as values. The harness pipes stdout/stderr, so Node's stream is not a
// tty.WriteStream: the color methods are absent (a plain call throws the
// callee-named TypeError, an optional call answers undefined), while a
// 'resize' listener registers on the stream and simply never fires.
const out = process.stdout
const err = process.stderr

try {
  out.getColorDepth()
  console.log("depth", "answered")
} catch (error) {
  console.log("depth", (error as Error).message)
}
try {
  err.hasColors(16)
  console.log("colors", "answered")
} catch (error) {
  console.log("colors", (error as Error).message)
}
console.log("optional", out.getColorDepth?.(), out.hasColors?.(), err.getColorDepth?.({ TERM: "dumb" }))
const onResize = () => console.log("resize")
const onceResize = () => console.log("resize once")
const errResize = () => {}
out.on("resize", onResize)
out.once("resize", onceResize)
err.on("resize", errResize)
out.removeListener("resize", onResize)
out.removeListener("resize", onceResize)
err.removeListener("resize", errResize)
console.log("registered")
