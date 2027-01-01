import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

// A C constructor lands in .init_array, which the linker treats as a
// garbage-collection root: everything its table points at stays in every
// program that links the unit, whether or not the program can reach it.
// scr_inspect.c's constructor kept the whole inspect renderer (~150 KB) in
// every program that printed, including programs that never call
// assert.ifError. This check fails on a NEW constructor site: install
// through the compiler's fact-selected installer instead (a scr_*_install()
// function called from main()/the library initializer only for the programs
// that can reach the unit), or add the site below with its reason.
const dir = import.meta.dirname;

/** Constructor sites the runtime keeps, keyed by file and function. Each is
 * a small table store: the constructor guarantees the table exists before
 * any user code runs, and the table points at one entry of the unit that
 * links it — never at a renderer or a subgraph a program may not reach.
 * Any addition needs a reason here and a size check of the programs that
 * link the unit. */
const ALLOWED = new Map<string, string>([
  [
    "scr_async_dyn.c:scr_dep0203_install",
    "the async unit's deprecation bridge for runtime-built warnings",
  ],
  ["scr_async_dyn.c:scr_async_dyn_install_stream_hook", "the async unit's stream-callback bridge"],
  [
    "scr_dc.c:scr_dc_install",
    "node:test's diagnostics-channel table (the unit links only for node:test)",
  ],
  [
    "scr_dgram_dyn.c:scr_dgram_dyn_optional",
    "the dgram optional dynamic-value conversion hook (one pointer store, unit links only with dgram)",
  ],
  [
    "scr_dyn_builtin_methods.c:bm_install_member_hooks",
    "the function-member and RegExp-method hooks consulted before static values intern them: two pointer stores in the same unit",
  ],
  [
    "scr_dyn_builtin_stream.c:scr_dyn_builtin_stream_install",
    "the stream class-prototype and view-attach hooks (keeps the stream unit independent)",
  ],
  [
    "scr_dyn_collections.c:scr_dyn_collection_install_proto_hook",
    "the JS object model's collection prototype hook",
  ],
  ["scr_dyn_handle_class.c:hc_install", "the JS object model's handle-class table"],
  ["scr_dyn_invoke.c:scr_dyn_install_invoke_fn", "the JS object model's dynamic-invoke entry"],
  [
    "scr_dyn_invoke.c:scr_dyn_install_function_proto_hook",
    "Function.prototype's object identity for a stored read",
  ],
  [
    "scr_dyn_invoke.c:dyn_inherited_member_hook_install",
    "the inherited-member table the builtin function wrappers read",
  ],
  [
    "scr_dyn_stdlib_prototype.c:scr_dyn_install_date_proto_hook",
    "Date.prototype's object identity for a stored read",
  ],
  [
    "scr_dyn_stdlib_prototype.c:scr_dyn_install_array_buffer_proto_hook",
    "ArrayBuffer.prototype's object identity",
  ],
  [
    "scr_ed25519.c:se_install",
    "the Ed25519 algorithm table (the unit links only when the algorithm is used)",
  ],
  [
    "scr_event_target.c:scr_event_target_install",
    "the abort-listener bridge http.Agent's dial passes to the socket",
  ],
  ["scr_intl.c:scr_intl_i18n_install", "the ICU capability entry (the unit links only with Intl)"],
  [
    "scr_js_wrapper.c:scr_js_wrapper_install_hooks",
    "a primitive wrapper's prototype and message hooks, read before any wrapper exists",
  ],
  ["scr_lib.c:scr_text_huge_pages", "process state only: the text segment's huge-page decision"],
  ["scr_lib.c:scr_uptime_anchor_init", "process state only: the process uptime anchor"],
  ["scr_lib.c:scr_hrtime_timebase_init", "process state only: the Darwin hrtime timebase"],
  [
    "scr_mlkem.c:scr_mlkem_install",
    "the ML-KEM algorithm table (the unit links only when the algorithm is used)",
  ],
  ["scr_node_island_abort.c:nia_install", "the island's AbortSignal twin registration"],
  [
    "scr_node_island_handle.c:nh_install",
    "the island's dynamic handle ops and promise-subscribe entry",
  ],
  [
    "scr_readline.c:scr_readline_install_stream_hooks",
    "the readline unit's stream-bridge hooks: each store is guarded by a weak reference, so a program without the stream unit pays nothing and nothing is dragged in",
  ],
  [
    "scr_readline_tty.c:scr_readline_tty_install_stream_hook",
    "the keypress arm of that bridge, guarded the same way",
  ],
  ["scr_stream_iterator.c:scr_stream_iterator_install", "the stream async-iterator dispatch hook"],
  ["scr_stream_pipe_events.c:scr_stream_pipe_events_install", "the stream pipe-event table"],
  ["scr_symbol.c:scr_sym_event_install", "the symbol registry's event table"],
  ["scr_text_pages.c:scr_text_large_pages", "process state only: the large-page text segment"],
  [
    "scr_urlpattern.c:ws_ops_install",
    "the URLPattern handle ops for a library build that never emits the per-context install call: one table store in the unit that owns the table",
  ],
  [
    "scr_webcrypto.c:scr_wc_install_key_object_hooks",
    "the WebCrypto key-object hooks (the unit links only with WebCrypto)",
  ],
  ["scr_webcrypto_pki.c:sw_install", "the WebCrypto asymmetric-key table"],
  [
    "scr_websocket.c:scr_ws_ops_install",
    "the WebSocket ops table (the unit links only for WebSocket)",
  ],
  [
    "scr_worker.c:scr_worker_reserve_fd_table",
    "process state only: the worker's fd-table reservation",
  ],
]);

const ATTRIBUTE = /__attribute__\s*\(\s*\(\s*constructor\s*\)\s*\)/g;

/** The function a constructor attribute is attached to, and its line. */
function constructorSites(source: string): { fn: string; line: number }[] {
  const sites: { fn: string; line: number }[] = [];
  for (const match of source.matchAll(ATTRIBUTE)) {
    const rest = source.slice(match.index + match[0].length);
    const fn = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(rest);
    sites.push({
      fn: fn?.[1] ?? "<unknown>",
      line: source.slice(0, match.index).split("\n").length,
    });
  }
  return sites;
}

test("runtime constructors are only the allowlisted table stores", () => {
  const offenders: string[] = [];
  const seen = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".c") || file.endsWith(".test.c")) continue;
    for (const site of constructorSites(readFileSync(join(dir, file), "utf8"))) {
      const key = `${file}:${site.fn}`;
      seen.add(key);
      if (!ALLOWED.has(key)) offenders.push(`${file}:${site.line} ${site.fn}`);
    }
  }
  expect(offenders).toEqual([]);
  // A stale entry hides the next constructor in that file: every allowlisted
  // site must still be a constructor site.
  expect([...ALLOWED.keys()].filter((key) => !seen.has(key))).toEqual([]);
});
