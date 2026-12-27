// Types shared by the undici entries. They restate the subset of undici's
// own declarations (types/dispatcher.d.ts, connector.d.ts, ...) that the
// shim implements; test/package-shims/undici-types.test.ts checks them
// against the installed 5.x and 7.x declarations.
import type { Readable } from "node:stream";
import type { Socket } from "node:net";
import type { SessionOptions } from "node:http2";
import type { PeerCertificate } from "node:tls";
import type { Dispatcher } from "./dispatcher.ts";

/** Response and request header records (undici's IncomingHttpHeaders). */
export type IncomingHttpHeaders = Record<string, string | string[] | undefined>;

/** What a request's `headers` option accepts here: a record or a flat
 * [name, value, ...] array. */
export type UndiciHeaders = Record<string, string | string[] | undefined> | string[] | null;

/** The payloads the shim writes: strings and bytes with a known length,
 * and async iterables (a Node Readable, an async generator) written as a
 * stream. Blob and FormData bodies are outside the implemented subset. */
export type RequestBody =
  | string
  | Buffer
  | Uint8Array
  | AsyncIterable<Uint8Array | string>
  | Readable
  | null;

/** undici's Dispatcher.DispatchOptions. The method is any string, as it
 * is in 7.x's declarations (5.x's name nine). A dispatcher typed by a
 * project's own undici-types (the dispatcher of the global fetch's init)
 * is handed to slots typed by this package's dispatch(): for that, every
 * member here takes at least what undici-types declare for it, and a
 * value this implementation does not send is refused where it is read. */
export interface DispatchOptions {
  origin?: string | URL;
  path: string;
  method: string;
  /** undici-types declare streams and FormData here beside strings and
   * bytes; strings, bytes and async iterables are sent (a streamed body
   * with chunked framing), and any other value is refused where the
   * request is made (request.ts). */
  body?: unknown;
  headers?: UndiciHeaders;
  idempotent?: boolean;
  blocking?: boolean;
  headersTimeout?: number | null;
  bodyTimeout?: number | null;
  reset?: boolean;
  throwOnError?: boolean;
  // Dispatcher.RequestOptions' members live here too: a record passed to
  // dispatch() is copied to this shape, and interceptors read them back
  // through a `params as Dispatcher.RequestOptions` cast, as with undici.
  opaque?: unknown;
  /** Set by this package's fetch for a request undici would hand to
   * Node's own dispatcher: the client frames it as a 7.x client does
   * (client.ts, expectsPayload). */
  __framedAsNode?: boolean;
  signal?: AbortSignal | null;
  onInfo?: (info: { statusCode: number; headers: IncomingHttpHeaders }) => void;
  highWaterMark?: number;
}

/** undici's dispatch-controller (7.x handler API). */
export interface DispatchController {
  readonly aborted: boolean;
  readonly paused: boolean;
  readonly reason: Error | null;
  abort(reason: Error): void;
  pause(): void;
  resume(): void;
}

/** Dispatch handlers: the 5.x callbacks, plus 7.x's controller callbacks. */
export interface DispatchHandlers {
  onConnect?(abort: (err?: Error) => void): void;
  onError?(err: Error): void;
  onHeaders?(
    statusCode: number,
    headers: Buffer[],
    resume: () => void,
    statusText: string,
  ): boolean;
  onData?(chunk: Buffer): boolean;
  onComplete?(trailers: string[] | null): void;
  onBodySent?(chunkSize: number, totalBytesSent: number): void;
  onRequestStart?(controller: DispatchController, context: unknown): void;
  onResponseStart?(
    controller: DispatchController,
    statusCode: number,
    headers: IncomingHttpHeaders,
    statusMessage?: string,
  ): void;
  onResponseData?(controller: DispatchController, chunk: Buffer): void;
  onResponseEnd?(controller: DispatchController, trailers: IncomingHttpHeaders): void;
  onResponseError?(controller: DispatchController, error: Error): void;
}

export type DispatchFn = (options: DispatchOptions, handler: DispatchHandlers) => boolean;

export type DispatchInterceptor = (dispatch: DispatchFn) => DispatchFn;

/** buildConnector's per-connection parameters. */
export interface ConnectorOptions {
  hostname: string;
  host?: string;
  protocol: string;
  port: string;
  servername?: string;
  localAddress?: string | null;
}

export type ConnectorCallback = (err: Error | null, socket: Socket | null) => void;

/** A connector: dials, reports through the callback, and returns the socket
 * (undici 5 and 7 both return it although their types declare void). */
export type Connector = (options: ConnectorOptions, callback: ConnectorCallback) => Socket;

/** net/tls connect options a connector forwards. undici's buildConnector
 * hands the caller's whole options record to the dial, so a reusable TLS
 * record — a pinning identity check, a client certificate, a cipher or
 * version setting — reaches tls.connect instead of being dropped by a
 * narrower type. */
export interface ConnectorBuildOptions {
  timeout?: number | null;
  maxCachedSessions?: number | null;
  socketPath?: string | null;
  port?: number;
  rejectUnauthorized?: boolean;
  ca?: string | Buffer | (string | Buffer)[];
  servername?: string;
  /** tls.connect's identity check; it replaces the builtin hostname check */
  checkServerIdentity?(hostname: string, cert: PeerCertificate): Error | undefined;
  /** the rest of tls.connect's client settings, forwarded to the TLS dial */
  key?: string | Buffer | (string | Buffer)[];
  cert?: string | Buffer | (string | Buffer)[];
  pfx?: string | Buffer | (string | Buffer)[];
  passphrase?: string;
  minVersion?: string;
  maxVersion?: string;
  ciphers?: string;
  crl?: string | Buffer | (string | Buffer)[];
  /* node:tls also takes the already-encoded, length-prefixed list as one
   * Buffer/Uint8Array; undici forwards it to tls.connect unchanged. */
  ALPNProtocols?: string[] | Uint8Array[] | Uint8Array;
  localAddress?: string;
  /** any other field of the connect record is forwarded too */
  [option: string]: unknown;
  /** net.connect's resolver hook: @types/node's LookupFunction is
   * assignable (method syntax; the callback takes one address or all). */
  lookup?(
    hostname: string,
    options: unknown,
    callback: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ): void;
  keepAlive?: boolean;
  keepAliveInitialDelay?: number;
  noDelay?: boolean;
  autoSelectFamily?: boolean;
  autoSelectFamilyAttemptTimeout?: number;
}

export interface LookupAddress {
  address: string;
  family: number;
}

/** undici 7/8's WebSocket tuning record (`Client.Options['webSocket']`). The
 * client declares it so the option record a program shares with the installed
 * package keeps compiling; the shim opens no WebSocket, so nothing reads it. */
export interface WebSocketOptions {
  /** Message fragments per message, 0 for no limit. */
  maxFragments?: number;
  /** Largest accepted message payload, 0 for no limit. */
  maxPayloadSize?: number;
}

/** The connector-record fields undici's `H2Options` omits
 * (`keyof buildConnector.BuildOptions`): dial and TLS settings reach the
 * socket through `connect`, never through the session record. undici spells
 * that as an Omit over the connector's record; this package's connector
 * record accepts any field by name (its index signature), so `keyof` would
 * name every string and the Omit would erase the whole session record. The
 * excluded names are the connector options declared there instead. */
type ConnectorOptionName =
  | "timeout"
  | "port"
  | "socketPath"
  | "maxCachedSessions"
  | "localAddress"
  | "keepAlive"
  | "keepAliveInitialDelay"
  | "noDelay"
  | "autoSelectFamily"
  | "autoSelectFamilyAttemptTimeout"
  | "rejectUnauthorized"
  | "servername"
  | "checkServerIdentity"
  | "key"
  | "cert"
  | "pfx"
  | "passphrase"
  | "ca"
  | "crl"
  | "minVersion"
  | "maxVersion"
  | "ciphers"
  | "ALPNProtocols"
  | "lookup";

/** undici 8's `Client.Options['h2Options']`: the HTTP/2 session it would open
 * for an origin that negotiated h2. The shim speaks HTTP/1.1 only and opens
 * no session, so the record is declared and never applied.
 *
 * undici declares it as `Omit<SessionOptions, keyof buildConnector.BuildOptions>`
 * plus the four fields below, so the session record is inherited whole rather
 * than restated: every node:http2 session setting undici accepts
 * (maxSessionMemory, maxHeaderListPairs, maxOutstandingPings, paddingStrategy,
 * ...) must be accepted here too, or a valid 8.x options literal fails with an
 * excess-property error. `settings` narrows to the frame fields undici leaves,
 * which are the ones it names on `maxConcurrentStreams` below. */
export interface H2Options extends Omit<SessionOptions, ConnectorOptionName> {
  /** Connection-level flow-control window (a session setting in Node). */
  connectionWindowSize?: number;
  /** Milliseconds between PING frames. */
  pingInterval?: number;
  /** The most streams one session may carry at once. */
  maxConcurrentStreams?: number;
  /** Whether a plain-text (h2c) upgrade is allowed. */
  useH2c?: boolean;
  /** The SETTINGS frame the session sends on connect. */
  settings?: Omit<
    NonNullable<SessionOptions["settings"]>,
    "enablePush" | "maxConcurrentStreams" | "enableConnectProtocol"
  >;
}

/** undici 8's `Client.Options['eventSource']`. Like WebSocketOptions, it
 * configures a feature this package does not open. */
export interface EventSourceOptions {
  /** Largest event the EventSource parser retains; 0 disables the limit. */
  maxEventSize?: number;
}

export interface ClientOptions {
  keepAliveTimeout?: number | null;
  keepAliveMaxTimeout?: number | null;
  keepAliveTimeoutThreshold?: number | null;
  pipelining?: number | null;
  connect?: ConnectorBuildOptions | Connector | null;
  maxHeaderSize?: number | null;
  bodyTimeout?: number | null;
  headersTimeout?: number | null;
  strictContentLength?: boolean;
  maxRequestsPerClient?: number;
  maxResponseSize?: number | null;
  connectTimeout?: number | null;
  localAddress?: string;
  /** 5.x applies `Client` interceptors; 7.x ignores the option. */
  interceptors?: { Client?: readonly DispatchInterceptor[] | undefined };
  // The connection and HTTP/2 fields undici 7 and 8 declare beside the ones
  // above. The declarations must accept them or a program that shares one
  // options record with the installed package fails to compile (issue
  // #5497); what each asks for is answered where it is read:
  //
  // - socketPath and maxCachedSessions shape the connector (connector.ts
  //   validates maxCachedSessions and refuses socketPath by name);
  // - autoSelectFamily and autoSelectFamilyAttemptTimeout tune the dial; the
  //   connector dials with Node's own net defaults and does not override them;
  // - the h2 knobs (allowH2, maxConcurrentStreams, initialWindowSize,
  //   connectionWindowSize, pingInterval, h2Options) configure a session this
  //   client never opens. They are accepted and ask for nothing: allowH2 only
  //   permits an ALPN h2 negotiation this client never wins, and an HTTP/1.1
  //   answer follows exactly as undici answers a server that chose h1. The one
  //   requirement that has no HTTP/1.1 answer, `h2Options.useH2c` (HTTP/2 over
  //   plain text with no connection underneath), is refused with
  //   NotSupportedError when the client is constructed (client.ts).
  socketPath?: string | null;
  maxCachedSessions?: number | null;
  autoSelectFamily?: boolean;
  autoSelectFamilyAttemptTimeout?: number;
  allowH2?: boolean;
  maxConcurrentStreams?: number;
  initialWindowSize?: number;
  connectionWindowSize?: number;
  pingInterval?: number;
  webSocket?: WebSocketOptions;
  /** 8.x only. */
  h2Options?: H2Options;
  /** 8.x only. */
  eventSource?: EventSourceOptions;
  /** 8.x only: the experimental Milo HTTP/1 parser. */
  useMilo?: boolean;
}

export interface PoolOptions extends ClientOptions {
  factory?(origin: URL, opts: object): Dispatcher;
  connections?: number | null;
  interceptors?: {
    Pool?: readonly DispatchInterceptor[] | undefined;
    Client?: readonly DispatchInterceptor[] | undefined;
  };
}

export interface AgentOptions extends PoolOptions {
  factory?(origin: string | URL, opts: object): Dispatcher;
  interceptors?: {
    Agent?: readonly DispatchInterceptor[] | undefined;
    Pool?: readonly DispatchInterceptor[] | undefined;
    Client?: readonly DispatchInterceptor[] | undefined;
  };
}

/** Version-dependent behavior, selected by the importing package's installed
 * undici (the 5.x or 7.x entry). */
export interface Profile {
  major: number;
}
