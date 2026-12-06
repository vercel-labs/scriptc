// fs.promises functions given a path only the runtime knows the type of (an
// untyped value in a JavaScript source): a string, a file: URL or a
// Uint8Array reads the file it names, and any other value rejects the
// promise with Node's ERR_INVALID_ARG_TYPE — nothing throws synchronously,
// and a later argument's effects still run before the validation.
import { copyFile, readFile, writeFile, mkdtemp, opendir, rm } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = await mkdtemp(join(tmpdir(), "fsp-untyped-"));
const file = join(dir, "data.txt");
await writeFile(file, "fsp-dynamic-path");

// Opaque wrappers: the compiler cannot narrow what these hold.
const opaque = (value) => [value][0];
const asUntyped = (value) => opaque(value);

async function attempt(label, thunk) {
  try {
    const result = await thunk();
    console.log(label, "resolved", typeof result === "string" ? result : result.length);
  } catch (error) {
    console.log(label, "rejected", error.code ?? error.message);
  }
}

await attempt("string", () => readFile(asUntyped(file), "utf8"));
const encoding = "utf8";
await attempt("encoding-binding", () => readFile(asUntyped(file), encoding));
const copy = join(dir, "copy.txt");
await copyFile(file, asUntyped(copy));
console.log("copy-string", await readFile(copy, encoding));
await attempt("url", () => readFile(asUntyped(pathToFileURL(file)), "utf8"));
await attempt("bytes", () => readFile(asUntyped(new Uint8Array(Buffer.from(file))), "utf8"));
await attempt("number", () => readFile(asUntyped(123), "utf8"));
await attempt("null", () => readFile(asUntyped(null), "utf8"));
await attempt("undefined", () => readFile(asUntyped(undefined), "utf8"));
await attempt("object", () => readFile(asUntyped({}), "utf8"));

// A path-first call with an effectful options object keeps the ordinary
// lowering it had before untyped paths joined the conversion plan: the
// option initializer runs and a valid string path opens the directory.
let optionReads = 0;
const opened = await opendir(asUntyped(dir), { bufferSize: (optionReads++, 32) });
await opened.close();
console.log("effectful-options", optionReads, "closed");

// A non-file: URL rejects with the conversion's error rather than the type
// error, because a URL is a valid path type whose conversion fails.
await attempt("https-url", () => readFile(asUntyped(new URL("https://example.com/x")), "utf8"));

// The invalid-path rejection does not escape synchronously: the readFile
// call itself returns a promise, and the rejection arrives at the await.
let sync = "after-call";
const pending = readFile(asUntyped(456), "utf8");
console.log("synchronous", sync);
await pending.catch((error) => console.log("late-rejection", error.code));

await rm(dir, { recursive: true });
console.log("done");
