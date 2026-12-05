// A Response handle with accessors the program installed through a stored
// defineProperty callable: the typed reads answer the installed getters,
// with the handle as `this`, exactly as Node does. The compiler's
// own-property census does not see through the stored alias, so the typed
// accessors must honor the handle's property table themselves.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Definer = (
  target: object,
  key: string,
  descriptor: PropertyDescriptor,
) => object;

function install(target: object, key: string, get: () => unknown): void {
  const define: Definer = Object.defineProperty;
  define(target, key, { get, configurable: true });
}

const server = createServer((_req, res) => {
  res.statusCode = 201;
  res.end("hello");
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as AddressInfo).port;
const response = await fetch(`http://127.0.0.1:${port}/`);
install(response, "status", () => 599);
install(response, "statusText", () => "Redacted");
install(response, "url", () => "http://redacted/");
install(response, "ok", () => false);
install(response, "headers", () => new Headers({ "x-redacted": "1" }));
console.log(
  "read",
  response.status,
  response.statusText,
  response.url,
  response.ok,
  response.headers.get("x-redacted"),
);
console.log("body", await response.text());
server.close();
