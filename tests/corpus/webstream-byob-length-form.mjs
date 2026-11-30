// A BYOB read over a typed array created by length (its own storage, no
// separate ArrayBuffer) takes that storage the way Node does: the array is
// detached (length 0, its .buffer detached), every alias created before the
// read is detached with it, and the answer is a fresh view of the bytes the
// stream wrote. A view over a SharedArrayBuffer cannot be transferred, so the
// read rejects with Node's TypeError before the stream is touched.
{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      controller.byobRequest.respond(1);
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const view = new Uint8Array(8);
  const alias = view.subarray(0, 4);
  const { value, done } = await reader.read(view);
  console.log("read", done, value.byteLength, value.byteOffset);
  console.log("view", view.length, view.byteLength, view.buffer.detached);
  console.log("alias", alias.length, alias.byteLength);
  try {
    new Uint8Array(view.buffer);
    console.log("new view ok");
  } catch (err) {
    console.log("new view threw", err.name, err.code);
  }
  try {
    view[0] = 1;
    console.log("write ok");
  } catch (err) {
    console.log("write threw", err.name, err.code);
  }
  await reader.cancel();
}
{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      controller.byobRequest.respond(2);
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const view = new Uint16Array(4);
  const { value, done } = await reader.read(view);
  console.log("u16", done, value.byteLength, value.byteOffset, view.length, view.buffer.detached);
  await reader.cancel();
}
{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      controller.byobRequest.respond(1);
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const base = new Uint8Array(8);
  const view = new DataView(base.buffer, 0, 4);
  const { value, done } = await reader.read(view);
  console.log("dv", done, value.byteLength, value.byteOffset, base.length, base.buffer.detached);
  await reader.cancel();
}
{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      controller.byobRequest.respond(1);
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const sab = new SharedArrayBuffer(8);
  const view = new Uint8Array(sab);
  try {
    const { done, value } = await reader.read(view);
    console.log("sab read", done, value.byteLength);
  } catch (err) {
    console.log("sab threw", err.name, err.code, err.message.split(". Received")[0]);
  }
  console.log("sab attached", sab.byteLength, view.length);
  const empty = new Uint8Array(new SharedArrayBuffer(0));
  try {
    await reader.read(empty);
    console.log("sab empty ok");
  } catch (err) {
    console.log("sab empty threw", err.name, err.code);
  }
  await reader.cancel();
}
