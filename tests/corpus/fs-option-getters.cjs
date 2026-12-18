// fs reads its options objects as Node does: an own or inherited getter
// supplies the member, a throwing getter propagates before any file work,
// and the streams apply a getter-supplied mode.
const fs = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");

const dir = fs.mkdtempSync(join(tmpdir(), "scr-fs-opts-"));
const file = join(dir, "in.txt");
fs.writeFileSync(file, "hello");

console.log("readFile own", fs.readFileSync(file, { get encoding() { return "utf8"; } }));
const inherited = Object.create({ get encoding() { return "utf8"; } });
console.log("readFile inherited", fs.readFileSync(file, inherited));
let reads = 0;
console.log("readFile counted", fs.readFileSync(file, { get encoding() { reads += 1; return "utf8"; } }), reads > 0);
try {
  fs.readFileSync(file, { get encoding() { throw new Error("encoding getter"); } });
  console.log("readFile throw none");
} catch (err) {
  console.log("readFile throw", err.message);
}

const stream = fs.createReadStream(file, { get encoding() { return "utf8"; } });
stream.on("data", (chunk) => console.log("stream data", JSON.stringify(String(chunk))));
stream.on("end", () => {
  const dest = join(dir, "out.txt");
  const out = new fs.Utf8Stream({ dest, get mode() { return 0o600; }, get append() { return false; } });
  out.on("ready", () => { out.write("x"); out.end(); });
  out.on("close", () => {
    console.log("utf8 mode", (fs.statSync(dest).mode & 0o777).toString(8));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
