// Unix-domain socket paths fill sun_path exactly: Node (libuv) accepts a
// path of 104 bytes on macOS and 108 on Linux, with no NUL terminator, for
// both listen and connect, and answers EINVAL one byte past that and for an
// embedded NUL. The runtime used to reject the filling length one byte early
// with ENAMETOOLONG.
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const limit = process.platform === "darwin" ? 104 : process.platform === "linux" ? 108 : 0;

if (limit === 0) {
  console.log("skip");
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scriptc-unix-limit-"));
  const mask = (text: string): string => text.split(dir).join("<dir>");
  const at = (length: number): string => path.join(dir, "a".repeat(length - dir.length - 1));
  const codeOf = (error: Error): string => (error as NodeJS.ErrnoException).code ?? "?";

  function listen(socketPath: string): Promise<void> {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", (error: Error) => {
        console.log("listen", socketPath.length, codeOf(error), mask(error.message));
        resolve();
      });
      server.listen(socketPath, () => {
        console.log("listen", socketPath.length, "ok");
        server.close(() => {
          fs.rmSync(socketPath, { force: true });
          resolve();
        });
      });
    });
  }

  function connect(socketPath: string): Promise<void> {
    return new Promise((resolve) => {
      const socket = net.connect(socketPath);
      socket.once("connect", () => {
        console.log("connect", socketPath.length, "ok");
        socket.destroy();
        resolve();
      });
      socket.once("error", (error: Error) => {
        console.log("connect", socketPath.length, codeOf(error));
        socket.destroy();
        resolve();
      });
    });
  }

  for (const length of [limit - 1, limit, limit + 1]) {
    const socketPath = at(length);
    await listen(socketPath);
    await connect(socketPath);
  }

  console.log(
    "nul listen",
    await new Promise<string>((resolve) => {
      const server = net.createServer();
      server.once("error", (error: Error) => resolve(codeOf(error)));
      server.listen("a\u0000b");
    }),
  );
  console.log(
    "nul connect",
    await new Promise<string>((resolve) => {
      const socket = net.connect("a\u0000b");
      socket.once("error", (error: Error) => resolve(codeOf(error)));
    }),
  );

  fs.rmSync(dir, { recursive: true, force: true });
}
