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
 * The run checks pin the fields with runtime meaning: allowH2 asks for an
 * h2 preference this client never wins, so the request is answered over
 * HTTP/1.1 exactly as undici falls back; h2c (HTTP/2 over plain text, with no
 * HTTP/1.1 connection underneath) is the one requirement refused by name; and
 * the connection fields reach the connector they configure instead of being
 * dropped.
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

/** The 8.x-only members of Client.Options, and the Client namespace records
 * 8.x publishes beside Options. */
const undici8Fields = `
const session: undici.Client.H2Options = { pingInterval: 400, maxSessionMemory: 32 };
const h2: undici.Client.Options = {
  allowH2: true,
  h2Options: {
    ...session,
    maxConcurrentStreams: 100,
    connectionWindowSize: 524288,
    useH2c: false,
    settings: { initialWindowSize: 262144, maxFrameSize: 16384 },
    // The node:http2 SessionOptions fields undici 8's H2Options inherits.
    maxDeflateDynamicTableSize: 4096,
    maxSettings: 32,
    maxHeaderListPairs: 512,
    maxOutstandingPings: 10,
    maxSendHeaderBlockLength: 16384,
    paddingStrategy: 0,
    peerMaxConcurrentStreams: 100,
    remoteCustomSettings: [1, 2],
    unknownProtocolTimeout: 100000,
  },
  eventSource: { maxEventSize: 131072 },
  webSocket: { maxFragments: 1 },
  useMilo: false,
};
const negotiated = new undici.Client("http://127.0.0.1:1", {
  allowH2: false,
  h2Options: { maxSessionMemory: 32 },
});
console.log(negotiated.pipelining);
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
])("undici $major shim client options", ({ major, shim }) => {
  test("allowH2 asks for an h2 preference and an HTTP/1.1 answer follows", async () => {
    const { origin, close } = await once();
    try {
      // undici 8 defaults allowH2 on and falls back to HTTP/1.1 when the
      // server does not take h2; this client's TLS dial never offers h2, so
      // allowH2: true is accepted and the plain loopback server answers 200.
      const client = new shim.Client(origin, { allowH2: true });
      const res = await shim.request(origin, { dispatcher: client });
      expect(await res.body.text()).toBe("ok /");
      await client.close();

      // A non-boolean is undici's own InvalidArgumentError.
      expect(() => new shim.Client(origin, { allowH2: 1 as unknown as boolean })).toThrow(
        shim.errors.InvalidArgumentError,
      );

      // Every declared field asks for nothing this h1 client cannot do.
      const recorded = new shim.Client(origin, {
        allowH2: false,
        maxConcurrentStreams: 100,
        initialWindowSize: 262144,
        connectionWindowSize: 524288,
        pingInterval: 60000,
        autoSelectFamily: true,
        autoSelectFamilyAttemptTimeout: 250,
        maxCachedSessions: 100,
      });
      const answered = await shim.request(origin, { dispatcher: recorded });
      expect(await answered.body.text()).toBe("ok /");
      await recorded.close();
    } finally {
      await close();
    }
  }, 30_000);

  test.runIf(major === 8)(
    "h2c, the one request that requires h2, is refused",
    async () => {
      const { origin, close } = await once();
      try {
        // h2c is HTTP/2 over plain text with no HTTP/1.1 connection underneath,
        // so there is no fallback to answer it with: refused by name, whether
        // or not allowH2 was set.
        expect(
          () => new shim.Client(origin, { allowH2: true, h2Options: { useH2c: true } }),
        ).toThrow(shim.errors.NotSupportedError);
        expect(
          () => new shim.Client(origin, { allowH2: false, h2Options: { useH2c: true } }),
        ).toThrow(shim.errors.NotSupportedError);
        // A non-boolean useH2c is undici's InvalidArgumentError.
        expect(
          () =>
            new shim.Client(origin, {
              allowH2: false,
              h2Options: { useH2c: 1 as unknown as boolean },
            }),
        ).toThrow(shim.errors.InvalidArgumentError);

        // The record's session settings are accepted and the request is
        // answered over HTTP/1.1.
        const client = new shim.Client(origin, {
          allowH2: false,
          h2Options: { maxSessionMemory: 32, maxHeaderListPairs: 512, pingInterval: 400 },
        });
        const res = await shim.request(origin, { dispatcher: client });
        expect(await res.body.text()).toBe("ok /");
        await client.close();
      } finally {
        await close();
      }
    },
    30_000,
  );

  test.runIf(major === 8)(
    "h2c through a Pool is refused instead of answered over HTTP/1.1",
    async () => {
      const { origin, close } = await once();
      try {
        // A Pool builds its Client on the first dispatch, so the record must
        // reach it there: dropped, the loopback server would answer the h2c
        // request over HTTP/1.1 instead of the transport being refused.
        const pooled = new shim.Pool(origin, { allowH2: true, h2Options: { useH2c: true } });
        await expect(shim.request(origin, { dispatcher: pooled })).rejects.toThrow(
          shim.errors.NotSupportedError,
        );
        await pooled.close();

        // A non-boolean useH2c is undici's own InvalidArgumentError, through
        // the pool as through the client.
        const invalid = new shim.Pool(origin, {
          allowH2: false,
          h2Options: { useH2c: 1 as unknown as boolean },
        });
        await expect(shim.request(origin, { dispatcher: invalid })).rejects.toThrow(
          shim.errors.InvalidArgumentError,
        );
        await invalid.close();

        // A custom factory receives the pool's option record, so the fields
        // the caller set must be there for it to pass on.
        const seen: string[] = [];
        const custom = new shim.Pool(origin, {
          allowH2: true,
          h2Options: { useH2c: true },
          factory: (url, options) => {
            const record = options as {
              allowH2?: boolean;
              h2Options?: { useH2c?: boolean };
            };
            seen.push(String(record.allowH2), String(record.h2Options?.useH2c));
            return new shim.Client(url, {
              allowH2: record.allowH2,
              h2Options: record.h2Options,
            });
          },
        });
        await expect(shim.request(origin, { dispatcher: custom })).rejects.toThrow(
          shim.errors.NotSupportedError,
        );
        expect(seen).toEqual(["true", "true"]);
        await custom.close();

        // The session record's accepted settings still ask for nothing: the
        // plain loopback server answers over HTTP/1.1.
        const recorded = new shim.Pool(origin, {
          allowH2: true,
          h2Options: { maxSessionMemory: 32, pingInterval: 400 },
        });
        const res = await shim.request(origin, { dispatcher: recorded });
        expect(await res.body.text()).toBe("ok /");
        await recorded.close();
      } finally {
        await close();
      }
    },
    30_000,
  );

  test.runIf(major === 8)(
    "h2c through an Agent is refused instead of answered over HTTP/1.1",
    async () => {
      // An Agent builds a dispatcher per origin on the first dispatch, so the
      // record has to travel to whichever factory the agent uses, or the
      // request quietly becomes an HTTP/1.1 one.
      const { origin, close } = await once();
      try {
        const pooled = new shim.Agent({ allowH2: true, h2Options: { useH2c: true } });
        await expect(shim.request(origin, { dispatcher: pooled })).rejects.toThrow(
          shim.errors.NotSupportedError,
        );
        await pooled.close();

        // connections: 1 makes the default factory a Client instead of a Pool.
        const single = new shim.Agent({
          allowH2: true,
          h2Options: { useH2c: true },
          connections: 1,
        });
        await expect(shim.request(origin, { dispatcher: single })).rejects.toThrow(
          shim.errors.NotSupportedError,
        );
        await single.close();

        const seen: string[] = [];
        const custom = new shim.Agent({
          allowH2: false,
          h2Options: { useH2c: true },
          factory: (url, options) => {
            const record = options as {
              allowH2?: boolean;
              h2Options?: { useH2c?: boolean };
            };
            seen.push(String(record.allowH2), String(record.h2Options?.useH2c));
            return new shim.Client(url, {
              allowH2: record.allowH2,
              h2Options: record.h2Options,
            });
          },
        });
        await expect(shim.request(origin, { dispatcher: custom })).rejects.toThrow(
          shim.errors.NotSupportedError,
        );
        expect(seen).toEqual(["false", "true"]);
        await custom.close();

        // The record's accepted settings are forwarded without refusing the
        // request, which the loopback server answers over HTTP/1.1.
        const recorded = new shim.Agent({
          allowH2: true,
          h2Options: { maxSessionMemory: 32, pingInterval: 400 },
        });
        const res = await shim.request(origin, { dispatcher: recorded });
        expect(await res.body.text()).toBe("ok /");
        await recorded.close();
      } finally {
        await close();
      }
    },
    30_000,
  );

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

  test("an Agent forwards socketPath and the other connector fields to its dispatcher", async () => {
    // An Agent builds a dispatcher per origin on the first dispatch, so the
    // connector is built there: the socket request must be refused by name
    // rather than dial TCP, whichever dispatcher the agent's factory builds.
    const pooled = new shim.Agent({ socketPath: "/tmp/x.sock" });
    await expect(shim.request("http://127.0.0.1:1", { dispatcher: pooled })).rejects.toThrow(
      shim.errors.NotSupportedError,
    );
    // connections: 1 makes the default factory a Client instead of a Pool.
    const single = new shim.Agent({ socketPath: "/tmp/x.sock", connections: 1 });
    await expect(shim.request("http://127.0.0.1:1", { dispatcher: single })).rejects.toThrow(
      shim.errors.NotSupportedError,
    );
    // maxCachedSessions is validated where the connector is built, so an
    // invalid value proves the agent forwards it too, through both factories.
    const invalid = new shim.Agent({ maxCachedSessions: -1 });
    await expect(shim.request("http://127.0.0.1:1", { dispatcher: invalid })).rejects.toThrow(
      shim.errors.InvalidArgumentError,
    );
    const invalidSingle = new shim.Agent({ maxCachedSessions: -1, connections: 1 });
    await expect(shim.request("http://127.0.0.1:1", { dispatcher: invalidSingle })).rejects.toThrow(
      shim.errors.InvalidArgumentError,
    );
  });

  test("a custom Agent factory receives the connector fields", async () => {
    // undici hands the factory the agent's option record; a factory that
    // builds a Client from it must see the fields the caller set, or a
    // socket request would quietly become a TCP dial.
    const seen: string[] = [];
    const agent = new shim.Agent({
      socketPath: "/tmp/x.sock",
      maxCachedSessions: 100,
      autoSelectFamily: false,
      autoSelectFamilyAttemptTimeout: 250,
      factory: (_origin, options) => {
        const record = options as {
          socketPath?: string;
          maxCachedSessions?: number;
          autoSelectFamily?: boolean;
          autoSelectFamilyAttemptTimeout?: number;
        };
        seen.push(
          String(record.socketPath),
          String(record.maxCachedSessions),
          String(record.autoSelectFamily),
          String(record.autoSelectFamilyAttemptTimeout),
        );
        // The factory's client is built from the same record, so the socket
        // request is refused where the connector is built.
        return new shim.Client("http://127.0.0.1:1", record);
      },
    });
    await expect(shim.request("http://127.0.0.1:1", { dispatcher: agent })).rejects.toThrow(
      shim.errors.NotSupportedError,
    );
    expect(seen).toEqual(["/tmp/x.sock", "100", "false", "250"]);
  });
});
