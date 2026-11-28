export type WebSocketLike = {
  readyState: number;
  readonly bufferedAmount?: number;
  send(data: string | Uint8Array | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
};

export class SocketHandle {
  readonly id: number;
  constructor(id: number) {
    this.id = id;
  }
}

export interface WebSocketConnection {
  handle: SocketHandle;
  socket: WebSocketLike | undefined;
  close(code?: number): void;
  validate(...items: unknown[]): number;
}

export function openConnection(log: string[]): WebSocketConnection {
  const socket: WebSocketLike = {
    readyState: 1,
    send(data) {
      log.push(`send:${String(data)}`);
    },
    close(code) {
      log.push(`socket-close:${code ?? "none"}`);
    },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
  return {
    handle: new SocketHandle(1),
    socket,
    close(code?: number) {
      this.socket?.close(code);
    },
    validate(...items: unknown[]) {
      return items.length;
    },
  };
}
