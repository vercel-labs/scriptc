/// <reference path="./http.d.ts" />

/* node:https — http over the TLS transport (scr_tls.c).
 * createServer({ cert, key }, handler) is the http server behind a
 * handshake; request/get are the http client with port 443 default and
 * the local-CA knobs: `ca` (PEM string/Buffer) replaces the trust
 * anchors, rejectUnauthorized: false disables verification (the
 * self-signed probe shape). With neither, /etc/ssl/cert.pem stands in
 * for Node's bundled roots. */
declare module "https" {
  import { Server as HttpServer } from "http";
  import { Agent, ClientRequest, IncomingMessage, ServerResponse } from "http";
  export { Agent };
  /** A TLS context literal (the same keys tls.createServer takes). */
  export interface ServerContext {
    cert?: string | Uint8Array;
    key?: string | Uint8Array;
    [option: string]: unknown;
  }
  /** `tls.createSecureContext()`'s result as addContext takes it. */
  export interface SecureContextResult {}
  /** https.Server: the http server plus Node's TLS members — addContext and
   * setSecureContext swap the context new connections serve, the ticket
   * keys re-key session resumption. */
  export interface Server extends HttpServer {
    /** serve `context` to clients whose SNI name matches `hostname`
     * ('*' matches within one label); the newest match wins. Node takes
     * either an options record or a `tls.createSecureContext()` result. */
    addContext(hostname: string, context: ServerContext | SecureContextResult): void;
    /** new connections serve a context made from `options`; open ones keep
     * theirs */
    setSecureContext(options: ServerContext): void;
    /** the 48 bytes of ticket key material, a fresh copy per call */
    getTicketKeys(): Buffer;
    /** re-key the server from 48 bytes: earlier tickets no longer resume */
    setTicketKeys(keys: Buffer): void;
  }
  /* Node's keepAlive global agent for requests without an agent option. */
  export const globalAgent: Agent;
  export interface ServerOptions {
    cert: string | Uint8Array;
    key: string | Uint8Array;
    /* The options-record stance (see http.RequestOptions). */
    [option: string]: unknown;
  }
  export interface RequestOptions {
    hostname?: string;
    host?: string;
    port?: number;
    path?: string;
    method?: string;
    timeout?: number;
    headers?: { [name: string]: string };
    rejectUnauthorized?: boolean;
    ca?: string | Uint8Array;
    agent?: Agent | boolean | null;
    /* Aborting destroys the request with an AbortError. */
    signal?: AbortSignal;
    socketPath?: string;
    /* The options-record stance (see http.RequestOptions). */
    [option: string]: unknown;
  }
  export function createServer(
    options: ServerOptions,
    requestListener: (req: IncomingMessage, res: ServerResponse) => void,
  ): Server;
  /* One signature with a union first parameter, for the request-fn
   * ternary's sake (see the http block). The URL target takes an
   * optional options value the runtime merges under its fields; without
   * one it takes Node's defaults — the certificate is verified against
   * the default trust anchors. */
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
}

declare module "node:https" {
  export * from "https";
}
