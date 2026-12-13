/* The undici shim's Client.Options and the bundled node:http2 session records
 * (issue #5497).
 *
 * undici 8's declarations build their HTTP/2 options from node:http2's
 * `SessionOptions`; the connection and HTTP/2 fields (allowH2,
 * maxConcurrentStreams, initialWindowSize, autoSelectFamily, ...) sit on
 * `Client.Options`. A project that installs undici and has no @types/node
 * reads the bundled node-fallback declarations, so both surfaces must exist
 * there and the shim must accept one options record with every field.
 *
 * The run checks pin the field with runtime meaning: allowH2 false or unset
 * asks for nothing, allowH2 true is refused by name instead of dialing
 * HTTP/1.1 for a program that asked for h2, and the connection fields reach
 * the connector they configure instead of being dropped.
 */
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { compile } from "../src/index.js";
import * as shim5 from "../shims/undici/v5.ts";
import * as shim7 from "../shims/undici/v7.ts";
import * as shim8 from "../shims/undici/v8.ts";

const repoRoot = join(import.meta.dirname, "../../..");
const scratch = mkdtempSync(join(tmpdir(), "scriptc-undici-client-options-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The bundled session records, named only in type positions: they type a
 * dependency's declarations, and no h2 session is opened. */
const sessionRecords = `
import type {
  ClientSessionOptions,
  SecureClientSessionOptions,
  SecureServerSessionOptions,
  ServerSessionOptions,
  SessionOptions,
  Settings,
} from "node:http2";

export type Session = SessionOptions;
export type SettingsShape = NonNullable<SessionOptions["settings"]>;
export type SettingsFrame = Settings;
export type ClientSession = ClientSessionOptions;
export type SecureClientSession = SecureClientSessionOptions;
export type ServerSession = ServerSessionOptions;
export type SecureServerSession = SecureServerSessionOptions;
`;

/** The connection and HTTP/2 fields 7.x and 8.x put on Client.Options, on a
 * record and inline in each constructor. */
const connectionFields = `
const options: undici.Client.Options = {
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
};
const client = new undici.Client("http://127.0.0.1:1", options);
const pool = new undici.Pool("http://127.0.0.1:1", {
  ...options,
  connections: 2,
});
const agent = new undici.Agent({
  allowH2: false,
  maxConcurrentStreams: 100,
  autoSelectFamily: false,
});
console.log(client.pipelining, pool.stats.connected, agent.closed);
`;

/** The 8.x-only members of Client.Options. */
const undici8Fields = `
const h2: undici.Client.Options = {
  h2Options: {
    maxConcurrentStreams: 100,
    connectionWindowSize: 524288,
    pingInterval: 60000,
    useH2c: false,
    settings: { initialWindowSize: 262144, maxFrameSize: 16384 },
  },
  eventSource: { maxEventSize: 131072 },
  useMilo: false,
};
const h2c = new undici.Client("http://127.0.0.1:1", h2);
console.log(h2c.pipelining);
`;

describe.each([
  { name: "undici7", records: false, extra: "" },
  { name: "undici8", records: true, extra: undici8Fields },
])("$name without @types/node", ({ name, records, extra }) => {
  test("the Client options and the bundled node:http2 session records type-check", async () => {
    const dir = join(scratch, `${name}-options`);
    cpSync(join(repoRoot, "tests/fixtures/npm/cases", name), dir, { recursive: true });
    writeFileSync(
      join(dir, "main.ts"),
      [
        'import * as undici from "undici";',
        records ? sessionRecords : "",
        connectionFields,
        extra,
        "",
      ].join("\n"),
    );
    const result = await compile(join(dir, "main.ts"), {
      outDir: join(dir, ".scriptc"),
      outPath: join(dir, ".scriptc/main.ir.json"),
      outputKind: "ir",
    });
    expect(result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`)).toEqual([]);
  }, 180_000);
});

/** A server answering one request, for the dispatch check below. */
async function once(): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => response.end(`ok ${request.url}`));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe.each([
  { major: 5, shim: shim5 },
  { major: 7, shim: shim7 },
  { major: 8, shim: shim8 },
])("undici $major shim client options", ({ shim }) => {
  test("allowH2: true is refused by name; false and unset ask for nothing", async () => {
    const { origin, close } = await once();
    try {
      expect(() => new shim.Client(origin, { allowH2: true })).toThrow(
        shim.errors.NotSupportedError,
      );
      expect(() => new shim.Client(origin, { allowH2: true })).toThrow(/allowH2/);
      // A non-boolean is undici's own InvalidArgumentError.
      expect(() => new shim.Client(origin, { allowH2: 1 as unknown as boolean })).toThrow(
        shim.errors.InvalidArgumentError,
      );

      // Every declared field asks for nothing this h1 client cannot do.
      const client = new shim.Client(origin, {
        allowH2: false,
        maxConcurrentStreams: 100,
        initialWindowSize: 262144,
        connectionWindowSize: 524288,
        pingInterval: 60000,
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 250,
        maxCachedSessions: 100,
      });
      const res = await shim.request(origin, { dispatcher: client });
      expect(await res.body.text()).toBe("ok /");
      await client.close();
    } finally {
      await close();
    }
  }, 30_000);

  test("a top-level socketPath reaches the connector instead of being dropped", () => {
    // The report's complaint: a client told to dial a socket must say it
    // cannot, not silently dial TCP.
    expect(() => new shim.Client("http://127.0.0.1:1", { socketPath: "/tmp/x.sock" })).toThrow(
      shim.errors.NotSupportedError,
    );
    expect(() => new shim.Pool("http://127.0.0.1:1", { socketPath: "/tmp/x.sock" })).toThrow(
      shim.errors.NotSupportedError,
    );
  });
});
