// A Set of net Sockets keys by object identity: one entry per socket,
// duplicates collapse, has/delete follow the same object, and the set can
// outlive the socket's close.
import { createServer, connect } from "node:net";
import type { Socket } from "node:net";

const clients = new Set<Socket>();

const server = createServer((socket: Socket) => {
  socket.end("bye");
});

server.listen(0, () => {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const client = connect(address.port);
  clients.add(client);
  clients.add(client);
  console.log(`added size=${clients.size} has=${clients.has(client)}`);

  let data = "";
  client.setEncoding("utf8");
  client.on("data", (chunk: string) => {
    data += chunk;
  });
  client.on("end", () => {
    console.log(`data=${data}`);
    console.log(`delete1=${clients.delete(client)} size=${clients.size}`);
    console.log(`delete2=${clients.delete(client)} has=${clients.has(client)}`);
    server.close(() => console.log("closed"));
  });
});
