// An explicit .toString() on a value held as unknown: a checked Error view
// answers Error.prototype.toString (name: message), a plain object answers
// Object.prototype.toString, exactly as in Node.

function describe(value: unknown): string {
  return (value as any).toString();
}

console.log("error", JSON.stringify(describe(new Error("boom"))));
console.log("empty message", JSON.stringify(describe(new Error(""))));
console.log("dom", JSON.stringify(describe(new DOMException("miss", "NotFoundError"))));
console.log("plain", JSON.stringify(describe({ a: 1 })));
