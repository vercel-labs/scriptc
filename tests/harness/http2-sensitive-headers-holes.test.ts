import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

const REFUSAL = "A sensitiveHeaders list with more than a million holes is not supported yet";

test("a sensitiveHeaders list with more than a million holes refuses", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-http2-sensitive-holes-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(
    entry,
    `import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const sensitive = http2.sensitiveHeaders;

const names = (last: string): string[] => {
  const list = new Array<string>(1000002);
  list[1000001] = last;
  return list;
};

let finish = (): void => {};
const handled = new Promise<void>((resolve) => { finish = resolve; });

const server = http2.createServer();
server.on("session", (session) => session.on("error", () => {}));
server.on("stream", (stream) => {
  stream.on("error", () => {});
  try {
    stream.respond({ ":status": 200, "x-token": "t", [sensitive]: names("x-token") }, { endStream: false });
    console.log("respond sent");
  } catch (error) {
    console.log("respond caught", (error as Error).name, (error as { code?: string }).code, (error as Error).message);
  }
  stream.close();
  finish();
});

server.listen(0, "127.0.0.1", () => {
  const client = http2.connect("http://127.0.0.1:" + String((server.address() as AddressInfo).port));
  client.on("error", () => {});
  try {
    client.request({ ":path": "/", "x-token": "t", [sensitive]: names("x-token") });
    console.log("request sent");
  } catch (error) {
    console.log("request caught", (error as Error).name, (error as { code?: string }).code, (error as Error).message);
  }
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  request.resume();
  handled.then(() => {
    client.close(() => server.close(() => console.log("closed")));
  });
});
`,
  );
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  const { stdout, stderr } = await execFileAsync(result.binaryPath, [], {
    encoding: "utf8",
    timeout: 60_000,
  });
  expect(stdout.split("\n")).toEqual([
    `request caught Error SC2020 ${REFUSAL}`,
    `respond caught Error SC2020 ${REFUSAL}`,
    "closed",
    "",
  ]);
  expect(stderr).toBe("");
}, 120_000);
