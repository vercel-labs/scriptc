// A body read on an initially empty, open stream: the read settles a job
// after the controller closes, whether or not a chunk arrives first. A
// Content-Type written by a microtask queued before the settle must reach
// blob(), and the reader's text() settles after microtasks queued in the
// same block.
const enc = new TextEncoder();

async function headerAfterEmptyClose() {
  let controller;
  const stream = new ReadableStream({ start(c) { controller = c; } });
  const response = new Response(stream);
  const blob = response.blob();
  queueMicrotask(() => response.headers.set("content-type", "text/plain"));
  controller.close();
  console.log("empty", JSON.stringify((await blob).type));
}

async function headerAfterChunkAndClose() {
  let controller;
  const stream = new ReadableStream({ start(c) { controller = c; } });
  const response = new Response(stream);
  const blob = response.blob();
  queueMicrotask(() => {
    controller.enqueue(enc.encode("hi"));
    controller.close();
  });
  queueMicrotask(() => response.headers.set("content-type", "text/plain"));
  console.log("chunk", JSON.stringify((await blob).type));
}

async function headerAfterSyncChunkAndClose() {
  let controller;
  const stream = new ReadableStream({ start(c) { controller = c; } });
  const response = new Response(stream);
  const blob = response.blob();
  queueMicrotask(() => response.headers.set("content-type", "text/plain"));
  controller.enqueue(enc.encode("hi"));
  controller.close();
  console.log("sync-chunk", JSON.stringify((await blob).type));
}

async function orderWithChunk() {
  let controller;
  const stream = new ReadableStream({ start(c) { controller = c; } });
  const response = new Response(stream);
  const order = [];
  const text = response.text().then((value) => {
    order.push("settle:" + value);
    return value;
  });
  queueMicrotask(() => order.push("m1"));
  queueMicrotask(() => {
    controller.enqueue(enc.encode("hi"));
    controller.close();
  });
  queueMicrotask(() => order.push("m2"));
  await text;
  console.log("order", order.join(","));
}

await headerAfterEmptyClose();
await headerAfterChunkAndClose();
await headerAfterSyncChunkAndClose();
await orderWithChunk();
