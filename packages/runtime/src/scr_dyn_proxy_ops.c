/* Installs the proxy descriptor and set entry points (scr_dyn_proxy_ops.h).
 *
 * The compiler links this unit only for a program that can create a proxy: it
 * lowers every `new Proxy(...)` to the runtime's construction entry and reads
 * the Proxy global statically or through a computed global read. Everything
 * the installed entry points call, the descriptor and set invariants above
 * all, is then reachable only through this table, so a program that cannot
 * create a proxy drops it. */
#include "scr_dyn_proxy_ops.h"

/* Declared in scr_json.c, which keeps the definitions so the object model
 * stays one unit. */
ScrDyn *scr_dyn_proxy_own_descriptor_held(const ScrDyn *value, const ScrStr *key);
ScrDyn *scr_dyn_symbol_proxy_own_descriptor(const ScrDyn *proxy, const ScrDyn *key);
void scr_dyn_proxy_set(ScrDyn *proxy, ScrStr *key, ScrDyn *value);

static const ScrDynProxyOps proxy_ops = {
  .own_descriptor = scr_dyn_proxy_own_descriptor_held,
  .symbol_own_descriptor = scr_dyn_symbol_proxy_own_descriptor,
  .set = scr_dyn_proxy_set,
};

/* Called from the program's start-up (emit-module's install arms) before any
 * program code runs. */
void scr_dyn_proxy_install(void) {
  scr_dyn_proxy_ops = &proxy_ops;
}
