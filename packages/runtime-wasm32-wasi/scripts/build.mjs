import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
process.env.SCRIPTC_RUNTIME_PACK_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.env.SCRIPTC_RUNTIME_PACK_CONFIG = JSON.stringify({
  platform: "wasi",
  // AbortSignal is portable here: scr_abort.c and scr_event_target.c are
  // ordinary optional units of the matrix (their predicates select them for
  // a program that reads an abort signal or an event target). They must not
  // be force-included: the event-target unit installs the optional tables
  // (scr_optional.h) from a constructor, and a constructor is a linker root,
  // so an always-linked copy drags the unit and everything it reaches into
  // every wasm program (001-hello: 69 KiB by feature, 290 KiB force-included,
  // past the compact-release-wasm ceiling).
  runtimeDefines: ["_GNU_SOURCE", "_WASI_EMULATED_SIGNAL", "_WASI_EMULATED_PROCESS_CLOCKS"],
  omitRuntimeSources: ["scr_child.c"],
  omitOptionalSources: [
    "scr_loop_kqueue.c",
    "scr_loop_epoll.c",
    "scr_loop_wsapoll.c",
    "scr_net.c",
    "scr_http.c",
    "scr_http2.c",
    "scr_dgram.c",
    "scr_dns_promises.c",
    // The stub resolver rides the dgram unit's poller and speaks BSD
    // sockets directly, so it follows the dgram unit out of this pack.
    "scr_dns_resolve.c",
    "scr_watch.c",
    "scr_tls_ca.c",
    "scr_tls.c",
    "scr_cipher.c",
    "scr_ecdh.c",
    "scr_dh.c",
    "scr_pki.c",
    "scr_webcrypto_pki.c",
    "scr_ed25519.c",
    "scr_tls_x509.c",
    "scr_webcrypto_aes.c",
    "scr_wasm.c",
    "scr_wasm_streaming.c",
    "scr_fetch.c",
    // A .node addon is a host shared object; wasm32-wasi has no dynamic
    // loader. The compiler refuses process.dlopen for this target.
    "scr_napi.c",
  ],
  omitArchives: ["mbedtls"],
  compiler: "zig",
  compilerArgs: ["cc"],
  archiver: "zig",
  archiverArgs: ["ar"],
  target: {
    name: "wasm32-wasi",
    llvm_triple: "wasm32-unknown-wasi",
    architecture: "wasm32",
    object_format: "wasm",
    minimum_os: "WASI Preview 1",
  },
  targetArgs: ["-target", "wasm32-wasi"],
  compileFlags: [],
  systemLibraries: [
    { name: "wasi-emulated-signal", predicate: true },
    { name: "wasi-emulated-process-clocks", predicate: true },
  ],
});
await import("../../runtime-pack-common/scripts/build.mjs");
