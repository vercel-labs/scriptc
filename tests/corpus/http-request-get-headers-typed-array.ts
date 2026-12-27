// An array-valued request header read back through getHeaders() into a
// typed slot is the same array the request holds: the request still sends
// one line per element, appendHeader extends every element, and an element
// pushed through the typed array is sent too.
import * as http from "node:http";
import type { AddressInfo } from "node:net";

const server = http.createServer((req, res) => {
  const lines: string[] = [];
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!;
    if (name === "Host" || name === "Connection") continue;
    lines.push(name + "=" + req.rawHeaders[i + 1]!);
  }
  console.log("server", req.url, lines.join("|"));
  res.end("ok");
});

function send(path: string, edit: (request: http.ClientRequest) => void, next: () => void): void {
  const request = http.request(
    {
      port: (server.address() as AddressInfo).port,
      host: "127.0.0.1",
      path,
      agent: false,
      headers: { "x-list": ["a", "b"], "x-one": "solo" },
    },
    (res) => {
      res.resume();
      res.on("end", next);
    },
  );
  edit(request);
  request.end();
}

function readBack(request: http.ClientRequest): void {
  const list = request.getHeaders()["x-list"];
  console.log("read", Array.isArray(list) ? list.join(",") : String(list));
}

function appendAfterRead(request: http.ClientRequest): void {
  const list = request.getHeaders()["x-list"];
  console.log("append", Array.isArray(list) ? list.length : -1);
  request.appendHeader("x-list", "c");
}

function pushThroughRead(request: http.ClientRequest): void {
  const list = request.getHeaders()["x-list"];
  if (Array.isArray(list)) list.push("d");
  const again = request.getHeader("x-list");
  console.log("push", Array.isArray(again) ? again.join(",") : String(again));
}

server.listen(0, "127.0.0.1", () => {
  send("/read", readBack, () => {
    send("/append", appendAfterRead, () => {
      send("/push", pushThroughRead, () => server.close());
    });
  });
});
