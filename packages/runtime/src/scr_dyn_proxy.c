/* The Proxy build of the dynamic runtime.
 *
 * `nativeProxy` programs link this object in place of the default
 * `scr_json.o` (runtime-pack-matrix.mjs); it compiles the same source with
 * the Proxy implementation enabled. Every other program keeps canary's
 * `scr_json.o` byte for byte, so Proxy support adds nothing to a binary
 * that never constructs a Proxy.
 */
#define SCR_NATIVE_PROXY 1
#include "scr_json.c"
