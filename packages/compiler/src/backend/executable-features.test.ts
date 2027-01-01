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
      // event-loop timing source (perfLoop). The checked-dynamic async unit
      // itself calls scr_assert.c's assert.rejects helpers, so the assert
      // unit comes with it.
      expect(moduleRuntimeFeatures(mod).http).toBe(false);
      expect(on(mod)).toEqual(["assert", "dynAsync", "symbol", "net", "http", "http2", "perfLoop"]);
    },
  );

  test("the other network handles keep the features their own rules give", () => {
    expect(on(holding({ kind: "netSocket" }))).toEqual(["net"]);
    expect(on(holding({ kind: "httpReq" }))).toEqual(["net", "http"]);
    // #4343 passes TLS connect options through the connection, which reads
    // X509Certificate's members: the tls unit now links the x509 unit.
    expect(on(holding({ kind: "secureCtx" }))).toEqual(["regex", "net", "http", "tls", "x509"]);
  });

  test("an object model program links the dyn-invoke unit its json build calls", () => {
    // A mutable buffer is an object model fact: the program names
    // WebAssembly.Memory or resizes an ArrayBuffer. scr_json.c's object
    // model build reads inherited descriptor members through
    // scr_dyn_inherited_read (scr_dyn_invoke.c), and the program has no dyn
    // feature of its own, so the object model links the unit itself.
    const mod = holding(null);
    const facts = { ...moduleRuntimeFeatures(mod), mutableBuffers: true };
    const linked = executableLinkFeatures(mod, false, false, false, facts);
    expect(linked).toMatchObject({ jsObjectModel: true, dynInvoke: true });
    // A program without the fact links neither.
    expect(executableLinkFeatures(mod)).toMatchObject({ dynInvoke: false });
    expect(executableLinkFeatures(mod).jsObjectModel).toBeUndefined();
  });

  test("a Windows async program links the events unit its process listeners call", () => {
    // A held http2 session type links the checked-dynamic async unit, and a
    // program's dynamic values (util.parseArgs) link the dyn-invoke unit,
    // with no events fact of their own. scr_async_dyn.c, which both select,
    // has process-listener functions that call the scr_events.c registries,
    // and COFF keeps those functions in a selected object, so the pack link
    // needs the unit. ELF and Mach-O drop the unreachable callers and keep
    // the pay-for-use floor.
    const async = executableLinkFeatures(holding({ kind: "http2Session" }));
    expect(async).toMatchObject({ dynAsync: true, events: false });
    expect(
      executableLinkFeatures(holding({ kind: "http2Session" }), false, false, true),
    ).toMatchObject({
      dynAsync: true,
      events: true,
    });
    const dynamic = { ...moduleRuntimeFeatures(holding(null)), dynInvoke: true };
    expect(executableLinkFeatures(holding(null), false, false, false, dynamic)).toMatchObject({
      dynInvoke: true,
      events: false,
    });
    expect(executableLinkFeatures(holding(null), false, false, true, dynamic)).toMatchObject({
      dynInvoke: true,
      events: true,
    });
  });

  test("a Windows async program links the event-target unit the perf timeline calls", () => {
    // scr_perf.c rides the async unit and registers timeline listeners
    // through scr_et_*; util's text styling links the async unit with no
    // event-target fact of its own. COFF keeps the callers, so the pack link
    // needs the unit and the units eventTarget requires.
    const mod = holding({ kind: "http2Session" });
    const elf = executableLinkFeatures(mod);
    expect(elf.dynAsync).toBe(true);
    expect(elf.eventTarget).toBeUndefined();
    const coff = executableLinkFeatures(mod, false, false, true);
    expect(coff).toMatchObject({ dynAsync: true, eventTarget: true, emitter: true, symbol: true });
  });

  test("a Windows fs program links the write units its selected unit refers to", () => {
    // fs.promises.writeFile over a Buffer selects scr_fs_bytes_write.c, whose
    // checked-data options writes call scr_fs_flags.c. An untyped path selects
    // scr_fs_path_value.c, whose untyped-descriptor write calls
    // scr_fs_bytes_write.c. COFF keeps those functions, so the pack link needs
    // the units they call. ELF and Mach-O drop the unreachable callers and
    // keep the pay-for-use floor.
    const mod = holding(null);
    const bytes = { ...moduleRuntimeFeatures(mod), fsBytesWrites: true };
    expect(executableLinkFeatures(mod, false, false, false, bytes).fsFlags).toBeUndefined();
    expect(executableLinkFeatures(mod, false, false, true, bytes).fsFlags).toBe(true);
    const path = { ...moduleRuntimeFeatures(mod), fsPathValue: true };
    const elf = executableLinkFeatures(mod, false, false, false, path);
    expect(elf.fsBytesWrites).toBeUndefined();
    expect(elf.fsFlags).toBeUndefined();
    expect(executableLinkFeatures(mod, false, false, true, path)).toMatchObject({
      fsBytesWrites: true,
      fsFlags: true,
    });
    // A program that reaches neither unit links neither.
    const plain = executableLinkFeatures(mod, false, false, true);
    expect(plain.fsBytesWrites).toBeUndefined();
    expect(plain.fsFlags).toBeUndefined();
  });
});
