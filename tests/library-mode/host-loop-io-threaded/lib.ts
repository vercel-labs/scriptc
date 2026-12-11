// Thread-instanced P2 fixture: each thread owns an instance, and its
// thread-local worker owner must survive a sibling's loop_shutdown.
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";

export async function io(dir: string): Promise<void> {
  const a = `${dir}/a.txt`;
  const b = `${dir}/b.txt`;
  await writeFile(a, "hello");
  const text = await readFile(a, "utf8");
  if (text !== "hello") throw new Error("read mismatch");
  const st = await stat(a);
  if (st.size !== 5) throw new Error("stat mismatch");
  await rename(a, b);
  await rm(b);
  await mkdir(`${dir}/sub`);
  await rm(`${dir}/sub`, { recursive: true });
}

export async function one(dir: string): Promise<void> {
  const path = `${dir}/one.txt`;
  await writeFile(path, "x");
  await rm(path);
}

export async function bigRead(dir: string): Promise<void> {
  const path = `${dir}/big.bin`;
  await writeFile(path, new Uint8Array(32 * 1024 * 1024));
  const bytes = await readFile(path);
  if (bytes.length !== 32 * 1024 * 1024) throw new Error("big read mismatch");
  await rm(path);
}
