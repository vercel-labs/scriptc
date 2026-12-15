import * as net from "node:net";

// The options object's properties evaluate in the order written, before the
// listener argument; the probe runs on its own server once the first
// connection closes, so the two connections' output cannot interleave.
function probeConnectOrder(): void {
  const order: string[] = [];
  const pick = (label: string, value: string): string => {
    order.push(label);
    return value;
  };
  const pickPort = (label: string, value: number): number => {
    order.push(label);
    return value;
  };
  const server = net.createServer((s) => { s.end(); });
  server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    const sock = new net.Socket();
    sock.on("close", () => { console.log("order", order.join(",")); server.close(); });
    sock.on("error", (e) => { console.log("order-error", (e as NodeJS.ErrnoException).code); server.close(); });
    sock.connect({ host: pick("host", "127.0.0.1"), port: pickPort("port", port) }, () => {
      order.push("listener");
      sock.destroy();
    });
  });
}

const server = net.createServer((sock) => { sock.end("hello"); });
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const sock = new net.Socket();
  let data = "";
  sock.on("connect", () => console.log("connected"));
  sock.on("data", (c: Buffer) => { data += c.toString("utf8"); });
  sock.on("end", () => { console.log("got", data); server.close(); probeConnectOrder(); });
  sock.on("error", (e) => { console.log("error", (e as NodeJS.ErrnoException).code); server.close(); });
  sock.connect({ port, host: "127.0.0.1" });
  setTimeout(() => { console.log("end-of-probe"); server.close(); }, 500);
});
