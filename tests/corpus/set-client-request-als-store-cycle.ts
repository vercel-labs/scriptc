// A Set holds each request, kept in the AsyncLocalStorage store that was
// active when the request was created: once every exchange has finished and
// the stores are dropped, nothing may keep the requests or the stores alive.
// The request's captured context must not pin the store (and the Set inside
// it) after the request settles.
import { AsyncLocalStorage } from "node:async_hooks";
import * as http from "node:http";
import * as net from "node:net";

interface Store {
  requests: Set<http.ClientRequest>;
}

const als = new AsyncLocalStorage<Store>();
const TOTAL = 4000;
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
    const store: Store = { requests: new Set<http.ClientRequest>() };
    als.run(store, () => {
      const req = http.request({ port, host: "127.0.0.1", path: "/", agent: false }, (res) => {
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
      });
      store.requests.add(req);
      req.on("error", (error) => {
        console.log("error", (error as NodeJS.ErrnoException).code);
      });
      req.end();
    });
  };
  for (let i = 0; i < CONCURRENCY; i++) start();
});
