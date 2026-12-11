// A session the upstream has already sent GOAWAY on is closed but still
// alive while a stream it opened is open. A request made on that session is
// answered on the returned stream, and Node rejects the iteration of a
// for-await over it with ERR_HTTP2_GOAWAY_SESSION: the program must see that
// rejection in its catch and carry on, never take the unhandled 'error'
// path (which would end the process instead of the loop).
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

const server = http2.createServer();
server.on("session", (session) => session.on("error", () => {}));
server.on("stream", (stream, headers) => {
  stream.on("error", () => {});
  stream.respond({ ":status": 200 });
  stream.write(`body-${String(headers[":path"])}`);
  if (headers[":path"] === "/one") {
    setTimeout(() => {
      lines.push("server goaway");
      server.close();
    }, 30);
    setTimeout(() => stream.end(), 200);
  } else {
    stream.end();
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
client.on("error", () => {});
let watchdog: ReturnType<typeof setTimeout> | undefined;
let settled = false;
const finish = (): void => {
  if (settled) return;
  settled = true;
  if (watchdog !== undefined) clearTimeout(watchdog);
  client.destroy();
};
await new Promise<void>((resolve) => {
  const one = client.request({ ":path": "/one" });
  let oneEnded: (() => void) | undefined;
  const oneDone = new Promise<void>((resolveOne) => {
    oneEnded = resolveOne;
  });
  one.on("error", () => {});
  one.on("data", () => {});
  one.on("end", () => {
    lines.push("one end");
    oneEnded?.();
  });
  let sawGoaway = false;
  client.on("goaway", (code: number, last: number) => {
    if (sawGoaway) return;
    sawGoaway = true;
    lines.push(`goaway ${code} ${last}`);
    // The first stream keeps the closed session alive; the request below is
    // answered on its own stream rather than throwing at the call.
    setTimeout(() => {
      void (async () => {
        let caught = "none";
        try {
          const after = client.request({ ":path": "/after" });
          for await (const chunk of after) lines.push(`chunk ${String(chunk)}`);
        } catch (error) {
          const err = error as Error & { code?: string };
          caught = `${String(err.code)} ${err.message}`;
        }
        lines.push(`caught ${caught}`);
        await oneDone;
        lines.push("after");
        finish();
        resolve();
      })();
    }, 10);
  });
  // A slow runner can outlast any delay; the watchdog only unblocks the
  // scenario (a real hang fails the harness), so it prints nothing.
  watchdog = setTimeout(() => {
    finish();
    resolve();
  }, 2000);
});
await new Promise<void>((resolve) => server.close(() => resolve()));
for (const line of lines.sort()) console.log(line);
