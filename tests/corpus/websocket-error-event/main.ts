// A typed WebSocket error listener receives the ErrorEvent the runtime
// dispatches for a refused connection: an "error" event whose message is a
// string.
const ws = new WebSocket("ws://127.0.0.1:1");
await new Promise<void>(resolve => {
  ws.addEventListener(
    "error",
    event => {
      console.log(event.type, typeof event.message, event.isTrusted);
      resolve();
    },
    { once: true },
  );
});
