import { mkdtempSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "scr-cp-async-filter-"));

async function names(dir: string): Promise<string> {
  try {
    return (await readdir(dir)).sort().join(",");
  } catch (error) {
    return `absent:${(error as NodeJS.ErrnoException).code}`;
  }
}

function under(dir: string, at: string): string {
  return at.slice(dir.length);
}

try {
  const src = join(root, "src");
  await mkdir(src, { recursive: true });
  await writeFile(join(src, "a.txt"), "a");
  await writeFile(join(src, "b.txt"), "b");

  const skipped = join(root, "skipped");
  await fsp.cp(src, skipped, { recursive: true, filter: async () => false });
  console.log("skipped", await names(skipped));

  const copied = join(root, "copied");
  await fsp.cp(src, copied, { recursive: true, filter: async () => true });
  console.log("copied", await names(copied));

  const pending = join(root, "pending");
  await fsp.cp(src, pending, {
    recursive: true,
    filter: () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 5)),
  });
  console.log("pending", await names(pending));

  const rejecting = join(root, "rejecting");
  try {
    await fsp.cp(src, rejecting, {
      recursive: true,
      filter: async () => {
        throw new Error("filter boom");
      },
    });
    console.log("rejecting ok");
  } catch (error) {
    console.log("rejecting", (error as Error).message, await names(rejecting));
  }

  const throwing = join(root, "throwing");
  try {
    await fsp.cp(src, throwing, {
      recursive: true,
      filter: () => {
        throw new Error("sync boom");
      },
    });
    console.log("throwing ok");
  } catch (error) {
    console.log("throwing", (error as Error).message, await names(throwing));
  }

  const thenableFalse = join(root, "thenable-false");
  const falseThenable: any = {
    then(resolve: (value: boolean) => void): void {
      resolve(false);
    },
  };
  await fsp.cp(src, thenableFalse, { recursive: true, filter: () => falseThenable });
  console.log("thenable false", await names(thenableFalse));

  const thenableReject = join(root, "thenable-reject");
  const rejectThenable: any = {
    then(_resolve: (value: boolean) => void, reject: (error: Error) => void): void {
      reject(new Error("no"));
    },
  };
  try {
    await fsp.cp(src, thenableReject, { recursive: true, filter: () => rejectThenable });
    console.log("thenable reject ok");
  } catch (error) {
    console.log("thenable reject", (error as Error).message, await names(thenableReject));
  }

  const walked = join(root, "walked");
  const seen: string[] = [];
  await fsp.cp(src, walked, {
    recursive: true,
    filter: async (from, to) => {
      seen.push(`${under(root, from)}>${under(root, to)}`);
      return !from.endsWith("a.txt");
    },
  });
  console.log("walked", seen.join(" "), await names(walked));
} finally {
  await rm(root, { recursive: true, force: true });
}
