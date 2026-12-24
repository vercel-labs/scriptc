interface ByteReader {
  readonly closed: Promise<void>;
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel?(reason?: unknown): Promise<void>;
  releaseLock(): void;
}

interface NarrowReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
}

interface HeaderBag {
  get(name: string): string | null;
  set(name: string, value: string): void;
  has(name: string): boolean;
}

interface Aborter {
  readonly signal: { readonly aborted: boolean };
  abort(): void;
}

interface NarrowHeaderBag {
  has(name: string): boolean;
}

interface PureReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}

class PureCustomReader implements PureReader {
  async read(): Promise<{ done: boolean; value?: Uint8Array }> {
    return { done: true };
  }
  releaseLock(): void {}
}

function readonlyHeaders(h: HeaderBag): Readonly<HeaderBag> {
  return h;
}

class CustomReader implements ByteReader {
  private index = 0;
  readonly closed: Promise<void> = Promise.resolve();
  private readonly chunks = [new Uint8Array([7, 8])];
  async read(): Promise<{ done: boolean; value?: Uint8Array }> {
    if (this.index < this.chunks.length) {
      return { done: false, value: this.chunks[this.index++] };
    }
    return { done: true };
  }
  async cancel(): Promise<void> {}
  releaseLock(): void {}
}

async function drainNarrow(r: NarrowReader): Promise<number[]> {
  const out: number[] = [];
  while (true) {
    const step = await r.read();
    if (step.done) break;
    if (step.value) for (const b of step.value) out.push(b);
  }
  return out;
}

async function drainInline(r: {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  releaseLock(): void;
}): Promise<number[]> {
  const out: number[] = [];
  while (true) {
    const step = await r.read();
    if (step.done) break;
    if (step.value) for (const b of step.value) out.push(b);
  }
  r.releaseLock();
  return out;
}

async function main() {
  const s1 = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([1, 2, 3]));
      c.enqueue(new Uint8Array([4, 5]));
      c.close();
    },
  });
  const raw = s1.getReader();
  const r: ByteReader = raw;
  console.log("identity:", (r as unknown) === (raw as unknown));
  const first = await r.read();
  console.log("first:", first.done, first.value ? Array.from(first.value) : null);
  const rest = await drainNarrow(r);
  console.log("rest:", rest.join(","));
  await r.closed;
  r.releaseLock();
  console.log("locked after release:", s1.locked);

  let cancelled = "";
  const s2 = new ReadableStream<Uint8Array>({
    cancel(reason) {
      cancelled = String(reason);
    },
  });
  const r2: ByteReader = s2.getReader();
  await r2.cancel?.("stop");
  console.log("cancelled:", cancelled);

  const s3 = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([9, 10]));
      c.close();
    },
  });
  console.log("inline:", (await drainInline(s3.getReader())).join(","));

  const literal: ByteReader = {
    closed: Promise.resolve(),
    async read() {
      return { done: true };
    },
    releaseLock() {},
  };
  const custom: ByteReader = new CustomReader();
  console.log("literal:", (await literal.read()).done);
  const c1 = await custom.read();
  console.log("custom:", c1.done, c1.value ? Array.from(c1.value) : null);

  const rawHeaders = new Headers({ "x-a": "hello" });
  const bag: HeaderBag = rawHeaders;
  bag.set("x-b", "world");
  const mappedNarrow: NarrowHeaderBag = readonlyHeaders(bag);
  console.log(
    "headers:",
    bag.get("x-a"),
    bag.get("x-b"),
    bag.has("x-b"),
    (bag as unknown) === (rawHeaders as unknown),
    mappedNarrow.has("x-b"),
    (mappedNarrow as unknown) === (rawHeaders as unknown),
  );

  const s4 = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([42]));
      c.close();
    },
  });
  const pureHost: PureReader = s4.getReader();
  const pureClass: PureReader = new PureCustomReader();
  const ph1 = await pureHost.read();
  pureHost.releaseLock();
  const pc1 = await pureClass.read();
  pureClass.releaseLock();
  console.log("pure:", ph1.done, ph1.value ? Array.from(ph1.value) : null, pc1.done);

  const ac = new AbortController();
  const aborter: Aborter = ac;
  const before = aborter.signal.aborted;
  aborter.abort();
  console.log("abort:", before, aborter.signal.aborted, ac.signal.aborted);
}

main();
