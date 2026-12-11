// Static RequestInit and HeadersInit literals: a fetch init's method,
// headers as a record, an array of pairs or a Headers handle, and body
// reach the server as Node sends them; a Request built with a typed init
// carries the same method and headers into its fetch; and a Headers
// literal appends its pairs in order.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

function describe(method: string | undefined, headers: string[]): string {
  return `${method} ${headers.length > 0 ? headers.join("&") : "-"}`;
}

const server = createServer((req, res) => {
  const headers: string[] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!.toLowerCase();
    if (name.startsWith("x-")) headers.push(`${name}=${req.rawHeaders[i + 1]}`);
  }
  headers.sort();
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => (body += chunk));
  req.on("end", () => res.end(`${describe(req.method, headers)} body=${body}`));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as AddressInfo).port;
const url = `http://127.0.0.1:${port}/`;

console.log("record", await (await fetch(url, { method: "POST", headers: { "x-a": "1" } })).text());
console.log(
  "array",
  await (await fetch(url, { method: "PUT", headers: [["x-a", "1"], ["x-b", "2"]] })).text(),
);
const headers = new Headers({ "x-a": "h" });
console.log("headers", await (await fetch(url, { headers })).text());

const request = new Request(url, {
  method: "POST",
  headers: { "x-b": "req" },
  body: "payload",
});
console.log("request", await (await fetch(request)).text());

const made = new Headers([["x-c", "1"]]);
made.append("x-c", "2");
console.log("made", made.get("x-c"), made.has("x-c"));
server.close();
