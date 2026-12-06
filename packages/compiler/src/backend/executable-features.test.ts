import { describe, expect, test } from "vitest";
import type { IrModule, IrType } from "../ir/ir.js";
import { moduleRuntimeFeatures } from "../ir/runtime-features.js";
import { executableLinkFeatures } from "./executable-features.js";
import { noLinkFeatures } from "./native-link-info-core.js";

const loc = { file: "held.ts", start: 0, end: 1 };

/** A program that holds a value of `type` in a local and does nothing else. */
function holding(type: IrType | null): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "%main",
    functions: [
      {
        name: "%main",
        params: [],
        returnType: { kind: "void" },
        locals: type === null ? [] : [{ id: "held.0", name: "held", type, mutable: false }],
        body: [],
        loc,
      },
    ],
  };
}

/* The plain error-handling build is on unless a module catches, reads a
 * caught stack, or holds a checked-dynamic value; it is asserted separately
 * so the optional-runtime lists below stay about the units a program adds. */
const on = (mod: IrModule): string[] =>
  Object.entries(executableLinkFeatures(mod))
    .filter(([name, value]) => value === true && name !== "plainErrorHandling")
    .map(([name]) => name);

describe("the link features of a program", () => {
  test("a program with no optional runtime links none", () => {
    expect(on(holding(null))).toEqual([]);
    expect(executableLinkFeatures(holding(null))).toMatchObject(noLinkFeatures());
  });

  test("the plain error-handling build is on until a value or a catch needs the dynamic model", () => {
    expect(executableLinkFeatures(holding(null)).plainErrorHandling).toBe(true);
    expect(
      executableLinkFeatures({ ...holding(null), workers: true }).plainErrorHandling,
    ).toBeUndefined();
  });

  test.each(["http2Session", "http2Stream"] as const)(
    "a held %s links the http unit its release path calls",
    (kind) => {
      const mod = holding({ kind });
      // The type alone is not the node:http surface: main installs nothing
      // for it. The http unit is linked because scr_http2.c calls into it;
      // #4343 routes its TLS connect options through the connection, which
      // also links the HTTP body async-iterator bridge (dynAsync) and the
      // event-loop timing source (perfLoop).
      expect(moduleRuntimeFeatures(mod).http).toBe(false);
      expect(on(mod)).toEqual(["dynAsync", "net", "http", "http2", "perfLoop"]);
    },
  );

  test("the other network handles keep the features their own rules give", () => {
    expect(on(holding({ kind: "netSocket" }))).toEqual(["net"]);
    expect(on(holding({ kind: "httpReq" }))).toEqual(["net", "http"]);
    // #4343 passes TLS connect options through the connection, which reads
    // X509Certificate's members: the tls unit now links the x509 unit.
    expect(on(holding({ kind: "secureCtx" }))).toEqual(["net", "http", "tls", "x509"]);
  });
});
