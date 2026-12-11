// A peer that never reads and then drops the connection while the upload is
// in flight: the request errors and a write callback settles once the stream
// is destroyed. Which event reports first, and which error code the write
// callback sees, differs between runs and platforms (Node itself varies), so
// the summary is printed once the request closes and states the stable facts.
import * as http from "node:http";
import * as net from "node:net";

let serverGotBytes = false;
const server = net.createServer((sock: net.Socket) => {
  sock.once("data", () => {
    serverGotBytes = true;
    sock.destroy();
  });
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as net.AddressInfo).port;
  const req = http.request({ port, host: "127.0.0.1", method: "POST", path: "/" });
  const chunk = Buffer.alloc(256 * 1024, 97);
  let i = 0;
  let stopped = false;
  let reqError = "none";
  let writeCallback = false;
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    // Two turns let the writes already issued answer their callbacks.
    setImmediate(() =>
      setImmediate(() => {
        console.log(`server got bytes ${serverGotBytes}`);
        console.log(`req error ${reqError}`);
        console.log(`req close destroyed ${req.destroyed}`);
        console.log(`write callback ${writeCallback}`);
        server.close();
      }),
    );
  };
  const tick = (): void => {
    if (stopped || i >= 64) {
      if (!stopped) req.end(() => {});
      return;
    }
    i += 1;
    try {
      req.write(chunk, () => {
        writeCallback = true;
      });
    } catch {
      // A write after the destroy throws instead of answering its callback.
    }
    setTimeout(tick, 5);
  };
  req.on("error", (e) => {
    reqError = (e as NodeJS.ErrnoException).code ?? "error";
  });
  req.on("close", () => {
    stopped = true;
    finish();
  });
  tick();
  // Stop pacing writes if the request never closes; the harness timeout then
  // names the program.
  setTimeout(() => {
    stopped = true;
  }, 900);
});
