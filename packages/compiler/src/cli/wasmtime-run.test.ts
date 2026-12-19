import { expect, test } from "vitest";
import {
  wasmtimeCommand,
  wasmtimeComponentRunArgs,
  wasmtimeMissingMessage,
} from "./wasmtime-run.js";

test("maps the guest filesystem and environment like the preview1 runner", () => {
  const args = wasmtimeComponentRunArgs(
    "/work/app.wasm",
    { HOME: "/home/user", PWD: "/work" },
    "/work",
    "/var/tmp",
  );
  expect(args.slice(0, 4)).toEqual(["run", "--argv0", "/app.wasm", "--env"]);
  expect(args).toContain("PWD=/");
  expect(args).toContain("HOME=/");
  expect(args).toContain("TMPDIR=/tmp");
  expect(args).toContain("/work::/");
  expect(args).toContain("/var/tmp::/tmp");
  expect(args.at(-1)).toBe("/work/app.wasm");
});

test("SCRIPTC_WASMTIME selects the host executable", () => {
  expect(wasmtimeCommand({})).toBe("wasmtime");
  expect(wasmtimeCommand({ SCRIPTC_WASMTIME: "/opt/wasmtime" })).toBe("/opt/wasmtime");
  expect(wasmtimeMissingMessage("wasmtime")).toContain("component-model host");
});
