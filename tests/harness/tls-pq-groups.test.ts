/* TLS 1.3's hybrid post-quantum group, X25519MLKEM768 (RFC 10024), against
 * Node's own TLS stack in both directions: a client offers the hybrid first by
 * default and falls back to a classical group when the server offers none, a
 * server negotiates the hybrid for a client that offers it, and `ecdhCurve`
 * selects the list the way Node's OpenSSL does (names, aliases, order, 'auto'
 * and the unknown-name error).
 *
 * One program runs under Node and as the compiled binary in each direction;
 * the client comparison is on its stdout and the server comparison on the
 * group a Node client negotiates with each server. OpenSSL 3.5 interop runs
 * where the `openssl` on PATH knows the group. */
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, createServer, type Server } from "node:tls";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const certs = join(repoRoot, "tests/fixtures/server/certs");
const key = readFileSync(join(certs, "localhost-key.pem"));
const cert = readFileSync(join(certs, "localhost.pem"));

function has(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/* The one program both runs: `client CURVE PORT [12]` dials a TLS server and
 * prints the negotiated protocol and ephemeral key; `server CURVE 0 [12]`
 * serves one connection and prints its port. */
const PROGRAM = `
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import * as tls from "node:tls";

const mode = process.argv[2] ?? "";
const rawCurve = process.argv[3] ?? "";
const port = Number(process.argv[4] ?? "0");
const tls12 = (process.argv[5] ?? "") === "12";

function report(socket: tls.TLSSocket): void {
  const info = socket.getEphemeralKeyInfo() as { type: string; name?: string; size?: number };
  const size = info.size !== undefined ? String(info.size) : "-";
  console.log("connected", socket.getProtocol(), info.type + " " + String(info.name ?? "-") + " " + size);
  socket.end();
}

function onConnection(socket: tls.TLSSocket): void {
  console.log("connection", socket.getProtocol(), socket.getCipher()?.name ?? "-");
  socket.end("bye");
}

if (mode === "server") {
  const cert = readFileSync(process.env.SERVER_CERT ?? "", "utf8");
  const key = readFileSync(process.env.SERVER_KEY ?? "", "utf8");
  const server =
    rawCurve !== "" && tls12
      ? tls.createServer({ cert, key, ecdhCurve: rawCurve, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }, onConnection)
      : rawCurve !== ""
        ? tls.createServer({ cert, key, ecdhCurve: rawCurve }, onConnection)
        : tls12
          ? tls.createServer({ cert, key, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }, onConnection)
          : tls.createServer({ cert, key }, onConnection);
  server.listen(0, "127.0.0.1", () => {
    console.log("PORT", (server.address() as AddressInfo).port);
  });
} else {
  let socket: tls.TLSSocket | undefined;
  const onConnect = (): void => {
    if (socket !== undefined) report(socket);
  };
  try {
    if (rawCurve !== "" && tls12) {
      socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, ecdhCurve: rawCurve, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }, onConnect);
    } else if (rawCurve !== "") {
      socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, ecdhCurve: rawCurve }, onConnect);
    } else if (tls12) {
      socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false, minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }, onConnect);
    } else {
      socket = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false }, onConnect);
    }
  } catch (err) {
    console.log("threw", (err as { code?: string }).code ?? "error");
  }
  if (socket !== undefined) {
    socket.on("error", (err: NodeJS.ErrnoException) => {
      console.log("error", err.code ?? "error");
    });
  }
}
`;

interface Fixture {
  dir: string;
  binary: string;
  source: string;
}

async function compileProgram(): Promise<Fixture> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-tls-pq-"));
  const source = join(dir, "pq-groups.ts");
  await writeFile(source, PROGRAM);
  const outPath = join(dir, "pq-groups");
  const result = await compile(source, { backend: "llvm", outDir: dir, outPath });
  expect(result.ok, JSON.stringify(result.ok ? [] : result.diagnostics)).toBe(true);
  if (!result.ok) throw new Error("compile failed");
  return { dir, binary: result.binaryPath, source };
}

function argv(fixture: Fixture, compiled: boolean, args: string[]): [string, string[]] {
  return compiled ? [fixture.binary, args] : [process.execPath, [fixture.source, ...args]];
}

async function runProgram(
  fixture: Fixture,
  compiled: boolean,
  args: string[],
  env: NodeJS.ProcessEnv = {},
): Promise<string> {
  const [command, argvList] = argv(fixture, compiled, args);
  try {
    const { stdout } = await exec(command, argvList, {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      timeout: 120_000,
    });
    return stdout;
  } catch (error) {
    const failed = error as { stdout?: string };
    return failed.stdout ?? "";
  }
}

async function nodeServer(options: { ecdhCurve?: string; tls12?: boolean }): Promise<Server> {
  const server = createServer(
    {
      key,
      cert,
      ...(options.tls12 ? { minVersion: "TLSv1.2" as const, maxVersion: "TLSv1.2" as const } : {}),
      ...(options.ecdhCurve !== undefined ? { ecdhCurve: options.ecdhCurve } : {}),
    },
    (socket) => socket.end("bye"),
  );
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return server;
}

function portOf(server: Server): string {
  return String((server.address() as { port: number }).port);
}

/** The group a Node client negotiates with the server on `port`. */
function connectGroup(port: number | string, ecdhCurve?: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const socket = tlsConnect(
      {
        host: "127.0.0.1",
        port: Number(port),
        rejectUnauthorized: false,
        ...(ecdhCurve !== undefined ? { ecdhCurve } : {}),
      },
      () => {
        const info = socket.getEphemeralKeyInfo();
        resolve(info === null ? "none" : `${info.type} ${String(info.name ?? "-")}`);
        socket.destroy();
      },
    );
    socket.on("error", (error: NodeJS.ErrnoException) => {
      resolve(`error ${error.code ?? "error"}`);
      socket.destroy();
    });
  });
}

interface ProgramServer {
  child: ReturnType<typeof execFile>;
  output: () => string;
  port: number | null;
  stop: () => void;
}

/** Start the program's server mode and wait for its port. */
async function startProgramServer(
  fixture: Fixture,
  compiled: boolean,
  args: string[],
): Promise<ProgramServer> {
  const [command, argvList] = argv(fixture, compiled, args);
  const child = execFile(command, argvList, {
    cwd: repoRoot,
    env: {
      ...process.env,
      SERVER_KEY: join(certs, "localhost-key.pem"),
      SERVER_CERT: join(certs, "localhost.pem"),
    },
  });
  let output = "";
  child.stdout?.on("data", (chunk: string) => {
    output += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    output += chunk;
  });
  const stop = () => {
    if (child.exitCode === null) child.kill("SIGKILL");
  };
  const deadline = Date.now() + 120_000;
  while (!/PORT \d+/.test(output) && !/ERR_CRYPTO_OPERATION_FAILED/.test(output)) {
    if (child.exitCode !== null) break;
    if (Date.now() > deadline) throw new Error(`no port from ${args.join(" ")}: ${output}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const found = /PORT (\d+)/.exec(output);
  return { child, output: () => output, port: found === null ? null : Number(found[1]), stop };
}

test(
  "the TLS client offers X25519MLKEM768 first and falls back like Node",
  { timeout: 300_000 },
  async () => {
    const fixture = await compileProgram();
    const servers: Server[] = [];
    try {
      const byDefault = await nodeServer({});
      const hybridOnly = await nodeServer({ ecdhCurve: "X25519MLKEM768" });
      const x25519Only = await nodeServer({ ecdhCurve: "X25519" });
      const p256Only = await nodeServer({ ecdhCurve: "P-256" });
      const tls12 = await nodeServer({ tls12: true });
      servers.push(byDefault, hybridOnly, x25519Only, p256Only, tls12);
      const cases: string[][] = [
        ["client", "", portOf(byDefault), ""],
        ["client", "X25519MLKEM768", portOf(byDefault), ""],
        ["client", "auto", portOf(byDefault), ""],
        ["client", "X25519", portOf(byDefault), ""],
        ["client", "P-256", portOf(byDefault), ""],
        ["client", "prime256v1", portOf(byDefault), ""],
        ["client", "P-256:X25519", portOf(byDefault), ""],
        ["client", "X25519:x25519", portOf(byDefault), ""],
        ["client", "", portOf(hybridOnly), ""],
        ["client", "", portOf(x25519Only), ""],
        ["client", "", portOf(p256Only), ""],
        ["client", "X25519MLKEM768", portOf(x25519Only), ""],
        ["client", "", portOf(tls12), "12"],
        ["client", "X25519", portOf(tls12), "12"],
        ["client", "X25519MLKEM768", portOf(tls12), "12"],
        ["client", "BOGUS", portOf(byDefault), ""],
        ["client", "AUTO", portOf(byDefault), ""],
        ["client", "auto:X25519", portOf(byDefault), ""],
      ];
      for (const args of cases) {
        const fromNode = await runProgram(fixture, false, args);
        const fromBinary = await runProgram(fixture, true, args);
        expect(fromBinary, `compiled ${args.join(" ")}`).toBe(fromNode);
        expect(fromNode, `Node ${args.join(" ")}`).not.toBe("");
      }
      expect(await runProgram(fixture, true, cases[0]!)).toBe(
        "connected TLSv1.3 TLSGroup X25519MLKEM768 -\n",
      );
      expect(await runProgram(fixture, true, cases[9]!)).toBe(
        "connected TLSv1.3 ECDH X25519 253\n",
      );
      expect(await runProgram(fixture, true, cases[12]!)).toBe(
        "connected TLSv1.2 ECDH X25519 253\n",
      );
      expect(await runProgram(fixture, true, cases[15]!)).toBe(
        "threw ERR_CRYPTO_OPERATION_FAILED\n",
      );
    } finally {
      for (const server of servers) server.close();
      await rm(fixture.dir, { recursive: true, force: true });
    }
  },
);

test(
  "the TLS server negotiates X25519MLKEM768 for a Node client, like Node",
  { timeout: 300_000 },
  async () => {
    const fixture = await compileProgram();
    try {
      const cases: {
        label: string;
        args: string[];
        client?: string;
        refusal?: boolean;
        failure?: boolean;
      }[] = [
        { label: "default", args: ["server", "", "0", ""] },
        { label: "hybrid only", args: ["server", "X25519MLKEM768", "0", ""] },
        { label: "x25519 only", args: ["server", "X25519", "0", ""], client: "" },
        { label: "p256 only", args: ["server", "P-256", "0", ""] },
        {
          label: "hybrid only, x25519 client",
          args: ["server", "X25519MLKEM768", "0", ""],
          client: "X25519",
          failure: true,
        },
        { label: "tls1.2", args: ["server", "", "0", "12"] },
        { label: "bad name", args: ["server", "BOGUS", "0", ""], refusal: true },
      ];
      for (const { label, args, client, refusal, failure } of cases) {
        const node = await startProgramServer(fixture, false, args);
        const compiled = await startProgramServer(fixture, true, args);
        try {
          if (refusal) {
            for (const server of [node, compiled]) {
              expect(/ERR_CRYPTO_OPERATION_FAILED/.test(server.output()), label).toBe(true);
              expect(server.port, label).toBeNull();
            }
            continue;
          }
          expect(node.port, label).not.toBeNull();
          expect(compiled.port, label).not.toBeNull();
          const fromNode = await connectGroup(node.port!, client === "" ? undefined : client);
          const fromBinary = await connectGroup(compiled.port!, client === "" ? undefined : client);
          expect(fromBinary, label).toBe(fromNode);
          if (failure === true) expect(fromNode, label).toMatch(/^error/);
          else expect(fromNode, label).not.toMatch(/^error/);
        } finally {
          node.stop();
          compiled.stop();
        }
      }
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(!has("openssl", ["version"]))(
  "OpenSSL 3.5 negotiates X25519MLKEM768 with the compiled client and server",
  { timeout: 300_000 },
  async () => {
    const version = execFileSync("openssl", ["version"], { encoding: "utf8" });
    const major = Number(/OpenSSL (\d+)\./.exec(version)?.[1] ?? 0);
    const minor = Number(/OpenSSL \d+\.(\d+)/.exec(version)?.[1] ?? 0);
    if (major < 3 || (major === 3 && minor < 5)) return;
    const fixture = await compileProgram();
    try {
      // The compiled client against OpenSSL's hybrid-only server.
      const port = 24000 + ((process.pid * 7) % 2000);
      const server = execFile("openssl", [
        "s_server",
        "-accept",
        String(port),
        "-cert",
        join(certs, "localhost.pem"),
        "-key",
        join(certs, "localhost-key.pem"),
        "-groups",
        "X25519MLKEM768",
        "-www",
      ]);
      server.stdout?.on("data", () => {});
      server.stderr?.on("data", () => {});
      try {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const stdout = await runProgram(fixture, true, ["client", "", String(port), ""]);
        expect(stdout).toBe("connected TLSv1.3 TLSGroup X25519MLKEM768 -\n");
      } finally {
        server.kill("SIGKILL");
      }

      // OpenSSL's client against the compiled server's default groups.
      const program = await startProgramServer(fixture, true, ["server", "", "0", ""]);
      try {
        expect(program.port, program.output()).not.toBeNull();
        const args = [
          "s_client",
          "-connect",
          `127.0.0.1:${program.port}`,
          "-servername",
          "localhost",
          "-groups",
          "X25519MLKEM768",
          "-tls1_3",
        ];
        const { stdout, stderr } = await exec(
          "sh",
          ["-c", `openssl ${args.join(" ")} </dev/null 2>&1`],
          {
            timeout: 60_000,
          },
        );
        const output = stdout + stderr;
        expect(output, output).toMatch(/Negotiated TLS1\.3 group: X25519MLKEM768/);
      } finally {
        program.stop();
      }
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  },
);
