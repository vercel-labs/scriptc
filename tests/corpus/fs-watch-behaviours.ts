// fs.watch / fs.promises.watch behaviours measured against Node 24 on Linux:
// recursive watching with relative-path filenames, the buffer encoding, a
// third-argument listener with the close event, the abort signal, and the
// promise iterator's rows. Every stage resolves on its own event.
import { mkdirSync, mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { watch as watchPromise } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-watch-"));
mkdirSync(join(dir, "sub"));
const log: string[] = [];

function firstEvent(opts: object): Promise<[string, unknown]> {
  return new Promise((resolve, reject) => {
    const w = watch(dir, opts, (eventType: string, filename: unknown) => {
      w.close();
      resolve([eventType, filename]);
    });
    w.on("error", reject);
    setImmediate(() => writeFileSync(join(dir, "sub", "a.txt"), "x"));
  });
}

async function main() {
  const [recType, recName] = await firstEvent({ recursive: true });
  log.push(`recursive ${recType} ${typeof recName} ${recName === "sub/a.txt"}`);

  const [bufType, bufName] = await firstEvent({ encoding: "buffer" });
  log.push(`buffer ${bufType} ${Buffer.isBuffer(bufName)}`);

  const closeLog: string[] = [];
  await new Promise<void>((resolve) => {
    const w = watch(dir, (eventType: string, filename: unknown) => closeLog.push(`${eventType}:${filename}`));
    w.on("close", () => resolve());
    setImmediate(() => {
      writeFileSync(join(dir, "c.txt"), "z");
      setImmediate(() => w.close());
    });
  });
  log.push(`close ${closeLog.length >= 1} ${closeLog.every((l) => l.startsWith("rename:") || l.startsWith("change:"))}`);

  const abortSeen: string[] = [];
  await new Promise<void>((resolve) => {
    const controller = new AbortController();
    const w = watch(dir, { signal: controller.signal });
    w.on("error", (err: any) => abortSeen.push(`error:${err.name}`));
    w.on("close", () => {
      abortSeen.push("close");
      resolve();
    });
    setImmediate(() => controller.abort());
  });
  log.push(`abort ${abortSeen.join(",")}`);

  const iterator = watchPromise(dir);
  const pending = iterator.next();
  setImmediate(() => writeFileSync(join(dir, "d.txt"), "w"));
  const row = await pending;
  log.push(`promise ${row.value.eventType} ${typeof row.value.filename} ${row.value.filename} ${row.done}`);
  await iterator.return();

  for (const line of log) console.log(line);
  rmSync(dir, { recursive: true, force: true });
}
main();
