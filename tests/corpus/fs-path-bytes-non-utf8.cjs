// A path given as bytes reaches the system as it is, so a name that is not
// UTF-8 text names the same file Node.js names, and errors render it lossily.
const fs = require("fs");
const id = (v) => v;
function shape(label, fn) {
  try {
    const r = fn();
    console.log(
      label,
      "ok",
      r instanceof Uint8Array ? "bytes:" + Buffer.from(r).toString("hex") : JSON.stringify(r),
    );
  } catch (e) {
    console.log(
      label,
      "throw",
      e.code,
      JSON.stringify(e.path),
      JSON.stringify(e.dest),
      JSON.stringify(e.message),
    );
  }
}
const raw = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part)));

const bytes = raw("t17-raw-" + process.pid + "-", [0xff, 0x80], ".bin");
shape("write bytes path", () => fs.writeFileSync(id(bytes), "raw"));
shape("read bytes path", () => fs.readFileSync(id(bytes), "utf8"));
shape("read uint8array path", () => fs.readFileSync(id(new Uint8Array(bytes)), "utf8"));
shape("stat bytes path", () => fs.statSync(id(bytes)).size);
shape("access bytes path", () => fs.accessSync(id(bytes)));
shape("open bytes path", () => fs.closeSync(fs.openSync(id(bytes), "r")));
shape("name matches", () => fs.readdirSync(".").filter((n) => n.startsWith("t17-raw-")).length > 0);
shape("exists bytes path", () => fs.existsSync(id(bytes)));
shape("unlink bytes path", () => fs.unlinkSync(id(bytes)));
shape("exists after unlink", () => fs.existsSync(id(bytes)));

const missing = raw("t17-missing-", [0x80, 0x81]);
shape("stat missing bytes", () => fs.statSync(id(missing)).size);
shape("read missing bytes", () => fs.readFileSync(id(missing), "utf8"));
shape("open missing bytes", () => fs.openSync(id(missing), "r"));
const dest = raw("t17-dest-", [0x81]);
shape("rename metadata", () => fs.renameSync("t17-rename-missing", dest));
shape("copy metadata", () => fs.copyFileSync(missing, dest));

shape("string surrogate", () => fs.statSync(id("t17-lone-\ud800")).size);
shape("string surrogate read", () => fs.readFileSync(id("t17-lone-\ud800"), "utf8"));
shape("bytes surrogate", () => fs.statSync(id(raw("t17-lone-", [0xed, 0xa0, 0x80, 0xff]))).size);
shape("broken surrogate", () => fs.statSync(id(raw("t17-broken-", [0xed, 0xff, 0x61]))).size);
shape("surrogate null", () => fs.statSync(id("t17-nul-\ud800\u0000x")).size);

const nul = Buffer.from("t17-nul\u0000x.bin");
shape("stat null buffer", () => fs.statSync(id(nul)).size);
shape("exists null buffer", () => fs.existsSync(id(nul)));
shape("read null buffer", () => fs.readFileSync(id(nul), "utf8"));
shape("write null buffer", () => fs.writeFileSync(id(nul), "x"));
shape("stat null uint8array", () => {
  try {
    fs.statSync(id(new Uint8Array(nul)));
    return "no throw";
  } catch (e) {
    return e.code;
  }
});

async function attempt(label, promise) {
  try {
    const res = await promise;
    console.log(label, "ok", res === undefined ? "" : JSON.stringify(res));
  } catch (e) {
    console.log(label, "throw", e.code);
  }
}
async function statCode(path) {
  try {
    return (await fs.promises.stat(path)).size;
  } catch (e) {
    return e.code;
  }
}
(async () => {
  const file = raw("t17-promise-" + process.pid + "-", [0xfe]);
  await attempt("promise write", fs.promises.writeFile(id(file), "P"));
  console.log("promise stat", await statCode(id(file)));
  await attempt("promise read", fs.promises.readFile(id(file), "utf8"));
  await attempt("promise unlink", fs.promises.unlink(id(file)));
  console.log("promise stat after unlink", await statCode(id(file)));
  await attempt("promise read missing", fs.promises.readFile(id(raw("t17-pm-", [0x80]))));
  console.log("promise stat null", await statCode(id(nul)));
  console.log("promise stat number", await statCode(id(3)));
  console.log("done");
})();
