// A listener that asks for a Unix socket mode stages the socket in a private
// directory beside the target. Another user who can write that directory can
// swap the staging entry; the runtime verifies the directory it opened (and
// never chmods through a link), so a planted link to another file cannot take
// the mode. The fixture keeps everything (sockets, victim, staged entries) in
// its own mkdtemp directory and removes only that directory. This worker
// plays the attacker: a same-uid stand-in for the directory writer, so the
// row shows the victim file's mode unchanged.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as http from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!isMainThread) {
  const dir = workerData.dir;
  const victim = workerData.victim;
  const flag = new Int32Array(workerData.signal);
  const ready = new Int32Array(workerData.started);
  let swaps = 0;
  Atomics.store(ready, 0, 1);
  while (Atomics.load(flag, 0) === 0) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.startsWith(".scriptc-sock-")) continue;
      const stage = join(dir, name);
      try {
        renameSync(stage, join(dir, `${name}.attacker`));
        mkdirSync(stage, { mode: 0o700 });
        swaps += 1;
        // The listener now binds "sock" inside the replacement directory; put
        // the victim's link in its place before the mode is applied.
        for (let tries = 0; tries < 400; tries++) {
          try {
            unlinkSync(join(stage, "sock"));
            symlinkSync(victim, join(stage, "sock"));
            break;
          } catch {
            /* not bound yet */
          }
        }
      } catch {
        /* the listener finished with the name first */
      }
    }
  }
  parentPort.postMessage(swaps);
} else {
  process.umask(0o022);
  const dir = mkdtempSync(join(tmpdir(), "scriptc-sock-"));
  const base = "race";
  const victim = join(dir, `${base}-victim`);
  writeFileSync(victim, "x", { mode: 0o644 });
  const signal = new SharedArrayBuffer(4);
  const startedSignal = new SharedArrayBuffer(4);
  const flag = new Int32Array(signal);
  const started = new Int32Array(startedSignal);
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { dir, victim, signal, started: startedSignal },
  });
  const swaps = new Promise((resolve) => {
    worker.once("message", (count) => resolve(count));
  });
  while (Atomics.load(started, 0) === 0) {
    /* the attacker runs from here on */
  }
  const listenOnce = (i) =>
    new Promise((resolve) => {
      const path = join(dir, `${base}-${i}.sock`);
      const server = http.createServer((_req, res) => {
        res.end("ok");
      });
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        try {
          unlinkSync(path);
        } catch {
          /* not created */
        }
        resolve();
      };
      server.on("error", () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      try {
        server.listen({ path, readableAll: true, writableAll: true }, () => {
          server.close(finish);
        });
      } catch {
        /* A mode change the attacker's replacement directory made fail is
           thrown from listen() as 'uv_pipe_chmod', as Node does; the row pins
           the victim's mode, which is unchanged either way. */
        finish();
      }
    });
  process.env.SCRIPTC_NET_STAGE_DELAY_MS = "20";
  for (let i = 0; i < 40; i++) await listenOnce(i);
  process.env.SCRIPTC_NET_STAGE_DELAY_MS = "0";
  Atomics.store(flag, 0, 1);
  await swaps;
  console.log("victim mode", (statSync(victim).mode & 0o777).toString(8));
  // Only the fixture's own private directory: no shared temp name is read,
  // matched or removed.
  rmSync(dir, { recursive: true, force: true });
}
