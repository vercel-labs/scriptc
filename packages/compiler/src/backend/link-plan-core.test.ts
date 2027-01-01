import { expect, test } from "vitest";
import {
  hostTripleRejectedByZig,
  systemLibraryLinkerArgs,
  zigHostDriverArgs,
} from "./link-plan-core.js";
import { MACOS_ARM64_TARGET, LINUX_ARM64_GNU_TARGET, LINUX_X64_GNU_TARGET } from "./targets.js";

test("Linux links libm as needed and other system libraries as given", () => {
  for (const target of [LINUX_X64_GNU_TARGET, LINUX_ARM64_GNU_TARGET]) {
    expect(systemLibraryLinkerArgs(target, ["m"])).toEqual([
      "-Wl,--as-needed",
      "-lm",
      "-Wl,--no-as-needed",
    ]);
    expect(systemLibraryLinkerArgs(target, ["z", "m"])).toEqual([
      "-lz",
      "-Wl,--as-needed",
      "-lm",
      "-Wl,--no-as-needed",
    ]);
  }
  expect(systemLibraryLinkerArgs(MACOS_ARM64_TARGET, ["System"])).toEqual(["-lSystem"]);
});

test("only Zig's rejection of a host GNU triple drops the target", () => {
  const rejection = (triple: string): string =>
    `error: unable to parse target query '${triple}': UnknownOperatingSystem`;
  for (const target of [LINUX_X64_GNU_TARGET, LINUX_ARM64_GNU_TARGET]) {
    const triple = target.linkerTargetTriple;
    expect(hostTripleRejectedByZig(rejection(triple), triple)).toBe(true);
    expect(hostTripleRejectedByZig("undefined symbol: main", triple)).toBe(false);
  }
  // Dropping the pair of any other target would link for the host instead.
  for (const triple of ["aarch64-linux-gnu.2.34", "x86_64-linux-musl", "wasm32-wasi"])
    expect(hostTripleRejectedByZig(rejection(triple), triple)).toBe(false);
});

test("the Zig link of a static executable does not ask for -pie", () => {
  expect(zigHostDriverArgs(["-static-pie"])).toEqual(["-mcpu=baseline", "-static-pie"]);
});
