// undici 5.x's ProxyAgent (lib/proxy-agent.js): every request travels
// through an HTTP CONNECT tunnel the proxy opens to the request's origin.
// An inner Agent pools one dispatcher per origin as usual; its connector
// dials the proxy, sends `CONNECT host:port`, and on a 200 answer hands
// the client the tunnel (for an https origin, a TLS session over it).
//
// What reaches the wire is what undici 5 writes: the request line, then
// `host` (the proxy's own host, as undici's CONNECT sends it), then
// `connection: close`, then the constructor's headers in the order given
// and `proxy-authorization` last. undici dials the proxy through a pooled
// Client; here every tunnel has its own connection, which a proxy cannot
// tell apart (a CONNECT request never shares a connection).
//
// The headers and the token a program gives are checked as undici's
// request checks them before anything is written: a line break in a name
// or a value fails the request with InvalidArgumentError and never
// reaches the proxy. For an https origin the certificate is checked
// against the name undici checks it against: `requestTls.servername`,
// else the origin's host.
//
// Not implemented, refused by name where it is asked for: `clientFactory`,
// a proxy URL that is neither http: nor https:, a `host`,
// `content-length` or `connection` header for the CONNECT request (undici
// frames those itself), and, of `requestTls` and `proxyTls`, the
// connector's own dial settings and the tls.connect settings this runtime
// refuses. Every other member of those records reaches its TLS dial, with
// minVersion/maxVersion and ALPNProtocols normalized as the plain
// connector normalizes them. Reading the proxy from the environment
// (HTTP_PROXY and its relatives) is not part of ProxyAgent in undici
// either: the program decides.
import type { Socket } from "node:net";
import * as tls from "node:tls";
import { buildConnector, serverNameOf, tlsAlpnProtocols, tlsSecureVersion } from "./connector.ts";
import { Dispatcher, DispatcherBase } from "./dispatcher.ts";
import {
  ConnectTimeoutError,
  InvalidArgumentError,
  NotSupportedError,
  RequestAbortedError,
  SocketError,
} from "./errors.ts";
import { headerCharRegex, tokenRegExp } from "./request.ts";
import type {
  AgentOptions,
  Connector,
  ConnectorBuildOptions,
  ConnectorCallback,
  ConnectorOptions,
  DispatchHandlers,
  DispatchInterceptor,
  DispatchOptions,
  IncomingHttpHeaders,
  Profile,
} from "./types.ts";

/** undici's ProxyAgent.Options (types/proxy-agent.d.ts). */
export interface ProxyAgentOptions extends Omit<AgentOptions, "interceptors"> {
  uri: string;
  /** Deprecated in undici in favour of `token`. */
  auth?: string;
  token?: string;
  headers?: IncomingHttpHeaders;
  requestTls?: ConnectorBuildOptions;
  proxyTls?: ConnectorBuildOptions;
  clientFactory?(origin: URL, opts: object): Dispatcher;
  interceptors?: {
    ProxyAgent?: readonly DispatchInterceptor[] | undefined;
    Agent?: readonly DispatchInterceptor[] | undefined;
    Pool?: readonly DispatchInterceptor[] | undefined;
    Client?: readonly DispatchInterceptor[] | undefined;
  };
}

/** The documented tls.connect client settings the scriptc TLS dial refuses
 * by name instead of applying: a requestTls or proxyTls record that
 * configures one fails before the proxy is dialed, rather than having the
 * setting dropped. */
const TLS_UNAPPLIED = [
  "certificateCompression",
  "clientCertEngine",
  "dhparam",
  "ecdhCurve",
  "enableTrace",
  "family",
  "fd",
  "hints",
  "highWaterMark",
  "honorCipherOrder",
  "localAddress",
  "localPort",
  "minDHSize",
  "onread",
  "passphrase",
  "pfx",
  "privateKeyEngine",
  "privateKeyIdentifier",
  "pskCallback",
  "readable",
  "secureContext",
  "secureOptions",
  "secureProtocol",
  "sessionIdContext",
  "sigalgs",
  "signal",
  "ticketKeys",
  "writable",
] as const;

/** The members of a requestTls record the origin tunnel does not apply:
 * the connector's own dial settings (the tunnel hands them to no dial) and
 * the tls.connect settings above. Every other member reaches the origin's
 * tls.connect call. */
const REQUEST_TLS_UNAPPLIED: readonly string[] = [
  "maxCachedSessions",
  "socketPath",
  "lookup",
  "port",
  "noDelay",
  "autoSelectFamily",
  "autoSelectFamilyAttemptTimeout",
  ...TLS_UNAPPLIED,
];

/** The same for the proxy's own dial, which the plain connector owns:
 * there it applies timeout, maxCachedSessions, socketPath and lookup
 * itself, so only the settings it swallows are refused. */
const PROXY_TLS_UNAPPLIED: readonly string[] = [
  "port",
  "keepAlive",
  "keepAliveInitialDelay",
  "noDelay",
  "autoSelectFamily",
  "autoSelectFamilyAttemptTimeout",
  ...TLS_UNAPPLIED,
];

const REQUEST_TLS_APPLIED =
  "servername, rejectUnauthorized, ca, checkServerIdentity, ciphers, timeout, keepAlive and the tls.connect client options";
const PROXY_TLS_APPLIED =
  "servername, rejectUnauthorized, ca, checkServerIdentity, timeout, maxCachedSessions, socketPath, lookup and the tls.connect client options";

/** A connector option record whose `unapplied` members are not acted on:
 * every own member that is set and names one is refused by name, so no
 * option is taken and then ignored. Every other member is part of the
 * record the dial applies (the tls.connect client settings, after their
 * minVersion/maxVersion and ALPNProtocols normalization). */
function refuseUnapplied(
  option: string,
  record: ConnectorBuildOptions | undefined,
  unapplied: readonly string[],
  applied: string,
): void {
  if (record === undefined) return;
  const keys = Object.keys(record);
  for (const member of unapplied) {
    if (!keys.includes(member)) continue;
    if (record[member] === undefined) continue;
    throw new NotSupportedError(
      `scriptc's undici ProxyAgent does not apply '${member}' of ${option} yet (applied: ${applied})`,
    );
  }
}

/** The origin TLS client settings of a requestTls record: every member the
 * tunnel's tls.connect call applies, with undici's minVersion/maxVersion
 * and ALPNProtocols normalization. The connector's own settings and the
 * refused lists stay out; the tunnel adds socket, host and the checked
 * name itself. */
function originTlsOptions(record: ConnectorBuildOptions | undefined): Record<string, unknown> {
  if (record === undefined) return {};
  const {
    timeout: _timeout,
    maxCachedSessions: _maxCachedSessions,
    socketPath: _socketPath,
    lookup: _lookup,
    port: _port,
    keepAlive: _keepAlive,
    keepAliveInitialDelay: _keepAliveInitialDelay,
    noDelay: _noDelay,
    autoSelectFamily: _autoSelectFamily,
    autoSelectFamilyAttemptTimeout: _autoSelectFamilyAttemptTimeout,
    servername: _servername,
    rejectUnauthorized: _rejectUnauthorized,
    ca: _ca,
    ALPNProtocols,
    minVersion,
    maxVersion,
    ...rest
  } = record;
  const alpn = tlsAlpnProtocols(ALPNProtocols);
  return {
    ...rest,
    ...(alpn !== undefined ? { ALPNProtocols: alpn } : {}),
    ...(minVersion !== undefined ? { minVersion: tlsSecureVersion(minVersion, "minimum") } : {}),
    ...(maxVersion !== undefined ? { maxVersion: tlsSecureVersion(maxVersion, "maximum") } : {}),
  };
}

export class ProxyAgent extends DispatcherBase {
  __agent: Dispatcher;
  /** The TLS options the tunnel applies to the origin and to the proxy;
   * kept so a dispatcher that builds this agent (EnvHttpProxyAgent) and
   * its tests can see what was forwarded. */
  __requestTls: ConnectorBuildOptions | undefined;
  __proxyTls: ConnectorBuildOptions | undefined;

  constructor(
    options: ProxyAgentOptions | string,
    profile: Profile,
    createAgent: (options: AgentOptions) => Dispatcher,
  ) {
    super(profile);
    const opts: ProxyAgentOptions = typeof options === "string" ? { uri: options } : options;
    if (!opts || !opts.uri) {
      throw new InvalidArgumentError("Proxy opts.uri is mandatory");
    }
    const interceptors = opts.interceptors;
    if (interceptors !== undefined && interceptors.ProxyAgent !== undefined) {
      this.__interceptors = interceptors.ProxyAgent;
    }
    if (opts.clientFactory !== undefined) {
      if (typeof opts.clientFactory !== "function") {
        throw new InvalidArgumentError("Proxy opts.clientFactory must be a function.");
      }
      throw new NotSupportedError(
        "scriptc's undici ProxyAgent dials the proxy itself and does not take clientFactory yet",
      );
    }
    // The proxy's request headers, in undici's order: the caller's, then
    // the credentials. A value given as a list is one line per entry.
    const proxyHeaders: [string, string[]][] = [];
    const given = opts.headers;
    if (given !== undefined) {
      for (const name of Object.keys(given)) {
        const value = given[name];
        if (value === undefined) continue;
        const lower = name.toLowerCase();
        if (lower === "host" || lower === "content-length" || lower === "connection") {
          throw new NotSupportedError(
            `scriptc's undici ProxyAgent does not take a '${name}' header for the CONNECT request (undici frames that header itself)`,
          );
        }
        proxyHeaders.push([name, typeof value === "string" ? [value] : value]);
      }
    }
    const proxy = new URL(opts.uri);
    if (opts.auth && opts.token) {
      throw new InvalidArgumentError("opts.auth cannot be used in combination with opts.token");
    } else if (opts.auth) {
      setHeader(proxyHeaders, "proxy-authorization", `Basic ${opts.auth}`);
    } else if (opts.token) {
      setHeader(proxyHeaders, "proxy-authorization", opts.token);
    } else if (proxy.username && proxy.password) {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      setHeader(
        proxyHeaders,
        "proxy-authorization",
        `Basic ${Buffer.from(credentials).toString("base64")}`,
      );
    }
    if (proxy.protocol !== "http:" && proxy.protocol !== "https:") {
      throw new NotSupportedError(
        `scriptc's undici ProxyAgent tunnels through http: and https: proxies, not '${proxy.protocol}'`,
      );
    }
    refuseUnapplied("requestTls", opts.requestTls, REQUEST_TLS_UNAPPLIED, REQUEST_TLS_APPLIED);
    refuseUnapplied("proxyTls", opts.proxyTls, PROXY_TLS_UNAPPLIED, PROXY_TLS_APPLIED);
    const requestTls = opts.requestTls;
    this.__requestTls = requestTls;
    this.__proxyTls = opts.proxyTls;
    const connect = tunnelConnector(
      proxy,
      proxyHeaders,
      buildConnector(opts.proxyTls !== undefined ? { ...opts.proxyTls } : {}),
      requestTls,
    );
    this.__agent = createAgent({
      keepAliveTimeout: opts.keepAliveTimeout,
      keepAliveMaxTimeout: opts.keepAliveMaxTimeout,
      keepAliveTimeoutThreshold: opts.keepAliveTimeoutThreshold,
      pipelining: opts.pipelining,
      maxHeaderSize: opts.maxHeaderSize,
      bodyTimeout: opts.bodyTimeout,
      headersTimeout: opts.headersTimeout,
      strictContentLength: opts.strictContentLength,
      maxRequestsPerClient: opts.maxRequestsPerClient,
      maxResponseSize: opts.maxResponseSize,
      connectTimeout: opts.connectTimeout,
      localAddress: opts.localAddress,
      connections: opts.connections,
      factory: opts.factory,
      interceptors:
        interceptors !== undefined
          ? { Agent: interceptors.Agent, Pool: interceptors.Pool, Client: interceptors.Client }
          : undefined,
      connect,
    });
  }

  __runningCount(): number {
    return this.__agent.__runningCount();
  }

  __dispatch(opts: DispatchOptions, handler: DispatchHandlers): boolean {
    const origin = opts.origin;
    if (origin === undefined || origin === "") {
      throw new InvalidArgumentError("opts.origin must be a non-empty string or URL.");
    }
    const host = new URL(typeof origin === "string" ? origin : origin.href).host;
    const headers = headerRecord(opts.headers);
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "proxy-authorization") {
        throw new InvalidArgumentError(
          "Proxy-Authorization should be sent in ProxyAgent constructor",
        );
      }
    }
    headers["host"] = host;
    return this.__agent.dispatch({ ...opts, headers }, handler);
  }

  __close(): Promise<void> {
    return this.__agent.close();
  }

  __destroy(err: Error): Promise<void> {
    return this.__agent.destroy(err);
  }
}

/** Sets a header by exact name, keeping the position of a caller's entry
 * of that name (assigning an object key keeps its place). */
function setHeader(headers: [string, string[]][], name: string, value: string): void {
  for (const entry of headers) {
    if (entry[0] === name) {
      entry[1] = [value];
      return;
    }
  }
  headers.push([name, [value]]);
}

/** What undici's request checks of a header before it writes the CONNECT
 * request (core/request.js, processHeader): the names it frames itself or
 * does not send, then the name as a token and the value's characters. A
 * line break in either fails the request here. */
function checkTunnelHeader(name: string, value: string): void {
  const lower = name.toLowerCase();
  if (lower === "transfer-encoding" || lower === "keep-alive" || lower === "upgrade") {
    throw new InvalidArgumentError(`invalid ${lower} header`);
  }
  if (lower === "expect") throw new NotSupportedError("expect header not supported");
  if (!tokenRegExp.test(name)) throw new InvalidArgumentError("invalid header key");
  if (headerCharRegex.test(value)) throw new InvalidArgumentError(`invalid ${name} header`);
}

/** proxy-agent.js's buildHeaders: fetch hands the header list over as a
 * flat [name, value, ...] array. */
function headerRecord(
  headers: DispatchOptions["headers"],
): Record<string, string | string[] | undefined> {
  const record: Record<string, string | string[] | undefined> = {};
  if (headers === undefined || headers === null) return record;
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) record[headers[i]!] = headers[i + 1]!;
    return record;
  }
  for (const name of Object.keys(headers)) record[name] = headers[name];
  return record;
}

/** The connector of the inner Agent: a tunnel to the request's origin
 * through the proxy. */
function tunnelConnector(
  proxy: URL,
  proxyHeaders: readonly [string, string[]][],
  dialProxy: Connector,
  requestTls: ConnectorBuildOptions | undefined,
): Connector {
  return (params: ConnectorOptions, callback: ConnectorCallback): Socket => {
    // Before the proxy is dialed: a header undici would not send fails the
    // request, as the request undici makes for the tunnel does.
    for (const [name, values] of proxyHeaders) {
      for (const value of values) checkTunnelHeader(name, value);
    }
    let requestedHost = params.host ?? params.hostname;
    if (params.port === "") requestedHost += params.protocol === "https:" ? ":443" : ":80";
    let pending: ConnectorCallback | null = callback;
    const settle = (err: Error | null, socket: Socket | null): void => {
      const cb = pending;
      pending = null;
      if (cb !== null) cb(err, socket);
    };
    // The URL of an IPv6 literal keeps the brackets in its hostname; the
    // connector dials the address inside them, as undici's client does.
    let proxyHostname = proxy.hostname;
    if (proxyHostname.startsWith("[")) {
      proxyHostname = proxyHostname.slice(1, proxyHostname.indexOf("]"));
    }
    return dialProxy(
      { hostname: proxyHostname, host: proxy.host, protocol: proxy.protocol, port: proxy.port },
      (err: Error | null, tunnel: Socket | null): void => {
        if (err !== null || tunnel === null) {
          settle(err ?? new SocketError("proxy connect failed"), null);
          return;
        }
        let head = `CONNECT ${requestedHost} HTTP/1.1\r\nhost: ${proxy.host}\r\nconnection: close\r\n`;
        for (const [name, values] of proxyHeaders) {
          for (const value of values) head += `${name}: ${value}\r\n`;
        }
        // The listeners stay on the socket (the native socket has no way
        // to take one off) and do nothing once the answer has been read.
        let answer: Buffer = Buffer.alloc(0);
        let answered = false;
        const onData = (chunk: Buffer): void => {
          if (answered) return;
          answer = Buffer.concat([answer, chunk]);
          const end = answer.indexOf("\r\n\r\n");
          if (end === -1) return;
          answered = true;
          const statusLine = answer.subarray(0, answer.indexOf("\r\n")).toString("latin1");
          const statusCode = Number(statusLine.split(" ")[1]);
          if (statusCode !== 200) {
            tunnel.destroy();
            settle(
              new RequestAbortedError(`Proxy response (${statusCode}) !== 200 when HTTP Tunneling`),
              null,
            );
            return;
          }
          // The origin speaks only after the client does, so nothing follows
          // the answer's head; bytes that do cannot be handed to the client.
          if (answer.length > end + 4) {
            tunnel.destroy();
            settle(new SocketError("the proxy sent data before the tunnel was used"), null);
            return;
          }
          if (params.protocol !== "https:") {
            settle(null, tunnel);
            return;
          }
          // undici's name for the certificate check: requestTls's when
          // requestTls is given, else the client's; without one, the
          // origin's host (for an IP literal no name is sent and the
          // certificate is checked against the address).
          const asked = requestTls !== undefined ? requestTls.servername : params.servername;
          const servername =
            asked !== undefined && asked !== ""
              ? asked
              : serverNameOf(params.host ?? params.hostname);
          // tls.connect validates its options here (a cipher list that
          // names no suite, an invalid version bound): Node's connector
          // rejects the request with that error instead of letting the
          // throw escape the tunnel listener.
          let secure: tls.TLSSocket;
          try {
            secure = tls.connect({
              ...originTlsOptions(requestTls),
              socket: tunnel,
              host: params.hostname,
              ...(servername !== undefined && servername !== "" ? { servername } : {}),
              rejectUnauthorized:
                requestTls !== undefined && requestTls.rejectUnauthorized !== undefined
                  ? requestTls.rejectUnauthorized
                  : true,
              ...(requestTls !== undefined && requestTls.ca !== undefined
                ? { ca: requestTls.ca }
                : {}),
            });
          } catch (error) {
            tunnel.destroy();
            settle(error as Error, null);
            return;
          }
          // keepAlive is a socket setting: undici's connector applies
          // requestTls's value to the socket it creates.
          if (requestTls !== undefined && requestTls.keepAlive !== undefined) {
            secure.setKeepAlive(requestTls.keepAlive !== false, requestTls.keepAliveInitialDelay);
          }
          // undici's connector timer covers connect and the TLS handshake;
          // the proxy dial is already done, so it bounds this handshake
          // (undici's default is 10 seconds, a falsy timeout disables it).
          const connectTimeout =
            requestTls !== undefined && requestTls.timeout != null ? requestTls.timeout : 10_000;
          let cancelTimeout = (): void => {};
          if (connectTimeout) {
            const timer = setTimeout(() => {
              if (pending === null) return;
              secure.destroy();
              settle(new ConnectTimeoutError(), null);
            }, connectTimeout);
            cancelTimeout = () => clearTimeout(timer);
          }
          secure.once("secureConnect", () => {
            cancelTimeout();
            settle(null, secure);
          });
          secure.on("error", (error: Error) => {
            cancelTimeout();
            settle(error, null);
          });
        };
        tunnel.on("data", onData);
        tunnel.on("error", (error: Error) => {
          if (!answered) settle(error, null);
        });
        tunnel.on("close", () => {
          if (!answered) settle(new SocketError("other side closed"), null);
        });
        // As undici writes a request head: one byte per character.
        tunnel.write(Buffer.from(head + "\r\n", "latin1"));
      },
    );
  };
}
