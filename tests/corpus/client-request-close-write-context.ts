// A write callback queued from a request's 'close' listener still runs in
// the AsyncLocalStorage store that was active when the write was made: the
// request drops its own snapshot when it settles, so the queued callback
// carries the dispatching context itself.
import { AsyncLocalStorage } from "node:async_hooks";
import * as http from "node:http";
import * as net from "node:net";

const als = new AsyncLocalStorage<string>();

const server = http.createServer((req, res) => {
  res.end("ok");
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as net.AddressInfo).port;
  als.run("closing-store", () => {
    const request = http.request({ port, host: "127.0.0.1", path: "/", agent: false }, (res) => {
      res.resume();
      res.on("end", () => {
        console.log("response", res.statusCode);
      });
    });
    request.on("error", () => {});
    request.on("close", () => {
      request.write("late", () => {
        console.log("write context", als.getStore());
        server.close();
      });
      console.log("close context", als.getStore());
    });
    request.end();
  });
});
