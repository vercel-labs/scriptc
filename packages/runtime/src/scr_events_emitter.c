/* The node:events EventEmitter — the runtime-provided BASE CLASS behind
 * `new EventEmitter()` and `class My extends EventEmitter` (the ScrError
 * precedent: ScrEmitter lays out exactly like a compiler-emitted hierarchy
 * class — rc, vt, then the prefix fields — so user subclasses embed it and
 * every vtable mechanism applies unchanged). This translation unit links
 * ONLY into binaries whose IR touches the emitter surface
 * (moduleUsesEmitter — the scr_events.c gating precedent); emitter-free
 * binaries keep their exact link line. Pure data structure: no event loop,
 * no poller — emits are synchronous calls on the caller's stack, exactly
 * Node's contract.
 *
 * Listener lists are name-keyed buckets in first-registration order
 * (eventNames order; a bucket emptied by removal DROPS, and a later add
 * re-appends — Node deletes the _events key the same way). Entries are
 * small shared heap nodes so an emit's SNAPSHOT and the live list agree on
 * the once-fired flag: Node emits over a copy (a listener removed
 * mid-emit still runs for that emit; one added waits), and a once wrapper
 * skips only when it already FIRED — mid-emit removal of a not-yet-run
 * once listener does not skip it, matching the wrapper's `fired` check.
 *
 * Literal-name dispatch is C-variadic: LLVM emit sites pass borrowed
 * pointers, with scalars stored in call-lived stack slots. A runtime shim
 * reads the listener's parameter prefix and hands it to the emitted
 * adapter, which loads scalars, retains the references the callee owns,
 * and calls the original closure. The frontend's per-event tuple
 * unification is what makes every adapter's reads agree with every emit
 * site's writes. Internal (meta-event) emits reuse the same variadic
 * entry, passing the event NAME as the one argument — meta listeners are
 * fenced to arity <= 1, so no adapter ever reads the listener argument
 * Node would pass second. Listeners registered as checked-dynamic functions
 * keep their checked-dynamic thunk, which untyped emits call with the exact
 * argument vector; an entry can hold both forms, so typed and untyped
 * registrations and emits of one name share one list.
 *
 * The special 'error' event routes through scr_emitter_emit_error: with no
 * 'error' listener the Error payload THROWS through the exception cell
 * (catchable; uncaught exits 1), Node's unhandled-'error' contract.
 *
 * The maxListeners leak warning is emitted once per (emitter, event name)
 * on the next tick, as process.emitWarning delivers it: to the process
 * 'warning' listeners and Node's stderr report, with the once-per-process
 * --trace-warnings hint line. The pid in "(node:pid)" is this process's
 * (it can never equal the oracle's). */
#include "scr_runtime.h"
#include "scr_key.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#include <process.h>
#define SCR_EE_PID() ((long)_getpid())
#else
#include <unistd.h>
#define SCR_EE_PID() ((long)getpid())
#endif

static void scr_ee_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* The symbol unit's half of symbol event names (scr_symbol.h). It installs
 * the table from a constructor, and a symbol-keyed bucket exists only in a
 * program that linked the unit: the NULL arm is a compiler link bug, never
 * a program state. */
static ScrSym *scr_ee_sym_retain(ScrSym *sym) {
  if (!scr_sym_event_ops) scr_trap("scriptc: symbol event names need the symbol runtime unit\n");
  return scr_sym_event_ops->retain(sym);
}

static void scr_ee_sym_release(ScrSym *sym) {
  if (!sym) return; /* a string-keyed bucket */
  if (!scr_sym_event_ops) scr_trap("scriptc: symbol event names need the symbol runtime unit\n");
  scr_sym_event_ops->release(sym);
}

/* "Symbol(desc)" as Node interpolates an event name (+1). */
static ScrStr *scr_ee_sym_text(ScrSym *sym) {
  if (!scr_sym_event_ops) scr_trap("scriptc: symbol event names need the symbol runtime unit\n");
  return scr_sym_event_ops->to_string(sym);
}

/* A name key's symbol, retained (+1); NULL for a string key. A bucket is
 * the symbol's owner for as long as it keys one, so a removal that drops
 * the last listener of the name can release the symbol whose removal the
 * meta event is about to announce; callers hold it across the
 * announcement. */
static ScrSym *scr_ee_sym_hold(ScrStr *name) {
  return scr_str_is_symbol_key(name) ? scr_ee_sym_retain(scr_str_symbol_key_sym(name)) : NULL;
}

/* The symbol itself as a checked-dynamic value (+1): the meta events pass
 * the affected event's name VALUE, and a symbol key names itself, not
 * "Symbol(desc)". */
static ScrDyn *scr_ee_sym_box(ScrSym *sym) {
  if (!scr_sym_event_ops) scr_trap("scriptc: symbol event names need the symbol runtime unit\n");
  return scr_sym_event_ops->box(sym);
}

/* One registered listener. Shared between the live list and emit
 * snapshots via `refs` (never the closure's own rc: the node owns ONE cb
 * reference, released when the last holder lets go). */
typedef struct ScrEeEntry {
  ScrClosure *cb; /* owned by the node — what emit INVOKES */
  /* NULL for direct registrations. A dyn-adapted registration (the JS
   * lane's checked-dynamic listeners) invokes through a compiler-built
   * adapter closure (cb) but keeps the ORIGINAL function here (owned):
   * removeListener/off match it, listenerCount(name, fn) counts it, and
   * listeners()/rawListeners() answer it — Node's identity semantics. */
  ScrClosure *orig;
  ScrEeInvoke inv;
  /* A typed registration's checked-dynamic call thunk over `orig` (the
   * compiler's closure-to-dynamic call adapter), invoked when an untyped
   * emit carries no tuple for the event: the listener's parameters convert
   * from the arguments as given, so the listener runs. NULL on entries
   * whose registration has no such form; unlike `flex_invoke` it does not
   * make the entry a checked-dynamic registration for listener-value and
   * meta-event purposes. */
  ScrDynThunk fallback_invoke;
  /* Checked-dynamic registration (computed names, and every listener
   * registered as a dynamic function value): the original closure and its
   * checked-dynamic thunk, called with the exact argument count of an
   * untyped emit. Holding the closure directly keeps its capture edges
   * visible to cycle collection. An entry may carry both forms: a typed
   * emit calls `inv`, an untyped one calls the thunk with the arguments as
   * given. The descriptor rebuilds the function value for listeners() and
   * the meta events. */
  ScrClosure *flex_cb;
  ScrDynThunk flex_invoke;
  /* The function box's typed message entry (scr_emitter_emit_message). */
  ScrDynMessageListener flex_message;
  const char *flex_sig;
  const char *flex_name;
  uint32_t flex_arity;
  /* The typed-ref recipe the listener's calls bind the emitter as `this`
   * with; NULL for listeners that cannot read `this`. */
  const ScrDynTypedRefRecipe *recv;
  bool once;
  bool fired; /* a once entry that already ran (snapshot skip rule) */
  /* Node's once wrapper, the function rawListeners answers for this entry:
   * a closure named "wrapper" whose `.listener` is the original, and calling
   * it removes the registration and runs the original. +1, NULL until
   * rawListeners asks; a plain entry never gets one. Boxes of it compare
   * equal (they share the closure), and the `.listener` property lives on
   * the closure's own-property table. The wrapper owns the call state its
   * entry would otherwise provide (see scr_ee_once_wrap_thunk), so it keeps
   * working after the registration is removed. */
  ScrClosure *once_wrapper;
  uint32_t refs;
} ScrEeEntry;

/* The once wrapper's captures. TARGET is traced: the collector sees the
 * wrapper→emitter edge and collects the emitter/entry/wrapper cycle. */
enum {
  SCR_EE_ONCE_CAP_TARGET,
  SCR_EE_ONCE_CAP_NAME,
  SCR_EE_ONCE_CAP_LISTENER, /* checked-dynamic function value, traced */
  SCR_EE_ONCE_CAP_RECV,     /* the static typed-ref recipe, or NULL */
  SCR_EE_ONCE_CAP_FIRED,    /* the shared fired flag (bool box) */
  SCR_EE_ONCE_CAPS
};

/* A box payload that is a static, process-lifetime pointer (the emitted
 * receiver recipe). The box carries it and owns nothing. */
static void *scr_ee_static_retain_v(void *p) { return p; }
static void scr_ee_static_release_v(void *p) { (void)p; }

typedef struct ScrEeBucket {
  ScrStr *name; /* owned; a scr_str_symbol_key for a symbol event name */
  /* The symbol a key name stands for (owned), NULL for every string name
   * and for the errorMonitor key: the key's bytes point at it, so the
   * bucket is what keeps the symbol alive while it is registered. */
  ScrSym *sym;
  ScrEeEntry **ls;
  size_t n, cap;
  bool warned; /* leak warning printed for this name already */
  struct ScrEeBucket *next;
} ScrEeBucket;

struct ScrEeReg {
  ScrEeBucket *head; /* singly linked, first-registration order */
  double max;        /* -1 = unset (follows the default), 0 = unlimited */
  /* Node's kShapeMode: set when names were PRE-CREATED (the stream
   * constructors). In shape mode removeListener KEEPS an emptied name's
   * rank (Node writes events[type] = undefined instead of deleting) —
   * only removeAllListeners deletes: the named form drops the one key,
   * the no-argument wipe resets everything and leaves shape mode. */
  bool shape;
  /* NodeEventTarget-style registries (Worker, MessagePort): no
   * newListener/removeListener meta events, and emit passes the single
   * borrowed argument straight through without the 'error' special case.
   * The flag lives here rather than on the emitter so the emitted subclass
   * layout is untouched. */
  bool plain;
  /* Owner-internal observation of empty/nonempty listener transitions. It
   * runs before user meta events and must never invoke script or mutate the
   * emitter. The owner keeps the borrowed context alive with the emitter. */
  void (*observe)(void *context, const ScrStr *name, bool present);
  void *observer_context;
  bool capture;
  const ScrDynTypedRefRecipe *recipe;
};

/* The vtable of BARE `new EventEmitter()` instances; the emitted main()
 * stamps pre/post from the program's preorder numbering (the
 * scr_error_vts precedent). release is the direct teardown below. */
static void scr_emitter_release_direct(void *obj);
SCR_TL ScrVt scr_emitter_vt = {0, 0, &scr_emitter_release_direct};

SCR_TL double scr_emitter_default_max = 10; /* EventEmitter.defaultMaxListeners */

/* Post-registration hook (scr_runtime.h): the stream unit's flow kick.
 * NULL in stream-free builds — behavior byte-identical. */
SCR_TL void (*scr_emitter_on_hook)(ScrEmitter *em, ScrStr *name) = NULL;

/* The worker unit's NodeEventTarget accessor (scr_events_emitter.h). It
 * lives here rather than in scr_event_target.c because a worker-only build
 * links this unit without the EventTarget one. */
SCR_TL const ScrNodeEventTargetOps *scr_node_event_target_ops = NULL;

/* ── entries and buckets ──────────────────────────────────────────────── */

static void scr_ee_entry_unref(ScrEeEntry *e) {
  if (--e->refs > 0) return;
  scr_closure_release(e->cb);
  scr_closure_release(e->orig); /* NULL-tolerant */
  scr_closure_release(e->flex_cb);
  scr_closure_release(e->once_wrapper); /* NULL-tolerant */
  free(e);
}

/* The entry's IDENTITY closure — what Node would see as the listener. */
static ScrClosure *scr_ee_entry_fn(const ScrEeEntry *e) {
  return e->orig ? e->orig : e->cb ? e->cb : e->flex_cb;
}

/* removeListener/off and listenerCount(name, fn) match a once entry by the
 * original listener OR by the wrapper rawListeners handed out: Node's
 * `list === listener || list.listener === listener` covers both spellings. */
static bool scr_ee_entry_matches(const ScrEeEntry *e, ScrClosure *fn) {
  if (scr_closure_identity_equal(scr_ee_entry_fn(e), fn)) return true;
  return e->once_wrapper != NULL && scr_closure_identity_equal(e->once_wrapper, fn);
}

/* A once entry is consumed: the emit path and a direct wrapper call both
 * report it to the wrapper's own fired flag, so whichever came second is a
 * no-op. */
static void scr_ee_once_mark_fired(ScrEeEntry *e) {
  e->fired = true;
  if (e->once_wrapper != NULL) scr_box_set_bool(e->once_wrapper->caps[SCR_EE_ONCE_CAP_FIRED], true);
}

/* Whether a once entry already ran. An emit holds a snapshot of the entry
 * after an earlier listener removes the live registration and calls the
 * saved wrapper: that call marks the wrapper's own flag, not the detached
 * entry's, and Node's snapshot holds the wrapper, whose state is what makes
 * the later call a no-op. Both flags answer the same question. */
static bool scr_ee_entry_consumed(const ScrEeEntry *e) {
  return e->fired ||
         (e->once_wrapper != NULL &&
          scr_box_get_bool(e->once_wrapper->caps[SCR_EE_ONCE_CAP_FIRED]));
}

static ScrEeReg *scr_ee_reg_ensure(ScrEmitter *em) {
  if (!em->reg) {
    em->reg = calloc(1, sizeof *em->reg);
    if (!em->reg) scr_ee_oom();
    em->reg->max = -1;
  }
  return em->reg;
}

/* NodeEventTarget semantics for a registry: no meta events on add/remove.
 * Emit itself is already raw through scr_emitter_emit_flex. */
void scr_emitter_mark_plain(ScrEmitter *em) { scr_ee_reg_ensure(em)->plain = true; }

void scr_emitter_observe(ScrEmitter *em,
                        void (*observe)(void *, const ScrStr *, bool), void *context) {
  ScrEeReg *reg = scr_ee_reg_ensure(em);
  reg->observe = observe;
  reg->observer_context = context;
}

static void scr_ee_observe(ScrEmitter *em, const ScrStr *name, bool present) {
  ScrEeReg *reg = em->reg;
  if (reg->observe) reg->observe(reg->observer_context, name, present);
}

/* events.errorMonitor's registry key. Node keys it by a symbol, so no
 * string event name can reach its listeners: the registry matches this
 * object by identity and never by bytes. The bytes are String(symbol),
 * which the leak warning prints. */
static const struct {
  size_t rc;
  size_t len;
  size_t cap;
  char data[sizeof "Symbol(events.errorMonitor)"];
} scr_ee_error_monitor_lit = {SIZE_MAX, sizeof "Symbol(events.errorMonitor)" - 1,
                              SCR_STR_CAP_WORD(sizeof "Symbol(events.errorMonitor)" - 1, 0, 1),
                              "Symbol(events.errorMonitor)"};
#define SCR_EE_ERROR_MONITOR ((ScrStr *)&scr_ee_error_monitor_lit)

ScrStr *scr_emitter_error_monitor(void) { return SCR_EE_ERROR_MONITOR; }

static bool scr_ee_is_error_monitor(const ScrStr *name) { return name == SCR_EE_ERROR_MONITOR; }

ScrStr *scr_emitter_symbol_name(ScrSym *sym) { return scr_str_symbol_key(sym); }

/* An untyped event name as the registry key: ToPropertyKey, which is the
 * symbol itself (Node's listener table holds the symbol), and otherwise
 * the value's string form. An object reaches that form through its own or
 * inherited toString/valueOf, so those run here: their throw propagates,
 * and an object that answers no primitive throws the spec's TypeError. A
 * typed reference converts through its string view. +1, or NULL with the
 * exception pending. */
ScrStr *scr_emitter_name_dyn(const ScrDyn *name) {
  if (name->kind == SCR_DYN_SYMBOL) {
    if (!scr_sym_event_ops) scr_trap("scriptc: symbol event names need the symbol runtime unit\n");
    return scr_str_symbol_key(name->v.symbol.value);
  }
  return scr_dyn_string_coerce_js(name);
}

/* The bucket of a STRING event name (the errorMonitor and symbol-key
 * buckets never match: their lengths are not a string's). */
static ScrEeBucket *scr_ee_bucket_find(ScrEeReg *reg, const char *name, size_t len) {
  if (!reg) return NULL;
  for (ScrEeBucket *b = reg->head; b; b = b->next) {
    if (b->name->len == len && !scr_ee_is_error_monitor(b->name) && !scr_str_is_symbol_key(b->name) &&
        memcmp(b->name->data, name, len) == 0)
      return b;
  }
  return NULL;
}

/* The bucket of a registry key: a string name, the errorMonitor key, or a
 * symbol's key (which matches any key of the SAME symbol — Node's property
 * key identity). */
static ScrEeBucket *scr_ee_bucket_of(ScrEeReg *reg, const ScrStr *name) {
  if (!reg) return NULL;
  if (scr_str_is_symbol_key(name)) {
    ScrSym *sym = scr_str_symbol_key_sym(name);
    for (ScrEeBucket *b = reg->head; b; b = b->next) {
      if (b->sym == sym) return b;
    }
    return NULL;
  }
  if (!scr_ee_is_error_monitor(name)) return scr_ee_bucket_find(reg, name->data, name->len);
  for (ScrEeBucket *b = reg->head; b; b = b->next) {
    if (b->name == name) return b;
  }
  return NULL;
}

static ScrEeBucket *scr_ee_bucket_ensure(ScrEeReg *reg, ScrStr *name) {
  ScrEeBucket *b = scr_ee_bucket_of(reg, name);
  if (b) return b;
  b = calloc(1, sizeof *b);
  if (!b) scr_ee_oom();
  b->name = scr_str_retain(name);
  if (scr_str_is_symbol_key(name)) b->sym = scr_ee_sym_retain(scr_str_symbol_key_sym(name));
  /* Append: bucket order IS eventNames() order. */
  ScrEeBucket **link = &reg->head;
  while (*link) link = &(*link)->next;
  *link = b;
  return b;
}

/* Reserve a name's first-registration RANK without any listener: Node's
 * stream classes pre-create their known _events keys (a V8 shape
 * optimization eventNames() order observes — 'error'/'data'/... list
 * before user events added earlier). An empty bucket is ABSENT for every
 * read (n == 0 everywhere); the first add fills it in place, and a bucket
 * emptied by removal still drops — Node deleting the key. */
void scr_emitter_reserve(ScrEmitter *em, const char *name) {
  ScrEeReg *reg = scr_ee_reg_ensure(em);
  reg->shape = true;
  if (scr_ee_bucket_find(reg, name, strlen(name))) return;
  ScrStr *n = scr_str_new(name, strlen(name));
  scr_ee_bucket_ensure(reg, n);
  scr_str_release(n);
}

/* Drops an emptied bucket from the list (Node deletes the _events key; a
 * later add re-appends at the end). */
static void scr_ee_bucket_drop(ScrEeReg *reg, ScrEeBucket *b) {
  ScrEeBucket **link = &reg->head;
  while (*link != b) link = &(*link)->next;
  *link = b->next;
  scr_str_release(b->name);
  scr_ee_sym_release(b->sym);
  free(b->ls);
  free(b);
}

static bool scr_ee_has(ScrEeReg *reg, const char *name) {
  ScrEeBucket *b = scr_ee_bucket_find(reg, name, strlen(name));
  return b != NULL && b->n > 0;
}

/* ── the emitter object (hierarchy prefix helpers) ────────────────────── */

/* rc-0 teardown of the registry: releases EVERYTHING (closures included)
 * and frees the storage. The emitted subclass DIRECT releases call this
 * for their embedded prefix, exactly like a string field's release. */
void scr_emitter_reg_drop(ScrEeReg *reg) {
  if (!reg) return;
  ScrEeBucket *b = reg->head;
  while (b) {
    ScrEeBucket *next = b->next;
    for (size_t i = 0; i < b->n; i++) scr_ee_entry_unref(b->ls[i]);
    scr_str_release(b->name);
    scr_ee_sym_release(b->sym);
    free(b->ls);
    free(b);
    b = next;
  }
  free(reg);
}

/* Collector trace: every entry's direct, adapter, or flex closure is a
 * cycle-headered child. Bucket names are acyclic strings. */
void scr_emitter_reg_trace(ScrEeReg *reg, ScrTraceVisit visit, void *ctx) {
  if (!reg) return;
  for (ScrEeBucket *b = reg->head; b; b = b->next) {
    for (size_t i = 0; i < b->n; i++) {
      if (b->ls[i]->cb) visit(b->ls[i]->cb, ctx);
      if (b->ls[i]->orig) visit(b->ls[i]->orig, ctx);
      if (b->ls[i]->flex_cb) visit(b->ls[i]->flex_cb, ctx);
      if (b->ls[i]->once_wrapper) visit(b->ls[i]->once_wrapper, ctx);
    }
  }
}

/* Collector teardown: the complement of the trace — releases the names,
 * frees vectors/entries/registry, but NOT the closures (traced edges were
 * already accounted by the collector). */
void scr_emitter_reg_gcfree(ScrEeReg *reg) {
  if (!reg) return;
  ScrEeBucket *b = reg->head;
  while (b) {
    ScrEeBucket *next = b->next;
    for (size_t i = 0; i < b->n; i++) {
      ScrEeEntry *e = b->ls[i];
      if (--e->refs == 0) free(e);
    }
    scr_str_release(b->name);
    scr_ee_sym_release(b->sym);
    free(b->ls);
    free(b);
    b = next;
  }
  free(reg);
}

void scr_emitter_trace(void *obj, ScrTraceVisit visit, void *ctx) {
  scr_emitter_reg_trace(((ScrEmitter *)obj)->reg, visit, ctx);
}

static void scr_emitter_gcfree(void *obj) {
  scr_emitter_reg_gcfree(((ScrEmitter *)obj)->reg);
  scr_obj_free_note();
  scr_cyc_free(obj);
}

static void scr_emitter_release_direct(void *obj) {
  ScrEmitter *em = obj;
  if (--em->rc == 0) {
    scr_cyc_dead(em);
    scr_emitter_reg_drop(em->reg);
    scr_obj_free_note();
    scr_cyc_free(em);
  } else {
    scr_cyc_released(em); /* possible cycle root; may collect */
  }
}

ScrEmitter *scr_emitter_new(void) {
  /* Always collector-headered: the registry holds closures, so the
   * emitter hierarchy is unconditionally cycle-capable (the canonical
   * capture cycle is `e.on('x', () => e.emit(...))`). */
  static ScrCycType cyc_type = { &scr_emitter_trace, &scr_emitter_gcfree, SCR_CYC_KIND_EMITTER };
  ScrEmitter *em = scr_cyc_alloc(sizeof *em, &cyc_type);
  em->rc = 1;
  em->vt = &scr_emitter_vt;
  em->reg = NULL;
  em->cls = "EventEmitter";
  scr_obj_alloc_note();
  return em;
}

/* x.constructor.name of an emitter, a stream, or an instance of an emitted
 * subclass: the class name every allocation stamps (EventEmitter,
 * Readable, ReadStream, Gzip, Socket, the program class's name). +1. */
ScrStr *scr_emitter_class_name(const ScrEmitter *em) {
  return scr_str_new(em->cls, strlen(em->cls));
}

/* super() into the emitter prefix of an emitted subclass: the allocation
 * already zeroed reg and stamped the concrete class's display name, so
 * construction has nothing left to do — the call exists so the super()
 * statement lowers to a real site (and may grow options later). */
static void scr_ee_capture_init(ScrEmitter *em, const ScrDynTypedRefRecipe *recipe,
                                const ScrDyn *options);
void scr_emitter_init(void *obj) { scr_ee_capture_init(obj, NULL, NULL); }

ScrEmitter *scr_emitter_retain(ScrEmitter *em) {
  if (em && em->rc != SIZE_MAX) {
    em->rc++;
  }
  return em;
}

void scr_emitter_release(ScrEmitter *em) {
  if (!em || em->rc == SIZE_MAX) return;
  em->vt->release(em); /* the DYNAMIC class's teardown */
}

void *scr_emitter_retain_v(void *em) { return scr_emitter_retain(em); }
void scr_emitter_release_v(void *em) { scr_emitter_release(em); }

SCR_TL bool scr_emitter_capture_default = false;

bool scr_emitter_capture_get(void) { return scr_emitter_capture_default; }

void scr_emitter_capture_set_chk(const ScrDyn *value, const ScrStr *name) {
  if (value->kind == SCR_DYN_BOOL) {
    scr_emitter_capture_default = value->v.b;
    return;
  }
  scr_dyn_prop_type_fail(name->data, "of type boolean", value);
}

static bool scr_ee_object_like(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_FUNC:
  case SCR_DYN_PROXY:
  case SCR_DYN_TYPED_REF:
  case SCR_DYN_PROMISE:
  case SCR_DYN_HANDLE:
    return true;
  default:
    return false;
  }
}

static ScrDyn *scr_ee_read_member(const ScrDyn *value, const char *name, size_t len) {
  if (!scr_ee_object_like(value)) return scr_dyn_retain(scr_dyn_undefined());
  ScrStr *text = scr_str_new(name, len);
  ScrDyn *key = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *read = scr_dyn_reflect_get((ScrDyn *)value, key, (ScrDyn *)value);
  scr_dyn_release(key);
  if (!read && !scr_exc_pending()) read = scr_dyn_retain(scr_dyn_undefined());
  return read;
}

static bool scr_ee_capture_option(const ScrDyn *options, bool *asked) {
  *asked = false;
  if (!options || options->kind == SCR_DYN_UNDEF || options->kind == SCR_DYN_NULL) return false;
  ScrDyn *first = scr_ee_read_member(options, "captureRejections",
                                     sizeof "captureRejections" - 1);
  if (!first) return false;
  bool truthy = scr_dyn_truthy(first);
  scr_dyn_release(first);
  if (!truthy) return false;
  *asked = true;
  ScrDyn *second = scr_ee_read_member(options, "captureRejections",
                                      sizeof "captureRejections" - 1);
  if (!second) return false;
  if (second->kind != SCR_DYN_BOOL) {
    scr_dyn_prop_type_fail("options.captureRejections", "of type boolean", second);
    scr_dyn_release(second);
    return false;
  }
  scr_dyn_release(second);
  ScrDyn *third = scr_ee_read_member(options, "captureRejections",
                                     sizeof "captureRejections" - 1);
  if (!third) return false;
  bool on = scr_dyn_truthy(third);
  scr_dyn_release(third);
  return on;
}

static void scr_ee_capture_init(ScrEmitter *em, const ScrDynTypedRefRecipe *recipe,
                                const ScrDyn *options) {
  bool asked = false;
  bool on = scr_ee_capture_option(options, &asked);
  if (scr_exc_pending()) return;
  if (!asked) on = scr_emitter_capture_default;
  if (!on && !recipe) return;
  ScrEeReg *reg = scr_ee_reg_ensure(em);
  if (on) reg->capture = true;
  reg->recipe = recipe;
}

ScrEmitter *scr_emitter_new_opts(const ScrDynTypedRefRecipe *recipe, const ScrDyn *options) {
  ScrEmitter *em = scr_emitter_new();
  scr_ee_capture_init(em, recipe, options);
  if (scr_exc_pending()) {
    scr_emitter_release(em);
    return NULL;
  }
  return em;
}

void scr_emitter_init_opts(void *obj, const ScrDynTypedRefRecipe *recipe, const ScrDyn *options) {
  scr_ee_capture_init(obj, recipe, options);
}

bool scr_emitter_capture_armed(const ScrEmitter *em) {
  return em && em->reg && em->reg->capture;
}

/* ── the meta events ('newListener' / 'removeListener') ──────────────── */

static bool scr_ee_emit_va(ScrEmitter *em, ScrStr *name, ...);
static bool scr_ee_emit_mixed_va(ScrEmitter *em, ScrStr *name, ScrDyn *const *args, size_t argc,
                                 int typed, ...);

static void scr_ee_symbol_name_fence(const char *what) {
  char message[160];
  snprintf(message, sizeof message, "%s with a symbol event name is not supported yet", what);
  {
    ScrStr *refused = scr_str_new(message, strlen(message));
    scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020");
    scr_str_release(refused);
  }
}

/* Whether any entry of the bucket was registered as a checked-dynamic
 * function (it can take the untyped argument vector). */
static bool scr_ee_bucket_has_flex(const ScrEeBucket *b) {
  for (size_t i = 0; b && i < b->n; i++) {
    if (b->ls[i]->flex_invoke) return true;
  }
  return false;
}

/* Whether every entry of the bucket can take the untyped argument vector:
 * a name with no single typed representation (a symbol) reaches listeners
 * only through that form. */
static bool scr_ee_bucket_all_flex(const ScrEeBucket *b) {
  if (!b || b->n == 0) return false;
  for (size_t i = 0; i < b->n; i++) {
    if (!b->ls[i]->flex_invoke) return false;
  }
  return true;
}

/* The checked-dynamic function value of a dynamically registered entry
 * (+1), or NULL for a typed listener. Identity lives in the closure, so the
 * rebuilt box compares equal to the value that was registered. */
static ScrDyn *scr_ee_entry_dyn(const ScrEeEntry *e) {
  if (e->flex_invoke)
    return scr_dyn_new_func(scr_closure_retain(e->flex_cb), e->flex_invoke, e->flex_arity,
                            e->flex_sig, e->flex_name);
  /* A typed registration answers the same function through its checked-
   * dynamic call adapter (the listener's parameters convert from the
   * arguments as given), so a bucket of mixed registrations can be read
   * through the untyped lane Node's JavaScript sees. */
  if (e->fallback_invoke)
    return scr_dyn_new_func(scr_closure_retain(scr_ee_entry_fn(e)), e->fallback_invoke, 0, "()",
                            "");
  return NULL;
}

/* A meta event with a listener registered as a checked-dynamic function:
 * the untyped argument vector — the affected event's name and, when it was
 * registered dynamically, the listener (`fn`, borrowed, may be NULL) —
 * beside the typed one-name tuple. False when no such listener exists (the
 * caller emits the typed tuple alone). */
static bool scr_ee_dyn_emit_meta(ScrEmitter *em, ScrStr *meta, ScrStr *name, ScrDyn *name_value,
                                 const ScrDyn *fn) {
  if (!scr_ee_bucket_has_flex(scr_ee_bucket_of(em->reg, meta))) return false;
  ScrDyn *args[2] = { name_value, (ScrDyn *)fn };
  /* `name` is the typed one-string tuple's argument; a symbol name has
   * none, and then only the checked-dynamic vector is emitted. */
  if (name) scr_ee_emit_mixed_va(em, meta, args, fn ? 2 : 1, 1, name);
  else scr_ee_emit_mixed_va(em, meta, args, fn ? 2 : 1, 0);
  return true;
}

/* The function value of a listener about to be removed, for checked-
 * dynamic 'removeListener' listeners (+1), or NULL. */
static ScrDyn *scr_ee_dyn_removed(ScrEmitter *em, const ScrEeEntry *e) {
  if (!scr_ee_bucket_has_flex(scr_ee_bucket_find(em->reg, "removeListener", 14))) return NULL;
  return scr_ee_entry_dyn(e);
}

/* The checked-dynamic half of the registry, installed by the first
 * registration through an untyped value (scr_emitter_on_any): only such
 * listeners take the meta events' untyped argument vector, so programs
 * without untyped emitter calls never reach, or link, this half. */
struct ScrEeDynOps {
  bool (*emit_meta)(ScrEmitter *em, ScrStr *meta, ScrStr *name, ScrDyn *name_value,
                    const ScrDyn *fn);
  ScrDyn *(*removed)(ScrEmitter *em, const struct ScrEeEntry *e);
};
static const ScrEeDynOps scr_ee_dyn_ops = { &scr_ee_dyn_emit_meta, &scr_ee_dyn_removed };
/* External linkage on purpose: the optimizer must not prove the hook's
 * value from this unit's stores and inline the dynamic half back in. */
SCR_TL const ScrEeDynOps *scr_ee_dyn = NULL;

/* Fires a meta event with the affected event's NAME as the argument.
 * Typed meta listeners are fenced to arity <= 1; listeners registered as
 * checked-dynamic functions also receive the listener Node passes second
 * when it was itself registered dynamically (`fn`, borrowed, may be NULL). */
static void scr_ee_emit_meta(ScrEmitter *em, const char *meta, ScrStr *name, const ScrDyn *fn) {
  if (!em->reg || em->reg->plain) return;
  if (!scr_ee_has(em->reg, meta)) return;
  /* Node passes the affected event's name VALUE, and a symbol-keyed event's
   * name is a symbol — which the typed one-string tuple cannot carry, so
   * such a name is delivered only through the checked-dynamic vector, and
   * only when every listener of the meta event takes that form (a listener
   * registered from JavaScript registers through the adapter, which does). */
  if (scr_ee_is_error_monitor(name)) {
    scr_ee_symbol_name_fence(meta);
    return;
  }
  ScrStr *m = scr_str_new(meta, strlen(meta));
  ScrStr *typed_name = name;
  ScrDyn *name_value;
  if (scr_str_is_symbol_key(name)) {
    ScrEeBucket *b = scr_ee_bucket_of(em->reg, m);
    if (!scr_ee_dyn || !scr_ee_bucket_all_flex(b)) {
      scr_str_release(m);
      scr_ee_symbol_name_fence(meta);
      return;
    }
    name_value = scr_ee_sym_box(scr_str_symbol_key_sym(name));
    typed_name = NULL;
  } else {
    name_value = scr_dyn_new_str(name);
  }
  if (!scr_ee_dyn || !scr_ee_dyn->emit_meta(em, m, typed_name, name_value, fn))
    scr_ee_emit_va(em, m, name);
  scr_dyn_release(name_value);
  scr_str_release(m);
}

/* ── add / remove ─────────────────────────────────────────────────────── */

static ScrDyn *scr_ee_name_value(const ScrEeBucket *b);

/* ── the warning's emitter value ──────────────────────────────────────── */

/* The leak warning's `emitter` property is a live typed reference over the
 * runtime emitter. Its view is the checked-dynamic property bag an emitter
 * carries — empty here, since only compiled emitters have one (the
 * compiler's own boxing of an EventEmitter materializes an empty object
 * the same way) — so reading a member answers undefined instead of failing
 * as a class view that cannot be built. */
static ScrDyn *scr_ee_warning_materialize(void *ptr) {
  (void)ptr;
  return scr_dyn_new_obj();
}

static bool scr_ee_warning_capsule(const ScrDyn *d) {
  return d && d->kind == SCR_DYN_TYPED_REF &&
         d->v.typed_ref.materialize == &scr_ee_warning_materialize;
}

/* EventEmitter's own instance members through that capsule, answered over
 * the native registry with the entries the compiler's untyped-emitter
 * dispatch uses (its introspection and registration families). A member a
 * compiled subclass declares itself is not part of this surface: the
 * capsule is built by the runtime, which holds no name-to-class dispatch
 * the program's call site would accept for it. */
static bool scr_ee_ref_invoke(ScrDyn *d, const char *method, ScrDyn *const *args, size_t argc,
                              const char *what, ScrDyn **out) {
  (void)what;
  if (!scr_ee_warning_capsule(d)) return false;
  ScrEmitter *em = d->v.typed_ref.ptr;
  /* The name-taking members key the value the way the table does. */
  const bool registering = strcmp(method, "on") == 0 || strcmp(method, "addListener") == 0 ||
                           strcmp(method, "once") == 0 ||
                           strcmp(method, "prependListener") == 0 ||
                           strcmp(method, "prependOnceListener") == 0;
  const bool removing = strcmp(method, "off") == 0 || strcmp(method, "removeListener") == 0;
  if (registering || removing) {
    /* The listener argument is checked before the name converts, as the
     * registry's own entries do: a missing listener is the undefined the
     * source omitted, and its TypeError wins over a name that would throw. */
    ScrDyn *listener = argc >= 2 ? args[1] : scr_dyn_undefined();
    scr_emitter_check_listener(listener);
    if (argc < 2 || scr_exc_pending()) {
      *out = scr_dyn_retain(scr_dyn_undefined());
      return true;
    }
    ScrStr *name = scr_emitter_name_dyn(args[0]);
    if (!name) {
      *out = scr_dyn_retain(scr_dyn_undefined());
      return true;
    }
    ScrEmitter *result =
        registering ? scr_emitter_on_any(em, name, listener,
                                         strcmp(method, "once") == 0 ||
                                             strcmp(method, "prependOnceListener") == 0,
                                         strncmp(method, "prepend", 7) == 0)
                    : scr_emitter_off_dyn(em, name, listener);
    scr_str_release(name);
    scr_emitter_release(result);
    /* `return this`: the value the member was called on. */
    *out = scr_dyn_retain(d);
    return true;
  }
  if (strcmp(method, "emit") == 0) {
    /* An omitted name is the key "undefined", as Node's table has it. */
    ScrStr *name = argc >= 1 ? scr_emitter_name_dyn(args[0]) : scr_str_new("undefined", 9);
    if (!name) {
      *out = scr_dyn_retain(scr_dyn_undefined());
      return true;
    }
    bool fired = scr_emitter_emit_any(em, name, argc >= 1 ? args + 1 : args,
                                      argc >= 1 ? argc - 1 : (size_t)0);
    scr_str_release(name);
    *out = scr_dyn_new_bool(fired);
    return true;
  }
  if (strcmp(method, "eventNames") == 0) {
    *out = scr_emitter_event_names(em);
    return true;
  }
  if (strcmp(method, "getMaxListeners") == 0) {
    *out = scr_dyn_new_num(scr_emitter_get_max(em));
    return true;
  }
  if (strcmp(method, "setMaxListeners") == 0) {
    ScrEmitter *result = scr_emitter_set_max_chk(em, argc >= 1 ? args[0] : scr_dyn_undefined());
    scr_emitter_release(result);
    *out = scr_dyn_retain(d);
    return true;
  }
  if (strcmp(method, "removeAllListeners") == 0) {
    ScrEmitter *result;
    if (argc >= 1) {
      ScrStr *name = scr_emitter_name_dyn(args[0]);
      if (!name) {
        *out = scr_dyn_retain(scr_dyn_undefined());
        return true;
      }
      result = scr_emitter_remove_all(em, name, false);
      scr_str_release(name);
    } else {
      ScrStr *all = scr_str_new("", 0);
      result = scr_emitter_remove_all(em, all, true);
      scr_str_release(all);
    }
    scr_emitter_release(result);
    *out = scr_dyn_retain(d);
    return true;
  }
  if (strcmp(method, "listeners") == 0 || strcmp(method, "rawListeners") == 0 ||
      strcmp(method, "listenerCount") == 0) {
    /* An omitted name is the key "undefined", as Node's table has it. */
    ScrStr *name = argc >= 1 ? scr_emitter_name_dyn(args[0]) : scr_str_new("undefined", 9);
    if (!name) {
      *out = scr_dyn_retain(scr_dyn_undefined());
      return true;
    }
    if (strcmp(method, "listenerCount") != 0) {
      *out = strcmp(method, "rawListeners") == 0 ? scr_emitter_raw_listeners_dyn(em, name)
                                                 : scr_emitter_listeners_dyn(em, name);
    } else {
      double count = argc >= 2 ? scr_emitter_listener_count_dyn(em, name, args[1])
                               : scr_emitter_listener_count(em, name);
      *out = scr_dyn_new_num(count);
    }
    scr_str_release(name);
    return true;
  }
  return false;
}

static const ScrEmitterRefHooks scr_ee_ref_hooks = { .invoke = scr_ee_ref_invoke };

/* process.emitWarning's next-tick delivery of the leak warning: to the
 * 'warning' listeners and the default report when the process-warning
 * unit is linked, otherwise the default report alone. */
static void scr_ee_warn_tick(ScrClosure *self) {
  ScrStr *message = (ScrStr *)scr_box_get_ref(self->caps[0]);
  ScrDyn *type = (ScrDyn *)scr_box_get_ref(self->caps[1]);
  double count = scr_box_get_f64(self->caps[2]);
  ScrEmitter *em = (ScrEmitter *)scr_box_get_ref(self->caps[3]);
  if (scr_warning_leak_hook) {
    /* The warning carries the emitter itself, so it crosses as an
     * identity-bearing value: a typed reference over the emitter object
     * answers the same address the program's own boxing of the emitter
     * does. The key names the base class the value reports, which is what
     * `instanceof EventEmitter` and the base-class dispatch test; the
     * member dispatch above serves the value's own EventEmitter surface.
     * Capsules for one emitter are interned, so every delivery sees one
     * value. */
    static const char key[] = "object:%EventEmitter";
    scr_emitter_ref_hooks = &scr_ee_ref_hooks;
    ScrDyn *view = scr_dyn_new_typed_ref(em, scr_emitter_retain_v, scr_emitter_release_v, key,
                                         sizeof key - 1, scr_ee_warning_materialize, NULL);
    scr_warning_leak_hook(type, count, view, message);
    scr_dyn_release(view);
  } else if (scr_warning_emit_hook) {
    scr_warning_emit_hook("MaxListenersExceededWarning", NULL, message);
  } else {
    scr_stdout_settle();
    fflush(stdout);
    fprintf(stderr, "(node:%ld) MaxListenersExceededWarning: %.*s\n", SCR_EE_PID(),
            (int)message->len, message->data);
    if (!scr_warning_trace_hint_shown) {
      scr_warning_trace_hint_shown = true;
      fputs("(Use `node --trace-warnings ...` to show where the warning was created)\n", stderr);
    }
  }
  scr_str_release(message);
  scr_dyn_release(type);
  scr_emitter_release(em);
}

/* An event name as Node interpolates it in a message: the name's bytes, or
 * "Symbol(desc)" for a symbol key (a symbol key's len is SIZE_MAX, so its
 * bytes never print). */
static void scr_ee_jb_put_name(ScrJsonBuf *text, const ScrStr *name) {
  if (!scr_str_is_symbol_key(name)) {
    scr_jb_write(text, name->data, name->len);
    return;
  }
  ScrStr *shown = scr_ee_sym_text(scr_str_symbol_key_sym(name));
  scr_jb_write(text, shown->data, shown->len);
  scr_str_release(shown);
}

static void scr_ee_warn_maybe(ScrEmitter *em, ScrEeBucket *b, const ScrDyn *name_value) {
  ScrEeReg *reg = em->reg;
  double max = reg->max >= 0 ? reg->max : scr_emitter_default_max;
  if (b->warned || max <= 0 || (double)b->n <= max) return;
  b->warned = true;
  /* Node's message, except the pid, which is this process's. Node emits
   * the warning through process.emitWarning, which delivers it on the next
   * tick. */
  char count[32], limit[32];
  snprintf(count, sizeof count, "%zu", b->n);
  snprintf(limit, sizeof limit, "%g", max);
  ScrJsonBuf text;
  scr_jb_init(&text);
  scr_jb_puts(&text, "Possible EventEmitter memory leak detected. ");
  scr_jb_puts(&text, count);
  scr_jb_putc(&text, ' ');
  /* Node interpolates the event name: a symbol prints as Symbol(desc). */
  scr_ee_jb_put_name(&text, b->name);
  scr_jb_puts(&text, " listeners added to [");
  scr_jb_puts(&text, em->cls);
  scr_jb_puts(&text, "]. MaxListeners is ");
  scr_jb_puts(&text, limit);
  scr_jb_puts(&text, ". Use emitter.setMaxListeners() to increase limit");
  /* The tick carries the report's message, the event name VALUE (the
   * warning's `type`), the count and the emitter, which it keeps alive
   * until delivery. */
  ScrClosure *tick = scr_closure_new((void *)&scr_ee_warn_tick, 4);
  ScrBox *box = scr_box_new(SCR_BOX_STR);
  scr_box_set_ref(box, scr_jb_finish(&text));
  tick->caps[0] = box;
  ScrBox *type = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  /* Node's warning carries the name ARGUMENT: `on(null)` warns with
   * `type: null` although the registry key is the string "null". */
  scr_box_set_ref(type, name_value ? scr_dyn_retain((ScrDyn *)name_value) : scr_ee_name_value(b));
  tick->caps[1] = type;
  ScrBox *tally = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(tally, (double)b->n);
  tick->caps[2] = tally;
  ScrBox *owner = scr_box_new_obj(scr_emitter_retain_v, scr_emitter_release_v, &scr_emitter_trace);
  scr_box_set_ref(owner, scr_emitter_retain(em)); /* set_ref adopts */
  tick->caps[3] = owner;
  scr_next_tick(tick);
}

/* Registers a listener. cb and orig MOVE in; name is borrowed. Returns em
 * +1 (the `return this` chaining value). 'newListener' fires BEFORE the
 * add, like Node. A listener throw inside the meta emit leaves the
 * exception pending; the add still happens (Node's addListener has no
 * try). `dyn` is the listener the meta events announce; `flex` is the
 * callable an untyped emit invokes — the listener itself, or a function
 * value over an adapter that binds the receiver, for a stream. Both are
 * borrowed; non-function values carry no checked-dynamic half. */
static ScrEmitter *scr_ee_add(ScrEmitter *em, ScrStr *name, ScrClosure *cb /*moves*/,
                              ScrClosure *orig /*moves; may be NULL*/,
                              ScrEeInvoke inv, const ScrDyn *dyn /*borrowed; may be NULL*/,
                              const ScrDyn *flex /*borrowed; may be NULL*/,
                              ScrDynThunk fallback /*may be NULL*/, bool once, bool prepend,
                              const ScrDynTypedRefRecipe *recv,
                              const ScrDyn *name_value /*borrowed; may be NULL*/) {
  if (dyn && dyn->kind != SCR_DYN_FUNC) dyn = NULL;
  if (flex && flex->kind != SCR_DYN_FUNC) flex = NULL;
  scr_ee_reg_ensure(em);
  scr_ee_emit_meta(em, "newListener", name, dyn);
  ScrEeBucket *b = scr_ee_bucket_ensure(em->reg, name);
  ScrEeEntry *e = calloc(1, sizeof *e);
  if (!e) scr_ee_oom();
  e->cb = cb;
  e->orig = orig;
  e->inv = inv;
  e->fallback_invoke = fallback;
  if (flex) {
    e->flex_cb = scr_closure_retain(flex->v.fn.clo);
    e->flex_invoke = flex->v.fn.thunk;
    e->flex_message = flex->v.fn.message;
    e->flex_sig = flex->v.fn.sig;
    e->flex_name = flex->v.fn.name;
    e->flex_arity = flex->v.fn.arity;
  }
  e->recv = recv;
  e->once = once;
  e->refs = 1;
  if (b->n == b->cap) {
    b->cap = b->cap ? b->cap * 2 : 2;
    b->ls = realloc(b->ls, b->cap * sizeof *b->ls);
    if (!b->ls) scr_ee_oom();
  }
  if (prepend) {
    memmove(b->ls + 1, b->ls, b->n * sizeof *b->ls);
    b->ls[0] = e;
  } else {
    b->ls[b->n] = e;
  }
  b->n++;
  if (b->n == 1) scr_ee_observe(em, name, true);
  scr_ee_warn_maybe(em, b, name_value);
  if (scr_emitter_on_hook != NULL) scr_emitter_on_hook(em, name);
  return scr_emitter_retain(em);
}

ScrEmitter *scr_emitter_on(ScrEmitter *em, ScrStr *name, ScrClosure *cb /*moves*/,
                            ScrEeInvoke inv, bool once, bool prepend) {
  return scr_ee_add(em, name, cb, NULL, inv, NULL, NULL, NULL, once, prepend, NULL, NULL);
}

/* events.once(emitter, name): a pending promise of the event's arguments
 * as an array. Two one-shot typed listeners share the state below: the
 * event's, which fulfills with the array its compiler-built boxer makes,
 * and (unless the event is 'error') an 'error' listener, which rejects with
 * the error. Whichever fires first settles the promise and removes the
 * other, like Node. The emitter and the two closures are weak here: the
 * closures live in the emitter's listener entries, so neither can outlive
 * it, and holding them strongly would cycle through the entries. Each
 * closure's caps[0] is its boxer and caps[1] the shared state. */
static void scr_ee_unadd(ScrEmitter *em, ScrStr *name, ScrClosure *cb);

typedef struct ScrEeOnce {
  size_t rc;
  ScrPromise *promise;
  ScrEmitter *em;
  ScrStr *name;
  ScrClosure *event_cb;
  ScrClosure *error_cb;
  bool settled;
} ScrEeOnce;

static void *scr_ee_once_retain(void *p) {
  ((ScrEeOnce *)p)->rc++;
  return p;
}

static void scr_ee_once_release(void *p) {
  ScrEeOnce *st = p;
  if (--st->rc > 0) return;
  scr_promise_release(st->promise);
  scr_str_release(st->name);
  free(st);
}

static ScrClosure *scr_ee_once_closure(void *adapter, ScrClosure *boxer, ScrEeOnce *st) {
  ScrClosure *c = scr_closure_new(adapter, 2);
  ScrBox *bx = scr_box_new(SCR_BOX_FUNC);
  scr_box_set_ref(bx, scr_closure_retain(boxer));
  c->caps[0] = bx;
  ScrBox *sb = scr_box_new_obj(scr_ee_once_retain, scr_ee_once_release, NULL);
  scr_box_set_ref(sb, scr_ee_once_retain(st));
  c->caps[1] = sb;
  return c;
}

static ScrBox *scr_ee_once_promise_box(ScrPromise *p) {
  ScrBox *box = scr_box_new_obj(&scr_promise_retain_v, &scr_promise_release_v, &scr_promise_trace_v);
  scr_box_set_ref(box, scr_promise_retain(p));
  return box;
}

static void scr_ee_once_adopt_job(ScrClosure *job) {
  ScrPromise *outer = scr_box_get_ref(job->caps[0]);
  ScrPromise *inner = scr_box_get_ref(job->caps[1]);
  scr_promise_race_join(outer, inner, &scr_promise_adapt_copy);
  scr_promise_release(inner);
  scr_promise_release(outer);
}

/* boxer and err_boxer are borrowed; the result is +1. err_boxer is NULL
 * when the awaited event is 'error' itself. Node's once is an async
 * function returning the executor's promise, so the result adopts that
 * promise through a thenable job queued here, whose reaction settles the
 * result one turn after the executor's promise settles. */
ScrPromise *scr_events_once(ScrEmitter *em, ScrStr *name, ScrClosure *boxer, void *adapter,
                            ScrEeInvoke inv, ScrClosure *err_boxer, void *err_adapter,
                            ScrEeInvoke err_inv) {
  ScrEeOnce *st = calloc(1, sizeof *st);
  if (!st) scr_ee_oom();
  st->rc = 1;
  st->promise = scr_promise_new();
  st->em = em;
  st->name = scr_str_retain(name);
  st->event_cb = scr_ee_once_closure(adapter, boxer, st);
  if (err_boxer != NULL) st->error_cb = scr_ee_once_closure(err_adapter, err_boxer, st);
  /* Node registers both inside the promise's executor: a throwing
   * 'newListener' listener rejects the promise instead of throwing, and the
   * listener it announced is never added (the event's listener stays when
   * only the 'error' announcement throws). */
  ScrCaught *thrown = NULL;
  scr_emitter_release(
      scr_ee_add(em, name, st->event_cb, NULL, inv, NULL, NULL, NULL, true, false, NULL, NULL));
  if (scr_exc_pending()) {
    thrown = scr_exc_take();
    scr_ee_unadd(em, name, st->event_cb);
    if (st->error_cb != NULL) scr_closure_release(st->error_cb); /* never registered */
    st->event_cb = st->error_cb = NULL;
  } else if (st->error_cb != NULL) {
    ScrStr *error = scr_str_new("error", 5);
    scr_emitter_release(
        scr_ee_add(em, error, st->error_cb, NULL, err_inv, NULL, NULL, NULL, true, false, NULL,
                   NULL));
    if (scr_exc_pending()) {
      thrown = scr_exc_take();
      scr_ee_unadd(em, error, st->error_cb);
      st->error_cb = NULL;
    }
    scr_str_release(error);
  }
  if (thrown != NULL) {
    st->settled = true;
    scr_rethrow(thrown);
    scr_caught_release(thrown);
    scr_promise_reject_pending(st->promise);
  }
  ScrPromise *outer = scr_promise_new();
  ScrClosure *job = scr_closure_new((void *)&scr_ee_once_adopt_job, 2);
  job->caps[0] = scr_ee_once_promise_box(outer);
  job->caps[1] = scr_ee_once_promise_box(st->promise);
  scr_queue_microtask(job);
  scr_ee_once_release(st);
  return outer;
}

/* The adapter's tail: `cb` is the firing listener closure, `args` the
 * boxed event arguments (moves in). */
void scr_events_once_fire(ScrClosure *cb, ScrArr *args) {
  ScrEeOnce *st = (ScrEeOnce *)scr_box_get_ref(cb->caps[1]);
  if (!st->settled) {
    st->settled = true;
    bool error = cb == st->error_cb;
    /* The other listener leaves the emitter (its once entry has not fired). */
    ScrClosure *other = error ? st->event_cb : st->error_cb;
    if (other != NULL) {
      ScrStr *other_name = error ? scr_str_retain(st->name) : scr_str_new("error", 5);
      scr_emitter_release(scr_emitter_off(st->em, other_name, other));
      scr_str_release(other_name);
    }
    if (error) {
      ScrDyn *reason = (ScrDyn *)scr_arr_get_ref(args, 0);
      scr_dyn_throw(reason); /* moves reason */
      scr_promise_reject_pending(st->promise);
    } else {
      scr_promise_fulfill_ref(st->promise, scr_arr_retain(args), scr_arr_retain_v,
                              scr_arr_release_v, args->cyc ? scr_arr_trace_v : NULL);
    }
  }
  scr_arr_release(args);
  scr_ee_once_release(st);
}

/* The dyn-adapted registration (JS-lane checked-dynamic listeners): the
 * ADAPTER closure (compiler-built — boxes the event tuple to dyn and
 * calls the original through the checked-dynamic machinery) is what a
 * typed emit invokes; the ORIGINAL function (the dyn box's underlying
 * closure) is the entry's identity, and its checked-dynamic thunk is what
 * an untyped emit of the same name invokes, with every argument as given.
 * cb must be a SCR_DYN_FUNC (the emitted scr_emitter_check_listener ran
 * first); adapter MOVES in, cb is borrowed. */
ScrEmitter *scr_emitter_on_dyn_this(ScrEmitter *em, ScrStr *name, const ScrDyn *cb,
                                    ScrClosure *adapter /*moves*/, ScrEeInvoke inv, bool once,
                                    bool prepend, const ScrDynTypedRefRecipe *recv) {
  if (scr_emitter_capture_armed(em)) {
    static const char message[] =
        "captureRejections with a listener through an untyped value has no lowering";
    scr_closure_release(adapter);
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    return scr_emitter_retain(em);
  }
  return scr_ee_add(em, name, adapter, scr_closure_retain(cb->v.fn.clo), inv, cb, cb, NULL, once,
                    prepend, recv, NULL);
}

ScrEmitter *scr_emitter_on_dyn(ScrEmitter *em, ScrStr *name, const ScrDyn *cb,
                                ScrClosure *adapter /*moves*/,
                                ScrEeInvoke inv, bool once, bool prepend) {
  return scr_emitter_on_dyn_this(em, name, cb, adapter, inv, once, prepend, NULL);
}

/* The dyn-adapted registration whose checked-dynamic calls go through a
 * function value of their own: `flex` (a function value over the adapter
 * that also binds the receiver) serves untyped emits, while `cb` stays the
 * entry's identity and the value the meta events announce. */
ScrEmitter *scr_emitter_on_dyn_bound(ScrEmitter *em, ScrStr *name, const ScrDyn *cb,
                                     const ScrDyn *flex, ScrClosure *adapter /*moves*/,
                                     ScrEeInvoke inv, bool once, bool prepend) {
  return scr_ee_add(em, name, adapter, scr_closure_retain(cb->v.fn.clo), inv, cb,
                    flex ? flex : cb, NULL, once, prepend, NULL, NULL);
}

/* The typed adapters of a checked-dynamic listener on the events whose
 * tuples the runtime itself fixes: 'error' (one Error) and the meta
 * events (one name string). caps[0] holds the dynamic function in a traced
 * box, so a listener capturing its emitter stays collectable. */
static void scr_ee_dyn_fire(ScrClosure *self, ScrDyn *arg /*moves*/) {
  ScrDyn *fn = scr_box_get_ref(self->caps[0]); /* +1 */
  ScrDyn *args[1] = { arg };
  scr_dyn_release(scr_dyn_call(fn, args, 1, "listener"));
  scr_dyn_release(arg);
  scr_dyn_release(fn);
}

/* The fixed-arity shims call a stored listener through its own function
 * type (void (*)(ScrClosure *, void *)), so these adapters take the one
 * argument as a void pointer and recover its type here. */
static void scr_ee_dyn_error_fire(ScrClosure *self, void *arg) {
  scr_ee_dyn_fire(self, scr_dyn_from_error((ScrError *)arg));
}

static void scr_ee_dyn_name_fire(ScrClosure *self, void *arg) {
  scr_ee_dyn_fire(self, scr_dyn_new_str((ScrStr *)arg));
}

static ScrClosure *scr_ee_dyn_adapter(const ScrDyn *cb, void *fire) {
  ScrClosure *clo = scr_closure_new(fire, 1);
  ScrBox *box = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(box, scr_dyn_retain((ScrDyn *)cb));
  clo->caps[0] = box;
  return clo;
}

static bool scr_ee_is_name(const ScrStr *name, const char *literal) {
  size_t len = strlen(literal);
  return name->len == len && memcmp(name->data, literal, len) == 0;
}

/* A listener registered as a checked-dynamic function (computed event
 * names, and runtime-internal registries such as the worker events, whose
 * emits are untyped): its thunk alone. cb must be a function value (the
 * caller ran the listener check). */
ScrEmitter *scr_emitter_on_flex_this(ScrEmitter *em, ScrStr *name, const ScrDyn *cb, bool once,
                                     bool prepend, const ScrDynTypedRefRecipe *recv) {
  if (cb->kind != SCR_DYN_FUNC) {
    scr_dyn_check_listener(cb, "listener");
    return scr_emitter_retain(em);
  }
  return scr_ee_add(em, name, NULL, NULL, NULL, cb, cb, NULL, once, prepend, recv, NULL);
}

ScrEmitter *scr_emitter_on_flex(ScrEmitter *em, ScrStr *name, const ScrDyn *cb,
                                bool once, bool prepend) {
  return scr_emitter_on_flex_this(em, name, cb, once, prepend, NULL);
}

/* NodeEventTarget keeps the type's listeners in a Set of the ORIGINAL
 * functions — a once() registration joins the same Set, so either spelling
 * of an already-registered listener is a no-op (Node's #addListener returns
 * early on `listeners.has(listener)`). Functions compare by the closure
 * they run — one per function object. */
bool scr_emitter_has_listener_fn(ScrEmitter *em, const ScrStr *name, const ScrDyn *fn) {
  if (!em->reg || fn->kind != SCR_DYN_FUNC) return false;
  const ScrEeBucket *b = scr_ee_bucket_of(em->reg, name);
  if (!b) return false;
  for (size_t i = 0; i < b->n; i++) {
    const ScrEeEntry *e = b->ls[i];
    if (e->flex_cb == fn->v.fn.clo) return true;
    if (e->orig == fn->v.fn.clo) return true;
  }
  return false;
}

/* on/once/prepend* through an untyped value, under a name the program never
 * fixes a tuple for: the thunk, and under 'error' and the meta events, whose
 * tuples typed code and the runtime emit with, a runtime-built typed adapter
 * too. Installs the registry's dynamic half. */
ScrEmitter *scr_emitter_on_any_this(ScrEmitter *em, ScrStr *name, const ScrDyn *cb, bool once,
                                    bool prepend, const ScrDynTypedRefRecipe *recv) {
  if (cb->kind != SCR_DYN_FUNC) {
    scr_dyn_check_listener(cb, "listener");
    return scr_emitter_retain(em);
  }
  scr_ee_dyn = &scr_ee_dyn_ops;
  void *fire = NULL;
  if (!scr_ee_is_error_monitor(name)) {
    if (scr_ee_is_name(name, "error")) fire = (void *)&scr_ee_dyn_error_fire;
    else if (scr_ee_is_name(name, "newListener") || scr_ee_is_name(name, "removeListener"))
      fire = (void *)&scr_ee_dyn_name_fire;
  }
  if (fire) {
    return scr_ee_add(em, name, scr_ee_dyn_adapter(cb, fire),
                      scr_closure_retain(cb->v.fn.clo), &scr_ee_inv_fixed1, cb, cb, NULL, once,
                      prepend, recv, NULL);
  }
  return scr_ee_add(em, name, NULL, NULL, NULL, cb, cb, NULL, once, prepend, recv, NULL);
}

ScrEmitter *scr_emitter_on_any(ScrEmitter *em, ScrStr *name, const ScrDyn *cb,
                               bool once, bool prepend) {
  return scr_emitter_on_any_this(em, name, cb, once, prepend, NULL);
}

/* The adapter-mediated registration (the LLVM backend): adapter is what
 * emit invokes, orig is the entry's identity — the on_dyn split with a
 * plain-closure identity. Both move in. `fallback` is the checked-dynamic
 * call thunk over orig for emits that carry no tuple (scr_ee_add). */
ScrEmitter *scr_emitter_on_via(ScrEmitter *em, ScrStr *name, ScrClosure *orig /*moves*/,
                                ScrClosure *adapter /*moves*/,
                                ScrEeInvoke inv, ScrDynThunk fallback /*may be NULL*/, bool once,
                                bool prepend) {
  return scr_ee_add(em, name, adapter, orig, inv, NULL, NULL, fallback, once, prepend, NULL, NULL);
}

/* scr_emitter_on_via for a listener that can read `this` (scr_events_emitter.h). */
ScrEmitter *scr_emitter_on_via_this(ScrEmitter *em, ScrStr *name, ScrClosure *orig /*moves*/,
                                    ScrClosure *adapter /*moves*/, ScrEeInvoke inv,
                                    ScrDynThunk fallback /*may be NULL*/, bool once, bool prepend,
                                    const ScrDynTypedRefRecipe *recv) {
  return scr_ee_add(em, name, adapter, orig, inv, NULL, NULL, fallback, once, prepend, recv, NULL);
}

/* scr_emitter_on_via and _this for a name whose argument VALUE is not its
 * registry key (scr_events_emitter.h). */
ScrEmitter *scr_emitter_on_via_named(ScrEmitter *em, ScrStr *name, ScrClosure *orig /*moves*/,
                                     ScrClosure *adapter /*moves*/, ScrEeInvoke inv,
                                     ScrDynThunk fallback /*may be NULL*/, bool once, bool prepend,
                                     const ScrDyn *name_value /*borrowed*/) {
  return scr_ee_add(em, name, adapter, orig, inv, NULL, NULL, fallback, once, prepend, NULL,
                    name_value);
}

ScrEmitter *scr_emitter_on_via_this_named(ScrEmitter *em, ScrStr *name,
                                          ScrClosure *orig /*moves*/,
                                          ScrClosure *adapter /*moves*/, ScrEeInvoke inv,
                                          ScrDynThunk fallback /*may be NULL*/, bool once,
                                          bool prepend, const ScrDynTypedRefRecipe *recv,
                                          const ScrDyn *name_value /*borrowed*/) {
  return scr_ee_add(em, name, adapter, orig, inv, NULL, NULL, fallback, once, prepend, recv,
                    name_value);
}

/* ── fixed-arity invoke shims (scr_runtime.h's contract) ──────────────
 * Read k pointer-size slots and call the fixed-signature adapter behind
 * cb->fn. The LLVM lane's emit sites pass scalars by pointer to typed stack
 * slots and references directly; the runtime's own emits are pointer-only,
 * so va_arg(ap, void *) reads every tuple a fixed-registered listener can
 * observe on 32- and 64-bit targets. */
void scr_ee_inv_fixed0(ScrClosure *cb, va_list ap) {
  (void)ap;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}
void scr_ee_inv_fixed1(ScrClosure *cb, va_list ap) {
  void *a0 = va_arg(ap, void *);
  ((void (*)(ScrClosure *, void *))cb->fn)(cb, a0);
}
void scr_ee_inv_fixed2(ScrClosure *cb, va_list ap) {
  void *a0 = va_arg(ap, void *);
  void *a1 = va_arg(ap, void *);
  ((void (*)(ScrClosure *, void *, void *))cb->fn)(cb, a0, a1);
}
void scr_ee_inv_fixed3(ScrClosure *cb, va_list ap) {
  void *a0 = va_arg(ap, void *);
  void *a1 = va_arg(ap, void *);
  void *a2 = va_arg(ap, void *);
  ((void (*)(ScrClosure *, void *, void *, void *))cb->fn)(cb, a0, a1, a2);
}
void scr_ee_inv_fixed4(ScrClosure *cb, va_list ap) {
  void *a0 = va_arg(ap, void *);
  void *a1 = va_arg(ap, void *);
  void *a2 = va_arg(ap, void *);
  void *a3 = va_arg(ap, void *);
  ((void (*)(ScrClosure *, void *, void *, void *, void *))cb->fn)(cb, a0, a1, a2, a3);
}

void scr_ee_inv_args(ScrClosure *cb, va_list ap) {
  va_list cursor;
  va_copy(cursor, ap);
  ((void (*)(ScrClosure *, void *))cb->fn)(cb, &cursor);
  va_end(cursor);
}

void *scr_ee_arg_next(void *cursor) {
  return va_arg(*(va_list *)cursor, void *);
}

/* Removes one entry (by index) from a bucket's live list and fires the
 * 'removeListener' meta event AFTER the removal, Node's order. Drops the
 * bucket when emptied — except in shape mode, where the emptied name
 * keeps its rank (Node's events[type] = undefined). */
static void scr_ee_remove_at_quiet(ScrEmitter *em, ScrEeBucket *b, size_t i) {
  ScrEeEntry *e = b->ls[i];
  memmove(b->ls + i, b->ls + i + 1, (b->n - i - 1) * sizeof *b->ls);
  b->n--;
  ScrStr *name = scr_str_retain(b->name);
  if (b->n == 0) scr_ee_observe(em, name, false);
  if (b->n == 0 && !em->reg->shape) scr_ee_bucket_drop(em->reg, b);
  scr_ee_entry_unref(e);
  scr_str_release(name);
}

static void scr_ee_remove_at(ScrEmitter *em, ScrEeBucket *b, size_t i) {
  ScrStr *name = scr_str_retain(b->name);
  /* The removal may drop the name's last bucket and with it the symbol
   * the announcement passes on. */
  ScrSym *sym = scr_ee_sym_hold(name);
  /* The removed listener as a function value, for checked-dynamic
   * 'removeListener' listeners (Node's second argument). */
  ScrDyn *fn = scr_ee_dyn ? scr_ee_dyn->removed(em, b->ls[i]) : NULL;
  scr_ee_remove_at_quiet(em, b, i);
  scr_ee_emit_meta(em, "removeListener", name, fn);
  if (fn) scr_dyn_release(fn);
  scr_ee_sym_release(sym);
  scr_str_release(name);
}

/* Takes back the listener closure `cb` that scr_ee_add just registered
 * under `name`, without a 'removeListener' event: its 'newListener'
 * announcement threw, and Node never adds such a listener. */
static void scr_ee_unadd(ScrEmitter *em, ScrStr *name, ScrClosure *cb) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  if (!b) return;
  for (size_t i = b->n; i-- > 0;) {
    /* The entry's IDENTITY: a registration made with a checked-dynamic
     * listener holds it as flex_cb (its cb is NULL), one behind an adapter
     * as orig. */
    if (scr_ee_entry_fn(b->ls[i]) == cb) {
      scr_ee_remove_at_quiet(em, b, i);
      return;
    }
  }
}

/* removeListener/off: the LAST matching occurrence leaves (Node searches
 * from the end). cb is borrowed. Returns em +1. */
ScrEmitter *scr_emitter_off(ScrEmitter *em, ScrStr *name, ScrClosure *cb) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  if (b) {
    for (size_t i = b->n; i-- > 0;) {
      if (scr_ee_entry_matches(b->ls[i], cb)) {
        scr_ee_remove_at(em, b, i);
        break;
      }
    }
  }
  return scr_emitter_retain(em);
}

/* off/removeListener with a checked-dynamic listener: the identity is the
 * dyn box's underlying closure (check_listener ran first — the kind IS
 * function). cb borrowed; returns em +1. */
ScrEmitter *scr_emitter_off_dyn(ScrEmitter *em, ScrStr *name, const ScrDyn *cb) {
  return scr_emitter_off(em, name, cb->v.fn.clo);
}

/* The listener-argument type check Node runs first in the whole
 * registration family (on, once, the prepend forms, removeListener): a
 * non-function throws the catchable ERR_INVALID_ARG_TYPE TypeError,
 * message shaped by errors.js's determineSpecificType (scalars render
 * inspected and truncate at 28 rendered chars to 25 + "..."; strings take
 * the simple '-quoted spelling — listener mistakes are words, not escape
 * zoos). */
void scr_emitter_check_listener(const ScrDyn *cb) {
  /* The shared gate lives in the always-linked dyn core (scr_json.c) so
   * the handle dispatchers' .on paths render the same shapes without
   * linking this unit. */
  scr_dyn_check_listener(cb, "listener");
}

/* removeAllListeners(name?) — all = no name argument. With NO
 * 'removeListener' listeners this is a plain wipe (no events, Node's fast
 * path). With them, listeners leave ONE AT A TIME in LIFO order, each
 * firing the meta event — and the whole-emitter form does every other
 * event first (bucket order), 'removeListener' itself LAST. Returns em +1. */
static void scr_ee_remove_all_named(ScrEmitter *em, ScrEeBucket *b, bool meta) {
  if (b->n == 0) {
    /* An empty rank-holding bucket reaches here only from the WIPE scan
     * (the named form skips undefined keys — Node no-ops and the rank
     * stays): drop it, the wipe resets _events wholesale. */
    scr_ee_bucket_drop(em->reg, b);
    return;
  }
  if (!meta) {
    /* Unlink before releasing (scr_cycle.c): releasing a listener can
     * release what it captured, buffer a cycle candidate and run a
     * collection, and the collection traces this registry. It must not
     * find entries whose closures were already given up. */
    ScrEeEntry **ls = b->ls;
    size_t n = b->n;
    b->ls = NULL;
    b->n = 0;
    b->cap = 0;
    scr_ee_observe(em, b->name, false);
    scr_ee_bucket_drop(em->reg, b);
    for (size_t i = 0; i < n; i++) scr_ee_entry_unref(ls[i]);
    free(ls);
    return;
  }
  /* Node snapshots the list and removeListener()s each entry from the
   * END (LIFO): meta listeners run per removal, and anything they add
   * survives. The bucket can drop (and even be recreated) under the
   * pass, so every step re-finds it and matches entries by identity. */
  ScrStr *name = scr_str_retain(b->name);
  /* The removals below drop the name's bucket, and the symbol it owns
   * with it, while the pass still matches entries by that name. */
  ScrSym *sym = scr_ee_sym_hold(name);
  size_t n = b->n;
  ScrEeEntry **snap = malloc(n * sizeof *snap);
  if (!snap) scr_ee_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = b->ls[i];
    snap[i]->refs++;
  }
  for (size_t i = n; i-- > 0;) {
    ScrEeEntry *e = snap[i];
    ScrEeBucket *live = scr_ee_bucket_of(em->reg, name);
    if (live) {
      for (size_t j = live->n; j-- > 0;) {
        if (live->ls[j] == e) {
          scr_ee_remove_at(em, live, j);
          break;
        }
      }
    }
    scr_ee_entry_unref(e);
  }
  free(snap);
  scr_ee_sym_release(sym);
  scr_str_release(name);
}

ScrEmitter *scr_emitter_remove_all(ScrEmitter *em, ScrStr *name, bool all) {
  ScrEeReg *reg = em->reg;
  if (!reg) return scr_emitter_retain(em);
  ScrEeBucket *rl = scr_ee_bucket_find(reg, "removeListener", 14);
  bool meta = rl && rl->n > 0;
  if (!all) {
    ScrEeBucket *b = scr_ee_bucket_of(reg, name);
    /* A rank-holding empty bucket is Node's `events[type] === undefined`:
     * the named form no-ops there (the rank survives). A POPULATED name
     * deletes its key even in shape mode — but through the meta path each
     * listener leaves via removeListener, whose shape rule KEEPS the
     * emptied rank (Node's exact split). */
    if (b && b->n > 0) {
      scr_ee_remove_all_named(em, b, meta);
      if (!meta) {
        /* Node's non-meta named branch: the count hitting zero replaces
         * _events wholesale — every rank (pre-created included) goes,
         * though kShapeMode itself stays set (Node's exact quirk). */
        bool any_live = false;
        for (ScrEeBucket *w = reg->head; w; w = w->next) {
          if (w->n > 0) { any_live = true; break; }
        }
        if (!any_live) {
          while (reg->head) scr_ee_bucket_drop(reg, reg->head);
        }
      }
    }
    return scr_emitter_retain(em);
  }
  if (meta) {
    /* Node snapshots the event keys before announcing any removals. Hold
     * keys, not buckets: callbacks can delete and recreate those buckets. */
    size_t n = 0;
    for (ScrEeBucket *b = reg->head; b; b = b->next) {
      if (b != rl) n++;
    }
    struct { ScrStr *name; ScrSym *sym; } *keys = NULL;
    if (n > 0) {
      keys = malloc(n * sizeof *keys);
      if (!keys) scr_ee_oom();
      size_t i = 0;
      for (ScrEeBucket *b = reg->head; b; b = b->next) {
        if (b == rl) continue;
        keys[i].name = scr_str_retain(b->name);
        keys[i].sym = scr_ee_sym_hold(b->name);
        i++;
      }
      for (size_t i = 0; i < n; i++) {
        ScrEeBucket *b = scr_ee_bucket_of(reg, keys[i].name);
        if (b && b->n > 0) scr_ee_remove_all_named(em, b, scr_ee_has(reg, "removeListener"));
        scr_ee_sym_release(keys[i].sym);
        scr_str_release(keys[i].name);
      }
      free(keys);
    }
    rl = scr_ee_bucket_find(reg, "removeListener", 14);
    if (rl && rl->n > 0) scr_ee_remove_all_named(em, rl, true);
  }
  /* Node replaces _events wholesale, silently discarding listeners added
   * by callbacks as well as any pre-created ranks. */
  while (reg->head) scr_ee_remove_all_named(em, reg->head, false);
  reg->shape = false;
  return scr_emitter_retain(em);
}

/* ── emit ─────────────────────────────────────────────────────────────── */

/* The checked-dynamic argument vector of an untyped emit without
 * arguments: flex_args is non-NULL exactly when the emit carries one. */
static ScrDyn *const scr_ee_no_args[1] = { NULL };

/* A typed emit site passes its event's tuple as C variadics (ap_template);
 * an untyped emit passes the checked-dynamic arguments as given
 * (flex_args); an untyped emit of an event typed code also uses passes both
 * (the compiler converted the arguments to the event's tuple for listeners
 * with typed parameters).
 *
 * One dispatch pass over a SNAPSHOT of the bucket: entries invoke in list
 * order, each listener registered as a checked-dynamic function through its
 * thunk when the emit carries untyped arguments, otherwise through its
 * emitted adapter with a fresh va_copy of the typed tail. A once entry
 * leaves the live list (firing 'removeListener', Node's wrapper calls
 * removeListener) BEFORE its callback runs, and never runs twice even when
 * a nested emit's snapshot still holds it (the shared fired flag — Node's
 * wrapper.fired). A listener throw stops the pass (the exception stays
 * pending for the caller). Returns whether the bucket had listeners. */
typedef struct ScrEeMessage ScrEeMessage;
static bool scr_ee_emit_core(ScrEmitter *em, ScrStr *name, va_list *ap_template,
                             ScrDyn *const *flex_args, size_t flex_argc, ScrEeMessage *message);

/* emit('error', ...) first emits the same arguments to errorMonitor. */
static void scr_ee_emit_error_monitor(ScrEmitter *em, va_list *ap_template,
                                      ScrDyn *const *flex_args, size_t flex_argc) {
  ScrEeBucket *b = scr_ee_bucket_of(em->reg, SCR_EE_ERROR_MONITOR);
  if (!b || b->n == 0) return;
  scr_ee_emit_core(em, SCR_EE_ERROR_MONITOR, ap_template, flex_args, flex_argc, NULL);
}

/* A listener this emit has no argument form for: an untyped emit whose
 * arguments have no conversion to a typed listener's parameters, or a typed
 * emit reaching a dynamic listener without a typed adapter. Throws (the
 * pass stops like a listener throw); never traps. */
SCR_COLD static void scr_ee_listener_mismatch(const ScrStr *name, bool typed_emit) {
  ScrJsonBuf text;
  scr_jb_init(&text);
  if (typed_emit) {
    scr_jb_puts(&text, "emitting '");
    scr_ee_jb_put_name(&text, name);
    scr_jb_puts(&text, "' with typed arguments to a listener registered through an untyped value is not supported yet");
  } else {
    scr_jb_puts(&text, "The '");
    scr_ee_jb_put_name(&text, name);
    scr_jb_puts(&text, "' listener has typed parameters the arguments of this untyped emit do not convert to");
  }
  ScrStr *message = scr_jb_finish(&text);
  if (typed_emit) {
    scr_throw_error_msg_code(SCR_ERR_ERROR, message->data, message->len, "SC2020");
    scr_str_release(message);
  } else scr_throw_error(SCR_ERR_TYPE, message);
}

/* A message emit (scr_emitter_emit_message): listeners with a typed message
 * entry read the message until a listener without one runs; that listener
 * and every later one share one decoded argument. */
struct ScrEeMessage {
  const struct ScrMessage *message;
  ScrDyn *(*decode)(const struct ScrMessage *);
  ScrDyn *decoded;
};

static bool scr_ee_emit_carried_core(ScrEmitter *em, ScrStr *name, va_list *ap_template,
                                     ScrDyn *const *flex_args, size_t flex_argc);

static ScrDyn *scr_ee_capture_argv(ScrStr *name, ScrDyn *const *args, size_t argc) {
  ScrDyn *argv = scr_dyn_new_arr();
  ScrDyn *name_value = scr_str_is_symbol_key(name)
                           ? scr_ee_sym_box(scr_str_symbol_key_sym(name))
                           : scr_dyn_new_str(name);
  scr_dyn_arr_push(argv, name_value);
  for (size_t i = 0; i < argc; i++)
    scr_dyn_arr_push(argv, scr_dyn_retain(args[i] ? args[i] : scr_dyn_undefined()));
  return argv;
}

/* The dispatch pass, compiled once per value of `checked_first` (the two
 * functions below). `checked_first` is the emit of a value that the typed
 * tuple only stands for (scr_emitter_emit_error_carried): a typed listener
 * with a checked-dynamic call is called through it with the value, and the
 * typed tuple reaches only listeners that have no such call. */
static inline __attribute__((always_inline)) bool scr_ee_emit_pass(
    ScrEmitter *em, ScrStr *name, va_list *ap_template, ScrDyn *const *flex_args, size_t flex_argc,
    ScrEeMessage *message, const bool checked_first, const bool monitor_done) {
  if (!monitor_done && name->len == 5 && memcmp(name->data, "error", 5) == 0) {
    if (checked_first) scr_ee_emit_carried_core(em, SCR_EE_ERROR_MONITOR, ap_template, flex_args, flex_argc);
    else scr_ee_emit_error_monitor(em, ap_template, flex_args, flex_argc);
    if (scr_exc_pending()) return true;
  }
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  if (!b || b->n == 0) return false;
  const bool armed = em->reg != NULL && em->reg->capture;
  size_t n = b->n;
  /* Most events have a listener or two: their snapshot stays on the stack. */
  ScrEeEntry *small[4];
  ScrEeEntry **snap = n <= 4 ? small : malloc(n * sizeof *snap);
  if (!snap) scr_ee_oom();
  for (size_t i = 0; i < n; i++) {
    snap[i] = b->ls[i];
    snap[i]->refs++;
  }
  for (size_t i = 0; i < n; i++) {
    ScrEeEntry *e = snap[i];
    if (scr_exc_pending()) {
      scr_ee_entry_unref(e);
      continue;
    }
    if (e->once) {
      if (scr_ee_entry_consumed(e)) {
        scr_ee_entry_unref(e);
        continue;
      }
      scr_ee_once_mark_fired(e);
      /* Remove from the live list first (the wrapper's own removal). The
       * bucket may have been dropped/recreated by earlier listeners —
       * re-find it and match by entry identity. */
      ScrEeBucket *live = scr_ee_bucket_of(em->reg, name);
      if (live) {
        for (size_t j = 0; j < live->n; j++) {
          if (live->ls[j] == e) {
            scr_ee_remove_at(em, live, j);
            break;
          }
        }
      }
      if (scr_exc_pending()) { /* a removeListener meta listener threw */
        scr_ee_entry_unref(e);
        continue;
      }
    }
    /* Once a listener has the decoded value, later listeners read that
     * value: an earlier listener may have changed it, as in Node. */
    if (message && !message->decoded && e->flex_message &&
        e->flex_message(e->flex_cb, message->message)) {
      scr_ee_entry_unref(e);
      continue;
    }
    if (message && !message->decoded) {
      message->decoded = message->decode(message->message);
      if (!message->decoded) {
        scr_ee_entry_unref(e);
        continue;
      }
      flex_args = &message->decoded;
      flex_argc = 1;
    }
    /* Node calls each listener with the emitter as `this`. The window holds
     * the emitter borrowed: the emit's caller keeps it alive. */
    if (e->recv) scr_dyn_this_push_typed(em, e->recv);
    if (flex_args && e->flex_invoke) {
      ScrDyn *answer = e->flex_invoke(e->flex_cb, flex_args, flex_argc);
      if (armed && answer) {
        ScrDyn *argv = scr_ee_capture_argv(name, flex_args, flex_argc);
        scr_emitter_capture(em, argv, answer);
      } else {
        scr_dyn_release(answer); /* EventEmitter ignores callback results. */
      }
    } else if (ap_template && e->inv && !(checked_first && e->fallback_invoke)) {
      va_list ap;
      va_copy(ap, *ap_template);
      e->inv(e->cb, ap);
      va_end(ap);
    } else if (flex_args && e->fallback_invoke) {
      /* A typed registration reached by an untyped emit that carries no
       * tuple: the listener's own checked-dynamic call converts the
       * arguments to its parameters (the checked conversion throws when
       * they do not), so the listener runs as it does in Node. */
      ScrDyn *answer = e->fallback_invoke(e->orig, flex_args, flex_argc);
      if (armed && answer) {
        ScrDyn *argv = scr_ee_capture_argv(name, flex_args, flex_argc);
        scr_emitter_capture(em, argv, answer);
      } else {
        scr_dyn_release(answer); /* EventEmitter ignores callback results. */
      }
    } else {
      scr_ee_listener_mismatch(name, ap_template != NULL);
    }
    if (e->recv) scr_dyn_this_pop();
    scr_ee_entry_unref(e);
  }
  if (snap != small) free(snap);
  return true;
}

static bool scr_ee_emit_core(ScrEmitter *em, ScrStr *name, va_list *ap_template,
                             ScrDyn *const *flex_args, size_t flex_argc, ScrEeMessage *message) {
  return scr_ee_emit_pass(em, name, ap_template, flex_args, flex_argc, message, false, false);
}

/* The same pass after the errorMonitor listeners already ran: it dispatches
 * the 'error' listeners the monitor left, and nothing else. */
static bool scr_ee_emit_core_quiet(ScrEmitter *em, ScrStr *name, va_list *ap_template,
                                   ScrDyn *const *flex_args, size_t flex_argc,
                                   ScrEeMessage *message) {
  return scr_ee_emit_pass(em, name, ap_template, flex_args, flex_argc, message, false, true);
}

/* Node's once wrapper called directly (rawListeners answered it): remove the
 * live registration (when it still exists), then run the original with the
 * emitter as `this` and the arguments as given — Node's onceWrapper. The
 * call target and the fired flag live on the wrapper, not on the entry, so a
 * saved wrapper still runs its original once after off() or
 * removeAllListeners() removed the registration, as in Node. A second call
 * (or a call after an emit already took the once) does nothing. */
static ScrDyn *scr_ee_once_wrap_thunk(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrEmitter *em = scr_box_get_ref(clo->caps[SCR_EE_ONCE_CAP_TARGET]);
  ScrStr *name = scr_box_get_ref(clo->caps[SCR_EE_ONCE_CAP_NAME]);
  ScrDyn *listener = scr_box_get_ref(clo->caps[SCR_EE_ONCE_CAP_LISTENER]);
  const ScrDynTypedRefRecipe *recv = scr_box_get_ref(clo->caps[SCR_EE_ONCE_CAP_RECV]);
  ScrBox *fired = clo->caps[SCR_EE_ONCE_CAP_FIRED];
  ScrDyn *answer = NULL;
  if (em == NULL || name == NULL || listener == NULL) {
    scr_dyn_release(listener);
    scr_str_release(name);
    scr_emitter_release(em);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (scr_box_get_bool(fired)) {
    scr_dyn_release(listener);
    scr_str_release(name);
    scr_emitter_release(em);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  size_t at = SIZE_MAX;
  for (size_t i = 0; b != NULL && i < b->n; i++) {
    if (b->ls[i]->once && b->ls[i]->once_wrapper == clo) {
      at = i;
      break;
    }
  }
  if (at != SIZE_MAX && scr_ee_entry_consumed(b->ls[at])) {
    /* An emit already took the once; the wrapper reports that. */
    scr_box_set_bool(fired, true);
    scr_dyn_release(listener);
    scr_str_release(name);
    scr_emitter_release(em);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  scr_box_set_bool(fired, true);
  if (at != SIZE_MAX) {
    b->ls[at]->fired = true;
    /* Removal fires 'removeListener' and may drop the entry's last live
     * reference — the captured listener outlives it. */
    scr_ee_remove_at(em, b, at);
  }
  if (!scr_exc_pending()) {
    if (recv != NULL) scr_dyn_this_push_typed(em, recv);
    answer = scr_dyn_call(listener, args, argc, "listener");
    if (recv != NULL) scr_dyn_this_pop();
  }
  scr_dyn_release(listener);
  scr_str_release(name);
  scr_emitter_release(em);
  return answer != NULL ? answer : scr_dyn_retain(scr_dyn_undefined());
}

/* The once wrapper value rawListeners answers (+1), built on first ask:
 * `name` is the entry's bucket name (owned by the bucket). The wrapper owns
 * everything its call needs, and its emitter capture is traced, so an
 * abandoned emitter/wrapper cycle is collectable. */
static ScrDyn *scr_ee_once_wrapper(ScrEmitter *em, ScrStr *name, ScrEeEntry *e) {
  if (!e->once) return NULL;
  if (e->once_wrapper == NULL) {
    ScrDyn *listener = scr_ee_entry_dyn(e);
    if (listener == NULL) return NULL;
    ScrClosure *w = scr_closure_new((void *)&scr_ee_once_wrap_thunk, SCR_EE_ONCE_CAPS);
    w->caps[SCR_EE_ONCE_CAP_TARGET] =
        scr_box_new_obj(&scr_emitter_retain_v, &scr_emitter_release_v, &scr_emitter_trace);
    scr_box_set_ref(w->caps[SCR_EE_ONCE_CAP_TARGET], scr_emitter_retain(em));
    w->caps[SCR_EE_ONCE_CAP_NAME] = scr_box_new_obj(&scr_str_retain_v, &scr_str_release_v, NULL);
    scr_box_set_ref(w->caps[SCR_EE_ONCE_CAP_NAME], scr_str_retain(name));
    w->caps[SCR_EE_ONCE_CAP_LISTENER] =
        scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
    scr_box_set_ref(w->caps[SCR_EE_ONCE_CAP_LISTENER], scr_dyn_retain(listener));
    w->caps[SCR_EE_ONCE_CAP_RECV] =
        scr_box_new_obj(&scr_ee_static_retain_v, &scr_ee_static_release_v, NULL);
    scr_box_set_ref(w->caps[SCR_EE_ONCE_CAP_RECV], (void *)e->recv);
    w->caps[SCR_EE_ONCE_CAP_FIRED] = scr_box_new(SCR_BOX_BOOL);
    ScrDyn *first =
        scr_dyn_new_func(scr_closure_retain(w), &scr_ee_once_wrap_thunk, 0, "()", "wrapper");
    /* The own-property table lives on the closure, so every box answers it. */
    scr_dyn_fn_set_prop(first, "listener", 8, listener); /* moves the +1 */
    scr_dyn_release(first);
    e->once_wrapper = w;
  }
  return scr_dyn_new_func(scr_closure_retain(e->once_wrapper), &scr_ee_once_wrap_thunk, 0, "()", "wrapper");
}

static bool scr_ee_emit_carried_core(ScrEmitter *em, ScrStr *name, va_list *ap_template,
                                     ScrDyn *const *flex_args, size_t flex_argc) {
  return scr_ee_emit_pass(em, name, ap_template, flex_args, flex_argc, NULL, true, false);
}

/* The carried pass after the errorMonitor listeners already ran. */
static bool scr_ee_emit_carried_core_quiet(ScrEmitter *em, ScrStr *name, va_list *ap_template,
                                           ScrDyn *const *flex_args, size_t flex_argc) {
  return scr_ee_emit_pass(em, name, ap_template, flex_args, flex_argc, NULL, true, true);
}

static bool scr_ee_emit_va(ScrEmitter *em, ScrStr *name, ...) {
  va_list ap;
  va_start(ap, name);
  bool had = scr_ee_emit_core(em, name, &ap, NULL, 0, NULL);
  va_end(ap);
  return had;
}

/* An untyped emit with the typed tuple too when `typed` (the variadics),
 * or the untyped arguments alone. */
static bool scr_ee_emit_mixed_va(ScrEmitter *em, ScrStr *name, ScrDyn *const *args, size_t argc,
                                 int typed, ...) {
  va_list ap;
  va_start(ap, typed);
  bool had = scr_ee_emit_core(em, name, typed ? &ap : NULL, args ? args : scr_ee_no_args, argc, NULL);
  va_end(ap);
  return had;
}

static bool scr_ee_emit_va_quiet(ScrEmitter *em, ScrStr *name, ...) {
  va_list ap;
  va_start(ap, name);
  bool had = scr_ee_emit_core_quiet(em, name, &ap, NULL, 0, NULL);
  va_end(ap);
  return had;
}

static bool scr_ee_emit_mixed_va_quiet(ScrEmitter *em, ScrStr *name, ScrDyn *const *args,
                                       size_t argc, int typed, ...) {
  va_list ap;
  va_start(ap, typed);
  bool had =
      scr_ee_emit_core_quiet(em, name, typed ? &ap : NULL, args ? args : scr_ee_no_args, argc, NULL);
  va_end(ap);
  return had;
}

/* emit(name, ...tuple) — the emitted call site passes the event's unified
 * tuple as typed C variadics (doubles, pointers, ints for bools); every
 * argument is BORROWED (adapters retain the +1 each callee owns). May
 * leave an exception pending (a listener threw). */
bool scr_emitter_emit(ScrEmitter *em, ScrStr *name, ...) {
  va_list ap;
  va_start(ap, name);
  bool had = scr_ee_emit_core(em, name, &ap, NULL, 0, NULL);
  va_end(ap);
  return had;
}

/* An untyped emit of an event typed code also emits or listens to: the
 * arguments as given (borrowed) for listeners registered as checked-dynamic
 * functions, and the compiler-converted tuple (the variadics, scr_emitter_emit's
 * form) for typed listeners. */
bool scr_emitter_emit_mixed(ScrEmitter *em, ScrStr *name, ScrDyn *const *args, size_t argc, ...) {
  va_list ap;
  va_start(ap, argc);
  bool had = scr_ee_emit_core(em, name, &ap, args ? args : scr_ee_no_args, argc, NULL);
  va_end(ap);
  return had;
}

/* Whether an untyped emit of `name` reaches a listener without a checked-
 * dynamic thunk (one registered with typed parameters), so the arguments
 * must convert to the event's tuple first. Includes errorMonitor for
 * 'error'. */
bool scr_emitter_has_typed(ScrEmitter *em, ScrStr *name) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  for (size_t i = 0; b && i < b->n; i++) {
    if (!b->ls[i]->flex_invoke) return true;
  }
  if (!scr_ee_is_error_monitor(name) && scr_ee_is_name(name, "error"))
    return scr_emitter_has_typed(em, SCR_EE_ERROR_MONITOR);
  return false;
}

/* Whether a typed emit of `name` reaches a listener that only has the
 * checked-dynamic thunk (registered through an untyped value, never given
 * a typed adapter), so its arguments must also convert to ScrDyn before
 * the dispatch. The converse of has_typed. */
bool scr_emitter_has_dyn(ScrEmitter *em, ScrStr *name) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  for (size_t i = 0; b && i < b->n; i++) {
    if (b->ls[i]->flex_invoke && b->ls[i]->inv == NULL) return true;
  }
  if (!scr_ee_is_error_monitor(name) && scr_ee_is_name(name, "error"))
    return scr_emitter_has_dyn(em, SCR_EE_ERROR_MONITOR);
  return false;
}

/* Throws Node's ERR_UNHANDLED_ERROR for a non-Error payload: the message
 * quotes `shown` (util.inspect of the payload) and `context` is the
 * payload. */
SCR_COLD static void scr_ee_throw_unhandled(const char *shown, size_t len, const ScrDyn *er) {
  ScrJsonBuf text;
  scr_jb_init(&text);
  scr_jb_puts(&text, "Unhandled error. (");
  scr_jb_write(&text, shown, len);
  scr_jb_putc(&text, ')');
  ScrStr *message = scr_jb_finish(&text);
  ScrError *err = scr_error_new(SCR_ERR_ERROR, message);
  scr_str_release(message);
  scr_error_set_code(err, "ERR_UNHANDLED_ERROR");
  scr_error_set_prop(err, "context", 7, scr_dyn_retain((ScrDyn *)er));
  scr_throw_obj(err, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

/* ERR_UNHANDLED_ERROR through an untyped value. This unit renders the
 * primitive payloads inspect prints plainly; others report that they are
 * not supported. */
static void scr_ee_unhandled_error(const ScrDyn *er) {
  ScrJsonBuf text;
  scr_jb_init(&text);
  bool shown = true;
  switch (er->kind) {
  case SCR_DYN_UNDEF: scr_jb_puts(&text, "undefined"); break;
  case SCR_DYN_NULL: scr_jb_puts(&text, "null"); break;
  case SCR_DYN_BOOL: scr_jb_puts(&text, er->v.b ? "true" : "false"); break;
  case SCR_DYN_NUM: {
    char num[32];
    if (er->v.num == 0 && 1 / er->v.num < 0) {
      scr_jb_puts(&text, "-0");
    } else {
      size_t len = scr_f64_to_str(er->v.num, num);
      scr_jb_write(&text, num, len);
    }
    break;
  }
  case SCR_DYN_STR: {
    const ScrStr *s = er->v.str;
    for (size_t i = 0; i < s->len && shown; i++) {
      unsigned char c = (unsigned char)s->data[i];
      if (c < 0x20 || c == 0x7f || c == '\'' || c == '\\') shown = false;
    }
    if (s->len > 10000) shown = false;
    if (shown) {
      scr_jb_putc(&text, '\'');
      scr_jb_write(&text, s->data, s->len);
      scr_jb_putc(&text, '\'');
    }
    break;
  }
  default: shown = false; break;
  }
  ScrStr *message = scr_jb_finish(&text);
  if (shown) {
    scr_ee_throw_unhandled(message->data, message->len, er);
  } else {
    const char *refusal =
        "emit('error') through an untyped value with this non-Error payload and no 'error' listener is not supported yet";
    { ScrStr *refused = scr_str_new(refusal, strlen(refusal)); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
  }
  scr_str_release(message);
}

/* emit('error', ...) through an untyped value: errorMonitor first; with no
 * 'error' listener an Error payload throws itself and anything else throws
 * ERR_UNHANDLED_ERROR, Node's contract; otherwise listeners receive the
 * arguments as given, and typed listeners the payload as an Error. `render`
 * (util.inspect, when the call site links it) quotes the payload in the
 * ERR_UNHANDLED_ERROR message; without it only primitive payloads render. */
/* The untyped 'error' emit's decision, made after the errorMonitor
 * listeners ran (monitor_done false runs them here and now): the listeners
 * that remain decide, and a monitor that throws keeps its own exception. */
static bool scr_ee_emit_error_dyn_impl(ScrEmitter *em, ScrStr *name, ScrDyn *const *args,
                                       size_t argc, ScrStr *(*render)(ScrDyn *, double, double),
                                       bool monitor_done) {
  const ScrDyn *er = argc ? args[0] : scr_dyn_undefined();
  ScrError *err = scr_dyn_err_instanceof(er, SCR_ERR_ERROR) ? scr_errdyn_err_of(er) : NULL;
  bool had = false;
  if (!monitor_done) scr_ee_emit_mixed_va(em, SCR_EE_ERROR_MONITOR, args, argc, err != NULL, err);
  if (!scr_exc_pending()) {
    if (!scr_ee_has(em->reg, "error")) {
      if (err) {
        scr_dyn_throw(scr_dyn_retain((ScrDyn *)er));
      } else if (render) {
        ScrStr *shown = render((ScrDyn *)er, 0, 2);
        if (scr_exc_pending()) {
          /* A throwing inspect: Node quotes the payload's string conversion
           * instead, whose own throw propagates. */
          if (shown) scr_str_release(shown);
          scr_exc_clear();
          shown = scr_dyn_string_coerce_js(er);
        }
        if (shown) {
          scr_ee_throw_unhandled(shown->data, shown->len, er);
          scr_str_release(shown);
        }
      } else {
        scr_ee_unhandled_error(er);
      }
    } else {
      had = scr_ee_emit_mixed_va_quiet(em, name, args, argc, err != NULL, err);
    }
  }
  scr_error_release(err);
  return had;
}

static bool scr_ee_emit_error_dyn(ScrEmitter *em, ScrStr *name, ScrDyn *const *args, size_t argc,
                                  ScrStr *(*render)(ScrDyn *, double, double)) {
  return scr_ee_emit_error_dyn_impl(em, name, args, argc, render, false);
}

/* emit('error', ...args) from typed code whose payload is not statically
 * an Error (the arguments boxed): scr_ee_emit_error_dyn, quoting the
 * payload with `render`. */
bool scr_emitter_emit_error_value(ScrEmitter *em, ScrDyn *const *args, size_t argc,
                                  ScrStr *(*render)(ScrDyn *, double, double)) {
  ScrStr *name = scr_str_new("error", 5);
  bool had = scr_ee_emit_error_dyn(em, name, args, argc, render);
  scr_str_release(name);
  return had;
}

/* An untyped emit of a name typed code never fixes a tuple for (computed
 * names, runtime-internal registries): the arguments as given. */
bool scr_emitter_emit_flex(ScrEmitter *em, ScrStr *name, ScrDyn *const *args, size_t argc) {
  return scr_ee_emit_core(em, name, NULL, args ? args : scr_ee_no_args, argc, NULL);
}

bool scr_emitter_emit_message_out(ScrEmitter *em, ScrStr *name, const struct ScrMessage *message,
                                  ScrDyn *(*decode)(const struct ScrMessage *), ScrDyn **out) {
  ScrEeMessage state = {message, decode, NULL};
  bool had = scr_ee_emit_core(em, name, NULL, NULL, 0, &state);
  if (out)
    *out = state.decoded;
  else
    scr_dyn_release(state.decoded);
  return had;
}

bool scr_emitter_emit_message(ScrEmitter *em, ScrStr *name, const struct ScrMessage *message,
                              ScrDyn *(*decode)(const struct ScrMessage *)) {
  return scr_emitter_emit_message_out(em, name, message, decode, NULL);
}

/* emit(name, ...args) through an untyped value: the arguments as given.
 * 'error' keeps Node's unhandled-error contract, and the meta events reach
 * typed listeners with a string name. */
bool scr_emitter_emit_any(ScrEmitter *em, ScrStr *name, ScrDyn *const *args, size_t argc) {
  if (!scr_ee_is_error_monitor(name)) {
    if (scr_ee_is_name(name, "error")) return scr_ee_emit_error_dyn(em, name, args, argc, NULL);
    if (scr_ee_is_name(name, "newListener") || scr_ee_is_name(name, "removeListener")) {
      ScrStr *s = argc && args[0]->kind == SCR_DYN_STR ? args[0]->v.str : NULL;
      return scr_ee_emit_mixed_va(em, name, args, argc, s != NULL, s);
    }
  }
  return scr_ee_emit_core(em, name, NULL, args ? args : scr_ee_no_args, argc, NULL);
}

static SCR_TL ScrDyn *scr_ee_rejection_symbol;

static void scr_ee_rejection_symbol_teardown(void) {
  scr_dyn_release(scr_ee_rejection_symbol);
  scr_ee_rejection_symbol = NULL;
}

static ScrDyn *scr_ee_rejection_symbol_value(void) {
  static SCR_TL bool registered;
  if (!scr_ee_rejection_symbol) {
    if (!scr_sym_event_ops) return NULL;
    if (!registered) {
      registered = true;
      scr_atexit(scr_ee_rejection_symbol_teardown);
    }
    ScrStr *key = scr_str_new("nodejs.rejection", sizeof "nodejs.rejection" - 1);
    ScrSym *symbol = scr_sym_event_ops->registry(key);
    scr_str_release(key);
    scr_ee_rejection_symbol = scr_sym_event_ops->box(symbol);
    scr_sym_event_ops->release(symbol);
  }
  return scr_ee_rejection_symbol;
}

static void *scr_ee_als_retain(void *ctx) { return scr_als_ctx_retain((ScrAlsCtx *)ctx); }
static void scr_ee_als_release(void *ctx) { scr_als_ctx_release((ScrAlsCtx *)ctx); }

static ScrClosure *scr_ee_capture_new(ScrEmitter *em, ScrDyn *argv, ScrDyn *reason, void *fn) {
  ScrClosure *c = scr_closure_new(fn, 4);
  c->caps[0] = scr_box_new_obj(&scr_emitter_retain_v, &scr_emitter_release_v, &scr_emitter_trace);
  scr_box_set_ref(c->caps[0], scr_emitter_retain(em));
  c->caps[1] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(c->caps[1], argv);
  c->caps[2] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(c->caps[2], reason ? reason : scr_dyn_retain(scr_dyn_undefined()));
  c->caps[3] = scr_box_new_obj(&scr_ee_als_retain, &scr_ee_als_release, NULL);
  scr_box_set_ref(c->caps[3], scr_als_capture());
  return c;
}

static void scr_ee_capture_emit_error(ScrEmitter *em, ScrDyn *reason) {
  ScrStr *name = scr_str_new("error", 5);
  ScrDyn *args[1] = {reason};
  scr_emitter_emit_any(em, name, args, 1);
  scr_str_release(name);
}

static void scr_ee_capture_emit_pending(ScrEmitter *em) {
  if (!scr_exc_pending()) return;
  ScrCaught *caught = scr_exc_take();
  ScrDyn *thrown = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  scr_ee_capture_emit_error(em, thrown);
  scr_dyn_release(thrown);
}

static void scr_ee_capture_error(ScrEmitter *em, ScrDyn *reason) {
  bool prev = em->reg ? em->reg->capture : false;
  if (em->reg) em->reg->capture = false;
  scr_ee_capture_emit_error(em, reason);
  if (em->reg) em->reg->capture = prev;
}

static void scr_ee_capture_dispatch(ScrEmitter *em, ScrDyn *reason, ScrDyn *argv) {
  const ScrDynTypedRefRecipe *recipe = em->reg ? em->reg->recipe : NULL;
  ScrDyn *view = recipe ? scr_dyn_typed_box(em, recipe) : NULL;
  ScrDyn *symbol = view ? scr_ee_rejection_symbol_value() : NULL;
  ScrDyn *handler = symbol ? scr_dyn_symbol_key_get(view, symbol, true) : NULL;
  if (handler && !scr_exc_pending() && scr_dyn_is_callable(handler)) {
    size_t n = (size_t)scr_dyn_arr_len(argv) + 1;
    ScrDyn **call = malloc(n * sizeof *call);
    if (!call) scr_ee_oom();
    call[0] = reason;
    for (size_t i = 1; i < n; i++) call[i] = scr_dyn_index_get(argv, (double)(i - 1));
    scr_dyn_this_push_dyn(view);
    ScrDyn *result = scr_dyn_call(handler, call, n, "rejection");
    scr_dyn_this_pop();
    if (result) scr_dyn_release(result);
    for (size_t i = 1; i < n; i++)
      if (call[i]) scr_dyn_release(call[i]);
    free(call);
  } else if (!scr_exc_pending()) {
    scr_ee_capture_error(em, reason);
  }
  scr_dyn_release(handler);
  scr_dyn_release(view);
}

static void scr_ee_capture_job(ScrClosure *cb) {
  ScrEmitter *em = scr_box_get_ref(cb->caps[0]);
  ScrDyn *argv = scr_box_get_ref(cb->caps[1]);
  ScrDyn *reason = scr_box_get_ref(cb->caps[2]);
  ScrAlsCtx *als = scr_als_dispatch_enter(scr_box_get_ref(cb->caps[3]));
  if (em && argv && reason) scr_ee_capture_dispatch(em, reason, argv);
  scr_als_dispatch_leave(als);
  scr_emitter_release(em);
  scr_dyn_release(argv);
  scr_dyn_release(reason);
}

static ScrDyn *scr_ee_capture_reject(ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  ScrEmitter *em = scr_box_get_ref(cb->caps[0]);
  ScrDyn *argv = scr_box_get_ref(cb->caps[1]);
  if (em && argv) {
    ScrDyn *reason = argc ? scr_dyn_retain(args[0]) : scr_dyn_retain(scr_dyn_undefined());
    ScrClosure *next = scr_ee_capture_new(em, argv, reason, (void *)&scr_ee_capture_job);
    scr_box_release(next->caps[3]);
    next->caps[3] = scr_box_retain(cb->caps[3]);
    scr_next_tick(next);
  } else {
    scr_dyn_release(argv);
  }
  scr_emitter_release(em);
  return scr_dyn_retain(scr_dyn_undefined());
}

void scr_emitter_capture(ScrEmitter *em, ScrDyn *argv, ScrDyn *result) {
  if (!scr_emitter_capture_armed(em) || !result || result->kind == SCR_DYN_UNDEF ||
      result->kind == SCR_DYN_NULL) {
    scr_dyn_release(argv);
    scr_dyn_release(result);
    return;
  }
  if (result->kind == SCR_DYN_PROMISE) {
    scr_emitter_capture_promise(em, argv, scr_promise_retain(result->v.promise));
    scr_dyn_release(result);
    return;
  }
  ScrDyn *then = scr_ee_read_member(result, "then", 4);
  if (!then) {
    scr_ee_capture_emit_pending(em);
    scr_dyn_release(argv);
    scr_dyn_release(result);
    return;
  }
  if (scr_dyn_is_callable(then)) {
    ScrClosure *held = scr_ee_capture_new(em, argv, NULL, NULL);
    ScrDyn *reject =
        scr_dyn_new_func(scr_closure_retain(held), scr_ee_capture_reject, 1, "events", "reject");
    ScrDyn *call[2] = {scr_dyn_undefined(), reject};
    scr_dyn_this_push_dyn(result);
    ScrDyn *answered = scr_dyn_call(then, call, 2, "then");
    scr_dyn_this_pop();
    if (answered) scr_dyn_release(answered);
    scr_ee_capture_emit_pending(em);
    scr_dyn_release(reject);
    scr_closure_release(held);
  } else {
    scr_dyn_release(argv);
  }
  scr_dyn_release(then);
  scr_dyn_release(result);
}

static void scr_ee_capture_react(void *ctx, ScrPromise *settled) {
  ScrClosure *held = ctx;
  scr_promise_settled_now(settled);
  if (!scr_exc_pending()) return;
  ScrCaught *caught = scr_exc_take();
  ScrDyn *reason = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  ScrEmitter *em = scr_box_get_ref(held->caps[0]);
  ScrDyn *argv = scr_box_get_ref(held->caps[1]);
  if (em && argv) {
    ScrClosure *next = scr_ee_capture_new(em, argv, reason, (void *)&scr_ee_capture_job);
    scr_box_release(next->caps[3]);
    next->caps[3] = scr_box_retain(held->caps[3]);
    scr_next_tick(next);
  } else {
    scr_dyn_release(argv);
    scr_dyn_release(reason);
  }
  scr_emitter_release(em);
}

static void scr_ee_capture_react_drop(void *ctx) { scr_closure_release(ctx); }

static const ScrPromiseReaction scr_ee_capture_reaction = {scr_ee_capture_react,
                                                           scr_ee_capture_react_drop};

void scr_emitter_capture_promise(ScrEmitter *em, ScrDyn *argv, ScrPromise *promise) {
  if (!scr_emitter_capture_armed(em) || !promise) {
    scr_dyn_release(argv);
    scr_promise_release(promise);
    return;
  }
  scr_promise_react(promise, &scr_ee_capture_reaction, scr_ee_capture_new(em, argv, NULL, NULL));
  scr_promise_release(promise);
}

ScrClosure *scr_emitter_capture_wrap(ScrEmitter *em, ScrStr *name, ScrClosure *adapter) {
  ScrClosure *wrapper = scr_closure_new(adapter->fn, 3);
  wrapper->caps[0] = adapter->caps[0];
  adapter->caps[0] = NULL;
  wrapper->caps[1] =
      scr_box_new_obj(&scr_emitter_retain_v, &scr_emitter_release_v, &scr_emitter_trace);
  scr_box_set_ref(wrapper->caps[1], scr_emitter_retain(em));
  ScrDyn *name_value = scr_str_is_symbol_key(name) ? scr_ee_sym_box(scr_str_symbol_key_sym(name))
                                                   : scr_dyn_new_str(name);
  wrapper->caps[2] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, &scr_dyn_trace_v);
  scr_box_set_ref(wrapper->caps[2], name_value);
  scr_closure_release(adapter);
  return wrapper;
}

/* Handle event registries use checked callbacks for every tuple, including
 * errors. Keep this separate from the statically typed Error ABI above. */
bool scr_emitter_emit_error_flex(ScrEmitter *em, ScrDyn *error) {
  scr_ee_emit_error_monitor(em, NULL, &error, 1);
  if (scr_exc_pending()) return false;
  if (!scr_ee_has(em->reg, "error")) {
    scr_dyn_throw(scr_dyn_retain(error));
    return false;
  }
  ScrStr *name = scr_str_new("error", 5);
  bool had = scr_ee_emit_core_quiet(em, name, NULL, &error, 1, NULL);
  scr_str_release(name);
  return had;
}

/* emit('error', ...) — Node's special event: the errorMonitor listeners run
 * BEFORE the decision, and the decision reads the 'error' listeners that
 * remain: a monitor that installs one makes the emit handled, one that
 * removes the last makes it throw (the payload itself; catchable, uncaught
 * exits 1 with the error report). A monitor that throws keeps its own
 * exception. Only with no listener left does the payload THROW. err is
 * borrowed; the throw takes its own +1. */
static void scr_ee_emit_error_monitor_va(ScrEmitter *em, ...) {
  va_list ap;
  va_start(ap, em);
  scr_ee_emit_error_monitor(em, &ap, NULL, 0);
  va_end(ap);
}

bool scr_emitter_emit_error(ScrEmitter *em, ScrStr *name, ScrError *err) {
  scr_ee_emit_error_monitor_va(em, err);
  if (scr_exc_pending()) return false;
  if (!scr_ee_has(em->reg, "error")) {
    scr_throw_obj(scr_error_retain(err), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    return false;
  }
  return scr_ee_emit_va_quiet(em, name, err);
}

bool scr_emitter_emit_error_mixed(ScrEmitter *em, ScrStr *name, ScrError *err,
                                  ScrDyn *const *args, size_t argc) {
  scr_ee_emit_mixed_va(em, SCR_EE_ERROR_MONITOR, args, argc, 1, err);
  if (scr_exc_pending()) return false;
  if (!scr_ee_has(em->reg, "error")) {
    scr_throw_obj(scr_error_retain(err), &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    return false;
  }
  return scr_ee_emit_mixed_va_quiet(em, name, args, argc, 1, err);
}

static bool scr_ee_emit_carried_va_quiet(ScrEmitter *em, ScrStr *name, ScrDyn *const *args,
                                         size_t argc, ...) {
  va_list ap;
  va_start(ap, argc);
  bool had = scr_ee_emit_carried_core_quiet(em, name, &ap, args, argc);
  va_end(ap);
  return had;
}

/* The carried 'error' emit's errorMonitor dispatch: its typed tuple is the
 * Error the payload stands for, and a listener registered through an
 * untyped value reads the payload itself. */
static void scr_ee_emit_error_monitor_carried(ScrEmitter *em, ScrDyn *const *args, size_t argc,
                                              ...) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, SCR_EE_ERROR_MONITOR) : NULL;
  if (!b || b->n == 0) return;
  va_list ap;
  va_start(ap, argc);
  scr_ee_emit_carried_core(em, SCR_EE_ERROR_MONITOR, &ap, args, argc);
  va_end(ap);
}

/* emit('error') of a reason that is not an Error, from a unit that holds
 * it as one (a stream): `err` only stands for the value `args[0]` inside
 * the runtime. Listeners registered through untyped values and typed
 * listeners receive the value, a typed listener through its checked-dynamic
 * call (a parameter that does not admit the value fails its conversion by
 * name; no listener is handed an Error the program never made). The
 * runtime's own listeners, which have no such call, receive `err`. With no
 * 'error' listener the value is unhandled by the untyped emit itself (the
 * error monitor, then ERR_UNHANDLED_ERROR), so that path stays the one
 * function it is for programs that never reach this entry. Borrows err and
 * args. */
bool scr_emitter_emit_error_carried(ScrEmitter *em, ScrStr *name, ScrError *err,
                                    ScrDyn *const *args, size_t argc) {
  scr_ee_emit_error_monitor_carried(em, args, argc, err);
  if (scr_exc_pending()) return false;
  if (!scr_ee_has(em->reg, "error"))
    return scr_ee_emit_error_dyn_impl(em, name, args, argc, NULL, true);
  return scr_ee_emit_carried_va_quiet(em, name, args, argc, err);
}

/* ── introspection ────────────────────────────────────────────────────── */

/* The stream unit's registration probe (any unit's, really). */
bool scr_emitter_has(ScrEmitter *em, const char *name) {
  return scr_ee_has(em->reg, name);
}

double scr_emitter_listener_count(ScrEmitter *em, ScrStr *name) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  return b ? (double)b->n : 0;
}

/* listenerCount(name, fn): entries matching fn by identity. */
double scr_emitter_listener_count_fn(ScrEmitter *em, ScrStr *name, ScrClosure *fn) {
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  if (!b) return 0;
  size_t count = 0;
  for (size_t i = 0; i < b->n; i++) {
    if (scr_ee_entry_matches(b->ls[i], fn)) count++;
  }
  return (double)count;
}

/* A checked-dynamic filter must compare the original closure, never a
 * newly built call adapter. Node treats a nullish filter as omitted;
 * other non-functions cannot match a registered listener. All borrowed. */
double scr_emitter_listener_count_dyn(ScrEmitter *em, ScrStr *name, const ScrDyn *fn) {
  if (fn->kind == SCR_DYN_NULL || fn->kind == SCR_DYN_UNDEF)
    return scr_emitter_listener_count(em, name);
  return fn->kind == SCR_DYN_FUNC
    ? scr_emitter_listener_count_fn(em, name, fn->v.fn.clo)
    : 0;
}

/* One eventNames() element: the symbol itself for a symbol-keyed bucket,
 * the name's bytes otherwise. The array slot owns the +1. */
static ScrDyn *scr_ee_name_value(const ScrEeBucket *b) {
  if (!b->sym) return scr_dyn_new_str(b->name);
  if (!scr_sym_event_ops) scr_trap("scriptc: symbol event names need the symbol runtime unit\n");
  return scr_sym_event_ops->box(b->sym);
}

/* eventNames(): +1 checked-dynamic array of the bucket keys in Node's
 * _events property order — integer-index string names ('0', '1', ...)
 * ascending, then the other string names, then the symbols, each group in
 * first-registration order (undefined and symbols sort after every
 * string key in an object's own key order). Reserved-but-empty buckets
 * (the stream pre-created keys) are invisible until a listener lands. */
ScrDyn *scr_emitter_event_names(ScrEmitter *em) {
  ScrDyn *out = scr_dyn_new_arr();
  if (!em->reg) return out;
  size_t count = 0, syms = 0;
  for (ScrEeBucket *b = em->reg->head; b; b = b->next) {
    if (b->n == 0) continue;
    /* Node lists the errorMonitor symbol; it is a registry key here, never
     * a symbol value, so the array cannot carry it. */
    if (scr_ee_is_error_monitor(b->name)) {
      scr_dyn_release(out);
      scr_ee_symbol_name_fence("eventNames()");
      return scr_dyn_new_arr();
    }
    if (b->sym) syms++;
    else count++;
  }
  ScrEeBucket **live = count ? malloc(count * sizeof *live) : NULL;
  ScrKeyIndex *indexed = count ? malloc(count * sizeof *indexed) : NULL;
  ScrEeBucket **symbols = syms ? malloc(syms * sizeof *symbols) : NULL;
  if ((count && (!live || !indexed)) || (syms && !symbols)) scr_ee_oom();
  size_t n = 0, k = 0, m = 0;
  for (ScrEeBucket *b = em->reg->head; b; b = b->next) {
    if (b->n == 0) continue;
    if (b->sym) {
      symbols[m++] = b;
      continue;
    }
    uint32_t index;
    if (scr_key_array_index(b->name->data, b->name->len, &index)) {
      indexed[k].index = index;
      indexed[k].entry = n;
      k++;
    }
    live[n++] = b;
  }
  if (k > 1) qsort(indexed, k, sizeof *indexed, scr_key_index_compare);
  for (size_t i = 0; i < k; i++)
    scr_dyn_arr_push(out, scr_ee_name_value(live[indexed[i].entry]));
  for (size_t i = 0; i < n; i++) {
    uint32_t index;
    if (!scr_key_array_index(live[i]->name->data, live[i]->name->len, &index))
      scr_dyn_arr_push(out, scr_ee_name_value(live[i]));
  }
  for (size_t i = 0; i < m; i++) scr_dyn_arr_push(out, scr_ee_name_value(symbols[i]));
  free(indexed);
  free(live);
  free(symbols);
  return out;
}

/* listeners(name) / rawListeners(name): +1 closure array in list order.
 * The once wrapper is runtime-internal here, so BOTH forms answer the
 * original listeners (SEMANTICS.md documents the rawListeners
 * divergence). */
static ScrArrOps scr_ee_closure_arr_ops = { &scr_closure_retain_v, &scr_closure_release_v,
                                                  &scr_closure_trace_v };

ScrArr *scr_emitter_listeners(ScrEmitter *em, ScrStr *name) {
  ScrArr *out = scr_arr_new_ops(&scr_ee_closure_arr_ops, 0);
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  if (b) {
    for (size_t i = 0; i < b->n; i++) {
      scr_arr_push_ref(out, scr_closure_retain(scr_ee_entry_fn(b->ls[i])));
    }
  }
  return out;
}

/* rawListeners(name) through an untyped value (+1 array): Node's answers —
 * the original for a plain listener, and the once wrapper for a once()
 * registration (see scr_ee_once_wrapper). */
ScrDyn *scr_emitter_raw_listeners_dyn(ScrEmitter *em, ScrStr *name) {
  ScrDyn *out = scr_dyn_new_arr();
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  for (size_t i = 0; b != NULL && i < b->n; i++) {
    ScrEeEntry *e = b->ls[i];
    ScrDyn *fn = e->once ? scr_ee_once_wrapper(em, b->name, e) : scr_ee_entry_dyn(e);
    if (fn == NULL) {
      scr_dyn_release(out);
      const char *message = "listeners() through an untyped value of an event with a typed listener is not supported yet";
      { ScrStr *refused = scr_str_new(message, strlen(message)); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
      return scr_dyn_new_arr();
    }
    scr_dyn_arr_push(out, fn);
  }
  return out;
}

/* listeners(name) / rawListeners(name) through an untyped value: a +1
 * checked-dynamic array of the listener functions in list order. A
 * listener registered with typed parameters has no checked-dynamic
 * function value, so such a bucket reports that it is not supported. */
ScrDyn *scr_emitter_listeners_dyn(ScrEmitter *em, ScrStr *name) {
  ScrDyn *out = scr_dyn_new_arr();
  ScrEeBucket *b = em->reg ? scr_ee_bucket_of(em->reg, name) : NULL;
  for (size_t i = 0; b && i < b->n; i++) {
    ScrDyn *fn = scr_ee_entry_dyn(b->ls[i]);
    if (!fn) {
      scr_dyn_release(out);
      const char *message = "listeners() through an untyped value of an event with a typed listener is not supported yet";
      { ScrStr *refused = scr_str_new(message, strlen(message)); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
      return scr_dyn_new_arr();
    }
    scr_dyn_arr_push(out, fn);
  }
  return out;
}

/* ── max listeners ────────────────────────────────────────────────────── */

/* The checked-dynamic setMaxListeners ladder: non-numbers throw Node's
 * ERR_INVALID_ARG_TYPE ("The \"setMaxListeners\" argument must be of
 * type number. Received ..."), numbers run the range gate below.
 * Borrowed dyn; +1 receiver either way (the pending check unwinds). */
ScrEmitter *scr_emitter_set_max_chk(ScrEmitter *em, const ScrDyn *n) {
  if (n->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail("setMaxListeners", "of type number", n);
    return scr_emitter_retain(em);
  }
  return scr_emitter_set_max(em, n->v.num);
}

ScrEmitter *scr_emitter_set_max(ScrEmitter *em, double n) {
  if (!(n >= 0)) { /* negatives and NaN — Node's validateNumber */
    char num[32];
    size_t nlen = scr_f64_to_str(n, num);
    char msg[128];
    int len = snprintf(msg, sizeof msg,
                       "The value of \"setMaxListeners\" is out of range. It must be >= 0. Received %.*s",
                       (int)nlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return scr_emitter_retain(em); /* the pending check unwinds */
  }
  scr_ee_reg_ensure(em)->max = n;
  return scr_emitter_retain(em);
}

double scr_emitter_get_max(ScrEmitter *em) {
  if (em->reg && em->reg->max >= 0) return em->reg->max;
  return scr_emitter_default_max;
}

/* The checked-dynamic defaultMaxListeners ladder — `name` picks the
 * message's slot ("setMaxListeners" for the static call,
 * "defaultMaxListeners" for the module-property assignment, Node's own
 * split). Borrowed. */
void scr_emitter_set_default_max_chk(const ScrDyn *n, const ScrStr *name) {
  if (n->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail(name->data, "of type number", n);
    return;
  }
  if (!(n->v.num >= 0)) {
    char num[32];
    size_t nlen = scr_f64_to_str(n->v.num, num);
    char msg[128];
    int len = snprintf(msg, sizeof msg,
                       "The value of \"%s\" is out of range. It must be >= 0. Received %.*s",
                       name->data, (int)nlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return;
  }
  scr_emitter_set_default_max(n->v.num);
}

void scr_emitter_set_default_max(double n) {
  if (!(n >= 0)) { /* negatives and NaN — Node's validateNumber(n, "setMaxListeners", 0) */
    char num[32];
    size_t nlen = scr_f64_to_str(n, num);
    char msg[128];
    int len = snprintf(msg, sizeof msg,
                       "The value of \"setMaxListeners\" is out of range. It must be >= 0. Received %.*s",
                       (int)nlen, num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return; /* the pending check unwinds */
  }
  scr_emitter_default_max = n;
}
double scr_emitter_get_default_max(void) { return scr_emitter_default_max; }

/* The events module's ES module namespace holds a copy of
 * defaultMaxListeners, taken when the program starts; ESM namespace
 * and named-import reads answer it. module.syncBuiltinESMExports() copies
 * the current value into it. */
static SCR_TL double scr_emitter_esm_default_max = 10;
double scr_emitter_esm_default_max_get(void) { return scr_emitter_esm_default_max; }
void scr_emitter_esm_sync(void) { scr_emitter_esm_default_max = scr_emitter_default_max; }

/* events.once with a signal (scr_events_once_signal.c) undoes an add whose
 * 'newListener' announcement threw. */
void scr_emitter_unadd_quiet(ScrEmitter *em, ScrStr *name, ScrClosure *cb) {
  scr_ee_unadd(em, name, cb);
}
