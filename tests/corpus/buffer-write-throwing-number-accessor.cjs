// A Buffer numeric write converts its value with ToNumber before it stores
// anything. When reading valueOf or toString throws, that error ends the
// conversion: the other method is not read in its place, the value does not
// become NaN, and the buffer keeps the bytes it had.
const buf = Buffer.alloc(4, 7);

const throwingValueOf = {};
Object.defineProperty(throwingValueOf, "valueOf", {
  get() {
    throw new Error("valueOf getter");
  },
});
Object.defineProperty(throwingValueOf, "toString", {
  get() {
    console.log("toString read");
    return () => "1";
  },
});

const throwingToString = { valueOf: undefined };
Object.defineProperty(throwingToString, "toString", {
  get() {
    throw new Error("toString getter");
  },
});

function attempt(label, write) {
  try {
    write();
    console.log(label, "wrote");
  } catch (error) {
    console.log(label, "throws", error.message);
  }
  console.log(label, Array.from(buf).join(","));
}

attempt("writeUInt8 valueOf", () => buf.writeUInt8(throwingValueOf, 0));
attempt("writeInt16LE valueOf", () => buf.writeInt16LE(throwingValueOf, 0));
attempt("writeUInt8 toString", () => buf.writeUInt8(throwingToString, 1));
attempt("writeFloatBE toString", () => buf.writeFloatBE(throwingToString, 0));
attempt("fill valueOf", () => buf.fill(throwingValueOf));
