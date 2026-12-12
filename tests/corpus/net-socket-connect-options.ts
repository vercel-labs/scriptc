import * as net from "node:net";

const server = net.createServer((sock) => { sock.end("hello"); });
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const sock = new net.Socket();
  let data = "";
  sock.on("connect", () => console.log("connected"));
  sock.on("data", (c: Buffer) => { data += c.toString("utf8"); });
  sock.on("end", () => { console.log("got", data); server.close(); });
  sock.on("error", (e) => { console.log("error", (e as NodeJS.ErrnoException).code); server.close(); });
  sock.connect({ port, host: "127.0.0.1" });
  setTimeout(() => { console.log("end-of-probe"); server.close(); }, 500);
});
