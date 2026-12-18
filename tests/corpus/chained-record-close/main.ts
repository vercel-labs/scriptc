// A provider-shaped connection record: an optional receiver holding a
// record whose `close` member is a function, called on the tail of an
// optional chain from a closure. The call reads the record's field and
// calls it through that value, once, with the receiver evaluated once.
type WebSocketLike = {
  readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onmessage: ((event: { data: unknown }) => void) | null;
};

interface WebSocketConnection {
  socket: WebSocketLike | undefined;
  close(code?: number): void;
  validate(...items: unknown[]): number;
}

function openConnection(log: string[]): WebSocketConnection {
  const socket: WebSocketLike = {
    readyState: 1,
    send(data) {
      log.push(`send:${String(data)}`);
    },
    close(code) {
      log.push(`socket-close:${code ?? "none"}`);
    },
    onmessage: null,
  };
  return {
    socket,
    close(code?: number) {
      // Reads `this`: the chain's call must bind the record as receiver.
      this.socket?.close(code);
    },
    validate(...items: unknown[]) {
      return items.length;
    },
  };
}

const log: string[] = [];

function start(): void {
  let connection: WebSocketConnection | undefined;
  const cleanup = (code?: number) => {
    connection?.close(code);
  };
  connection = openConnection(log);
  cleanup(7);
  // A checked-dynamic rest member takes one array argument as ONE element.
  const counts = [connection?.validate([1, 2]), connection?.validate([])];
  log.push(`counts:${counts.join("/")}`);
}

start();
start();
console.log(log.join(","));
