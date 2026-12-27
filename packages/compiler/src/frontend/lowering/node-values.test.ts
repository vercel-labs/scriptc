import { expect, test } from "vitest";
import { nodeGlobalObjectReadsRuntimeMembers, nodeGlobalObjectMemberKind } from "./node-values.js";

test("a global object whose compiled read consults the runtime keeps its member lookup", () => {
  // `crypto.customProp = 1`, `crypto.subtle.customProp = 1` and
  // `Array.customProp = 1` all lower and run, so a member the census does
  // not list is not absent at run time.
  for (const object of ["crypto", "crypto.subtle", "Array"])
    expect(nodeGlobalObjectReadsRuntimeMembers(object), object).toBe(true);
});

test("every other global object the census describes answers from the census", () => {
  // These objects answer a member the census does not list with undefined:
  // their own-spelling writes are refused, and the native process,
  // performance and Navigator values refuse a member write at run time.
  for (const object of ["process", "performance", "console", "navigator", "Symbol"])
    expect(nodeGlobalObjectReadsRuntimeMembers(object), object).toBe(false);
});

test("the runtime-read objects are ones the census describes", () => {
  // The predicate is a statement about a census object: a typo in a name
  // would silently never match a read.
  expect(nodeGlobalObjectMemberKind("crypto", "subtle")).toEqual({ kind: "value", type: "object" });
  expect(nodeGlobalObjectMemberKind("crypto", "getRandomValues")?.kind).toBe("function");
  expect(nodeGlobalObjectMemberKind("crypto.subtle", "digest")?.kind).toBe("function");
  expect(nodeGlobalObjectMemberKind("Array", "isArray")?.kind).toBe("function");
  // And a name none of them lists is the absent member the read rule sees.
  for (const [object, member] of [
    ["crypto", "customProp"],
    ["crypto.subtle", "customProp"],
    ["Array", "customProp"],
  ] as const)
    expect(nodeGlobalObjectMemberKind(object, member), `${object}.${member}`).toBeNull();
});
