/* The proxy descriptor and set paths, reached through a table that the gated
 * scr_dyn_proxy_ops.c installs at start-up.
 *
 * A proxy value exists only when the program lowers a `new Proxy(...)` to the
 * runtime's construction entry, and the compiler links this unit under the
 * same fact that sees that construction (a static or computed read of the
 * Proxy global included, runtime-features.ts). Without the unit the table
 * stays NULL, the object model's three proxy branches take their refusal
 * path, and the descriptor and set invariants lose their last reference, so
 * a program that cannot create a proxy does not link them.
 *
 * Every other proxy entry point (scr_dyn_proxy_get and the trap trampoline)
 * keeps its direct reference: disables, asserts and the invoke unit read a
 * proxy receiver through them, and they are a small fixed cost.
 */
#ifndef SCR_DYN_PROXY_OPS_H
#define SCR_DYN_PROXY_OPS_H

#include "scr_dyn.h"

typedef struct ScrDynProxyOps {
  /* The [[GetOwnProperty]] answer of a held proxy for a string key. */
  ScrDyn *(*own_descriptor)(const ScrDyn *held, const ScrStr *key);
  /* The same for a property-key node, a string or a symbol. */
  ScrDyn *(*symbol_own_descriptor)(const ScrDyn *proxy, const ScrDyn *key);
  /* [[Set]] through the proxy's handler. */
  void (*set)(ScrDyn *proxy, ScrStr *key, ScrDyn *value);
} ScrDynProxyOps;

/* Defined NULL in scr_json.c, installed by scr_dyn_proxy_ops.c. */
extern const ScrDynProxyOps *scr_dyn_proxy_ops;

/* Fills the table. The program's start-up calls it (emit-module's install
 * arms) before any program code runs; a C fixture that builds a proxy calls it
 * from main the same way. */
void scr_dyn_proxy_install(void);

#endif
