// A Set holds each request's socket, kept in the AsyncLocalStorage store
// that was active when the socket was created: once every request has
// finished and the stores are dropped, nothing may keep the sockets, their
// requests or the stores alive. A handle's captured context must not pin
// the store (and the Set inside it) after the handle closes — otherwise the
// Set -> handle -> context -> store -> Set cycle outlives every request.
import { AsyncLocalStorage } from "node:async_hooks";
import * as http from "node:http";
import * as net from "node:net";

interface Store {
  sockets: Set<net.Socket>;
}

const als = new AsyncLocalStorage<Store>();
const TOTAL = 10000;
const CONCURRENCY = 32;

const server = http.createServer((req, res) => {
  res.end("ok");
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as net.AddressInfo).port;
  let started = 0;
  let done = 0;
  const start = (): void => {
    if (started >= TOTAL) return;
    started++;
    const store: Store = { sockets: new Set<net.Socket>() };
    als.run(store, () => {
      const req = http.request(
        { port, host: "127.0.0.1", path: "/", agent: false },
        (res) => {
          res.resume();
          res.on("end", () => {
            done++;
            if (done === TOTAL) {
              console.log("requests", done);
              server.close();
            } else {
              start();
            }
          });
        }
      );
      req.on("socket", (socket) => {
        store.sockets.add(socket);
      });
      req.on("error", (error) => {
        console.log("error", (error as NodeJS.ErrnoException).code);
      });
      req.end();
    });
  };
  for (let i = 0; i < CONCURRENCY; i++) start();
});
