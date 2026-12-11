// fs functions bound as values: a binding JavaScript stores at file scope and
// calls later keeps the native path (the checked-dynamic function Node's own
// call validates through), carries Node's name and length, and answers the
// same values and error codes as calling fs.<member> directly.
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const dir = fs.mkdtempSync(join(tmpdir(), "scr-fnval-"));

const statSync = fs.statSync;
const lstatSync = fs.lstatSync;
const readFileSync = fs.readFileSync;
const writeFileSync = fs.writeFileSync;
const readdirSync = fs.readdirSync;
const openSync = fs.openSync;
const existsSync = fs.existsSync;
const rmSync = fs.rmSync;
const mkdirSync = fs.mkdirSync;
const mkdtempSync = fs.mkdtempSync;

const out = [];
const code = (fn) => {
  try {
    fn();
    return "ok";
  } catch (e) {
    return String(e.code ?? e.name);
  }
};

const a = join(dir, "a.txt");
writeFileSync(a, "hello");
out.push(`write ${readFileSync(a, "utf8")}`);
out.push(`stat ${statSync(a).isFile()} ${statSync(a).size === 5}`);
out.push(`lstat ${lstatSync(a).isFile()}`);
out.push(`exists ${existsSync(a)} ${existsSync(join(dir, "missing"))}`);
out.push(`readdir ${readdirSync(dir).join(",")}`);
const sub = join(dir, "sub");
mkdirSync(sub);
out.push(`mkdir ${existsSync(sub)}`);
const fd = openSync(join(dir, "b.txt"), "w");
out.push(`open ${typeof fd === "number"} ${fd >= 0}`);
fs.closeSync(fd);
writeFileSync(join(dir, "b.txt"), "blessed");
const rfd = openSync(join(dir, "b.txt"));
out.push(`fdread ${readFileSync(rfd, "utf8")} ${fs.fstatSync(rfd).size}`);
fs.closeSync(rfd);
const wfd = openSync(join(dir, "d.txt"), "w");
writeFileSync(wfd, "fd-flag", { flag: "zz" });
fs.closeSync(wfd);
out.push(`fdflag ${readFileSync(join(dir, "d.txt"), "utf8")}`);
rmSync(a);
out.push(`rm ${existsSync(a)}`);

// Node's identity on the stored functions themselves.
const identity = [statSync, lstatSync, readFileSync, writeFileSync, readdirSync, openSync];
identity.push(existsSync, rmSync, mkdirSync, mkdtempSync, fs.createReadStream, fs.createWriteStream);
out.push(identity.map((f) => `${f.name}:${f.length}`).join(" "));

// Called with a receiver Node ignores, and through call/apply.
out.push(`call ${statSync.call(null, sub).isDirectory()} ${lstatSync.apply(undefined, [sub]).isDirectory()}`);

// Node's argument and option errors, thrown at the call.
out.push(`errors ${code(() => { statSync(7); })} ${code(() => { statSync(sub, null); })}`);
out.push(`errors ${code(() => { statSync(join(dir, "missing")); })} ${code(() => readFileSync({}))}`);
out.push(`errors ${code(() => writeFileSync(join(dir, "c.txt"), {}))}`);
out.push(`errors ${code(() => writeFileSync(join(dir, "c.txt"), "x", { flush: 1 }))}`);
out.push(`errors ${code(() => readdirSync(sub, { recursive: 1 }))}`);
out.push(`errors ${code(() => rmSync(join(dir, "x"), { recursive: 1 }))}`);
out.push(`errors ${code(() => mkdirSync(join(dir, "y"), { recursive: "yes" }))}`);
out.push(`errors ${code(() => mkdtempSync(7))}`);
out.push(`errors ${code(() => openSync(join(dir, "z.txt"), "zz"))}`);

// A template the created path answers: check only its shape.
const made = mkdtempSync(join(tmpdir(), "scr-fnval-made-"));
out.push(`mkdtemp ${typeof made === "string"} ${made.startsWith(join(tmpdir(), "scr-fnval-made-"))}`);
rmSync(made, { recursive: true });

// The stream factories hand out streams the checked-dynamic view can drive:
// the write side finishes and closes, the read side opens and closes, and the
// bytes are checked through the bound readFileSync.
(async () => {
  const writeStream = fs.createWriteStream;
  const readStream = fs.createReadStream;
  await new Promise((resolve, reject) => {
    const ws = writeStream(join(dir, "s.txt"));
    ws.on("error", reject);
    ws.on("close", resolve);
    ws.end("streamed");
  });
  await new Promise((resolve, reject) => {
    const rs = readStream(join(dir, "s.txt"));
    rs.on("error", reject);
    rs.on("open", () => {
      rs.close();
      resolve();
    });
  });
  out.push(`stream ${readFileSync(join(dir, "s.txt"), "utf8")}`);
  rmSync(dir, { recursive: true, force: true });
  for (const line of out) console.log(line);
})();
