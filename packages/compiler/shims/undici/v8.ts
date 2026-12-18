// scriptc's built-in implementation of the `undici` package, 8.x API.
//
// Programs whose installed undici is 8.x compile this module in its place
// (see packages/compiler/src/frontend/package-shims.ts). It implements the
// HTTP/1.1 client subset over node:net / node:tls: Dispatcher, Client, Pool,
// Agent, ProxyAgent, EnvHttpProxyAgent, request(), buildConnector, errors, the
// global dispatcher, fetch and the diagnostics_channel publications. Anything else undici exports is not
// declared here, so using it is a compile-time error.
import { Agent as CoreAgent } from "./core/agent.ts";
import {
  getGlobalDispatcher as coreGetGlobalDispatcher,
  request as coreRequest,
  setGlobalDispatcher as coreSetGlobalDispatcher,
} from "./core/api.ts";
import type { TopLevelRequestOptions } from "./core/api.ts";
import { Client as CoreClient } from "./core/client.ts";
import { buildConnector as coreBuildConnector } from "./core/connector.ts";
import { Dispatcher } from "./core/dispatcher.ts";
import type { ResponseData } from "./core/dispatcher.ts";
import { installGlobalFetchDispatcher, undiciFetch } from "./core/fetch.ts";
import type { UndiciFetchInit } from "./core/fetch.ts";
import { EnvHttpProxyAgent as CoreEnvHttpProxyAgent } from "./core/env-http-proxy-agent.ts";
import type { EnvHttpProxyAgentOptions } from "./core/env-http-proxy-agent.ts";
import { Pool as CorePool, PoolStats as CorePoolStats } from "./core/pool.ts";
import { ProxyAgent as CoreProxyAgent } from "./core/proxy-agent.ts";
import type { ProxyAgentOptions } from "./core/proxy-agent.ts";
import type {
  AgentOptions,
  ClientOptions,
  Connector,
  ConnectorBuildOptions,
  ConnectorCallback,
  ConnectorOptions,
  DispatchOptions,
  EventSourceOptions as CoreEventSourceOptions,
  H2Options as CoreH2Options,
  PoolOptions,
  Profile,
  WebSocketOptions as CoreWebSocketOptions,
} from "./core/types.ts";
import type { SocketInfo as CoreSocketInfo } from "./core/errors.ts";

const profile: Profile = { major: 8 };

export { Dispatcher };
export type { DiagnosticsChannel } from "./core/diagnostics-types.ts";
export * as errors from "./core/errors-v8.ts";

export class Client extends CoreClient {
  constructor(url: string | URL, options?: Client.Options) {
    super(url, options, profile);
  }
}

export declare namespace Client {
  type Options = ClientOptions;
  type SocketInfo = CoreSocketInfo;
  /** The records 8.x exports on the namespace beside Options, so
   * `const session: Client.H2Options = { ... }` compiles here as it does
   * against the installed package. */
  type H2Options = CoreH2Options;
  type WebSocketOptions = CoreWebSocketOptions;
  type EventSourceOptions = CoreEventSourceOptions;
}

export class Pool extends CorePool {
  constructor(url: string | URL, options?: Pool.Options) {
    super(url, options, profile);
  }

  __createClient(origin: URL, options: ClientOptions): Dispatcher {
    return new Client(origin, options);
  }
}

export declare namespace Pool {
  type Options = PoolOptions;
  type PoolStats = CorePoolStats;
}

export class Agent extends CoreAgent {
  constructor(options?: Agent.Options) {
    super(options, profile);
  }

  __createClient(origin: string | URL, options: PoolOptions): Dispatcher {
    return new Client(origin, options);
  }

  __createPool(origin: string | URL, options: PoolOptions): Dispatcher {
    return new Pool(origin, options);
  }
}

export declare namespace Agent {
  type Options = AgentOptions;
  type DispatchOptions = import("./core/types.ts").DispatchOptions;
}

export class ProxyAgent extends CoreProxyAgent {
  constructor(options: ProxyAgent.Options | string) {
    super(options, profile, (agentOptions: AgentOptions) => new Agent(agentOptions));
  }
}

export declare namespace ProxyAgent {
  type Options = ProxyAgentOptions;
}

export class EnvHttpProxyAgent extends CoreEnvHttpProxyAgent {
  constructor(options?: EnvHttpProxyAgent.Options) {
    super(options ?? {}, profile);
  }
}

export declare namespace EnvHttpProxyAgent {
  type Options = EnvHttpProxyAgentOptions;
}

export function buildConnector(options?: buildConnector.BuildOptions): buildConnector.connector {
  return coreBuildConnector(options ?? {});
}

export declare namespace buildConnector {
  type BuildOptions = ConnectorBuildOptions;
  type Options = ConnectorOptions;
  type Callback = ConnectorCallback;
  type connector = Connector;
}

export function setGlobalDispatcher(dispatcher: Dispatcher): void {
  coreSetGlobalDispatcher(dispatcher);
}

export function getGlobalDispatcher(): Dispatcher {
  return coreGetGlobalDispatcher(() => new Agent());
}

export function request(
  url: string | URL,
  options?: TopLevelRequestOptions,
): Promise<ResponseData> {
  return coreRequest(url, options, () => new Agent(), profile);
}

export function fetch(input: string | URL, init?: UndiciFetchInit): Promise<Response> {
  return undiciFetch(input, init, () => new Agent(), profile);
}

// The global fetch sends a request whose init carries a dispatcher of this
// package through it.
installGlobalFetchDispatcher(() => new Agent(), profile);

// undici's Headers is the WHATWG class the runtime implements natively.
export import Headers = globalThis.Headers;
export type { DispatchOptions };
