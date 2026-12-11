// fs options fields that accept an explicit undefined (Node's absent value)
// passed through an optional parameter: readFileSync's encoding/flag,
// writeFileSync's encoding/mode/flag, and mkdirSync's recursive/mode.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "optional-options-"));
const file = path.join(dir, "file.txt");

function read(encoding?: BufferEncoding, flag?: string): string | Buffer {
  return fs.readFileSync(file, { encoding, flag });
}

function write(mode?: number, flag?: string, encoding?: BufferEncoding): void {
  fs.writeFileSync(file, "hello", { mode, flag, encoding });
}

function mk(dirPath: string, recursive?: boolean, mode?: number): void {
  fs.mkdirSync(dirPath, { recursive, mode });
}

write();
write(undefined, undefined, undefined);
write(0o600, "w", "utf8");
console.log("write", JSON.stringify(fs.readFileSync(file, "utf8")));

console.log(
  "read",
  JSON.stringify(read("utf8", "r")),
  JSON.stringify(read("utf8", undefined)),
);
console.log("read undefined", Buffer.isBuffer(read(undefined, undefined)));

mk(path.join(dir, "a", "b"), true);
mk(path.join(dir, "c"), undefined, undefined);
mk(path.join(dir, "d"), undefined, 0o755);
console.log(
  "mkdir",
  fs.existsSync(path.join(dir, "a", "b")),
  fs.existsSync(path.join(dir, "c")),
  fs.existsSync(path.join(dir, "d")),
);

fs.rmSync(dir, { recursive: true, force: true });
console.log("cleaned", fs.existsSync(dir));
