// setEncoding with a BufferEncoding-typed value: the runtime normalizes the
// name as Node's StringDecoder does (any ASCII case, aliases fold, "" and
// nullish are utf8) and an unknown name throws ERR_UNKNOWN_ENCODING. A
// character split across chunks decodes whole, and readableEncoding answers
// the canonical name.
import { Readable } from "node:stream";
import { spawn } from "node:child_process";

function pick(name: string): BufferEncoding {
  return name as BufferEncoding;
}

// A union-typed value selects the decoder at run time.
{
  const enc: BufferEncoding = process.argv[2] === "hex" ? "hex" : "base64";
  const r = new Readable({ read() {} });
  r.setEncoding(enc);
  r.push(Buffer.from("hi there"));
  console.log("union", JSON.stringify(r.read()), JSON.stringify(r.readableEncoding));
}

// An alias in any letter case canonicalizes.
{
  const r = new Readable({ read() {} });
  r.setEncoding(pick("BINARY"));
  r.push(Buffer.from("hi"));
  console.log("alias", JSON.stringify(r.read()), JSON.stringify(r.readableEncoding));
}

// The empty name reads as utf8.
{
  const r = new Readable({ read() {} });
  r.setEncoding(pick(""));
  r.push(Buffer.from("é"));
  console.log("empty", JSON.stringify(r.read()), JSON.stringify(r.readableEncoding));
}

// An unknown name throws ERR_UNKNOWN_ENCODING.
{
  const r = new Readable({ read() {} });
  try {
    r.setEncoding(pick("nope"));
    console.log("bad accepted");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    console.log("bad", err.name, err.code, err.message);
  }
}

// A character split across chunks decodes whole under a runtime encoding.
{
  const enc: BufferEncoding = "utf8";
  const r = new Readable({ read() {} });
  r.setEncoding(enc);
  const euro = Buffer.from("€");
  r.push(euro.subarray(0, 1));
  r.push(euro.subarray(1));
  console.log("split", JSON.stringify(r.read()));
}

// A child stream's setEncoding takes the same runtime value.
{
  const enc: BufferEncoding = process.argv[2] === "hex" ? "hex" : "base64";
  const child = spawn("printf", ["hi there"]);
  const out = child.stdout;
  if (out === null) throw new Error("stdout is piped");
  out.setEncoding(enc);
  const chunks: string[] = [];
  out.on("data", (chunk: string) => chunks.push(chunk));
  child.on("close", (code) => {
    console.log("child", code, JSON.stringify(chunks));
  });
}
