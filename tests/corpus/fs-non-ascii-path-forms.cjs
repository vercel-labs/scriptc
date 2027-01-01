// The callback, promise, FileHandle and stream forms of fs over paths outside
// ASCII, beside the synchronous forms in fs-non-ascii-paths.ts.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "scr-non-ascii-forms-"));
const list = (dir) => JSON.stringify(fs.readdirSync(dir).sort());
const clean = (text) => text.split(root).join("<root>").split("\\").join("/");
const fails = async (label, promise) => {
  try {
    await promise;
    console.log(label, "fulfilled");
  } catch (error) {
    console.log(label, error.code, clean(error.message));
  }
};

async function callbacks(dir, name) {
  const file = path.join(dir, `${name}.txt`);
  await promisify(fs.mkdir)(dir);
  await promisify(fs.mkdir)(path.join(dir, name, name), { recursive: true });
  await promisify(fs.writeFile)(file, "text", { mode: 0o600 });
  await promisify(fs.appendFile)(file, " more");
  const fd = await promisify(fs.open)(path.join(dir, `${name}.open`), "w");
  await promisify(fs.close)(fd);
  await promisify(fs.copyFile)(file, path.join(dir, `${name}.copy`));
  console.log("callbacks", list(dir), await promisify(fs.readFile)(file, "utf8"));
  await promisify(fs.truncate)(file, 4);
  await promisify(fs.chmod)(file, 0o666);
  await promisify(fs.access)(file, fs.constants.W_OK);
  console.log("callback truncate", await promisify(fs.readFile)(file, { encoding: "utf8", flag: "r" }));
  const made = await promisify(fs.mkdtemp)(path.join(dir, `${name}-`));
  await promisify(fs.rmdir)(made);
  await promisify(fs.unlink)(path.join(dir, `${name}.open`));
  await promisify(fs.rm)(path.join(dir, `${name}.copy`));
  console.log("callback removals", list(dir));
  await fails("callback mkdir:", promisify(fs.mkdir)(path.join(dir, "no", name)));
  await fails("callback open:", promisify(fs.open)(path.join(dir, "no", name), "r"));
  await promisify(fs.rm)(dir, { recursive: true });
  console.log("callback rm", list(root));
}

async function promises(dir, name) {
  const file = path.join(dir, `${name}.txt`);
  await fsp.mkdir(path.join(dir, name), { recursive: true });
  await fsp.writeFile(file, "text", { mode: 0o600 });
  await fsp.writeFile(path.join(dir, `${name}.flag`), "flag", { flag: "wx" });
  await fsp.appendFile(file, Buffer.from(" more"));
  await fsp.writeFile(path.join(dir, `${name}.bytes`), Buffer.from("bytes"), { flag: "wx" });
  await fsp.copyFile(file, path.join(dir, `${name}.copy`));
  const handle = await fsp.open(path.join(dir, `${name}.handle`), "w+");
  await handle.writeFile("handle");
  await handle.close();
  console.log("promises", list(dir), await fsp.readFile(path.join(dir, `${name}.handle`), "utf8"));
  await fsp.truncate(file, 4);
  await fsp.chmod(file, 0o666);
  await fsp.access(file, fs.constants.W_OK);
  console.log("promise truncate", await fsp.readFile(file, "utf8"));
  const made = await fsp.mkdtemp(path.join(dir, `${name}-`));
  await fsp.rmdir(made);
  await fsp.unlink(path.join(dir, `${name}.bytes`));
  await fsp.rm(path.join(dir, `${name}.copy`));
  console.log("promise removals", list(dir));
  await fails("promise open:", fsp.open(path.join(dir, "no", name), "r"));
  await fails("promise truncate:", fsp.truncate(path.join(dir, "no", name), 1));
  await fsp.rm(dir, { recursive: true });
  console.log("promise rm", list(root));
}

async function streams(dir, name) {
  fs.mkdirSync(dir);
  const file = path.join(dir, `${name}.stream`);
  await new Promise((resolve, reject) => {
    fs.createWriteStream(file).on("error", reject).on("finish", resolve).end("streamed");
  });
  const text = await new Promise((resolve, reject) => {
    let read = "";
    fs.createReadStream(file, { encoding: "utf8" })
      .on("error", reject)
      .on("data", (chunk) => (read += chunk))
      .on("end", () => resolve(read));
  });
  console.log("streams", list(dir), text);
  fs.rmSync(dir, { recursive: true });
}

async function main() {
  for (const name of ["é", "漢字", "a 🎉"]) {
    const dir = path.join(root, name);
    await callbacks(dir, name);
    await promises(dir, name);
    await streams(dir, name);
  }
  fs.rmSync(root, { recursive: true, force: true });
  console.log("removed", fs.existsSync(root));
}

main();
