import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

// Node's http2 settings normalization validates `customSettings` before it
// spreads the record, then spreads it once and packs the copy. A getter that
// answers `undefined` to Node's validation reads and a defined payload to the
// spread's read therefore passes validation and then reaches the frame as
// extension settings, which Node packs. This runtime does not pack or send
// extension settings, so it must refuse the defined payload instead of
// dropping it. That makes the shape a native-only contract, not a
// differential program; the corpus program covers the reads that agree with
// Node (an always-undefined getter, a hidden one, a throwing one, and one that
// answers a defined payload first and throws second).
async function run(source: string): Promise<{ stdout: string; stderr: string; code: number }> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-http2-settings-custom-getter-"));
  const entry = join(outDir, "main.mjs");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return { stdout: "", stderr: "", code: -1 };
  try {
    const { stdout, stderr } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", code: failed.code ?? -1 };
  }
}

const REFUSAL = "HTTP/2 customSettings are not supported yet";

/** A record whose customSettings getter answers the listed values in order
 * and `undefined` once they run out. `read` reports the number of reads. */
const changing = (values: string[]): string => `
  let reads = 0;
  const record = {};
  Object.defineProperty(record, "customSettings", {
    get() {
      reads += 1;
      ${values.map((value, i) => `if (reads === ${i + 1}) return ${value};`).join("\n      ")}
      return undefined;
    },
    enumerable: true,
    configurable: true,
  });
`;

/** A record whose customSettings getter answers a defined payload to the
 * first read and throws `message` on the second. `reads` reports the number
 * of reads. */
const definedThenThrows = (message: string): string => `
  let reads = 0;
  const record = {};
  Object.defineProperty(record, "customSettings", {
    get() {
      reads += 1;
      if (reads === 2) throw new Error(${JSON.stringify(message)});
      return { 65000: 5 };
    },
    enumerable: true,
    configurable: true,
  });
`;

const PACKED_LINES = [
  "packed undefined 0",
  `flip caught Error SC2020 ${REFUSAL}`,
  "flip reads 3",
  "",
];

test("getPackedSettings refuses a customSettings snapshot that turned defined during the spread", async () => {
  const { stdout, stderr, code } = await run(`import http2 from "node:http2";
${changing([undefined, undefined, "{ 65000: 5 }"])}
  console.log("packed undefined", http2.getPackedSettings({ customSettings: undefined }).length);
  try {
    http2.getPackedSettings(record);
    console.log("flip caught none");
  } catch (error) {
    console.log("flip caught", error.name, error.code, error.message);
  }
  console.log("flip reads", reads);
`);
  expect(stdout.split("\n")).toEqual(PACKED_LINES);
  expect(stderr).toBe("");
  expect(code).toBe(0);
}, 120_000);

test("session.settings leaves the pending queue untouched when the spread snapshot is a defined payload", async () => {
  const { stdout, stderr, code } = await run(`import http2 from "node:http2";
await new Promise((resolve) => {
  const server = http2.createServer();
  server.on("session", (session) => session.on("error", () => {}));
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(\`http://127.0.0.1:\${server.address().port}\`);
    client.on("error", () => {});
    client.on("connect", () => {
      ${changing([undefined, undefined, "{ 65000: 5 }"])}
      try {
        client.settings(record);
        console.log("session flip caught none");
      } catch (error) {
        console.log("session flip caught", error.name, error.code, error.message);
      }
      // A refused record queues no frame: a normal one still takes effect.
      client.settings({ maxConcurrentStreams: 2 }, (error2) => {
        console.log("after refusal ack", error2, client.localSettings.maxConcurrentStreams);
        client.close(() => server.close(() => resolve(undefined)));
      });
    });
  });
});
`);
  expect(stdout.split("\n")).toEqual([
    `session flip caught Error SC2020 ${REFUSAL}`,
    "after refusal ack null 2",
    "",
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
}, 120_000);

test("both APIs take the second customSettings read after a defined payload and propagate its throw", async () => {
  const message = "customSettings second read threw after a payload";
  const { stdout, stderr, code } = await run(`import http2 from "node:http2";
{
${definedThenThrows(message)}
  try {
    http2.getPackedSettings(record);
    console.log("packed none");
  } catch (error) {
    console.log("packed", error.message, "reads", reads);
  }
}
await new Promise((resolve) => {
  const server = http2.createServer();
  server.on("session", (session) => session.on("error", () => {}));
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(\`http://127.0.0.1:\${server.address().port}\`);
    client.on("error", () => {});
    client.on("connect", () => {
      {
${definedThenThrows(message)}
        try {
          client.settings(record);
          console.log("session none");
        } catch (error2) {
          console.log("session", error2.message, "reads", reads);
        }
      }
      // The refused record queued no frame: a normal one still takes effect.
      client.settings({ maxConcurrentStreams: 2 }, (error3) => {
        console.log("after refusal ack", error3, client.localSettings.maxConcurrentStreams);
        client.close(() => server.close(() => resolve(undefined)));
      });
    });
  });
});
`);
  expect(stdout.split("\n")).toEqual([
    `packed ${message} reads 2`,
    `session ${message} reads 2`,
    "after refusal ack null 2",
    "",
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
}, 120_000);

test("server.updateSettings refuses a customSettings snapshot that turned defined during the spread", async () => {
  const { stdout, stderr, code } = await run(`import http2 from "node:http2";
await new Promise((resolve) => {
  const server = http2.createServer();
  server.on("session", (session) => session.on("error", () => {}));
  server.updateSettings({ maxFrameSize: 20000 });
  ${changing([undefined, undefined, "{ 65000: 5 }"])}
  try {
    server.updateSettings(record);
    console.log("server flip caught none");
  } catch (error) {
    console.log("server flip caught", error.name, error.code, error.message);
  }
  server.on("session", (session) => {
    session.once("localSettings", () => {
      console.log("server kept frame", session.localSettings.maxFrameSize);
      session.close();
      server.close(() => resolve(undefined));
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const client = http2.connect(\`http://127.0.0.1:\${server.address().port}\`);
    client.on("error", () => {});
    client.on("connect", () => {});
  });
});
`);
  expect(stdout.split("\n")).toEqual([
    `server flip caught Error SC2020 ${REFUSAL}`,
    "server kept frame 20000",
    "",
  ]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
}, 120_000);
