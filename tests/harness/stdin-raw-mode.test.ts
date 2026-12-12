import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const run = promisify(execFile);
const fixture = join(import.meta.dirname, "../fixtures/stdin-raw-mode");

/** What the terminal driver made of the program's lines: 'raw' keeps output
 * processing, so its line feed became CR LF, and 'io' (cfmakeraw) cleared
 * OPOST, so its line ends in a bare line feed. Step 6 is the load-bearing
 * one: 'raw' entered straight from 'io' still ends in CR LF, because libuv
 * computes every raw mode from the termios saved when the session left
 * cooked mode, not from the 'io' state. */
const expected = [
  "1 false false false\r\n",
  "2 raw raw true\r\n",
  "3 raw raw true\r\n",
  "4 io io true\n",
  "5 io io true\n",
  "6 raw raw true\r\n",
  "7 false false false\r\n",
  "8 raw raw true\r\n",
  "9 io io true\n",
  "10 false false false\r\n",
  "11 threw TypeError ERR_INVALID_ARG_VALUE The argument 'mode' must be true, false, 'raw', or 'io'. Received 'bogus'\r\n",
  "12 after false false\r\n",
].join("");

async function onTerminal(command: readonly string[], env: NodeJS.ProcessEnv) {
  const observed = await run("python3", [join(fixture, "observe.py"), ...command], { env });
  const result = JSON.parse(observed.stdout) as { out: string; code: number };
  return { out: Buffer.from(result.out, "base64").toString("latin1"), code: result.code };
}

/** The fixture compiled and run on a PTY next to the pinned Node's own run of
 * it: the oracle must produce `expected`, and the binary must match it
 * byte for byte. */
async function differential(script: string, expected: string, observeArgs: readonly string[] = []) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-stdin-raw-mode-"));
  try {
    const entry = join(fixture, script);
    const oracle = await onTerminal(
      [...observeArgs, process.execPath, "--experimental-strip-types", entry],
      process.env,
    );
    expect(oracle).toEqual({ out: expected, code: 0 });
    const result = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "llvm"),
      backend: "llvm",
      sanitize: process.env["SCRIPTC_SAN"] === "1",
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const nativeEnv =
      process.platform === "darwin" && process.env["SCRIPTC_SAN"] === "1"
        ? { ...process.env, MallocNanoZone: "0" }
        : process.env;
    const native = await onTerminal([...observeArgs, result.binaryPath], nativeEnv);
    expect(native).toEqual(oracle);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test.skipIf(process.platform === "win32")(
  "setRawMode's modes and rawMode match Node on a terminal",
  async () => {
    await differential("main.ts", expected);
  },
  60_000,
);

/** 'io' also applies cfmakeraw's VMIN 1 and VTIME 0, where the harness seeded
 * the PTY with 7 and 9: a mode that left them alone would show those. */
const expectedIoVmin = "io-done\n[vmin=1 vtime=0]\n";

test.skipIf(process.platform === "win32")(
  "'io' sets VMIN and VTIME as cfmakeraw does",
  async () => {
    await differential("io-vmin.ts", expectedIoVmin, ["--termios-after=io-done"]);
  },
  60_000,
);
