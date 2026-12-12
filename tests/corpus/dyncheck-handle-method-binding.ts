interface ErasedReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel?(reason?: unknown): Promise<void>;
  missingMethod?(): void;
  releaseLock(): void;
}

interface ErasedHeaders {
  get(name: string): string | null;
  set(name: string, value: string): void;
  has(name: string): boolean;
}

async function consumeErased(raw: unknown): Promise<void> {
  const r = raw as ErasedReader;
  const r1 = await r.read();
  console.log("r1:", r1.done, r1.value ? Array.from(r1.value) : null);
  const r2 = await r.read();
  console.log("r2:", r2.done, "missing:", r.missingMethod === undefined);
  r.releaseLock();
}

async function cancelErased(raw: unknown): Promise<void> {
  const r = raw as ErasedReader;
  await r.cancel?.("erased-stop");
}

function readHeadersErased(raw: unknown): void {
  const h = raw as ErasedHeaders;
  h.set("x-erased", "ok");
  console.log("headers:", h.get("x-init"), h.get("x-erased"), h.has("x-erased"));
}

async function main() {
  const s1 = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([11, 22]));
      c.close();
    },
  });
  await consumeErased(s1.getReader());
  console.log("unlocked:", !s1.locked);

  let reason = "";
  const s2 = new ReadableStream<Uint8Array>({
    cancel(r) {
      reason = String(r);
    },
  });
  await cancelErased(s2.getReader());
  console.log("cancelled:", reason);

  const plain: unknown = {
    async read() {
      return { done: true };
    },
    releaseLock() {},
  };
  await consumeErased(plain);

  readHeadersErased(new Headers({ "x-init": "yes" }));
}

main();
