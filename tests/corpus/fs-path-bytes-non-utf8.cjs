// A path given as bytes: Node hands a Uint8Array's bytes to the system as they
// are, so a name that is not UTF-8 text names the same file here, and an error
// that names it renders the bytes the way Node's String(buffer) does.
const fs = require("fs");

function shape(label, fn) {
  try {
    const r = fn();
    console.log(
      label,
      "ok",
      r instanceof Uint8Array ? "bytes:" + Buffer.from(r).toString("hex") : JSON.stringify(r),
    );
  } catch (e) {
    console.log(label, "throw", e.name, e.code, JSON.stringify(e.message));
  }
}
const id = (v) => v;
const raw = (text, bytes) => Buffer.concat([Buffer.from(text), Buffer.from(bytes)]);

console.log("-- a name that is not UTF-8");
const bytes = Buffer.concat([
  Buffer.from("t17-raw-" + process.pid + "-"),
  Buffer.from([0xff, 0x80]),
  Buffer.from(".bin"),
]);
shape("write bytes path", () => fs.writeFileSync(id(bytes), "raw"));
shape("read bytes path", () => fs.readFileSync(id(bytes), "utf8"));
shape("stat bytes path", () => fs.statSync(id(bytes)).size);
shape("exists bytes path", () => fs.existsSync(id(bytes)));
shape("access bytes path", () => fs.accessSync(id(bytes)));
shape("open bytes path", () => fs.closeSync(fs.openSync(id(bytes), "r")));
const view = new Uint8Array(bytes.length);
for (let i = 0; i < bytes.length; i++) view[i] = bytes[i];
shape("read uint8array path", () => fs.readFileSync(id(view), "utf8"));
shape("name matches", () => fs.readdirSync(".").filter((name) => name.startsWith("t17-raw-")).length > 0);
shape("unlink bytes path", () => fs.unlinkSync(id(bytes)));
shape("exists after unlink", () => fs.existsSync(id(bytes)));
const missing = Buffer.concat([Buffer.from("t17-missing-"), Buffer.from([0x80, 0x81])]);
shape("stat missing bytes", () => fs.statSync(id(missing)).size);
shape("read missing bytes", () => fs.readFileSync(id(missing), "utf8"));
shape("open missing bytes", () => fs.openSync(id(missing), "r"));

console.log("-- error metadata");
const missingRaw = Buffer.concat([Buffer.from("t17-meta-"), Buffer.from([0x80, 0xfe])]);
try {
  fs.statSync(id(missingRaw));
  console.log("stat metadata", "no throw");
} catch (e) {
  console.log("stat metadata", e.code, JSON.stringify(e.path), JSON.stringify(e.message));
}
const destRaw = Buffer.concat([Buffer.from("t17-dest-"), Buffer.from([0x81])]);
try {
  fs.renameSync("t17-rename-missing", destRaw);
  console.log("rename metadata", "no throw");
} catch (e) {
  console.log(
    "rename metadata",
    e.code,
    JSON.stringify(e.path),
    JSON.stringify(e.dest),
    JSON.stringify(e.message),
  );
}
try {
  fs.copyFileSync(missingRaw, destRaw);
  console.log("copy metadata", "no throw");
} catch (e) {
  console.log(
    "copy metadata",
    e.code,
    JSON.stringify(e.path),
    JSON.stringify(e.dest),
    JSON.stringify(e.message),
  );
}

console.log("-- a lone surrogate in a string path and the same bytes as a path");
const surrogate = "t17-lone-\ud800";
try {
  fs.statSync(id(surrogate));
  console.log("string surrogate", "no throw");
} catch (e) {
  console.log("string surrogate", e.code, JSON.stringify(e.path), JSON.stringify(e.message));
}
const surrogateBytes = Buffer.concat([
  Buffer.from("t17-lone-"),
  Buffer.from([0xed, 0xa0, 0x80, 0xff]),
]);
try {
  fs.statSync(id(surrogateBytes));
  console.log("bytes surrogate", "no throw");
} catch (e) {
  console.log("bytes surrogate", e.code, JSON.stringify(e.path), JSON.stringify(e.message));
}
try {
  fs.readFileSync(id(surrogate), "utf8");
  console.log("string surrogate read", "no throw");
} catch (e) {
  console.log("string surrogate read", e.code, JSON.stringify(e.message));
}
const brokenSurrogate = Buffer.concat([Buffer.from("t17-broken-"), Buffer.from([0xed, 0xff, 0x61])]);
try {
  fs.statSync(id(brokenSurrogate));
  console.log("broken surrogate", "no throw");
} catch (e) {
  console.log("broken surrogate", e.code, JSON.stringify(e.message));
}
try {
  fs.statSync(id("t17-nul-\ud800\u0000x"));
  console.log("surrogate null", "no throw");
} catch (e) {
  console.log("surrogate null", e.code, JSON.stringify(e.message));
}

console.log("-- null bytes");
const nul = Buffer.from("t17-nul\u0000x.bin");
shape("stat null buffer", () => fs.statSync(id(nul)).size);
shape("exists null buffer", () => fs.existsSync(id(nul)));
shape("read null buffer", () => fs.readFileSync(id(nul), "utf8"));
shape("write null buffer", () => fs.writeFileSync(id(nul), "x"));
shape("stat null uint8array", () => {
  const text = new Uint8Array(nul).length;
  try {
    fs.statSync(id(new Uint8Array(nul)));
  } catch (e) {
    return e.code === "ERR_INVALID_ARG_VALUE" ? "code " + e.code + " length " + text : e.code;
  }
  return "no throw";
});

console.log("-- promise forms");
async function promises() {
  const file = raw("t17-promise-" + process.pid + "-", [0xfe]);
  await fs.promises.writeFile(id(file), "P");
  console.log("promise write", (await fs.promises.readFile(id(file), "utf8")) === "P");
  console.log("promise stat", (await fs.promises.stat(id(file))).size);
  await fs.promises.unlink(id(file));
  try {
    await fs.promises.stat(id(file));
    console.log("promise stat after unlink", "no throw");
  } catch (e) {
    console.log("promise stat after unlink", e.code);
  }
  const missing = Buffer.concat([Buffer.from("t17-promise-missing-"), Buffer.from([0x80])]);
  try {
    await fs.promises.readFile(id(missing));
    console.log("promise read missing", "no throw");
  } catch (e) {
    console.log("promise read missing", e.code, JSON.stringify(e.message));
  }
  try {
    await fs.promises.stat(id(nul));
    console.log("promise stat null", "no throw");
  } catch (e) {
    console.log("promise stat null", e.code);
  }
  try {
    await fs.promises.stat(id(3));
    console.log("promise stat number", "no throw");
  } catch (e) {
    console.log("promise stat number", e.code);
  }
}
promises().then(() => console.log("done"));
