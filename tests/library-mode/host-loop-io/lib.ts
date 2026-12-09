// P2 fixture: the ten off-thread fs/promises operations plus a big read that
// must leave a due timer free to fire while the worker reads.
import { rename as renameCb } from "node:fs";
import { access, copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";

const log: string[] = [];

export async function io(dir: string): Promise<void> {
  const a = `${dir}/a.txt`;
  const b = `${dir}/b.txt`;
  const sub = `${dir}/sub`;
  await writeFile(a, "hello");
  log.push("wrote");
  const data = await readFile(a, "utf8");
  log.push(`read:${data}`);
  const st = await stat(a);
  log.push(`size:${st.size}`);
  const bytes = await readFile(a);
  log.push(`bytes:${bytes.length}`);
  await copyFile(a, b);
  await rename(b, `${dir}/c.txt`);
  await mkdir(sub);
  await mkdir(sub, { recursive: true });
  log.push("mkdir-existing");
  const names = await readdir(dir);
  log.push(`names:${names.join(",")}`);
  await access(a);
  const resolved = await realpath(a);
  log.push(`real:${resolved.endsWith("a.txt")}`);
  await rm(sub, { recursive: true, force: true });
  await rm(`${dir}/c.txt`);
  log.push("removed");
}

export async function bigRead(dir: string): Promise<void> {
  const path = `${dir}/big.bin`;
  const data = new Uint8Array(64 * 1024 * 1024);
  await writeFile(path, data);
  log.push("prepared");
  setTimeout(() => {
    log.push("timer");
  }, 1);
  const bytes = await readFile(path);
  log.push(`big:${bytes.length}`);
  await rm(path);
}

export async function readFifo(path: string): Promise<void> {
  log.push("before");
  setTimeout(() => {
    log.push("timer");
  }, 0);
  const bytes = await readFile(path);
  log.push(`fifo:${bytes.length}`);
}

export async function errors(dir: string): Promise<void> {
  const missing = `${dir}/missing.txt`;
  try {
    await readFile(missing);
    log.push("missing:no");
  } catch (error) {
    log.push(`missing:${String(error).startsWith("Error: ENOENT")}`);
  }
  const exclusive = `${dir}/exclusive.txt`;
  await writeFile(exclusive, "one");
  try {
    await writeFile(exclusive, "two", { flag: "wx" });
    log.push("exclusive:no");
  } catch (error) {
    log.push(`exclusive:${String(error).startsWith("Error: EEXIST")}`);
  }
  await rm(exclusive);
  try {
    await rm(dir);
    log.push("eisdir:no");
  } catch (error) {
    log.push(`eisdir:${String(error).startsWith("Error: EISDIR")}`);
  }
  const untouched = `${dir}/untouched.txt`;
  await writeFile(untouched, "keep");
  try {
    await rm(untouched, { recursive: true, force: true, maxRetries: -1 });
    log.push("bad-retries:no");
  } catch (error) {
    log.push(`bad-retries:${String(error).startsWith("TypeError")}`);
  }
  log.push(`untouched:${(await readFile(untouched, "utf8")) === "keep"}`);
  await rm(untouched);
}

export function fire(dir: string): void {
  // Fire-and-forget jobs that may still be in flight at loop_shutdown.
  void writeFile(`${dir}/x1.txt`, "a");
  void writeFile(`${dir}/x2.txt`, "b");
}

export async function renameCall(dir: string): Promise<void> {
  await writeFile(`${dir}/r1.txt`, "x");
  await new Promise<void>((resolve, reject) => {
    renameCb(`${dir}/r1.txt`, `${dir}/r2.txt`, (error) => {
      if (error !== null) {
        reject(error);
        return;
      }
      resolve();
    });
  });
  log.push("renamed");
  await rm(`${dir}/r2.txt`);
}

export async function mutateWrite(dir: string): Promise<void> {
  const path = `${dir}/copy.bin`;
  const data = new Uint8Array([1, 2, 3, 4]);
  const pending = writeFile(path, data);
  data.fill(9); // submitted payload must be copied, so the file keeps 1..4
  await pending;
  const read = await readFile(path);
  log.push(`copy:${read[0] === 1 && read[1] === 2 && read[2] === 3}`);
  await rm(path);
}

export function drain(): void {
  for (const line of log) console.log(line);
  log.length = 0;
}
