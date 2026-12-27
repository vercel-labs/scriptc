/** Verifies that fs.openSync, fs.open, and fs.promises.open descriptors are close-on-exec across child process exec. */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scr-cloexec-"));
const file = path.join(dir, "log.txt");
fs.writeFileSync(file, "parent\n");

const probed = process.platform !== "win32";
const script = 'if test -e "/dev/fd/$1"; then echo inherited; else echo closed; fi';
const openedScript = `exec 9</dev/null; ${script}`;

function verdict(answer: string, status: number | null, fd: number): string {
  const trimmed = answer.trim();
  if (status !== 0 || (trimmed !== "inherited" && trimmed !== "closed")) {
    throw new Error(`fd probe ${fd} failed: status ${String(status)} stdout ${JSON.stringify(trimmed)}`);
  }
  return trimmed;
}

function childSees(childFd: number, body: string): string {
  if (!probed) return "unsupported";
  const result = spawnSync("/bin/sh", ["-c", body, "sh", String(childFd)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return verdict(String(result.stdout), result.status, childFd);
}

const appendBits: number = fs.constants.O_WRONLY | fs.constants.O_APPEND;

const syncFd = fs.openSync(file, "a");
console.log("control stdin", childSees(0, script));
console.log("control opened", childSees(9, openedScript));
console.log("openSync", childSees(syncFd, script));
fs.closeSync(syncFd);

const maskFd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND);
console.log("openSync mask", childSees(maskFd, script));
fs.closeSync(maskFd);

const bitsFd = fs.openSync(file, appendBits);
console.log("openSync bits", childSees(bitsFd, script));
fs.closeSync(bitsFd);

fs.open(file, "a", (error, fd) => {
  if (error) throw error;
  console.log("open", childSees(fd, script));
  fs.closeSync(fd);

  void fs.promises.open(file, "a").then(async (handle) => {
    console.log("promises.open", childSees(handle.fd, script));
    console.log("file", JSON.stringify(fs.readFileSync(file, "utf8")));
    await handle.close();
    fs.rmSync(file);
    fs.rmdirSync(dir);
  });
});
