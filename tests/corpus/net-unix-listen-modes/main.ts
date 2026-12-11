// A Unix-socket listener's file mode: readableAll/writableAll set the mode
// exactly (0444/0222/0666), and a plain listen keeps the mode bind(2) makes
// under the process umask. Node's contract; the runtime applies it at
// creation, so nothing re-opens the path.
import * as net from "node:net";
import { statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const listenOnce = (
  label: string,
  options: { readableAll?: boolean; writableAll?: boolean } | null,
  mode: () => void,
  umask: number,
): Promise<void> =>
  new Promise((resolve) => {
    process.umask(umask);
    const path = join(tmpdir(), `scriptc-modes-${label}-${process.pid}.sock`);
    const server = net.createServer();
    const done = (): void => {
      console.log(label, (statSync(path).mode & 0o777).toString(8));
      server.close(() => {
        try {
          unlinkSync(path);
        } catch {
          /* already gone */
        }
        mode();
        resolve();
      });
    };
    if (options === null) server.listen(path, done);
    else server.listen({ path, ...options }, done);
  });

void (async () => {
  const previous = process.umask();
  try {
    await listenOnce("plain-022", null, () => {}, 0o022);
    await listenOnce("plain-077", null, () => {}, 0o077);
    await listenOnce("readable", { readableAll: true }, () => {}, 0o077);
    await listenOnce("writable", { writableAll: true }, () => {}, 0o077);
    await listenOnce("both", { readableAll: true, writableAll: true }, () => {}, 0o077);
  } finally {
    process.umask(previous);
  }
})();
