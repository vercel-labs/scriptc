// Node ignores a listener's return value, so a process.stdin data listener
// may be async: the registration is the same void listener and the promise
// the listener answers is dropped (a rejection surfaces as the program's
// own unhandledRejection). Chunks stay bytes (setEncoding has no lowering).
let seen = 0;
process.stdin.on("data", async (chunk: Uint8Array) => {
  await Promise.resolve();
  seen += chunk.length;
});
process.stdin.on("end", async () => {
  console.log("seen", seen);
});
