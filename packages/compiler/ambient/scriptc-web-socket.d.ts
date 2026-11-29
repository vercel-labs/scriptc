/* The global WebSocket client (scr_websocket.c). The instance is a native
 * handle: the lowering supports construction, the readyState constants and
 * instanceof, and the members below dispatch at run time. A program that
 * declares its own WebSocket (a DOM lib, a runtime that re-declares the DOM
 * classes it implements, or @types/node 22 and later) keeps that
 * declaration: this file joins the program only when none does
 * (program.ts, webSocketSupplementRoots7). */
/* The global WebSocket client (scr_websocket.c). The instance is a native
 * handle: the lowering supports construction, the readyState constants and
 * instanceof, and the members below dispatch at run time. */
interface WebSocket extends EventTarget {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly url: string;
  readonly readyState: number;
  readonly protocol: string;
  readonly extensions: string;
  readonly bufferedAmount: number;
  binaryType: string;
  onopen: ((this: WebSocket, ev: Event) => unknown) | null;
  onmessage: ((this: WebSocket, ev: MessageEvent) => unknown) | null;
  onerror: ((this: WebSocket, ev: Event) => unknown) | null;
  onclose: ((this: WebSocket, ev: CloseEvent) => unknown) | null;
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}
/* A program may declare its own WebSocket (lib.dom's, or a runtime that
 * re-declares the DOM classes it implements). Deferring to a declaration the
 * program already has keeps both forms and, like @types/node's web globals,
 * avoids a second `var` with a different type. */
declare var WebSocket: typeof globalThis extends { onmessage: any; WebSocket: infer T }
  ? T
  : {
      new (url: string | URL, protocols?: string | string[]): WebSocket;
      readonly prototype: WebSocket;
      readonly CONNECTING: 0;
      readonly OPEN: 1;
      readonly CLOSING: 2;
      readonly CLOSED: 3;
    };
