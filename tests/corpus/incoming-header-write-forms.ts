// Every assignment spelling of an IncomingMessage headers member stores
// through the headers object Node mutates: plain dot, destructuring patterns,
// compound assignment and the short-circuit forms, dot and bracket alike.
import { createServer, request, type IncomingMessage } from "node:http";

// A side-effecting receiver and computed key: a compound or short-circuit
// write evaluates each once, so the header read and the header stored are
// the same one.
let receiverCalls = 0;
let keyCalls = 0;
function getReq(req: IncomingMessage): IncomingMessage {
  receiverCalls += 1;
  return req;
}
function missingKey(): string {
  keyCalls += 1;
  return "m" + keyCalls;
}

const server = createServer((req, res) => {
  req.headers.plain = "v1";
  console.log("plain-dot", req.headers.plain);

  ({ x: req.headers.destr } = { x: "v2" });
  console.log("destr-dot", req.headers.destr);
  [req.headers.arr] = ["v3"];
  console.log("array-destr", req.headers.arr);
  ({ x: req.headers["edestr"] } = { x: "v4" });
  console.log("destr-el", req.headers["edestr"]);

  req.headers.comp += "-v5";
  console.log("compound-dot", req.headers.comp);
  req.headers["ecomp"] += "-v6";
  console.log("compound-el", req.headers["ecomp"]);

  req.headers.kept ??= "never";
  req.headers.fresh ??= "v7";
  req.headers.kept ||= "never";
  req.headers.falsey ||= "v8";
  req.headers["el"] ??= "v9";
  console.log("short");
  console.log("kept", req.headers.kept);
  console.log("falsey", req.headers.falsey);
  console.log("fresh", req.headers.fresh);
  console.log("el", req.headers["el"]);

  req.headers.h1 = "one";
  getReq(req).headers.h1 += "!";
  console.log("same-receiver", req.headers.h1, receiverCalls);

  req.headers[missingKey()] += "-";
  console.log("same-key", req.headers.m1, req.headers.m2, keyCalls);

  getReq(req).headers.h3 ??= "fresh";
  console.log("short-receiver", req.headers.h3, receiverCalls);

  req.headers[missingKey()] ??= "made";
  console.log("short-key", req.headers.m2, req.headers.m3, keyCalls);

  res.end("ok");
});
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const client = request(
    {
      host: "127.0.0.1",
      port,
      headers: { comp: "start", ecomp: "start", kept: "orig", el: "orig" },
    },
    (response) => {
      response.resume();
      response.on("end", () => server.close(() => console.log("closed")));
    },
  );
  client.end();
});
