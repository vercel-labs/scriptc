// Byte streams, the pieces the earlier programs leave out: the pending-read
// BYOB request and its respond/respondWithNewView forms, releaseLock with a
// pending read, and the reader's closed promise after release.
function say(...parts) {
  console.log(parts.join(" "));
}

{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      const request = controller.byobRequest;
      say("pull request", request !== null, request.view.byteLength);
      request.view[0] = 9;
      request.respond(1);
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const result = await reader.read(new Uint8Array(4));
  say("respond read", result.done, result.value.byteLength, result.value[0]);
  reader.releaseLock();
  await reader.cancel().catch((err) => say("cancel after release", err.code));
}

{
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      const view = controller.byobRequest.view;
      controller.byobRequest.respondWithNewView(new Uint8Array(view.buffer, view.byteOffset, 2));
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const result = await reader.read(new Uint8Array(4));
  say("newView read", result.done, result.value.byteLength, result.value[0]);
  await reader.cancel();
}

{
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const rs = new ReadableStream({
    type: "bytes",
    pull(controller) {
      return pending.then(() => controller.byobRequest && controller.byobRequest.respond(1));
    },
  });
  const reader = rs.getReader({ mode: "byob" });
  const closed = reader.closed.then(() => "closed", (err) => "rejected " + err.code);
  const read = reader.read(new Uint8Array(4));
  reader.releaseLock();
  const outcome = await Promise.race([
    read.then(() => "resolved", (err) => "rejected " + err.code),
    new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
  ]);
  say("releaseLock pending read", outcome);
  release();
  say("closed promise", await closed);
}
