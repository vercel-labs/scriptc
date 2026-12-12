// @requires-libnode
// Island-backed builtin handles typed Headers/Response/Request: the typed
// lowerings keep the native fast path for fetch's own handles and fall back
// to the checked-dynamic path (the island's own implementation) for a value
// that is not the native handle.
import { makeHeaders, makeRequest, makeResponse } from "respkit";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const headers = makeHeaders({ "x-trace": "abc" });
console.log(
  "headers",
  headers.get("x-trace"),
  headers.get("absent"),
  headers.has("x-trace"),
  headers.has("absent"),
);
const walked: string[] = [];
headers.forEach((value, name) => {
  walked.push(`${name}=${value}`);
});
console.log("forEach", walked.join(","));

const response = makeResponse("hello", {
  status: 202,
  statusText: "Made",
  headers: { "x-a": "1" },
});
console.log(
  "response",
  response.status,
  response.ok,
  JSON.stringify(response.statusText),
  response.type,
  response.bodyUsed,
  response.headers.get("x-a"),
);
const clone = response.clone();
console.log(
  "clone",
  clone.status,
  clone.ok,
  JSON.stringify(clone.statusText),
  clone.headers.get("x-a"),
);

const request = makeRequest("http://example.com/x", {
  method: "POST",
  headers: { "x-b": "2" },
  body: "p",
});
console.log("request", request.method, request.url, request.headers.get("x-b"));

const server = createServer((req, res) => {
  res.setHeader("x-trace", "seen");
  const trace = req.headers["x-trace"];
  res.end(typeof trace === "string" ? trace : "none");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as AddressInfo).port;
const fetched = await fetch(`http://127.0.0.1:${port}/`, { headers });
console.log("fetch", fetched.status, await fetched.text());
server.close();
