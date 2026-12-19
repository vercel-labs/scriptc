// setEncoding with a runtime encoding value from untyped JavaScript: the
// name is normalized as Node's StringDecoder does — aliases and case fold,
// an empty name and a nullish value read as utf8, and an unknown name
// throws ERR_UNKNOWN_ENCODING at the call.
const { Readable } = require("node:stream");
const { spawn } = require("node:child_process");

function pick(name) {
  return name;
}

// A value chosen at run time selects the decoder.
{
  const enc = pick(process.argv[2] === "hex" ? "hex" : "base64");
  const r = new Readable({ read() {} });
  r.setEncoding(enc);
  r.push(Buffer.from("hi there"));
  console.log("runtime", JSON.stringify(r.read()), JSON.stringify(r.readableEncoding));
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

// A nullish encoding is the utf8 default, not the "null" spelling.
{
  const enc = pick(process.argv[2] === "hex" ? "hex" : null);
  const r = new Readable({ read() {} });
  r.setEncoding(enc);
  r.push(Buffer.from("hi"));
  console.log("nullish", JSON.stringify(r.read()), JSON.stringify(r.readableEncoding));
}

// An unknown name throws ERR_UNKNOWN_ENCODING.
{
  const r = new Readable({ read() {} });
  try {
    r.setEncoding(pick("nope"));
    console.log("bad accepted");
  } catch (e) {
    console.log("bad", e.name, e.code, e.message);
  }
}

// A character split across chunks decodes whole under a runtime encoding.
{
  const r = new Readable({ read() {} });
  r.setEncoding(pick("utf8"));
  const euro = Buffer.from("€");
  r.push(euro.subarray(0, 1));
  r.push(euro.subarray(1));
  console.log("split", JSON.stringify(r.read()));
}

// A child stream's setEncoding takes the same runtime value.
{
  const enc = pick(process.argv[2] === "hex" ? "hex" : "base64");
  const child = spawn("printf", ["hi there"]);
  const out = child.stdout;
  if (out === null) throw new Error("stdout is piped");
  out.setEncoding(enc);
  const chunks = [];
  out.on("data", (chunk) => chunks.push(chunk));
  child.on("close", (code) => {
    console.log("child", code, JSON.stringify(chunks));
  });
}
