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
  const counts = [
    connection?.validate([1, 2]),
    connection?.validate([]),
    connection?.validate(...[7, 8]),
  ];
  log.push(`counts:${counts.join("/")}`);
  controller.error(new Error("stop"));
}

start({ error() {} });
console.log(log.join(","));
