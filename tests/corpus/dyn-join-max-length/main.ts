// The dynamic join lowerings build their result through the runtime's
// builder: join over an any[], over a (string | number)[], and
// Array.prototype.join.call. Each must count the result's UTF-16 length and
// throw Node's catchable RangeError instead of returning an oversized string
// (or aborting near the string capacity).
const piece = "a".repeat(300000000)
const anyParts: any[] = [piece, piece]
try {
  console.log("any", anyParts.join(",").length)
} catch (error) {
  console.log("any", (error as Error).name, (error as Error).message)
}
const mixed: (string | number)[] = [piece, piece]
try {
  console.log("mixed", mixed.join(",").length)
} catch (error) {
  console.log("mixed", (error as Error).name, (error as Error).message)
}
try {
  console.log("call", Array.prototype.join.call(anyParts, ",").length)
} catch (error) {
  console.log("call", (error as Error).name, (error as Error).message)
}
