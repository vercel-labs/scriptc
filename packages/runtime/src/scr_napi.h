/* The Node-API (N-API) addon host: process.dlopen's loader and the napi_*
 * C ABI an addon resolves against (scr_napi.c).
 *
 * A compiled program carries no Node, so the runtime itself answers the
 * calls a .node addon makes. Every napi_* symbol is compiled into the
 * executable's dynamic symbol table (only when the program loads an addon:
 * the unit is link-gated on the `napi` feature), and the loader looks up the
 * addon's registration entry in the shared object.
 *
 * The whole surface costs a program nothing until it names process.dlopen:
 * no other unit references this one, no struct layout changes, and the
 * linker exports nothing extra. */
#ifndef SCR_NAPI_H
#define SCR_NAPI_H

#include <stddef.h>

#include "scr_dyn.h"

#if defined(__cplusplus)
extern "C" {
#endif

/* process.dlopen(module, filename[, flags]) — the compiler's libCall entry.
 * `argc` is the source argument count (Node throws ERR_MISSING_ARGS below
 * two), and `flags` is the undefined value when the call passed none (Node's
 * RTLD_LAZY default). Exactly Node 24's observable behavior: the module must
 * have an object `.exports` (the loader fills it in), the filename is
 * ToString'd, flags are ToInt32'd, a failed dlopen throws ERR_DLOPEN_FAILED
 * carrying the platform loader's message, an addon with no Node-API entry
 * throws ERR_DLOPEN_FAILED "Module did not self-register", and an init that
 * returns a different exports value replaces module.exports. A read of
 * `module.filename` that throws answers the load before anything is opened;
 * Node 24 reads the member only after the open, so its constructor and
 * initializer have run by the time that error reaches the caller. */
void scr_process_dlopen(ScrDyn *module, ScrDyn *filename, ScrDyn *flags, double argc);

#ifdef SCR_RC_AUDIT
/* Runtime-test hook: fail the next handle-scope table growth reallocation on
 * the calling thread, so tests can verify scope-push allocation failure paths
 * deterministically under ASan and the reference-count audit. */
void scr_test_fail_next_napi_scope_grow(void);
#endif

#if defined(__cplusplus)
}
#endif

#endif /* SCR_NAPI_H */
