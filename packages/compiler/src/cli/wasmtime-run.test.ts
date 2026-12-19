import { expect, test } from "vitest";
import {
  wasmtimeCommand,
  wasmtimeComponentRun,
  wasmtimeMissingMessage,
} from "./wasmtime-run.js";

test("maps the guest filesystem and environment like the preview1 runner", () => {
  const component = wasmtimeComponentRun(
    "/work/app.wasm",
    { HOME: "/home/user", PWD: "/work" },
    "/work",
    "/var/tmp",
  );
  const args = component.args;
  expect(args.slice(0, 4)).toEqual(["run", "--argv0", "/app.wasm", "--env"]);
  // The guest environment travels in the child's environment; argv names the
  // variables only.
  expect(args).toContain("PWD");
  expect(args).toContain("HOME");
  expect(args).toContain("TMPDIR");
  expect(component.env["PWD"]).toBe("/");
  expect(component.env["HOME"]).toBe("/");
  expect(component.env["TMPDIR"]).toBe("/tmp");
  expect(args).toContain("/work::/");
  expect(args).toContain("/var/tmp::/tmp");
  expect(args.at(-1)).toBe("/work/app.wasm");
});

test("no environment value reaches the command line", () => {
  // The process list is readable by every local user on a shared host, so a
  // secret in the caller's environment must not appear in argv.
  const component = wasmtimeComponentRun(
    "/work/app.wasm",
    { API_TOKEN: "s3cret-value", HOME: "/home/user" },
    "/work",
    "/var/tmp",
  );
  expect(component.args.some((arg) => arg.includes("s3cret-value"))).toBe(false);
  expect(component.args.some((arg) => arg.includes("/home/user"))).toBe(false);
  expect(component.env["API_TOKEN"]).toBe("s3cret-value");
  const forwarded = component.args.filter((_, index) => component.args[index - 1] === "--env");
  expect(forwarded).toContain("API_TOKEN");
  for (const name of forwarded) expect(name).not.toContain("=");
});

test("SCRIPTC_WASMTIME selects the host executable", () => {
  expect(wasmtimeCommand({})).toBe("wasmtime");
  expect(wasmtimeCommand({ SCRIPTC_WASMTIME: "/opt/wasmtime" })).toBe("/opt/wasmtime");
  expect(wasmtimeMissingMessage("wasmtime")).toContain("component-model host");
});
