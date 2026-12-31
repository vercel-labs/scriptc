import { expect, test } from "vitest";
import { createRuntimePackMatrix } from "../runtime-pack-matrix.mjs";

const matrix = createRuntimePackMatrix({
  target: { object_format: "macho" },
  compileFlags: [],
  systemLibraries: [],
});

test("checked URL handles include their search-parameter dependency without a feature opt-in", () => {
  for (const object_format of ["elf", "macho", "coff", "wasm"]) {
    const pack = createRuntimePackMatrix({
      target: { object_format },
      compileFlags: [],
      systemLibraries: [],
    });
    const unit = pack.runtime_units.find((unit) => unit.source === "scr_url_params.c");
    expect(unit?.predicate).toBe(true);
  }
});

test("library pack modes preserve pure runtime features and exclude ambient event-loop code", () => {
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library", "library-thread"]) {
      const flavor = matrix.flavors[`${mode}-${optimization}`];
      expect(flavor.defines).toEqual(
        mode === "library" ? ["SCR_LIB"] : ["SCR_LIB", "SCR_THREAD_INSTANCES"],
      );
      expect(flavor.optimization).toBe(optimization === "release" ? "-O2" : "-O0");
      const sources = flavor.runtime_units.map((unit) => unit.source);
      expect(sources).toContain("scr_library.c");
      for (const source of [
        "scr_async.c",
        "scr_crypto_async.c",
        "scr_child.c",
        "scr_ffi.c",
        "scr_island.c",
        "scr_net.c",
      ])
        expect(sources).not.toContain(source);
      for (const source of [
        "scr_regex.c",
        "scr_glob.c",
        "scr_assert.c",
        "scr_events_emitter.c",
        "scr_zlib.c",
        "scr_inspect.c",
        "scr_console_native.c",
        "scr_util_style.c",
        "scr_copying.c",
        "scr_js_buffers.c",
      ])
        expect(sources).toContain(source);
      // A library whose program moves a buffer names scr_js_buffers_arm, so
      // the unit keeps its object model build here too.
      expect(
        flavor.runtime_units
          .find((unit) => unit.source === "scr_js_buffers.c")
          .variants.map((variant) => variant.id),
      ).toEqual(["default", "js-om"]);
      for (const unit of flavor.runtime_units)
        for (const variant of unit.variants) expect(variant.defines).not.toContain("SCR_DYNAMIC");
      // BigInt typed arrays read their elements through the JavaScript object
      // model build (t262-da §J), so each build has its object model twin
      // here too.
      expect(
        flavor.runtime_units
          .find((unit) => unit.source === "scr_bytes.c")
          .variants.map((variant) => variant.id),
      ).toEqual(["default", "text-decoder-legacy", "js-om", "js-om-text-decoder-legacy"]);
    }
  }
  expect(matrix.runtime_units.some((unit) => unit.source === "scr_library.c")).toBe(false);
});

test("library flavors keep the kept-source read for a record-to-record conversion", () => {
  // A library whose program projects a record calls scr_record_source_get, so
  // its flavors must carry the same optional unit the executable flavors do
  // (library-matrix's own optional allow-list, not the runtime matrix's).
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library", "library-thread"]) {
      const unit = matrix.flavors[`${mode}-${optimization}`].runtime_units.find(
        (entry) => entry.source === "scr_record_source_get.c",
      );
      expect(unit?.predicate).toBe("recordSourceGet");
      expect(unit?.variants.map((variant) => variant.id)).toEqual(["default"]);
    }
  }
});

test("library flavors keep the typed join of an array of strings", () => {
  // A library whose program joins a string array calls scr_arr_join_str, so
  // its flavors must carry the same optional unit the executable flavors do.
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library", "library-thread"]) {
      const unit = matrix.flavors[`${mode}-${optimization}`].runtime_units.find(
        (entry) => entry.source === "scr_arr_join_str.c",
      );
      expect(unit?.predicate).toBe("arrJoinStr");
      expect(unit?.variants.map((variant) => variant.id)).toEqual(["default"]);
    }
  }
});

test("library flavors keep the util comparison unit", () => {
  // A library whose program calls util.isDeepStrictEqual names
  // scr_util_is_deep_strict_equal from scr_util_compare.c (with the parseArgs
  // unit scr_util.c). Both must ride the library flavors or the embedder's
  // link fails on the symbol.
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library", "library-thread"]) {
      const units = matrix.flavors[`${mode}-${optimization}`].runtime_units;
      expect(units.find((entry) => entry.source === "scr_util.c")?.predicate).toBe("parseArgs");
      expect(units.find((entry) => entry.source === "scr_util_compare.c")?.predicate).toEqual({
        all: ["parseArgs", "symbol"],
      });
    }
  }
});

test("library flavors keep the primitive wrapper unit", () => {
  // A JavaScript source's Object(primitive) names scr_js_wrapper_to_object
  // from scr_js_wrapper.c, so the unit must ride the library flavors or the
  // embedder's link fails on the symbol.
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library", "library-thread"]) {
      const unit = matrix.flavors[`${mode}-${optimization}`].runtime_units.find(
        (entry) => entry.source === "scr_js_wrapper.c",
      );
      expect(unit?.predicate).toEqual({ any: ["primitiveWrapper", "napi"] });
    }
  }
});

test("the young-in nursery collector is an executable-only variant of scr_cycle.c", () => {
  const ids = (units: { source: string; variants: { id: string }[] }[]) =>
    units.find((unit) => unit.source === "scr_cycle.c")!.variants.map((variant) => variant.id);
  expect(ids(matrix.runtime_units)).toEqual([
    "default",
    "default-workers",
    "young-nursery",
    "young-nursery-workers",
  ]);
  const young = matrix.runtime_units
    .find((unit) => unit.source === "scr_cycle.c")
    .variants.find((variant) => variant.id === "young-nursery");
  expect(young).toMatchObject({
    when: { youngNursery: true, workers: false },
    defines: ["SCR_YIN"],
  });
  for (const mode of ["library-release", "library-thread-release"])
    expect(ids(matrix.flavors[mode].runtime_units)).toEqual(["default"]);
});

test("mobile packs ship only library modes and their permitted vendor archives", () => {
  const mobile = createRuntimePackMatrix({
    target: { object_format: "elf" },
    compileFlags: [],
    systemLibraries: [],
    libraryOnly: true,
  });
  expect(Object.keys(mobile.flavors).sort()).toEqual([
    "library-dev",
    "library-host-loop-dev",
    "library-host-loop-release",
    "library-release",
    "library-thread-dev",
    "library-thread-host-loop-dev",
    "library-thread-host-loop-release",
    "library-thread-release",
  ]);
  expect(mobile.archives.map(({ id }) => id)).toEqual(["libregexp", "zlib"]);
});

test("Wasm packs include reactor runtimes without thread-local state or a JS engine", () => {
  const wasm = createRuntimePackMatrix({
    target: { object_format: "wasm" },
    compileFlags: [],
    systemLibraries: [],
  });
  expect(Object.keys(wasm.flavors).sort()).toEqual([
    "dev",
    "library-dev",
    "library-host-loop-dev",
    "library-host-loop-release",
    "library-release",
    "release",
  ]);
  for (const name of ["library-release", "library-dev"]) {
    expect(wasm.flavors[name].defines).toEqual(["SCR_LIB"]);
    const sources = wasm.flavors[name].runtime_units.map((unit) => unit.source);
    expect(sources).toContain("scr_library.c");
    expect(sources).not.toContain("scr_island.c");
    // The wasm pack adds the EventTarget unit to every flavor, and that unit
    // spawns through the async runtime, so the library flavors link it.
    expect(sources).toContain("scr_async.c");
  }
});

test("host-loop flavors carry the scheduler, pump, and checked-dynamic promise unit", () => {
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library-host-loop", "library-thread-host-loop"]) {
      const flavor = matrix.flavors[`${mode}-${optimization}`];
      const sources = flavor.runtime_units.map((unit) => unit.source);
      for (const source of [
        "scr_async.c",
        "scr_host_loop.c",
        "scr_async_dyn.c",
        "scr_fsp_async.c",
        "scr_library.c",
      ])
        expect(sources).toContain(source);
      // The promise adapter variants the async_free library flavors strip.
      const map = flavor.runtime_units.find((unit) => unit.source === "scr_map.c");
      expect(map?.variants.map((variant) => variant.id)).toContain("dyn-promise-keys");
    }
  }
  // The async_free library flavors still carry no promise unit.
  for (const optimization of ["release", "dev"]) {
    for (const mode of ["library", "library-thread"]) {
      const sources = matrix.flavors[`${mode}-${optimization}`].runtime_units.map(
        (unit) => unit.source,
      );
      expect(sources).not.toContain("scr_async_dyn.c");
      expect(sources).not.toContain("scr_fsp_async.c");
    }
  }
});

test("library flavors keep the proxy and untyped array iterator units", () => {
  // A library's initializer installs the proxy table and an untyped array
  // iterated by index steps through scr_dyn_array_iter.c, so both units must
  // ride the library flavors or the embedder's link fails on their symbols.
  for (const optimization of ["release", "dev"]) {
    for (const mode of [
      "library",
      "library-thread",
      "library-host-loop",
      "library-thread-host-loop",
    ]) {
      const units = matrix.flavors[`${mode}-${optimization}`].runtime_units;
      expect(units.find((entry) => entry.source === "scr_dyn_proxy_ops.c")?.predicate).toBe(
        "proxy",
      );
      expect(units.find((entry) => entry.source === "scr_dyn_array_iter.c")?.predicate).toBe(
        "dynArrayIter",
      );
    }
  }
});
