import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBQFgAAF/AgwBA2VudgRidW1wAAADAgEABwcBA2ZvbwABCgkBBwAQAEEBags=",
  "base64",
);
const plainModuleBytes = Buffer.from("AGFzbQEAAAABBQFgAAF/AwIBAAcHAQNmb28AAAoGAQQAQSsL", "base64");
const wasmType = { "content-type": "application/wasm" };

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const path = req.url ?? "";
  if (path === "/wasm") {
    res.writeHead(200, wasmType);
  } else if (path === "/text") {
    res.writeHead(200, { "content-type": "text/plain" });
  } else {
    res.writeHead(404, wasmType);
  }
  res.end(moduleBytes);
});

async function refusal(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
    console.log(label, "no error");
  } catch (e) {
    const error = e as Error & { code?: string };
    console.log(label, error.name, error.code, error.message);
  }
}

async function main(port: number): Promise<void> {
  const base = `http://127.0.0.1:${port}`;
  const imports = { env: { bump: () => 41 } };
  const streamed = await WebAssembly.instantiateStreaming(fetch(`${base}/wasm`), imports);
  const foo = streamed.instance.exports.foo as () => number;
  console.log(
    "streamed",
    streamed.module instanceof WebAssembly.Module,
    streamed.instance instanceof WebAssembly.Instance,
    foo(),
  );

  const compiled = await WebAssembly.compileStreaming(Promise.resolve(fetch(`${base}/wasm`)));
  console.log("compiled", compiled instanceof WebAssembly.Module);

  const used = await fetch(`${base}/wasm`);
  await WebAssembly.compileStreaming(used);
  console.log("consumed", used.bodyUsed);

  const untouched = new Response(moduleBytes, { headers: wasmType });
  await refusal("imports", () =>
    WebAssembly.instantiateStreaming(untouched, 5 as unknown as WebAssembly.Imports),
  );
  console.log("untouched", untouched.bodyUsed);

  await refusal("mime", () => WebAssembly.compileStreaming(fetch(`${base}/text`)));
  await refusal("status", () => WebAssembly.instantiateStreaming(fetch(`${base}/missing`)));
  await refusal("body", async () => {
    const response = new Response(moduleBytes, { headers: wasmType });
    await response.bytes();
    return WebAssembly.compileStreaming(response);
  });
  const locked = await fetch(`${base}/wasm`);
  locked.body!.getReader();
  await refusal("locked", () => WebAssembly.compileStreaming(locked));
  await refusal("source", () => WebAssembly.compileStreaming(5 as unknown as Response));
  await refusal("link", () =>
    WebAssembly.instantiateStreaming(
      new Response(moduleBytes, { headers: wasmType }),
      { env: { bump: 1 } } as unknown as WebAssembly.Imports,
    ),
  );
  const overridden = new Response(plainModuleBytes, { headers: wasmType });
  Object.defineProperty(overridden.headers, "get", { value: () => Symbol("mime") });
  await refusal("mime-symbol", () => WebAssembly.compileStreaming(overridden));
  const bytesImports = await WebAssembly.instantiateStreaming(
    new Response(plainModuleBytes, { headers: wasmType }),
    new Uint8Array() as unknown as WebAssembly.Imports,
  );
  console.log("bytes-imports", (bytesImports.instance.exports.foo as () => number)());
  await refusal("bytes-imports-needed", () =>
    WebAssembly.instantiateStreaming(
      new Response(moduleBytes, { headers: wasmType }),
      new Uint8Array() as unknown as WebAssembly.Imports,
    ),
  );

  const chunked = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(plainModuleBytes.subarray(0, 17));
        controller.enqueue(plainModuleBytes.subarray(17));
        controller.close();
      },
    }),
    { headers: wasmType },
  );
  await WebAssembly.compileStreaming(chunked);
  console.log("chunked", chunked.bodyUsed, chunked.body!.locked);

  const views = new Response(
    new ReadableStream({
      start(controller) {
        const bytes = new Uint8Array(plainModuleBytes);
        controller.enqueue(bytes.subarray(0, 2));
        controller.enqueue(new Uint16Array(bytes.buffer.slice(2, 10)));
        controller.enqueue(new DataView(bytes.buffer.slice(10, 20)));
        controller.enqueue(bytes.buffer.slice(20));
        controller.close();
      },
    }) as unknown as ReadableStream<Uint8Array>,
    { headers: wasmType },
  );
  await WebAssembly.compileStreaming(views);
  console.log("views", views.bodyUsed, views.body!.locked);

  const broken = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(plainModuleBytes));
        controller.error(new Error("stream broke"));
      },
    }),
    { headers: wasmType },
  );
  await refusal("stream-error", () => WebAssembly.compileStreaming(broken));
  console.log("broken", broken.bodyUsed, broken.body!.locked);

  const canceled: string[] = [];
  const invalid = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue("not bytes" as unknown as Uint8Array);
      },
      cancel(reason) {
        canceled.push(reason === undefined ? "none" : String(reason));
      },
    }),
    { headers: wasmType },
  );
  await refusal("chunk", () => WebAssembly.compileStreaming(invalid));
  console.log("invalid", invalid.bodyUsed, invalid.body!.locked, canceled.join(","));

  const canceledFull: string[] = [];
  const full = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(moduleBytes));
        controller.enqueue(7 as unknown as Uint8Array);
      },
      cancel(reason) {
        canceledFull.push(reason === undefined ? "none" : String(reason));
      },
    }) as unknown as ReadableStream<Uint8Array>,
    { headers: wasmType },
  );
  await refusal("chunk-full", () => WebAssembly.compileStreaming(full));
  console.log("full", full.bodyUsed, full.body!.locked, canceledFull.join(","));

  const slowLog: string[] = [];
  let slowSettled = false;
  const slow = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(7 as unknown as Uint8Array);
      },
      async cancel() {
        slowLog.push("start");
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
        slowLog.push(`during ${slow.bodyUsed} ${slow.body!.locked} ${slowSettled}`);
        slowLog.push("end");
      },
    }) as unknown as ReadableStream<Uint8Array>,
    { headers: wasmType },
  );
  const slowRead = WebAssembly.compileStreaming(slow);
  slowRead.then(
    () => {
      slowSettled = true;
    },
    () => {
      slowSettled = true;
    },
  );
  await refusal("chunk-slow-cancel", () => slowRead);
  console.log("slow", slowLog.join(","), slow.bodyUsed, slow.body!.locked);

  const failingLog: string[] = [];
  const failing = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(7 as unknown as Uint8Array);
      },
      async cancel() {
        failingLog.push("start");
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
        throw new Error("cancel failed");
      },
    }) as unknown as ReadableStream<Uint8Array>,
    { headers: wasmType },
  );
  await refusal("chunk-cancel-throws", () => WebAssembly.compileStreaming(failing));
  console.log("threw", failingLog.join(","), failing.bodyUsed, failing.body!.locked);

  const seen: string[] = [];
  const named = new Response(plainModuleBytes, { headers: wasmType });
  Object.defineProperty(named.headers, "get", {
    value: (name: string) => {
      seen.push(name);
      return "application/wasm";
    },
  });
  await WebAssembly.compileStreaming(named);
  console.log("header-name", seen.join(","));

  const unused = new Response(plainModuleBytes, { headers: wasmType });
  Object.defineProperty(unused, "bodyUsed", { get: () => undefined });
  await refusal("bodyUsed-undefined", () => WebAssembly.compileStreaming(unused));

  for (const name of ["headers", "ok", "bodyUsed"]) {
    const throwing = new Response(plainModuleBytes, { headers: wasmType });
    Object.defineProperty(throwing, name, {
      get() {
        throw new RangeError(`${name} broke`);
      },
    });
    await refusal(`throw-${name}`, () => WebAssembly.compileStreaming(throwing));
  }
  const throwingGet = new Response(plainModuleBytes, { headers: wasmType });
  Object.defineProperty(throwingGet.headers, "get", {
    value: () => {
      throw new RangeError("get broke");
    },
  });
  await refusal("throw-get", () => WebAssembly.compileStreaming(throwingGet));
  server.close();
}

server.listen(0, "127.0.0.1", () => {
  void main((server.address() as AddressInfo).port);
});
