// setEncoding with a BufferEncoding-typed (run-time) value: Node builds a
// StringDecoder from it, so the name normalizes at the call — any ASCII
// case or alias selects its canonical name, an empty name and undefined
// mean utf8, and an unknown name throws ERR_UNKNOWN_ENCODING where the
// decoder is constructed. The same lowering serves Readable,
// process.stdin and child streams.
import { Readable } from "node:stream";
import { spawn } from "node:child_process";

const enc = (name: string): BufferEncoding => name as BufferEncoding;

function readAll(encoding: BufferEncoding, bytes: number[]): void {
  const r = new Readable({ read() {} });
  r.setEncoding(encoding);
  console.log("name", JSON.stringify(encoding), JSON.stringify(r.readableEncoding));
  r.on("data", (chunk: string) => {
    console.log("data", JSON.stringify(encoding), JSON.stringify(chunk), JSON.stringify(r.readableEncoding));
  });
  r.on("end", () => {
    console.log("end", JSON.stringify(encoding), JSON.stringify(r.readableEncoding));
  });
  r.push(Buffer.from(bytes));
  r.push(null);
}

const euro = [0xe2, 0x82, 0xac];
const text = [...Buffer.from("héllo")];

function readablePhase(): void {
  for (const name of ["utf8", "UTF8", "hex", "BASE64", "latin1", "BINARY", "ucs2", "ASCII"]) {
    readAll(enc(name), [...text, ...euro]);
  }
  readAll(enc(""), euro);
  for (const bad of ["nope", "utf 8", "latin-1"]) {
    const r = new Readable({ read() {} });
    try {
      r.setEncoding(enc(bad));
      console.log("no throw", bad, JSON.stringify(r.readableEncoding));
    } catch (error) {
      const e = error as Error & { code?: string };
      console.log(e.name, e.code, e.message);
    }
  }
}

// The child-stream member takes the same run-time value.
function childPhase(): void {
  readablePhase();
  const child = spawn(process.execPath, [process.argv[1]!, "child"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const output = child.stdout!;
  output.setEncoding(enc("utf16le"));
  let got = "";
  output.on("data", (chunk: string) => {
    got += chunk;
  });
  child.once("close", (code) => {
    console.log("child", JSON.stringify(got), code);
  });
}

function childEcho(): void {
  process.stdout.write(new Uint8Array([0x68, 0x00, 0xe9, 0x00]));
}

if (process.argv.at(2) === "child") childEcho();
else childPhase();
