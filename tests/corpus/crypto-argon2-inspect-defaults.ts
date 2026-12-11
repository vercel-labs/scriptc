// crypto.argon2Sync's invalid-algorithm error renders the name with
// util.inspect, so the options a program puts on util.inspect.defaultOptions
// shape the "Received" tail before errors.js cuts it to 128 characters.
import { argon2Sync } from "node:crypto";
import { inspect } from "node:util";

const base = {
  message: "password",
  nonce: Buffer.alloc(16, 1),
  parallelism: 1,
  tagLength: 32,
  memory: 8,
  passes: 1,
};

function attempt(label: string, algorithm: string): void {
  try {
    argon2Sync(algorithm, base);
    console.log(label, "resolved");
  } catch (error) {
    const typed = error as Error & { code?: string };
    console.log(label, typed.name, typed.code, "|", JSON.stringify(typed.message));
  }
}

const multiLine = "x".repeat(78) + "\n" + "y".repeat(9);

// Read but unchanged: the built-in layout.
console.log("maxStringLength", inspect.defaultOptions.maxStringLength);
attempt("defaults", "abcdef");
attempt("defaults multi-line", multiLine);

inspect.defaultOptions.maxStringLength = 3;
attempt("maxStringLength 3", "abcdef");
attempt("maxStringLength 3 one more", "abcd");

inspect.defaultOptions.maxStringLength = null as never;
attempt("maxStringLength null", "x".repeat(10000) + "'");

inspect.defaultOptions.maxStringLength = 10000;
inspect.defaultOptions.breakLength = 200;
attempt("breakLength 200", multiLine);

inspect.defaultOptions = { breakLength: 80, compact: true };
attempt("compact true", multiLine);

inspect.defaultOptions = { compact: 3, colors: true };
attempt("colors", "argon3");

inspect.defaultOptions = { colors: false };
attempt("restored", "abcdef");
attempt("restored multi-line", multiLine);
