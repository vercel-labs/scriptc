// randomBytes(size).toString("hex"|"base64") fuses into one runtime call only
// when the size is a number. A size of another static type takes the ordinary
// randomBytes lowering, so Node's run-time ERR_INVALID_ARG_TYPE still reaches
// the caller, and a numeric size still answers the encoded bytes.
import { randomBytes } from "node:crypto";

function attempt(label: string, size: any): void {
  try {
    const text = randomBytes(size).toString("hex");
    console.log(label, "ok", text.length, /^[0-9a-f]*$/.test(text));
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, e.name, e.code, e.message);
  }
}

// A number literal keeps the fused entry: the Buffer never exists.
const fused = randomBytes(8).toString("hex");
console.log("fused", fused.length, /^[0-9a-f]{16}$/.test(fused));
const fusedBase64 = randomBytes(4).toString("base64");
console.log("fused base64", fusedBase64.length, fusedBase64.endsWith("="));

// Every other static type, through an `any` argument: Node's argument checks
// answer instead of the fused entry's byte count.
attempt("number", 8);
attempt("zero", 0);
attempt("string", "4");
attempt("empty string", "");
attempt("object", {});
attempt("array", []);
attempt("null", null);
attempt("undefined", undefined);
attempt("boolean", true);
attempt("negative", -1);
attempt("fraction", 1.5);
attempt("not a number", NaN);

// The same size boxed by an `unknown` value, and a union of the two types.
const fromUnknown: unknown = "2";
attempt("unknown string", fromUnknown);
const maybeSize: number | string = 6;
console.log("union number", randomBytes(maybeSize as any).toString("hex").length);
const unionString: number | string = "6";
attempt("union string", unionString);

// The base64 encoding takes the same checks.
function attemptBase64(label: string, size: any): void {
  try {
    const text = randomBytes(size).toString("base64");
    console.log(label, "ok", text.length, text.endsWith("="));
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(label, e.name, e.code, e.message);
  }
}
attemptBase64("base64 number", 3);
attemptBase64("base64 object", {});
attemptBase64("base64 negative", -2);
