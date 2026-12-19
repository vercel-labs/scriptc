/* scriptc runtime — the WebAssembly JavaScript API (scr_wasm.c): the entry
 * points the LLVM backend calls for the wasm.* lib functions. Included by
 * scr_runtime.h, which says where new declarations go. The contract with
 * translated modules, including scr_wasm_registry, is in scr_wasm_abi.h. */
#ifndef SCR_WASM_H
#define SCR_WASM_H

#include "scr_async.h"
#include "scr_dyn.h"
#include "scr_wasm_abi.h"

ScrPromise *scr_wasm_compile(ScrDyn *bytes);
bool scr_wasm_validate(ScrDyn *bytes);
ScrPromise *scr_wasm_instantiate(ScrDyn *source, ScrDyn *imports);
ScrDyn *scr_wasm_module_new(ScrDyn *bytes);
ScrDyn *scr_wasm_instance_new(ScrDyn *module, ScrDyn *imports);
bool scr_wasm_is(const ScrDyn *value, double kind);
ScrDyn *scr_wasm_error_new(double kind, ScrDyn *message, ScrDyn *options);
ScrDyn *scr_wasm_function(double kind);
ScrDyn *scr_wasm_namespace(void);
ScrDyn *scr_wasm_global_view(void);
ScrDyn *scr_wasm_memory_construct(ScrDyn *descriptor);
ScrDyn *scr_wasm_table_construct(ScrDyn *descriptor, ScrDyn *value);
ScrDyn *scr_wasm_global_construct(ScrDyn *descriptor, ScrDyn *value);
ScrDyn *scr_wasm_tag_construct(ScrDyn *descriptor);
ScrDyn *scr_wasm_exception_construct(ScrDyn *tag, ScrDyn *values, ScrDyn *options);
ScrDyn *scr_wasm_new_refusal(double kind);
ScrDyn *scr_wasm_module_imports(ScrDyn *module);
ScrDyn *scr_wasm_module_exports(ScrDyn *module);
ScrDyn *scr_wasm_module_custom_sections(ScrDyn *module, ScrDyn *name);
ScrDyn *scr_wasm_value_of(ScrDyn *value);
#ifdef SCR_WASM_JSPI
/* new WebAssembly.Suspending(fn) and WebAssembly.promising(export), in the
 * stack-switching build of the unit. `reader` is the program's class-thenable
 * reader (or undefined when no program class defines `then`). */
ScrDyn *scr_wasm_suspending_new(ScrDyn *fn, ScrDyn *reader);
/* The program's class-thenable reader (the compiled `value.then` read), owned
 * here: a Suspending built from the constructor value carries no reader of its
 * own, and its import adopts a class instance's inherited `then` through this
 * one. The program registers it once at startup. */
void scr_wasm_set_suspending_reader(ScrDyn *reader);
ScrDyn *scr_wasm_promising(ScrDyn *fn);
/* new WebAssembly.promising(fn): Node's "not a constructor" TypeError. */
ScrDyn *scr_wasm_not_constructor(ScrDyn *arg);
#endif

#endif /* SCR_WASM_H */
