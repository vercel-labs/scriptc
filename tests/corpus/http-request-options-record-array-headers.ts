// An array-valued header in a request's OPTIONS RECORD is one line per
// element, as Node writes it: a typed options variable, an inline literal
// whose path is computed, and the flat [name, value, ...] form with a
// repeated name all keep every value on the wire; setHeader with an array
// is the control. A server-side parser combines the repeated lines.
import * as http from "node:http";
import * as net from "node:net";

type MakeRequest = (port: number) => http.ClientRequest;

function capture(make: MakeRequest): Promise<string> {
  return new Promise<string>((resolve) => {
    const lines: string[] = [];
    const server = net.createServer((socket) => {
      let text = "";
      socket.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        const at = text.indexOf("\r\n\r\n");
        if (at < 0) return;
        for (const line of text.slice(0, at).split("\r\n").slice(1)) {
          const colon = line.indexOf(":");
          const name = colon < 0 ? line : line.slice(0, colon).toLowerCase();
          if (name === "x-list" || name === "set-cookie" || name === "x-dup") lines.push(line);
        }
        socket.end("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      const req = make(port);
      req.on("response", (res: http.IncomingMessage) => {
        res.resume();
        res.on("end", () => server.close(() => resolve(JSON.stringify(lines))));
      });
      req.on("error", () => server.close(() => resolve("error")));
      req.end();
    });
  });
}

const arrayHeaders = { host: "127.0.0.1", "x-list": ["one", "two"], "set-cookie": ["a=1", "b=2"] };

(async (): Promise<void> => {
  const options: http.RequestOptions = { port: 0, path: "/h", method: "GET", headers: arrayHeaders };
  const record = await capture((port) => {
    const filled: http.RequestOptions = { ...options, port };
    return http.request(filled);
  });
  console.log("record", record);

  const computed = await capture((port) => {
    const pick = (): string => "/h";
    return http.request({
      port,
      path: pick(),
      method: "GET",
      headers: { host: "127.0.0.1", "x-list": ["one", "two"], "set-cookie": ["a=1", "b=2"] },
    });
  });
  console.log("computed", computed);

  const duplicates = await capture((port) =>
    http.request({ port, path: "/h", method: "GET", headers: { host: "127.0.0.1", "x-dup": "1", "X-Dup": "2" } }),
  );
  console.log("duplicates", duplicates);

  const setHeader = await capture((port) => {
    const req = http.request({ port, path: "/h", method: "GET" });
    req.setHeader("x-list", ["one", "two"]);
    return req;
  });
  console.log("setHeader", setHeader);
})();
