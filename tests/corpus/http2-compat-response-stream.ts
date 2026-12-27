// The compatibility response's backing HTTP/2 stream: the same object its
// request's stream answers, the same object on every read, still there
// through 'close', reachable as an untyped value too, present to `in`, and
// evaluated once when a chained optional call reads a property after the
// call. The stream is not a key of the response, and its id is the frame's.
// The two ends race, so the recorded lines are sorted.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

function readStream(response: any): any {
  return response.stream;
}

await new Promise<void>((resolve) => {
  const server = http2.createServer((request, response) => {
    const stream = response.stream;
    lines.push(`identity ${stream === request.stream}`);
    lines.push(`repeat ${stream === response.stream}`);
    lines.push(`untyped ${readStream(response) === stream}`);
    lines.push(`id ${typeof stream.id} ${stream.id === request.stream.id}`);
    lines.push(`in ${"stream" in response}`);
    let reads = 0;
    const currentResponse = (): http2.Http2ServerResponse => {
      reads += 1;
      return response;
    };
    const chainedId = currentResponse().stream?.setEncoding("utf8").id;
    lines.push(`receiver ${reads} ${chainedId === stream.id}`);
    lines.push(`pending ${stream.pending}`);
    lines.push(`closed before ${stream.closed}`);
    lines.push(`headersSent before ${stream.headersSent}`);
    response.writeHead(200, { "content-type": "text/plain" });
    lines.push(`headersSent after ${stream.headersSent}`);
    response.on("close", () => {
      lines.push(`close ${response.stream === stream} ${stream.closed}`);
      server.close(() => resolve());
    });
    response.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    client.on("connect", () => {
      const request = client.request({ ":path": "/stream" });
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => (body += chunk));
      request.on("end", () => {
        lines.push(`body ${body}`);
        client.close();
      });
    });
  });
});

for (const line of lines.sort()) console.log(line);
