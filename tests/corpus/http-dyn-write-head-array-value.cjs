// An array-valued header through a checked-dynamic ServerResponse.writeHead
// is one line per element, like Node: the response head takes the plain
// repeated-name form (the request options store's array marker belongs only
// there).
const http = require("node:http");
const net = require("node:net");

const values = ["one", "two"];

const server = http.createServer((req, res) => {
  res.writeHead(200, { "x-list": values, "set-cookie": ["a=1", "b=2"] });
  res.end("ok");
});

server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  const socket = net.connect(port, "127.0.0.1", () => {
    socket.end("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
  });
  let text = "";
  socket.on("data", (chunk) => (text += chunk.toString("utf8")));
  socket.on("end", () => {
    const lines = text.slice(0, text.indexOf("\r\n\r\n")).split("\r\n").slice(1);
    const headers = lines.filter((line) => {
      const name = line.slice(0, line.indexOf(":")).toLowerCase();
      return name === "x-list" || name === "set-cookie";
    });
    console.log(JSON.stringify(headers));
    server.close();
  });
});
