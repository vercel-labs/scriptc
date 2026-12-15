import { expect, test } from "vitest";
import { runtimeSymbolOrderRequired } from "./linker.js";

test("a dropped symbol ordering file is an error in every CI spelling", () => {
  // The sandbox test lanes export CI=1, so a lane would otherwise only warn
  // about a link that dropped the ordering file.
  expect(runtimeSymbolOrderRequired({ CI: "1" })).toBe(true);
  expect(runtimeSymbolOrderRequired({ CI: "true" })).toBe(true);
  expect(runtimeSymbolOrderRequired({ SCRIPTC_CI: "1" })).toBe(true);
  // A local build links without lld and reports the drop as a warning.
  expect(runtimeSymbolOrderRequired({})).toBe(false);
  expect(runtimeSymbolOrderRequired({ CI: "0" })).toBe(false);
  expect(runtimeSymbolOrderRequired({ CI: "false" })).toBe(false);
  expect(runtimeSymbolOrderRequired({ SCRIPTC_CI: "0" })).toBe(false);
});
