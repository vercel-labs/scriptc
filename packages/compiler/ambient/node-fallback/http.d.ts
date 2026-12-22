/// <reference path="./http2.d.ts" />
/// <reference path="./net.d.ts" />

/* node:http — the SERVER and CLIENT slices (scr_http.c layers a
 * hand-written HTTP/1.1 parser + serializer on scr_net.c; both link only
 * into using binaries). createServer(handler) returns a net.Server —
 * listen/close/address().port/'error' are the same lowered surface. The
 * request carries url/method (always present on server requests),
 * statusCode (a number on client responses, undefined on server
 * requests), the underlying socket, and lowercased headers read as
 * `string | undefined`; the body streams through on("data"/"end"). The
 * response is setHeader/writeHead/write/end/destroy with Node's framing
 * (Content-Length for a single end(body), chunked after writeHead/write)
 * and the auto Date/Connection headers; writeHead's headers argument is
 * an object literal or a Record<string, string>. request/get dial one
 * connection per call (no agent pooling) with Node's exact wire head. */
declare module "http" {
  import { Server as NetServer, Socket } from "net";
  export const METHODS: string[];
  export const WebSocket: typeof globalThis.WebSocket;
  export const CloseEvent: typeof globalThis.CloseEvent;
  export const MessageEvent: typeof globalThis.MessageEvent;
  export const STATUS_CODES: { [status: number]: string | undefined };
  export const maxHeaderSize: number;
  /* Node 24: turn on the module's environment proxy for the default agent.
   * Without an argument the process environment is read (HTTP_PROXY /
   * HTTPS_PROXY / NO_PROXY, and their lowercase spellings); an object
   * supplies those variables explicitly. */
  export function setGlobalProxyFromEnv(proxyEnv?: { [name: string]: string | undefined }): void;
  export interface Server extends NetServer {
    timeout: number;
    /* The incoming header count cap (null = unset; 0 = no limit) and the
     * per-connection request cap (0 = no limit). */
    maxHeadersCount: number | null;
    maxRequestsPerSocket: number;
    setTimeout(msecs: number, callback?: (socket: Socket) => void): this;
    closeAllConnections(): void;
    closeIdleConnections(): void;
    keepAliveTimeout: number;
    keepAliveTimeoutBuffer: number;
    headersTimeout: number;
    requestTimeout: number;
  }
  export type RequestListener = (req: IncomingMessage, res: ServerResponse) => void;
  /* The Server VALUE — Node's constructor works with and without `new`
   * (test/parallel's http.Server(fn) spelling); both route to the
   * createServer lowering. */
  export const Server: {
    new (requestListener?: (req: IncomingMessage, res: ServerResponse) => void): Server;
    new (
      options: ServerOptions,
      requestListener?: (req: IncomingMessage, res: ServerResponse) => void,
    ): Server;
    (requestListener?: (req: IncomingMessage, res: ServerResponse) => void): Server;
    (
      options: ServerOptions,
      requestListener?: (req: IncomingMessage, res: ServerResponse) => void,
    ): Server;
  };
  /* The options-record stance (the RequestOptions precedent): every
   * documented key typechecks; the lowering's option walk decides per
   * key — requireHostHeader: false, joinDuplicateHeaders, and
   * keepAliveTimeoutBuffer lower,
   * documented-but-unlowered keys fence by name, unknown keys drop. */
  export interface ServerOptions {
    requireHostHeader?: boolean;
    joinDuplicateHeaders?: boolean;
    keepAliveTimeoutBuffer?: number;
    maxHeaderSize?: number;
    [option: string]: unknown;
  }
  /* The outgoing-header shape, @types/node's matrix: numbers format via
   * String(n), arrays write one line per element (set-cookie's shape).
   * Incoming headers stay `string | undefined` — what the parser answers
   * (under @types/node the two SLOTS unify so `{ ...req.headers }`
   * merges into outgoing literals as a copy; the fallback keeps reads
   * simple and spreads target the same string | undefined slot). */
  export type OutgoingHttpHeaders = { [name: string]: number | string | string[] | undefined };
  /* @types/node names the incoming headers whose value the parser always
   * answers as a string, so a read of one of them is `string | undefined`
   * and `.startsWith` typechecks; an arbitrary or computed name keeps the
   * index-signature value, where an array a program assigned lives
   * (`set-cookie`'s shape) — see IncomingHttpHeaders in @types/node. */
  export interface IncomingHttpHeaders {
    [name: string]: string | string[] | undefined;
    "accept"?: string;
    "accept-encoding"?: string;
    "accept-language"?: string;
    "accept-patch"?: string;
    "accept-ranges"?: string;
    "access-control-allow-credentials"?: string;
    "access-control-allow-headers"?: string;
    "access-control-allow-methods"?: string;
    "access-control-allow-origin"?: string;
    "access-control-expose-headers"?: string;
    "access-control-max-age"?: string;
    "access-control-request-headers"?: string;
    "access-control-request-method"?: string;
    "age"?: string;
    "allow"?: string;
    "authorization"?: string;
    "cache-control"?: string;
    "connection"?: string;
    "content-disposition"?: string;
    "content-encoding"?: string;
    "content-language"?: string;
    "content-length"?: string;
    "content-location"?: string;
    "content-range"?: string;
    "content-type"?: string;
    "cookie"?: string;
    "date"?: string;
    "expect"?: string;
    "expires"?: string;
    "from"?: string;
    "host"?: string;
    "if-match"?: string;
    "if-modified-since"?: string;
    "if-none-match"?: string;
    "if-range"?: string;
    "if-unmodified-since"?: string;
    "last-modified"?: string;
    "link"?: string;
    "location"?: string;
    "max-forwards"?: string;
    "origin"?: string;
    "pragma"?: string;
    "proxy-authenticate"?: string;
    "proxy-authorization"?: string;
    "range"?: string;
    "referer"?: string;
    "refresh"?: string;
    "retry-after"?: string;
    "server"?: string;
    "set-cookie"?: string[];
    "strict-transport-security"?: string;
    "transfer-encoding"?: string;
    "user-agent"?: string;
    "vary"?: string;
    "via"?: string;
    "www-authenticate"?: string;
  }
  export interface IncomingMessage {
    /* url, method and headers are own data properties Node assigns in its
     * constructor and a program may assign again (a dev server builds a
     * request this way); every later read answers the assigned value. */
    url: string;
    method: string;
    readonly httpVersion: string;
    readonly complete: boolean;
    readonly aborted: boolean;
    readonly destroyed: boolean;
    /* IncomingMessage.signal: one AbortSignal per request, aborted when the
     * request is destroyed before it completes. */
    readonly signal: AbortSignal;
    readonly statusCode: number | undefined;
    readonly statusMessage: string | undefined;
    readonly socket: Socket;
    readonly connection: Socket;
    headers: IncomingHttpHeaders;
    readonly headersDistinct: { [name: string]: string[] | undefined };
    readonly rawHeaders: string[];
    readonly trailers: { [name: string]: string | undefined };
    readonly trailersDistinct: { [name: string]: string[] | undefined };
    readonly rawTrailers: string[];
    /* The message's abort signal: one AbortSignal for every read, aborted
     * when the message is destroyed or the connection closes before it
     * completed. */
    readonly signal: AbortSignal;
    resume(): void;
    pause(): void;
    /* destroy([error]): the error, when given, reaches the message's
     * 'error' listeners before 'close'. */
    destroy(error?: Error): void;
    setTimeout(msecs: number, callback?: () => void): this;
    /* setEncoding('utf8'): 'data' delivers strings (other real encodings
     * throw a "not supported yet" Error at runtime; unknown names throw
     * ERR_UNKNOWN_ENCODING). */
    setEncoding(encoding: string): void;
    /* The body as an async iterable: for-await yields the message's chunks
     * (strings after setEncoding, Buffers otherwise), as Node's Readable. */
    [Symbol.asyncIterator](): AsyncIterableIterator<any>;
    /* The proxy legs: the body streams into a ServerResponse, a
     * ClientRequest, or a raw Socket; natural end ends the destination. */
    pipe(
      destination: ServerResponse | import("http2").Http2ServerResponse | ClientRequest | Socket,
    ): void;
    /* unpipe(dest): that destination stops receiving the body; one the
     * message is not piping to changes nothing. */
    unpipe(
      destination?: ServerResponse | import("http2").Http2ServerResponse | ClientRequest | Socket,
    ): void;
    on(event: "data", listener: (chunk: any) => void): void;
    on(event: "end" | "close" | "aborted", listener: () => void): void;
    on(event: "error", listener: (err: Error) => void): void;
    /* addListener IS on (Node aliases them) — the suite spells both. */
    addListener(event: "data", listener: (chunk: any) => void): void;
    addListener(event: "end" | "close" | "aborted", listener: () => void): void;
    addListener(event: "error", listener: (err: Error) => void): void;
    once(event: "data", listener: (chunk: any) => void): void;
    once(event: "end" | "close" | "aborted", listener: () => void): void;
    once(event: "error", listener: (err: Error) => void): void;
    /* off IS removeListener: the most recently registered listener standing
     * for the same function leaves that event's list. */
    off(event: "data", listener: (chunk: any) => void): void;
    off(event: "end" | "close" | "aborted", listener: () => void): void;
    off(event: "error", listener: (err: Error) => void): void;
    removeListener(event: "data", listener: (chunk: any) => void): void;
    removeListener(event: "end" | "close" | "aborted", listener: () => void): void;
    removeListener(event: "error", listener: (err: Error) => void): void;
  }
  export interface ServerResponse {
    readonly headersSent: boolean;
    readonly writableEnded: boolean;
    readonly finished: boolean;
    readonly writableFinished: boolean;
    readonly writableCorked: number;
    readonly writableHighWaterMark: number;
    readonly writableObjectMode: boolean;
    /* OutgoingMessage's write-buffer state: the bytes not yet on the wire
     * (the corked chunk with its framing, a held head, the socket's own
     * buffer) and whether a write() that answered false is still waiting
     * for 'drain'. */
    readonly writableLength: number;
    readonly writableNeedDrain: boolean;
    readonly destroyed: boolean;
    readonly req: IncomingMessage;
    readonly socket: Socket | null;
    readonly connection: Socket | null;
    sendDate: boolean;
    strictContentLength: boolean;
    /* Whether the connection persists after this response: the request's
     * verdict, replaced as-is by an assignment, and read when the head is
     * written (an assignment after the head changes neither the header nor
     * the close). */
    shouldKeepAlive: boolean;
    /* Node's writable head properties: the implicit head reads them. */
    statusCode: number;
    statusMessage: string | undefined;
    /* The value keeps its type: getHeader answers the number, string or
     * array that was set. */
    setHeader(name: string, value: number | string | readonly string[]): void;
    appendHeader(name: string, value: string | readonly string[]): void;
    /* Node's OutgoingMessage.setHeaders: a Map (or Headers object) of
     * names to values, set-cookie's values kept as one array. */
    setHeaders(headers: Headers | Map<string, number | string | readonly string[]>): this;
    getHeader(name: string): number | string | string[] | undefined;
    getHeaderNames(): string[];
    getRawHeaderNames(): string[];
    getHeaders(): OutgoingHttpHeaders;
    hasHeader(name: string): boolean;
    removeHeader(name: string): void;
    /* Both overloads answer the response (`return this` chaining); the
     * headers argument also takes Node's flat [name, value, ...] array. */
    writeHead(statusCode: number, headers?: OutgoingHttpHeaders | string[]): ServerResponse;
    writeHead(
      statusCode: number,
      statusMessage?: string,
      headers?: OutgoingHttpHeaders | string[],
    ): ServerResponse;
    writeContinue(callback?: () => void): void;
    writeProcessing(callback?: () => void): void;
    /* Node's generic informational response: any 1xx status but 101,
     * answered with write()'s backpressure boolean. */
    writeInformation(
      statusCode: number,
      headers?: OutgoingHttpHeaders,
      callback?: () => void,
    ): boolean;
    writeEarlyHints(hints: Record<string, string | string[]>, callback?: () => void): void;
    /* Answers whether the buffer is still below its 64 KiB high-water
     * mark; a false answer fires 'drain' once the bytes are out. An
     * encoding applies to a string chunk (a buffer carries its own bytes),
     * and the callback runs once the chunk has been flushed. */
    write(data: string | Uint8Array): boolean;
    write(data: string | Uint8Array, encoding: string | undefined): boolean;
    write(data: string | Uint8Array, callback?: (() => void) | undefined): boolean;
    write(
      data: string | Uint8Array,
      encoding: string | undefined,
      callback?: (() => void) | undefined,
    ): boolean;
    flushHeaders(): void;
    cork(): void;
    uncork(): void;
    addTrailers(headers: OutgoingHttpHeaders | ReadonlyArray<[string, string]>): void;
    setTimeout(msecs: number, callback?: () => void): this;
    /* end's callback forms fire once the body went out (the 'finish'
     * emit, deferred past the handler's synchronous tail). */
    end(data?: string | Uint8Array | null, callback?: (() => void) | undefined): void;
    end(data: string | Uint8Array | null | undefined, encoding: string | undefined): void;
    end(
      data: string | Uint8Array | null | undefined,
      encoding: string | undefined,
      callback?: (() => void) | undefined,
    ): void;
    end(callback: () => void): void;
    /* destroy([error]): the connection teardown; Node reports the error
     * nowhere on the response. */
    destroy(error?: Error): void;
    /* 'prefinish' fires inside end(), before 'finish'; 'drain' follows a
     * write() that answered false once its bytes are out. */
    on(event: "close" | "finish" | "prefinish" | "drain", listener: () => void): void;
    /* addListener IS on (Node aliases them) — the suite spells both. */
    addListener(event: "close" | "finish" | "prefinish" | "drain", listener: () => void): void;
    once(event: "close" | "finish" | "prefinish" | "drain", listener: () => void): void;
    /* off IS removeListener: the most recently registered matching
     * listener leaves its event's list. */
    off(event: "close" | "finish" | "prefinish" | "drain", listener: () => void): void;
    removeListener(event: "close" | "finish" | "prefinish" | "drain", listener: () => void): void;
    /* OutgoingMessage.pipe(): an outgoing message is write-only, so Node
     * emits ERR_STREAM_CANNOT_PIPE whatever the arguments. */
    pipe(destination?: unknown, options?: unknown): void;
  }
  /* The CLIENT slice (http.request/http.get): the options-object form
   * with hostname/host, port, path, method, timeout, and headers; the
   * callback receives the response as an IncomingMessage (statusCode,
   * headers, body via on("data"/"end")). */
  export interface RequestOptions {
    hostname?: string | null;
    host?: string | null;
    /* A string port (a URL's .port) is accepted, as by Node. */
    port?: number | string | null;
    path?: string | null;
    method?: string;
    timeout?: number;
    headers?: OutgoingHttpHeaders;
    /* The caller's own dialer (the proxy's loopback dial): invoked once,
     * synchronously; its socket carries the exchange. */
    createConnection?: () => Socket;
    /* agent: false is a one-shot dial through a throwaway agent (the
     * head asks the server to close) — exactly the compiled client's
     * model; null/undefined are the default; an
     * Agent VALUE threads through (getName-keyed maxSockets accounting
     * over one-dial-per-request connections). */
    agent?: Agent | boolean | null;
    /* Aborting destroys the request with an AbortError. */
    signal?: AbortSignal;
    /* HTTP over the Unix socket at this path instead of host:port. */
    socketPath?: string;
    /* The options-record stance: Node ignores an options record's
     * unknown keys, so every key typechecks here — the option WALK in
     * the lowering decides per key (lower, fence by name, or drop
     * undocumented keys exactly like Node). */
    [option: string]: unknown;
  }
  /* The Agent lowers to a checked-dynamic HANDLE: option parsing at the
   * literal construction site, getName, destroy, the sockets/requests/
   * freeSockets snapshots, and REAL maxSockets accounting (over-limit
   * requests defer their dial and queue). keepAlive: true keeps finished
   * connections in freeSockets for the next request to the same name,
   * taken in `scheduling` order. */
  export interface AgentOptions {
    keepAlive?: boolean;
    keepAliveMsecs?: number;
    maxSockets?: number;
    maxFreeSockets?: number;
    maxTotalSockets?: number;
    scheduling?: "fifo" | "lifo";
    timeout?: number;
    port?: number;
    [option: string]: unknown;
  }
  export class Agent {
    constructor(options?: AgentOptions);
    destroy(): void;
    /* Node's exact key shape: host:port:localAddress[:family][:socketPath]. */
    getName(options?: {
      host?: string;
      port?: number;
      localAddress?: string;
      family?: number;
      socketPath?: string;
      [option: string]: unknown;
    }): string;
    /* 'lifo' by default; a plain property, so an assignment is kept as
     * given (the constructor validates its own option). */
    scheduling: "fifo" | "lifo";
    /* The keep-alive hooks the agent's pool runs: the socket is kept alive
     * with the agent's keepAliveMsecs and unref'd (answering true), then
     * referenced again for the next request. The dial hook,
     * createConnection, is not supported. */
    keepSocketAlive(socket: Socket): boolean;
    reuseSocket(socket: Socket, request: ClientRequest): void;
    /* Node's default dialer, net.createConnection: the options record and the
     * trailing connect listener dial one connection. */
    createConnection(
      options: {
        port?: number;
        host?: string;
        path?: string;
        localAddress?: string;
        family?: number;
        [option: string]: unknown;
      },
      connectListener?: () => void,
    ): Socket;
    maxSockets: number;
    maxFreeSockets: number;
    /* Node's cap across every name: requests queue once the agent's live
     * and idle sockets reach it (Infinity by default). */
    maxTotalSockets: number;
    keepAliveMsecs: number;
    readonly keepAlive: boolean;
    readonly protocol: string;
    /* Settable — a portless request through this agent dials it (Node's
     * option merge). */
    defaultPort: number;
    readonly totalSocketCount: number;
    readonly sockets: { [key: string]: unknown[] };
    readonly freeSockets: { [key: string]: unknown[] };
    readonly requests: { [key: string]: unknown[] };
  }
  /* Node's keepAlive global agent for requests without an agent option. */
  export const globalAgent: Agent;
  /* The argument of a ClientRequest's 'information' event: the status line
   * and headers of a 1xx response. An ordinary object, as in Node. */
  export interface InformationEvent {
    statusCode: number;
    statusMessage: string;
    httpVersion: string;
    httpVersionMajor: number;
    httpVersionMinor: number;
    headers: { [name: string]: string | string[] | undefined };
    rawHeaders: string[];
  }
  export interface ClientRequest {
    /* Node's OutgoingMessage.setHeaders on a request: each entry goes
     * through setHeader (a request has no set-cookie join). */
    setHeaders(headers: Headers | Map<string, number | string | readonly string[]>): this;
    /* The response's incoming header count cap (null = unset; 0 = no
     * limit). */
    maxHeadersCount: number | null;
    readonly destroyed: boolean;
    readonly aborted: boolean;
    readonly socket: Socket;
    readonly connection: Socket;
    readonly writableCorked: number;
    readonly writableHighWaterMark: number;
    readonly writableObjectMode: boolean;
    /* OutgoingMessage's write-buffer state, as the response's. */
    readonly writableLength: number;
    readonly writableNeedDrain: boolean;
    readonly method: string;
    readonly path: string;
    readonly host: string;
    readonly protocol: string;
    readonly headersSent: boolean;
    readonly writableEnded: boolean;
    readonly writableFinished: boolean;
    readonly finished: boolean;
    readonly reusedSocket: boolean;
    setHeader(name: string, value: number | string | readonly string[]): void;
    appendHeader(name: string, value: string | readonly string[]): void;
    getHeader(name: string): number | string | string[] | undefined;
    hasHeader(name: string): boolean;
    removeHeader(name: string): void;
    getHeaderNames(): string[];
    getRawHeaderNames(): string[];
    getHeaders(): OutgoingHttpHeaders;
    flushHeaders(): void;
    addTrailers(headers: OutgoingHttpHeaders | ReadonlyArray<[string, string]>): void;
    cork(): void;
    uncork(): void;
    setNoDelay(noDelay?: boolean): void;
    setSocketKeepAlive(enable?: boolean, initialDelay?: number): void;
    setTimeout(timeout: number, callback?: () => void): this;
    /* Answers whether the buffer is still below its 64 KiB high-water
     * mark; a false answer fires 'drain' once the bytes are out. The
     * encoding applies to a string chunk and the callback runs once the
     * chunk has been flushed. */
    write(data: string | Uint8Array): boolean;
    write(data: string | Uint8Array, encoding: string | undefined): boolean;
    write(data: string | Uint8Array, callback?: (() => void) | undefined): boolean;
    write(
      data: string | Uint8Array,
      encoding: string | undefined,
      callback?: (() => void) | undefined,
    ): boolean;
    end(data?: string | Uint8Array | null, callback?: (() => void) | undefined): void;
    end(data: string | Uint8Array | null | undefined, encoding: string | undefined): void;
    end(data: string | Uint8Array | null | undefined, callback: () => void): void;
    end(
      data: string | Uint8Array | null | undefined,
      encoding: string | undefined,
      callback?: (() => void) | undefined,
    ): void;
    end(callback: () => void): void;
    /* OutgoingMessage.pipe(): a request is write-only, so Node emits
     * ERR_STREAM_CANNOT_PIPE on the request's 'error' list, whatever the
     * arguments. */
    pipe(destination?: unknown, options?: unknown): void;
    destroy(error?: Error): void;
    abort(): void;
    on(event: "response", listener: (res: IncomingMessage) => void): this;
    on(event: "socket", listener: (socket: Socket) => void): this;
    /* 'connect' is the response to a CONNECT request: the tunnel's socket. */
    on(
      event: "upgrade" | "connect",
      listener: (res: IncomingMessage, socket: Socket, head: Buffer) => void,
    ): this;
    on(
      event: "timeout" | "close" | "finish" | "abort" | "continue" | "drain",
      listener: () => void,
    ): this;
    on(event: "information", listener: (info: InformationEvent) => void): this;
    on(event: "error", listener: (err: Error) => void): this;
    /* addListener IS on (Node aliases them) — the suite spells both. Each
     * answers the request, as Node's does. */
    addListener(event: "response", listener: (res: IncomingMessage) => void): this;
    addListener(event: "socket", listener: (socket: Socket) => void): this;
    addListener(
      event: "upgrade" | "connect",
      listener: (res: IncomingMessage, socket: Socket, head: Buffer) => void,
    ): this;
    addListener(
      event: "timeout" | "close" | "finish" | "abort" | "continue" | "drain",
      listener: () => void,
    ): this;
    addListener(event: "information", listener: (info: InformationEvent) => void): this;
    addListener(event: "error", listener: (err: Error) => void): this;
    once(event: "response", listener: (res: IncomingMessage) => void): this;
    once(event: "socket", listener: (socket: Socket) => void): this;
    once(
      event: "upgrade" | "connect",
      listener: (res: IncomingMessage, socket: Socket, head: Buffer) => void,
    ): this;
    once(
      event: "timeout" | "close" | "finish" | "abort" | "continue" | "drain",
      listener: () => void,
    ): this;
    once(event: "information", listener: (info: InformationEvent) => void): this;
    once(event: "error", listener: (err: Error) => void): this;
  }
  export function createServer(
    requestListener?: (req: IncomingMessage, res: ServerResponse) => void,
  ): Server;
  export function createServer(
    options: ServerOptions,
    requestListener?: (req: IncomingMessage, res: ServerResponse) => void,
  ): Server;
  /* One signature with a UNION first parameter rather than Node's two
   * overloads: `const requestFn = tls ? https.request : http.request`
   * (the portless isProxyRunning shape) unions two function types, and
   * resolving a call on that union collapses each constituent to a
   * single signature — with an overload SET on both sides the options
   * literal ends up checked against URL, in either declaration order.
   * A union parameter has nothing to collapse. The lowering dispatches
   * on the argument's own type, so it reads the same either way.
   *
   * `target` is a URL string or URL object (the spelling a from-scratch
   * client reaches for first — dialed directly, with a non-http scheme
   * an ERR_INVALID_PROTOCOL at runtime rather than a type error), or
   * the options record. A URL target's second argument is the response
   * callback or the options value the runtime merges under the URL's
   * fields (`request(url, options[, callback])`); the lowering tells
   * the two apart by the argument's own type. */
  export function request(
    target: RequestOptions | string | URL,
    optionsOrCallback?: RequestOptions | ((res: IncomingMessage) => void),
    callback?: (res: IncomingMessage) => void,
  ): ClientRequest;
  export function get(
    target: RequestOptions | string | URL,
    optionsOrCallback?: RequestOptions | ((res: IncomingMessage) => void),
    callback?: (res: IncomingMessage) => void,
  ): ClientRequest;
  /* Node's argument validation; the compiled parser has no pool to size. */
  export function setMaxIdleHTTPParsers(max: number): void;
  export function validateHeaderName(name: string, label?: string): void;
  export function validateHeaderValue(name: string, value: unknown): void;
}

declare module "node:http" {
  export * from "http";
}
