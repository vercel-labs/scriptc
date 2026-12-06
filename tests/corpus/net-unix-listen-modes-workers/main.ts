// readableAll/writableAll apply the socket's mode without touching the
// process-wide umask: files another thread creates while the listener binds
// keep the mode the process's umask gives them. The worker below creates
// files until the main thread's listen loop finishes.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as http from "node:http";
import { mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!isMainThread) {
  const dir = workerData.dir as string;
  const base = workerData.base as string;
  const flag = new Int32Array(workerData.signal as SharedArrayBuffer);
  const started = new Int32Array(workerData.started as SharedArrayBuffer);
  let created = 0;
  let wrong = 0;
  Atomics.store(started, 0, 1);
  while (Atomics.load(flag, 0) === 0) {
    const file = join(dir, `${base}-f${created}`);
    // Exclusive create: a name planted ahead of the write is an error, not a
    // file to truncate.
    writeFileSync(file, "x", { mode: 0o666, flag: "wx" });
    if ((statSync(file).mode & 0o777) !== 0o644) wrong += 1;
    unlinkSync(file);
    created += 1;
  }
  parentPort!.postMessage({ created, wrong });
} else {
  process.umask(0o022);
  // A private directory: the fixture's files and sockets never share the
  // temp directory with anything another user can plant.
  const dir = mkdtempSync(join(tmpdir(), "scriptc-listen-workers-"));
  const base = "race";
  const signal = new SharedArrayBuffer(4);
  const flag = new Int32Array(signal);
  const startedSignal = new SharedArrayBuffer(4);
  const started = new Int32Array(startedSignal);
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { dir, base, signal, started: startedSignal },
  });
  const report = new Promise<{ created: number; wrong: number }>((resolve) => {
    worker.once("message", (value) => resolve(value as { created: number; wrong: number }));
  });
  while (Atomics.load(started, 0) === 0) {
    /* the worker creates files from here on */
  }
  const main = async (): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      const path = join(dir, `${base}-s${i}.sock`);
      const server = http.createServer((_req, res) => {
        res.end("ok");
      });
      await new Promise<void>((resolve) => {
        server.listen({ path, readableAll: true, writableAll: true }, () => {
          server.close(() => {
            try {
              unlinkSync(path);
            } catch {
              /* already gone */
            }
            resolve();
          });
        });
      });
    }
  };
  await main();
  Atomics.store(flag, 0, 1);
  const result = await report;
  console.log("worker files", result.wrong === 0 ? "all 644" : `${result.wrong} wrong`);
  console.log("worker created at least", result.created > 0 ? "one file" : "nothing");
  rmSync(dir, { recursive: true, force: true });
}
