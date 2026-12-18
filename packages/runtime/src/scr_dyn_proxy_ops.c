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
bool scr_dyn_symbol_proxy_define_held(ScrDyn *proxy, ScrDyn *key, ScrDyn *descriptor,
                                      bool *rejected, bool *trap_falsish);
ScrDyn *scr_dyn_proxy_get_receiver_held(const ScrDyn *proxy, const ScrStr *key,
                                        const ScrDyn *receiver);
bool scr_dyn_proxy_has_held(const ScrDyn *proxy, const ScrStr *key);
void scr_dyn_proxy_delete_held(ScrDyn *proxy, const ScrStr *key);
ScrDyn *scr_dyn_proxy_symbol_get_held(const ScrDyn *proxy, const ScrDyn *key, bool optional,
                                      const ScrDyn *receiver);
ScrDyn *scr_dyn_proxy_to_primitive_held(const ScrDyn *proxy, const char *hint);
ScrDyn *scr_dyn_proxy_key_list(const ScrDyn *v);

static const ScrDynProxyOps proxy_ops = {
  .own_descriptor = scr_dyn_proxy_own_descriptor_held,
  .symbol_own_descriptor = scr_dyn_symbol_proxy_own_descriptor,
  .set = scr_dyn_proxy_set,
  .symbol_define = scr_dyn_symbol_proxy_define_held,
  .get_receiver = scr_dyn_proxy_get_receiver_held,
  .has = scr_dyn_proxy_has_held,
  .delete_key = scr_dyn_proxy_delete_held,
  .symbol_get = scr_dyn_proxy_symbol_get_held,
  .to_primitive = scr_dyn_proxy_to_primitive_held,
  .key_list = scr_dyn_proxy_key_list,
};

/* Called from the program's start-up (emit-module's install arms) before any
 * program code runs. */
void scr_dyn_proxy_install(void) {
  scr_dyn_proxy_ops = &proxy_ops;
}
