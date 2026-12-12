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

async function onTerminalWith(
  observeArgs: readonly string[],
  command: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  const observed = await run("python3", [join(fixture, "observe.py"), ...observeArgs, ...command], {
    env,
  });
  const result = JSON.parse(observed.stdout) as { out: string; code: number };
  return { out: Buffer.from(result.out, "base64").toString("latin1"), code: result.code };
}

/** What an outside change to the terminal's flags leaves visible: the echo
 * of each typed byte, which the driver writes before the program reads it.
 * A raw terminal echoes its line feed in caret notation (ECHOCTL), so each
 * echo reads 'a^J'. Step 2 repeats 'raw', which libuv returns from without
 * touching the terminal, so its byte still comes back; steps 4 and 5 run
 * after the harness cleared ECHO in cooked mode, and the snapshot taken at
 * the next entry keeps it off. */
const expectedExternalFlags = [
  "step1 raw true\r\n",
  "a^J",
  "step2 raw true\r\n",
  "b^J",
  "step3 false false\r\n",
  "step4 raw true\r\n",
  "step5 false false\r\n",
].join("");

/** A hung-up terminal: the refused tcgetattr reaches every listener with
 * Node's ErrnoException, leaves the mode answers alone, and each later call
 * reports it again. process.stdin.isTTY keeps the true its stream started
 * with while tty.isatty(0) keeps probing the descriptor; the callback
 * registered with both `on` and `once` runs twice on the first failure and
 * once on each one after it, since only its `once` registration leaves. The
 * last call ('false' from cooked) asks for the mode libuv records as current,
 * so it reports nothing. */
const expectedFailure = [
  "start true true false false\r\n",
  "ready\r\n",
  "shared fired\r\n",
  "shared fired\r\n",
  "on Error EIO setRawMode EIO setRawMode\r\n",
  "after1 true false false false\r\n",
  "shared fired\r\n",
  "on Error EIO setRawMode EIO setRawMode\r\n",
  "after2 true false false false\r\n",
  "shared fired\r\n",
  "on Error EIO setRawMode EIO setRawMode\r\n",
  "after3 true false false false\r\n",
  "after4 true false false false\r\n",
].join("");

/** The fixture compiled and run on a PTY next to the pinned Node's own run of
 * it: the oracle must produce `expected`, and the binary must match it
 * byte for byte. */
async function differential(script: string, observeArgs: readonly string[], expected: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-stdin-raw-mode-"));
  try {
    const entry = join(fixture, script);
    const oracle = await onTerminalWith(
      observeArgs,
      [
        process.execPath,
        // A fixture with an import is ESM in a package.json without "type".
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--experimental-strip-types",
        entry,
      ],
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
    const native = await onTerminalWith(observeArgs, [result.binaryPath], nativeEnv);
    expect(native).toEqual(oracle);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test.skipIf(process.platform === "win32")(
  "setRawMode's modes and rawMode match Node on a terminal",
  async () => {
    await differential("main.ts", [], expected);
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "setRawMode follows the terminal the harness changed and keeps the mode it entered",
  async () => {
    await differential(
      "external-flags.ts",
      [`--steps=${join(fixture, "external-flags.json")}`],
      expectedExternalFlags,
    );
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a hung-up terminal's refused setRawMode reaches stdin's error listeners",
  async () => {
    await differential("failure.ts", ["--hangup-after=ready"], expectedFailure);
  },
  60_000,
);
