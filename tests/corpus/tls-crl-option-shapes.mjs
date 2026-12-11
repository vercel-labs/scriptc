// The crl option's shapes, on both the tls.connect and the https.request
// paths: Node parses the option for every shape and throws
// ERR_CRYPTO_OPERATION_FAILED for an empty string, an empty Buffer, or
// entries that do not parse — an EMPTY ARRAY is no list at all and is
// accepted.
import https from "node:https";
import tls from "node:tls";

const shapes = [
  ["empty string", () => ""],
  ["empty buffer", () => Buffer.alloc(0)],
  ["empty array", () => []],
  ["array garbage", () => [Buffer.from("x")]],
  ["array empty strs", () => [""]],
];

for (const [name, make] of shapes) {
  try {
    const s = tls.connect({ port: 1, host: "127.0.0.1", crl: make() });
    s.on("error", () => {});
    s.destroy();
    console.log("tls", name, "accepted");
  } catch (e) {
    console.log("tls", name, "threw", e.code, e.message.split("\n")[0]);
  }
}

for (const [name, make] of shapes) {
  // The crl member is added to a record whose shape is not a literal, so
  // the request reads it through the runtime options path (a crl on a
  // literal options object is refused by the lowering).
  const opts = { port: 1, host: "127.0.0.1" };
  opts.crl = make();
  try {
    const req = https.request(opts);
    req.on("error", () => {});
    req.destroy();
    console.log("https", name, "accepted");
  } catch (e) {
    console.log("https", name, "threw", e.code, e.message.split("\n")[0]);
  }
}
