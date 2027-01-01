// P2 fixture: the ten off-thread fs/promises operations plus a big read that
// must leave a due timer free to fire while the worker reads.
import { rename as renameCb } from "node:fs";
import { access, copyFile, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";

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
  // Node's rename replaces an existing destination and moves a directory
  // to a new parent; on Windows the CRT's _wrename refuses both.
  const over = `${dir}/over.txt`;
  await writeFile(over, "old");
  await writeFile(a, "new");
  await rename(a, over);
  log.push(`rename-over:${(await readFile(over, "utf8")) === "new"}`);
  const from = `${dir}/from`;
  const to = `${dir}/to`;
  await mkdir(`${from}/inner`, { recursive: true });
  await mkdir(to);
  await rename(`${from}/inner`, `${to}/moved`);
  log.push(`rename-dir:${(await readdir(`${to}/moved`)).length === 0}`);
  await rm(over);
  await rm(from, { recursive: true });
  await rm(to, { recursive: true });
}

export async function mkdirSymlink(link: string): Promise<void> {
  // Recursive mkdir follows an existing symlink to a directory (Node) and
  // still reports EEXIST when the link does not name one.
  await mkdir(link, { recursive: true });
  log.push("mkdir-symlink");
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
  try {
    await rm(`${dir}/missing-rm.txt`);
    log.push("missing-rm:no");
  } catch (error) {
    // Node's rm reports the missing entry as an lstat failure.
    log.push(`missing-rm:${(error as { syscall?: string }).syscall}`);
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
    // Node rejects rm on a directory without `recursive` with the
    // ERR_FS_EISDIR SystemError, not the plain libuv Error shape.
    const shape = error as { name?: string; code?: string };
    log.push(`eisdir:${shape.name}:${shape.code}`);
  }
  const untouched = `${dir}/untouched.txt`;
  await writeFile(untouched, "keep");
  // Node's rm validates both retry options before touching the path:
  // non-integers and values outside [0, 4294967295]/[0, 2147483647] throw
  // RangeError ERR_OUT_OF_RANGE, and the file must survive. Each options
  // record is a literal so the lowering sees its shape.
  try {
    await rm(untouched, { recursive: true, force: true, maxRetries: -1 });
    log.push("bad-retries:no");
  } catch (error) {
    const code = (error as { code?: string }).code;
    log.push(`bad-retries:${String(error).startsWith("RangeError") && code === "ERR_OUT_OF_RANGE"}`);
  }
  try {
    await rm(untouched, { recursive: true, force: true, maxRetries: 4294967296 });
    log.push("bad-retries-high:no");
  } catch (error) {
    const code = (error as { code?: string }).code;
    log.push(
      `bad-retries-high:${String(error).startsWith("RangeError") && code === "ERR_OUT_OF_RANGE"}`,
    );
  }
  try {
    await rm(untouched, { recursive: true, force: true, retryDelay: -1 });
    log.push("bad-delay:no");
  } catch (error) {
    const code = (error as { code?: string }).code;
    log.push(`bad-delay:${String(error).startsWith("RangeError") && code === "ERR_OUT_OF_RANGE"}`);
  }
  try {
    await rm(untouched, { recursive: true, force: true, retryDelay: 2147483648 });
    log.push("bad-delay-high:no");
  } catch (error) {
    const code = (error as { code?: string }).code;
    log.push(
      `bad-delay-high:${String(error).startsWith("RangeError") && code === "ERR_OUT_OF_RANGE"}`,
    );
  }
  log.push(`untouched:${(await readFile(untouched, "utf8")) === "keep"}`);
  try {
    await rm("a\0b", { recursive: true, force: true, maxRetries: -1 });
    log.push("bad-rm-path:no");
  } catch (error) {
    log.push(`bad-rm-path:${String(error).startsWith("TypeError")}`);
  }
  await rm(untouched);
}

export async function modeZero(dir: string): Promise<void> {
  const file = `${dir}/mode0.txt`;
  await writeFile(file, "x", { mode: 0 });
  log.push(`write-mode:${(await stat(file)).mode & 0o777}`);
  const folder = `${dir}/mode0dir`;
  await mkdir(folder, { mode: 0 });
  log.push(`mkdir-mode:${(await stat(folder)).mode & 0o777}`);
  const badMode = `${dir}/bad-mode.txt`;
  await writeFile(badMode, "keep");
  for (const mode of [-1, 1.5, NaN]) {
    try {
      await writeFile(badMode, "x", { mode });
      log.push(`bad-write-mode-${String(mode)}:no`);
    } catch (error) {
      const code = (error as { code?: string }).code;
      log.push(
        `bad-write-mode-${String(mode)}:${
          String(error).startsWith("RangeError") && code === "ERR_OUT_OF_RANGE"
        }`,
      );
    }
  }
  log.push(`bad-write-mode-kept:${(await readFile(badMode, "utf8")) === "keep"}`);
  await rm(badMode);
  await rm(file);
  // Mode 0 also removes directory search permission; rmdir an empty entry
  // does not need to open it.
  await rmdir(folder);
}

export async function surrogateWrite(dir: string): Promise<void> {
  const path = `${dir}/surrogate.txt`;
  await writeFile(path, "\uD800");
  const bytes = await readFile(path);
  log.push(
    `surrogate:${
      bytes.length === 3 && bytes[0] === 0xef && bytes[1] === 0xbf && bytes[2] === 0xbd
    }`,
  );
  await rm(path);
}

export async function emptyMkdir(): Promise<void> {
  try {
    await mkdir("", { recursive: true });
    log.push("empty:no");
  } catch (error) {
    log.push(`empty:${String(error).startsWith("Error: ENOENT")}`);
  }
}

export async function copyModes(dir: string): Promise<void> {
  const src = `${dir}/copy-src.txt`;
  await writeFile(src, "abc", { mode: 0o640 });
  const existing = `${dir}/copy-existing.txt`;
  await writeFile(existing, "zzz", { mode: 0o600 });
  await copyFile(src, existing);
  const source = (await stat(src)).mode & 0o777;
  log.push(`copy-mode:${((await stat(existing)).mode & 0o777) === source}`);
  const fresh = `${dir}/copy-fresh.txt`;
  await copyFile(src, fresh);
  log.push(`copy-fresh-mode:${((await stat(fresh)).mode & 0o777) === source}`);
  const invalid = `${dir}/copy-invalid.txt`;
  await writeFile(invalid, "keep");
  try {
    await copyFile(src, invalid, -1);
    log.push("bad-copy-mode:no");
  } catch (error) {
    const code = (error as { code?: string }).code;
    log.push(
      `bad-copy-mode:${String(error).startsWith("RangeError") && code === "ERR_OUT_OF_RANGE"}`,
    );
  }
  log.push(`bad-copy-mode-kept:${(await readFile(invalid, "utf8")) === "keep"}`);
  const frac = async (label: string, mode: number): Promise<void> => {
    const dest = `${dir}/copy-${label}.txt`;
    try {
      await copyFile(src, dest, mode);
      log.push(`copy-${label}:${(await readFile(dest, "utf8")) === "abc"}`);
    } catch (error) {
      const code = (error as { code?: string }).code;
      log.push(`copy-${label}:${code !== "ERR_OUT_OF_RANGE"}`);
    }
    await rm(dest, { force: true });
  };
  await frac("frac75", 7.5);
  await frac("frac-neg05", -0.5);
  await frac("frac-neg09", -0.9);
  await rm(src);
  await rm(existing);
  await rm(fresh);
  await rm(invalid);
}

export async function cloneForce(dir: string): Promise<void> {
  const src = `${dir}/clone-src.txt`;
  const dest = `${dir}/clone-dst.txt`;
  await writeFile(src, "reflink");
  await writeFile(dest, "keep");
  try {
    await copyFile(src, dest, 4);
    log.push("clone-force:no");
  } catch (error) {
    const text = String(error);
    log.push(
      `clone-force:${
        text.includes("ENOTSUP") || text.includes("EOPNOTSUPP") || text.includes("ENOSYS")
      }`,
    );
  }
  await rm(src);
  await rm(dest);
}

export async function copyLarge(dir: string): Promise<void> {
  const src = `${dir}/large.bin`;
  const data = new Uint8Array(4 * 1024 * 1024);
  data[0] = 1;
  data[data.length - 1] = 2;
  await writeFile(src, data);
  const dest = `${dir}/large.copy`;
  await copyFile(src, dest);
  const back = await readFile(dest);
  log.push(
    `copy-large:${back.length === data.length && back[0] === 1 && back[back.length - 1] === 2}`,
  );
  await rm(src);
  await rm(dest);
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
