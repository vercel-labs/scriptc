// buffer.resolveObjectURL of an fs.openAsBlob Blob: the registered type comes
// back exactly as openAsBlob kept it (case, MIME parameters, even a tab that
// Blob's own type setter would clear), and a zero-byte file-backed Blob stays
// backed by its file, so reading after the file is gone rejects with
// NotReadableError instead of answering an empty string. The resolved handle is
// cloneable and may cross a message, unlike the openAsBlob handle itself, and a
// clone keeps the file source, so its read after the file is gone rejects too.
// A lone surrogate in the type becomes U+FFFD on resolution, and a worker can
// release the source's last reference after the sender dropped its handles.
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Blob, resolveObjectURL } from "node:buffer";
import { MessageChannel, Worker, isMainThread, parentPort } from "node:worker_threads";

function cloneOutcome(value: unknown): string {
  try {
    const clone = structuredClone(value) as Blob;
    return `cloned ${clone.size} ${JSON.stringify(clone.type)}`;
  } catch (e) {
    const err = e as Error & { code?: string };
    return `${err.name} ${String(err.code)}`;
  }
}

function request(worker: Worker, message: unknown): Promise<any> {
  return new Promise<any>((resolve) => {
    worker.once("message", resolve);
    worker.postMessage(message);
  });
}

// Every sender-side handle (the path string, the openAsBlob Blob, the
// resolved copy and the posted message) is local here and dropped once the
// worker has its clone.
async function sendResolved(worker: Worker, dir: string): Promise<any> {
  let file: string | undefined = join(dir, "worker.bin");
  fs.writeFileSync(file, "worker bytes");
  let original: Blob | undefined = await fs.openAsBlob(file);
  file = undefined;
  const id = URL.createObjectURL(original);
  let resolved: Blob | undefined = resolveObjectURL(id)!;
  URL.revokeObjectURL(id);
  original = undefined;
  const received = await request(worker, { kind: "blob", blob: resolved });
  resolved = undefined;
  return received;
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(join(tmpdir(), "scr-resolve-object-url-"));
  const empty = join(dir, "empty.bin");
  fs.writeFileSync(empty, "");

  const blob = await fs.openAsBlob(empty, { type: "TEXT/PLAIN; charset=UTF-8" });
  console.log("openAsBlob", JSON.stringify(blob.type));
  const id = URL.createObjectURL(blob);
  const resolved = resolveObjectURL(id)!;
  URL.revokeObjectURL(id);
  console.log("resolved", resolved instanceof Blob, JSON.stringify(resolved.type), resolved.size);

  // The resolved handle is cloneable even though the handle it came from is
  // not; the clone shares the file source rather than copying bytes.
  console.log("clone original", cloneOutcome(blob));
  console.log("clone resolved", cloneOutcome(resolved));
  const clone = structuredClone(resolved);

  // A message carries the resolved handle: the openAsBlob handle itself is
  // refused with the same invalid-state error.
  const channel = new MessageChannel();
  function postOutcome(value: unknown): string {
    try {
      channel.port1.postMessage(value);
      return "posted";
    } catch (e) {
      const err = e as Error & { code?: string };
      return `${err.name} ${String(err.code)}`;
    }
  }
  console.log("post original", postOutcome(blob));
  console.log("post resolved", postOutcome(resolved));
  channel.port1.close();
  channel.port2.close();

  fs.unlinkSync(empty);
  for (const [label, candidate] of [
    ["resolved", resolved],
    ["clone", clone],
  ] as const) {
    try {
      const text = await candidate.text();
      console.log(label, "after unlink", "ok", JSON.stringify(text));
    } catch (e) {
      const err = e as Error;
      console.log(label, "after unlink", err.name, JSON.stringify(err.message));
    }
  }

  // A tab is outside the type setter's printable range; openAsBlob keeps it,
  // and resolution must not filter it through the Blob constructor's rule.
  const tabbed = join(dir, "tabbed.bin");
  fs.writeFileSync(tabbed, "abc");
  const tabBlob = await fs.openAsBlob(tabbed, { type: "TEXT/PLAIN\t" });
  const tabId = URL.createObjectURL(tabBlob);
  const tabResolved = resolveObjectURL(tabId)!;
  URL.revokeObjectURL(tabId);
  console.log("tab type", JSON.stringify(tabResolved.type), tabResolved.size);
  console.log("tab text", JSON.stringify(await tabResolved.text()));

  const upper = join(dir, "upper.bin");
  fs.writeFileSync(upper, "upper");
  const upperBlob = await fs.openAsBlob(upper, { type: "TEXT/PLAIN; BUT=b" });
  const upperId = URL.createObjectURL(upperBlob);
  console.log("upper", JSON.stringify(resolveObjectURL(upperId)!.type));
  URL.revokeObjectURL(upperId);

  // openAsBlob keeps a lone surrogate in its type; resolution hands the type
  // through a UTF-8 string, so the surrogate comes back as U+FFFD while NUL is
  // kept.
  const lone = join(dir, "lone.bin");
  fs.writeFileSync(lone, "lone");
  const loneBlob = await fs.openAsBlob(lone, { type: "\ud800A\u0000" });
  const loneId = URL.createObjectURL(loneBlob);
  const loneResolved = resolveObjectURL(loneId)!;
  URL.revokeObjectURL(loneId);
  console.log("lone original", JSON.stringify(loneBlob.type), loneBlob.type.isWellFormed());
  console.log("lone resolved", JSON.stringify(loneResolved.type), loneResolved.type.isWellFormed());

  // A worker reads a clone of the resolved handle after the file is gone: the
  // source crosses the message and keeps rejecting the read there.
  // The sender's handles are all dropped before the worker reads, so the
  // worker's release of its clone is the source's last reference.
  const worker = new Worker(new URL(import.meta.url));
  const received = await sendResolved(worker, dir);
  console.log("worker clone", received.size, JSON.stringify(received.type));
  fs.unlinkSync(join(dir, "worker.bin"));
  const result = await request(worker, { kind: "read" });
  console.log("worker after unlink", result.outcome);
  const dropped = await request(worker, { kind: "drop" });
  console.log("worker dropped", dropped.kind);
  await worker.terminate();
  fs.rmSync(dir, { recursive: true, force: true });
}

if (isMainThread) {
  await main();
} else {
  let held: Blob | undefined;
  parentPort!.on("message", async (message: any) => {
    if (message?.kind === "blob") {
      held = structuredClone(message.blob) as Blob;
      parentPort!.postMessage({ kind: "cloned", size: held.size, type: held.type });
      return;
    }
    if (message?.kind === "drop") {
      held = undefined;
      parentPort!.postMessage({ kind: "dropped" });
      return;
    }
    if (message?.kind !== "read" || held === undefined) return;
    try {
      const text = await held.text();
      parentPort!.postMessage({ kind: "read", outcome: "ok", text });
    } catch (e) {
      parentPort!.postMessage({ kind: "read", outcome: (e as Error).name });
    }
  });
}
