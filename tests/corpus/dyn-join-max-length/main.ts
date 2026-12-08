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
// An element's ToString exception wins over the separator-only length
// refusal: the elements are converted before the result length is refused.
const bad = {
  toString(): string {
    throw new Error("element");
  },
};
const badParts: any[] = [bad, "x", "y"];
try {
  badParts.join("a".repeat(300000000));
} catch (error) {
  console.log("element", (error as Error).message);
}
// A separator whose ToString throws releases the join's builder state, so
// caught failures cannot disable later joins' length checks.
const badSeparator: any = {
  toString(): string {
    throw new Error("separator");
  },
};
for (let i = 0; i < 10; i++) {
  try {
    ["a", "b"].join(badSeparator);
  } catch {
    // expected
  }
}
try {
  console.log("after", anyParts.join(",").length);
} catch (error) {
  console.log("after", (error as Error).name, (error as Error).message);
}
