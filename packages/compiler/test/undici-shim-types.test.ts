/* The undici shim's declarations against the real package's (5.12 and 7.30,
 * vendored by the npm fixture cases undici5/undici7).
 *
 * The shim restates the subset of undici's types it implements. Two checks
 * keep the restatement honest:
 *
 * - usage conformance: one program written against undici's API (the
 *   transport-style Agent subclass, request(), responses, errors, pool
 *   stats, buildConnector, diagnostics message types, fetch through a
 *   dispatcher) type-checks without diagnostics against the real
 *   declarations AND against the shim, so code written for the implemented
 *   subset keeps compiling when scriptc swaps the module;
 * - shape: every value the shim exports, every `errors` class, and every
 *   member of the response/stats/message records exists in the real
 *   declarations with an assignable type.
 *
 * The shim modules themselves must type-check under @types/node too (the
 * program the check builds includes them), since real projects compile
 * them with their own Node types.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import * as ad from "../src/frontend/ts7/adapter.js";
import { createProgram, getPreEmitDiagnostics } from "../src/frontend/ts7/program-adapter.js";

const repoRoot = join(import.meta.dirname, "../../..");
const shimRoot = join(repoRoot, "packages/compiler/shims/undici");

/** undici-types 5.26.5 (vendored, see the fixture's README): what
 * @types/node 20 types the global fetch with. */
const globalTypes5 = join(repoRoot, "tests/fixtures/undici-types-5/undici-types");

/** The real package's declarations, copied to a directory that is not an
 * installed undici. The checker reads the types entry of an installed
 * undici as the shim (package-shims.ts: that is how a program's imports
 * are typed), so importing the vendored package where it lies would
 * compare the shim with itself. */
const realCopies = mkdtempSync(join(tmpdir(), "scriptc-undici-real-"));
afterAll(() => rmSync(realCopies, { recursive: true, force: true }));

function realEntry(major: number): string {
  const dir = join(realCopies, `declarations-${major}`);
  if (!existsSync(dir)) {
    const installed = join(repoRoot, `tests/fixtures/npm/cases/undici${major}/node_modules/undici`);
    mkdirSync(dir);
    cpSync(join(installed, "index.d.ts"), join(dir, "index.d.ts"));
    cpSync(join(installed, "types"), join(dir, "types"), { recursive: true });
  }
  return dir;
}

/** Drops the shim's implementation members (`__`-prefixed) at every
 * level, so instance types compare by their public API. */
const helpers = `
type Public<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends object
    ? { [K in keyof T as K extends \`__\${string}\` ? never : K]: T[K] }
    : T;
type Assert<T extends true> = T;
type ExpectNever<T extends never> = T;
type Sub<A, B> = [A] extends [B] ? true : false;
`;

function usage(major: number): string {
  return `
import type { Socket } from "node:net";
import { channel } from "node:diagnostics_channel";
import {
  Agent,
  Client,
  Headers,
  Pool,
  buildConnector,
  errors,
  fetch,
  getGlobalDispatcher,
  request,
  setGlobalDispatcher,
} from "UNDICI";
import type { DiagnosticsChannel, Dispatcher } from "UNDICI";

interface TransportOptions {
  connections?: number;
  keepAliveTimeout?: number;
  connect?: buildConnector.BuildOptions;
}

function wrap(options?: buildConnector.BuildOptions) {
  const connect = buildConnector(options ?? {}) as (
    options: buildConnector.Options,
    callback: buildConnector.Callback,
  ) => Socket;
  return (params: buildConnector.Options, callback: buildConnector.Callback) => {
    const socket = connect(params, (error, connected) => {
      if (error) callback(error, null);
      else callback(null, connected);
    });
    socket.once("connect", () => {});
    return socket;
  };
}

class Transport extends Agent {
  private readonly pools: Map<string, Pool>;
  constructor(options: TransportOptions = {}) {
    const pools = new Map<string, Pool>();
    super({
      factory(origin) {
        const pool = new Pool(origin, {
          connect: wrap(options.connect),
          connections: options.connections,
          keepAliveTimeout: options.keepAliveTimeout,
          pipelining: 1,
          interceptors: {
            Client: [
              (dispatch) => (params, handler) => {
                const opaque = (params as Dispatcher.RequestOptions).opaque;
                return opaque === undefined ? dispatch(params, handler) : dispatch(params, handler);
              },
            ],
          },
        });
        pools.set(String(origin), pool);
        return pool;
      },
    });
    this.pools = pools;
  }
  counts(origin: string): number {
    const stats = this.pools.get(origin)?.stats;
    return (stats?.connected ?? 0) + (stats?.free ?? 0) + (stats?.pending ?? 0) +
      (stats?.queued ?? 0) + (stats?.running ?? 0) + (stats?.size ?? 0);
  }
}

class Counting extends Agent {
  count = 0;
  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.${major === 7 ? "DispatchHandler" : "DispatchHandlers"}): boolean {
    this.count++;
    return super.dispatch(options, handler);
  }
}

export async function run(url: string, lookup: import("node:net").LookupFunction): Promise<string> {
  const transport = new Transport({ connections: 2 });
  const response: Dispatcher.ResponseData${major === 7 ? "<unknown>" : ""} = await request(url, {
    dispatcher: transport,
    opaque: { label: "x" },
    body: "payload",
    bodyTimeout: 1000,
    headers: { "x-test": "1", authorization: "Ticket t" },
    headersTimeout: 1000,
    method: "POST",
    signal: AbortSignal.timeout(1000),
  });
  const value = response.headers["content-type"];
  const header = Array.isArray(value) ? value.join(", ") : value === undefined ? null : String(value);
  const status: number = response.statusCode;
  const text: string = await response.body.text();
  const parsed = (await response.body.json()) as { ok: boolean };
  const bytes: ArrayBuffer = await response.body.arrayBuffer();
  response.body.on("error", () => {});
  response.body.destroy();
  const counting = new Counting();
  await counting.close();
  const client = new Client(url, { keepAliveTimeout: 1000, headersTimeout: 1000 });
  await client.destroy();
  const pool = new Pool(url, { connections: 4 });
  const viaPool = await pool.request({ path: "/x", method: "GET", opaque: null });
  const safe = new Agent({ connect: { lookup } });
  const fetched = await fetch(url, {
    dispatcher: safe,
    method: "GET",
    headers: { a: "b" },
    redirect: "manual",
    signal: new AbortController().signal,
  });
  const fetchedText: string = await fetched.text();
  setGlobalDispatcher(transport);
  const global = getGlobalDispatcher();
  let code = "";
  try {
    await request(url);
  } catch (err) {
    if (err instanceof errors.HeadersTimeoutError || err instanceof errors.BodyTimeoutError) code = err.code;
    if (err instanceof errors.UndiciError || err instanceof errors.SocketError) code += "?";
    if (err instanceof errors.RequestAbortedError || err instanceof errors.InvalidArgumentError) code += ".";
  }
  channel("undici:request:headers").subscribe((message) => {
    const m = message as DiagnosticsChannel.RequestHeadersMessage;
    code += m.response.statusCode;
  });
  channel("undici:client:sendHeaders").subscribe((message) => {
    const m = message as DiagnosticsChannel.ClientSendHeadersMessage;
    code += m.headers;
  });
  return [header, status, text, parsed.ok, bytes.byteLength, viaPool.statusCode, fetched.status,
    fetchedText, global === transport, code, transport.counts(url)].join("${major}");
}
`;
}

/** A dispatcher typed by undici-types (what the global fetch's types are
 * made of in a project) handed to something that names only the undici
 * package's `dispatch()`. The two signatures must be related in the
 * direction a caller uses them: the options this package's dispatch()
 * declares are options the other accepts. */
const dispatchOnly = `
import type GlobalDispatcher from "GLOBAL/dispatcher";
import type { Dispatcher } from "UNDICI";

interface Sender {
  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandlers): boolean;
}

export function sender(from: GlobalDispatcher): Sender {
  return from;
}

// The options dispatch() declares, one member at a time: each takes at
// least what undici-types declare for it, so the options a caller of the
// other dispatcher passes are options this one declares.
type Declared = Dispatcher.DispatchOptions;
type Global = GlobalDispatcher.DispatchOptions;
type SharedKeys = Extract<keyof Declared, keyof Global>;
type _members = ExpectNever<{
  [K in SharedKeys]-?: Sub<Global[K], Declared[K]> extends true ? never : K;
}[SharedKeys]>;
type _options = Assert<Sub<Global, Declared>>;
`;

/** A method held as a string handed to dispatch(), directly and from a
 * subclass's override to the inherited one. undici 7 declares the method
 * as any string; 5.x names nine, and there this is a type error in the
 * package's own declarations. The shim takes any string in both entries
 * (its classes are shared), which is what a program on either release
 * needs to keep compiling. */
const stringMethod = `
import { Agent } from "UNDICI";

// The handler record is named differently in the two releases.
type Handler = Parameters<Agent["dispatch"]>[1];

class Shouting extends Agent {
  dispatch(options: Agent.DispatchOptions, handler: Handler): boolean {
    const upper: string = options.method.toUpperCase();
    return super.dispatch({ ...options, method: upper }, handler);
  }
}

export function send(handler: Handler, verb: string): boolean {
  return new Shouting().dispatch({ origin: "http://127.0.0.1:1", path: "/crate/7", method: verb }, handler);
}
`;

/** The global RequestInit as @types/node 20 declares it (undici-types
 * 5's), spread whole. */
const wholeInit = `
import type { RequestInit as GlobalInit } from "GLOBAL/fetch";
import { fetch, type Dispatcher } from "UNDICI";
import type { Dispatcher as OtherDispatcher } from "OTHER";

interface WrapperInit extends Omit<GlobalInit, "dispatcher"> {
  dispatcher?: Pick<Dispatcher, "dispatch">;
}

export function forWrapper(init: GlobalInit): WrapperInit {
  return { ...init };
}

export function forFetch(url: string, init: GlobalInit): Promise<unknown> {
  return fetch(url, { ...init });
}

export type Both = [Dispatcher, OtherDispatcher];
`;

/** Names the shim declares beyond a version's published declarations,
 * each because undici's runtime has it although its .d.ts does not (5.12's
 * declarations predate several runtime exports and options) or because the
 * shim shares one declaration between the 5.x and 7.x entries. */
const tolerated: Record<number, Record<string, string[]>> = {
  5: {
    // Exported by lib/core/errors.js 5.12, missing from types/errors.d.ts.
    errors: [
      "ConnectTimeoutError",
      "HeadersOverflowError",
      "InvalidReturnValueError",
      "ResponseContentLengthMismatchError",
      "HTTPParserError",
      "BalancedPoolMissingUpstreamError",
    ],
    // 7.x request options in the shared DispatchOptions; 5.12 ignores them.
    // The RequestOptions members ride in DispatchOptions (see core/types.ts).
    // `__framedAsNode` is the shim's own (set by its fetch, read by its client).
    dispatch: [
      "reset",
      "blocking",
      "opaque",
      "signal",
      "onInfo",
      "highWaterMark",
      "__framedAsNode",
    ],
    // Accepted by the 5.12 Client/Pool constructors, undeclared in 5.12:
    // the shared record carries 7/8's connection and HTTP/2 fields, which
    // 5.12 leaves out although undici-types 5 declares most of them (and
    // #5497's program passes allowH2 to the installed package's types).
    options: [
      "localAddress",
      "connectTimeout",
      "socketPath",
      "maxCachedSessions",
      "autoSelectFamily",
      "autoSelectFamilyAttemptTimeout",
      "allowH2",
      "maxConcurrentStreams",
      "initialWindowSize",
      "connectionWindowSize",
      "pingInterval",
      "webSocket",
      // 8.x only.
      "h2Options",
      "eventSource",
      "useMilo",
    ],
    // 5.12 declares the connector's port as a number; it passes the URL's
    // port string (7.x declares string).
    connector: ["port"],
    values: ["connect", "interceptors"],
  },
  7: {
    // lib/core/errors.js 7.30 exports AbortError; types/errors.d.ts omits it.
    errors: ["AbortError"],
    dispatch: ["opaque", "signal", "onInfo", "highWaterMark", "__framedAsNode"],
    // 8.x's Client.Options fields (the shim shares one record across the
    // 7.x and 8.x entries).
    options: ["h2Options", "eventSource", "useMilo"],
    connector: [],
    values: ["connect", "interceptors"],
  },
};

const union = (names: string[]): string =>
  names.length === 0 ? "never" : names.map((n) => JSON.stringify(n)).join(" | ");

function shape(major: number): string {
  const t = tolerated[major]!;
  return `
import * as real from "REAL";
import * as shim from "SHIM";
import type { Dispatcher as RealDispatcher, DiagnosticsChannel as RealDC } from "REAL";
import type { Dispatcher as ShimDispatcher, DiagnosticsChannel as ShimDC } from "SHIM";

type _values = ExpectNever<Exclude<keyof typeof shim, keyof typeof real>>;
type _errors = ExpectNever<Exclude<keyof typeof shim.errors, keyof typeof real.errors | ${union(t.errors!)}>>;
type SharedErrors = Extract<keyof typeof shim.errors, keyof typeof real.errors>;
type Instance<C> = C extends abstract new (...args: never[]) => infer I ? I : never;
type ErrorFields<I> = Pick<I, Extract<keyof I, "name" | "message" | "code">>;
// The fields the real class declares (5.12 declares no UndiciError.code).
type _errorInstances = ExpectNever<{
  [K in SharedErrors]: Sub<
    ErrorFields<Instance<(typeof real.errors)[K]>>,
    Pick<Instance<(typeof shim.errors)[K]>, keyof ErrorFields<Instance<(typeof real.errors)[K]>>>
  > extends true
    ? never
    : K;
}[SharedErrors]>;

// Records the shim hands to programs: each member of the real record is
// assignable to the shim's.
type RealResponse = RealDispatcher.ResponseData;
type ShimResponse = ShimDispatcher.ResponseData;
type ResponseKeys = Exclude<keyof RealResponse, "body">;
type _responseKeys = ExpectNever<Exclude<ResponseKeys, keyof ShimResponse>>;
type _response = ExpectNever<{
  [K in Extract<ResponseKeys, keyof ShimResponse>]: Sub<RealResponse[K], ShimResponse[K]> extends true ? never : K;
}[Extract<ResponseKeys, keyof ShimResponse>]>;
// The body mixin (the Readable half is node:stream's on both sides).
type BodyApi = "text" | "json" | "arrayBuffer" | "blob" | "bodyUsed" | "dump";
type RealBody = RealResponse["body"];
type ShimBody = ShimResponse["body"];
type _bodyKeys = ExpectNever<Exclude<BodyApi, keyof ShimBody>>;
type _body = ExpectNever<{
  [K in BodyApi]: Sub<RealBody[K], ShimBody[K]> extends true ? never : K;
}[BodyApi]>;
type StatsApi = "connected" | "free" | "pending" | "queued" | "running" | "size";
type _stats = Assert<Sub<Pick<real.Pool["stats"], StatsApi>, Pick<shim.Pool["stats"], StatsApi>>>;
type _headersMessage = Assert<
  Sub<RealDC.RequestHeadersMessage["response"], ShimDC.RequestHeadersMessage["response"]>
>;
type ConnectorKeys = Exclude<keyof real.buildConnector.Options, ${union(t.connector!)}>;
type SharedConnectorKeys = Extract<ConnectorKeys, keyof shim.buildConnector.Options>;
type _connectorOptions = ExpectNever<{
  [K in SharedConnectorKeys]: Sub<real.buildConnector.Options[K], shim.buildConnector.Options[K]> extends true
    ? never
    : K;
}[SharedConnectorKeys]>;
// Option records programs pass in: the shim's accepted options are a subset.
type _dispatchKeys = ExpectNever<
  Exclude<keyof ShimDispatcher.DispatchOptions, keyof RealDispatcher.DispatchOptions | ${union(t.dispatch!)}>
>;
type _clientKeys = ExpectNever<Exclude<keyof shim.Client.Options, keyof real.Client.Options | ${union(t.options!)}>>;
type _poolKeys = ExpectNever<Exclude<keyof shim.Pool.Options, keyof real.Pool.Options | ${union(t.options!)}>>;
// A member the real record declares takes the same value here, so one
// options record built from the installed package's declarations passes to
// this client (issue #5497: allowH2 and the connection/H2 fields). connect
// and interceptors differ on purpose: this Connector returns its socket
// (undici's declares void) and its interceptors are optional.
type SharedClientKeys = Exclude<
  Extract<keyof real.Client.Options, keyof shim.Client.Options>,
  ${union(t.values)}
>;
type _clientOptionTypes = ExpectNever<{
  [K in SharedClientKeys]: Sub<real.Client.Options[K], shim.Client.Options[K]> extends true ? never : K;
}[SharedClientKeys]>;
// Class APIs: every public member the shim declares exists on the real class.
type _agentApi = ExpectNever<Exclude<keyof Public<shim.Agent>, keyof real.Agent>>;
type _poolApi = ExpectNever<Exclude<keyof Public<shim.Pool>, keyof real.Pool>>;
type _clientApi = ExpectNever<Exclude<keyof Public<shim.Client>, keyof real.Client>>;
`;
}

/** The diagnostics of one program, checked by the TypeScript 7 checker. */
function check(name: string, text: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-undici-shim-types-"));
  const file = join(dir, name);
  writeFileSync(file, text);
  const program = createProgram([file], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    module: ad.ModuleKind.ESNext as number,
    moduleResolution: ad.ModuleResolutionKind.Bundler as number,
    target: ad.ScriptTarget.ES2022 as number,
    lib: ["lib.es2023.d.ts"],
    types: ["node"],
    typeRoots: [join(repoRoot, "node_modules/@types")],
  });
  try {
    return getPreEmitDiagnostics(program).map((d) => `${d.fileName ?? ""}:${d.pos} ${d.text}`);
  } finally {
    program.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.each([5, 7])("undici %i.x shim types", (major) => {
  const real = realEntry(major);
  const shim = join(shimRoot, `v${major}.ts`);

  // MockAgent is declared by the package and not by the shim: the two
  // sides of every check below are different declarations.
  test("the real declarations are the package's own", () => {
    const names = 'import { MockAgent } from "UNDICI";\nexport const mock = MockAgent;\n';
    expect(check("names-real.ts", names.replace(/UNDICI/g, real))).toEqual([]);
    expect(check("names-shim.ts", names.replace(/UNDICI/g, shim))).toHaveLength(1);
  });

  test("a program written against undici type-checks against the real declarations", () => {
    expect(check("usage-real.ts", helpers + usage(major).replace(/UNDICI/g, real))).toEqual([]);
  });

  test("the same program type-checks against the shim", () => {
    expect(check("usage-shim.ts", helpers + usage(major).replace(/UNDICI/g, shim))).toEqual([]);
  });

  // undici-types 5 names nine methods and the 5.x entry declares the
  // same; 5.x is the package a project on @types/node 20 has beside
  // undici 5.
  test.runIf(major === 5)(
    "a dispatcher typed by undici-types 5 fits something that names the package's dispatch()",
    () => {
      const program = helpers + dispatchOnly.replace(/GLOBAL/g, globalTypes5);
      expect(check("dispatch-only-real.ts", program.replace(/UNDICI/g, real))).toEqual([]);
      expect(check("dispatch-only-shim.ts", program.replace(/UNDICI/g, shim))).toEqual([]);
    },
  );

  test("a method held as a string goes to dispatch()", () => {
    const onReal = check("string-method-real.ts", stringMethod.replace(/UNDICI/g, real));
    expect(check("string-method-shim.ts", stringMethod.replace(/UNDICI/g, shim))).toEqual([]);
    if (major === 7) expect(onReal).toEqual([]);
    else {
      expect(onReal).toHaveLength(2);
      for (const d of onReal) expect(d).toContain("Type 'string' is not assignable to type");
    }
  });

  // 7.x's streaming and proxy surface: an async-iterable request body, a
  // response body consumed by for-await and by stream/promises pipeline,
  // and the two proxy dispatchers.
  test.runIf(major === 7)("the streaming and proxy surface type-checks", () => {
    const program = `
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { EnvHttpProxyAgent, ProxyAgent, request } from "UNDICI";

const dispatcher = new EnvHttpProxyAgent({
  httpProxy: process.env["HTTP_PROXY"],
  httpsProxy: process.env["HTTPS_PROXY"],
  noProxy: process.env["NO_PROXY"],
  requestTls: { rejectUnauthorized: true, timeout: 10000 },
});
const proxy = new ProxyAgent("http://127.0.0.1:9");

async function* upload(): AsyncIterable<Uint8Array> {
  yield new Uint8Array([1, 2, 3, 4]);
}

async function run(): Promise<void> {
  const res = await request("https://example.com/upload", {
    method: "POST",
    body: Readable.from(upload()),
    dispatcher,
  });
  for await (const chunk of res.body) console.log(chunk.byteLength);
  await pipeline(res.body, createWriteStream("/tmp/undici-shim-out"));
  await proxy.close();
  await dispatcher.close();
}
run();
`;
    expect(check("streaming-real.ts", program.replace(/UNDICI/g, real))).toEqual([]);
    expect(check("streaming-shim.ts", program.replace(/UNDICI/g, shim))).toEqual([]);
  });

  // The call a project on @types/node 20 makes: the global RequestInit
  // (there, undici-types 5's) spread whole into a wrapper's init that
  // names this package's dispatch(), and into the package's fetch. Both
  // entries are in the program, as they are in a project that holds both
  // releases: neither changes what the other declares.
  test("the global RequestInit of undici-types 5 fits the package's dispatch() and fetch()", () => {
    const other = join(shimRoot, `v${major === 5 ? 7 : 5}.ts`);
    const program = wholeInit
      .replace(/GLOBAL/g, globalTypes5)
      .replace(/UNDICI/g, shim)
      .replace(/OTHER/g, other);
    expect(check("whole-init-shim.ts", program)).toEqual([]);
  });

  test("the shim's exports and records are a compatible subset", () => {
    const text = helpers + shape(major).replace(/REAL/g, real).replace(/SHIM/g, shim);
    expect(check("shape.ts", text)).toEqual([]);
  });
});

/** A Client.Options record with the connection and HTTP/2 fields undici 7
 * declares, plus `extra` for the 8.x-only members. A program that names the
 * record and fills it compiles against the installed package's declarations,
 * so the shim must accept the same literal (issue #5497: the fields were
 * dropped, and the excess-property error pointed at user code). */
function clientOptions(extra: string): string {
  return `
import { Agent, Client, Pool } from "UNDICI";

export const client: Client.Options = {
  allowH2: false,
  maxConcurrentStreams: 100,
  initialWindowSize: 262144,
  connectionWindowSize: 524288,
  pingInterval: 60000,
  autoSelectFamily: true,
  autoSelectFamilyAttemptTimeout: 250,
  maxCachedSessions: 100,
  socketPath: "/tmp/undici-shim.sock",
  webSocket: { maxFragments: 1, maxPayloadSize: 1024 },
  ${extra}
};
export const pool: Pool.Options = { ...client, connections: 2 };
export const agent: Agent.Options = { ...pool };
`;
}

test("Client.Options takes undici 7's connection and HTTP/2 fields", () => {
  const program = clientOptions("");
  expect(check("client-options-real7.ts", program.replace(/UNDICI/g, realEntry(7)))).toEqual([]);
  expect(
    check("client-options-shim7.ts", program.replace(/UNDICI/g, join(shimRoot, "v7.ts"))),
  ).toEqual([]);
});

test("Client.Options takes undici 8's h2Options, eventSource and useMilo", () => {
  // undici 8 declares h2Options as Omit<SessionOptions, keyof BuildOptions>
  // plus its own fields, so a literal carrying the inherited session settings
  // (maxSessionMemory, maxHeaderListPairs, ...) must compile here as it does
  // against the installed package.
  const program = clientOptions(
    "h2Options: { maxConcurrentStreams: 100, settings: { initialWindowSize: 262144 }, maxSessionMemory: 10, maxHeaderListPairs: 512, maxOutstandingPings: 10, maxDeflateDynamicTableSize: 4096, maxSettings: 32, maxSendHeaderBlockLength: 16384, paddingStrategy: 0, peerMaxConcurrentStreams: 100, remoteCustomSettings: [1, 2], unknownProtocolTimeout: 100000, strictFieldWhitespaceValidation: true }, eventSource: { maxEventSize: 131072 }, useMilo: false,",
  );
  expect(check("client-options-real8.ts", program.replace(/UNDICI/g, realEntry(8)))).toEqual([]);
  expect(
    check("client-options-shim8.ts", program.replace(/UNDICI/g, join(shimRoot, "v8.ts"))),
  ).toEqual([]);
});

test("H2Options declares the session record undici 8 inherits", () => {
  // The shape check the 5.x/7.x declarations get above, for the one record
  // only 8.x has: its keys are the node:http2 session settings undici's
  // Omit<SessionOptions, ...> keeps, and each takes the declared value.
  const program = `${helpers}
import * as real from "REAL";
import * as shim from "SHIM";

type RealH2 = NonNullable<real.Client.Options["h2Options"]>;
type ShimH2 = NonNullable<shim.Client.Options["h2Options"]>;
type _h2Keys = ExpectNever<Exclude<keyof RealH2, keyof ShimH2>>;
type _h2ExtraKeys = ExpectNever<Exclude<keyof ShimH2, keyof RealH2>>;
type _h2Types = ExpectNever<{
  [K in Extract<keyof RealH2, keyof ShimH2>]: Sub<RealH2[K], ShimH2[K]> extends true ? never : K;
}[Extract<keyof RealH2, keyof ShimH2>]>;
`;
  const real = realEntry(8);
  expect(
    check(
      "h2-options-real8.ts",
      program.replace(/REAL/g, real).replace(/SHIM/g, join(shimRoot, "v8.ts")),
    ),
  ).toEqual([]);
});

test("the Client namespace records 8.x publishes mean the same thing here", () => {
  // 8.x exports H2Options, WebSocketOptions and EventSourceOptions on the
  // Client namespace, so a program can name `Client.H2Options` in its own
  // declarations. Each record must be the same type on both sides, and the
  // literals a program writes must compile against both.
  const program = `${helpers}
import * as real from "REAL";
import * as shim from "SHIM";

type _h2 = Assert<Sub<real.Client.H2Options, shim.Client.H2Options>>;
type _h2Back = Assert<Sub<shim.Client.H2Options, real.Client.H2Options>>;
type _webSocket = Assert<Sub<real.Client.WebSocketOptions, shim.Client.WebSocketOptions>>;
type _webSocketBack = Assert<Sub<shim.Client.WebSocketOptions, real.Client.WebSocketOptions>>;
type _eventSource = Assert<Sub<real.Client.EventSourceOptions, shim.Client.EventSourceOptions>>;
type _eventSourceBack = Assert<Sub<shim.Client.EventSourceOptions, real.Client.EventSourceOptions>>;

const session: real.Client.H2Options = {
  pingInterval: 400,
  maxSessionMemory: 32,
  settings: { initialWindowSize: 262144 },
};
const shimSession: shim.Client.H2Options = { ...session };
export const negotiated = new shim.Client("http://127.0.0.1:1", {
  allowH2: false,
  h2Options: shimSession,
});
export const installed = new real.Client("http://127.0.0.1:1", {
  allowH2: false,
  h2Options: { maxSessionMemory: 32 },
});
`;
  const real = realEntry(8);
  expect(
    check(
      "client-namespace-real8.ts",
      program.replace(/REAL/g, real).replace(/SHIM/g, join(shimRoot, "v8.ts")),
    ),
  ).toEqual([]);
});
