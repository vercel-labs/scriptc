// A Unix socket path that ends in '/' names no socket, and listen() reports
// what is at that name. On Linux an entry of any kind — a directory, a regular
// file, or a dangling symlink — is EADDRINUSE; Darwin follows the slash, so a
// regular file there is ENOTDIR and the dangling symlink (whose target's
// directory is missing) is ENOENT. A missing name is the bind's ENOENT that
// Node reports as EACCES, and a file standing where the directory should be is
// ENOTDIR. A destination that fills sun_path exactly ends in the slash when its
// name is one byte short of the limit, and keeps the same answers rather than
// ENAMETOOLONG. The readableAll/writableAll mode reads the name itself instead
// of binding it, and answers the same as the plain mode; neither creates
// anything at a name ending in the slash. The temporary directory is masked so
// the two runs compare.
import * as fs from "node:fs";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface SocketPathOptions {
  path: string;
  readableAll?: boolean;
  writableAll?: boolean;
}

const limit = process.platform === "darwin" ? 104 : process.platform === "linux" ? 108 : 0;

if (limit === 0) {
  console.log("skip");
} else {
  process.umask(0o022);
  const dir = fs.mkdtempSync(join(tmpdir(), "scriptc-slash-path-"));
  const mask = (text: string): string => text.split(dir).join("<dir>");
  const codeOf = (error: Error): string => (error as NodeJS.ErrnoException).code ?? "?";

  function listen(label: string, options: SocketPathOptions): Promise<void> {
    return new Promise((resolve) => {
      const server = net.createServer();
      const mode = options.readableAll === true ? "mode" : "plain";
      server.once("error", (error: Error) => {
        console.log("listen", label, mode, codeOf(error), mask(error.message));
        resolve();
      });
      server.listen(options, () => {
        console.log("listen", label, mode, "ok");
        server.close(() => resolve());
      });
    });
  }

  fs.mkdirSync(join(dir, "directory"));
  fs.writeFileSync(join(dir, "file"), "x");
  fs.symlinkSync(join(dir, "absent-dir", "target"), join(dir, "dangling"));
  const atLimit = (fill: string): string => join(dir, fill.repeat(limit - dir.length - 2));

  const taken = atLimit("d");
  fs.mkdirSync(taken);
  const cases: [string, string][] = [
    ["directory", join(dir, "directory") + "/"],
    ["file", join(dir, "file") + "/"],
    ["dangling", join(dir, "dangling") + "/"],
    ["missing", join(dir, "absent") + "/"],
    ["parent-file", join(dir, "file", "child") + "/"],
    ["full", taken + "/"],
    ["full-missing", atLimit("m") + "/"],
  ];

  for (let i = 0; i < cases.length; i++) {
    const label = cases[i]![0];
    const socketPath = cases[i]![1];
    await listen(label, { path: socketPath });
    await listen(label, { path: socketPath, readableAll: true, writableAll: true });
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log("done");
}
