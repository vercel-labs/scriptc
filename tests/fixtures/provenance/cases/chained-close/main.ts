import { openConnection } from "wsconn";
import type { WebSocketConnection } from "wsconn";

const log: string[] = [];

function start(controller: { error: (reason: unknown) => void }): void {
  let connection: WebSocketConnection | undefined;
  const cleanup = (code?: number) => {
    connection?.close(code);
  };
  connection = openConnection(log);
  cleanup(7);
  controller.error(new Error("stop"));
}

start({ error() {} });
console.log(log.join(","));
