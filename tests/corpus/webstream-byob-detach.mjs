// A BYOB read takes the caller's buffer: when it settles (fulfilled or
// failed) the buffer is detached, so the view the program passed can no
// longer read the stream's bytes and a second user of the buffer cannot
// alias them (Node: detached true, byteLength 0, access throws).
{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      controller.byobRequest.respond(1);
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const buffer = new ArrayBuffer(8);
  const view = new Uint8Array(buffer, 0, 4);
  const { value, done } = await reader.read(view);
  console.log("read", done, value.byteLength, value.byteOffset);
  console.log("source detached", buffer.detached, buffer.byteLength);
  try {
    new Uint8Array(buffer);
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
  let controllerRef;
  const rs = new ReadableStream({
    type: "bytes",
    start(controller) {
      controllerRef = controller;
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const buffer = new ArrayBuffer(4);
  const pending = reader.read(new Uint8Array(buffer, 0, 3));
  controllerRef.error(new Error("boom"));
  try {
    await pending;
    console.log("no error");
  } catch (err) {
    console.log("caught", err.message);
  }
  console.log("rejected detached", buffer.detached, buffer.byteLength);
}
