// Node answers getHeader/getHeaders with the request's stored header value:
// an array value is the same array every read, the object getHeaders builds
// holds that same array, and a mutation of it changes what the request sends.
import * as http from "node:http";
import type { AddressInfo } from "node:net";

const server = http.createServer((req, res) => {
  const values: string[] = [];
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2)
    if (req.rawHeaders[i]!.toLowerCase() === "x-c") values.push(req.rawHeaders[i + 1]!);
  res.end(values.join(","));
});
server.listen(0, "127.0.0.1", () => {
  const req = http.request(
    {
      port: (server.address() as AddressInfo).port,
      host: "127.0.0.1",
      headers: { "x-c": ["1", "2"], "x-a": "A" },
    },
    (res) => {
      let body = "";
      res.on("data", (d: Buffer) => (body += d.toString()));
      res.on("end", () => {
        console.log("wire", body);
        server.close();
      });
    },
  );
  const array: string[] = req.getHeader("x-c") as string[];
  const all: any = req.getHeaders();
  console.log("array", Array.isArray(array), "same", all["x-c"] === array);
  console.log("scalar", typeof req.getHeader("x-a"), all["x-a"] === req.getHeader("x-a"));
  array.push("3");
  const got = req.getHeader("x-c") as string[];
  console.log("mutated", got.join(","));
  req.end();
});
