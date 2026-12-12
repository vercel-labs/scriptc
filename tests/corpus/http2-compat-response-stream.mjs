// The compatibility response's backing HTTP/2 stream as untyped JavaScript
// reads it: the same object its request's stream answers, straight off the
// response handle and through an untyped helper, present to 'in', and the
// value an optional call through it answers, with the chained call's receiver
// evaluated once. The stream is not a key of the response. The two ends race,
// so the recorded lines are sorted.
import http2 from "node:http2";

const lines = [];

function readStream(value) {
  return value.stream;
}

function hasStream(value) {
  return "stream" in value;
}

await new Promise((resolve) => {
  const server = http2.createServer((request, response) => {
    const stream = response.stream;
    lines.push(`identity ${stream === request.stream}`);
    lines.push(`repeat ${stream === response.stream}`);
    lines.push(`untyped ${readStream(response) === stream}`);
    lines.push(`id ${typeof stream.id} ${stream.id === request.stream.id}`);
    lines.push(`keys ${Object.keys(response).includes("stream")}`);
    lines.push(`in ${hasStream(response)}`);
    let reads = 0;
    const currentResponse = () => {
      reads += 1;
      return response;
    };
    const chainedId = currentResponse().stream?.setEncoding("utf8").id;
    lines.push(`receiver ${reads} ${chainedId === stream.id}`);
    const encoded = response.stream?.setEncoding("utf8");
    lines.push(`chain ${encoded === undefined ? "undefined" : encoded === response.stream ? "stream" : "other"}`);
    response.on("close", () => {
      lines.push(`close ${readStream(response) === stream}`);
      server.close(() => resolve());
    });
    response.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(`http://127.0.0.1:${server.address().port}`);
    client.on("connect", () => {
      const request = client.request({ ":path": "/untyped" });
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        lines.push(`body ${body}`);
        client.close();
      });
    });
  });
});

for (const line of lines.sort()) console.log(line);
