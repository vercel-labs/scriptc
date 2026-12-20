#include "scr_runtime.h"
#include "scr_dyn_ops.h"

enum { SCR_ADS_USE, SCR_ADS_ADOPT, SCR_ADS_DEFER, SCR_ADS_FALLBACK };

typedef struct {
  ScrDyn *value;
  ScrDyn *method;
  unsigned kind;
  bool value_traced, method_traced;
} ScrAdsResource;

typedef struct {
  size_t rc;
  bool disposed;
  ScrAdsResource *items;
  size_t len, cap;
  ScrCaught *parked_error;
  ScrPromise *parked_result;
  bool parked_error_traced, parked_result_traced;
} ScrAdsStack;

static bool scr_ads_traced(const ScrDyn *value) {
  return value && value->kind > SCR_DYN_STR && value->kind != SCR_DYN_UNDEF;
}

static void scr_ads_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  ScrAdsStack *s = ptr;
  for (size_t i = 0; i < s->len; i++) {
    ScrAdsResource *r = &s->items[i];
    r->value_traced = scr_ads_traced(r->value);
    r->method_traced = scr_ads_traced(r->method);
    if (r->value_traced) visit(r->value, ctx);
    if (r->method_traced) visit(r->method, ctx);
  }
  s->parked_error_traced = s->parked_error != NULL;
  if (s->parked_error_traced) visit(s->parked_error, ctx);
  s->parked_result_traced = s->parked_result != NULL;
  if (s->parked_result_traced) visit(s->parked_result, ctx);
}

static void scr_ads_gcfree(void *ptr) {
  ScrAdsStack *s = ptr;
  for (size_t i = 0; i < s->len; i++) {
    ScrDyn *value = s->items[i].value;
    ScrDyn *method = s->items[i].method;
    s->items[i].value = NULL;
    s->items[i].method = NULL;
    if (!s->items[i].value_traced && value) scr_dyn_consumer_ops_acquire()->release(value);
    if (!s->items[i].method_traced && method) scr_dyn_consumer_ops_acquire()->release(method);
  }
  if (!s->parked_error_traced) scr_caught_release(s->parked_error);
  if (!s->parked_result_traced) scr_promise_release(s->parked_result);
  free(s->items);
  scr_obj_free_note();
  scr_cyc_free(ptr);
}

static void scr_ads_destroy(void *ptr) {
  ScrAdsStack *s = ptr;
  for (size_t i = 0; i < s->len; i++) {
    ScrDyn *value = s->items[i].value;
    ScrDyn *method = s->items[i].method;
    s->items[i].value = NULL;
    s->items[i].method = NULL;
    if (value) scr_dyn_consumer_ops_acquire()->release(value);
    if (method) scr_dyn_consumer_ops_acquire()->release(method);
  }
  s->len = 0;
  scr_caught_release(s->parked_error);
  scr_promise_release(s->parked_result);
  s->parked_error = NULL;
  s->parked_result = NULL;
  scr_ads_gcfree(ptr);
}

static void *scr_ads_retain(void *ptr) {
  ((ScrAdsStack *)ptr)->rc++;
  return ptr;
}

static void scr_ads_release(void *ptr) {
  ScrAdsStack *s = ptr;
  if (!s) return;
  if (--s->rc == 0) {
    scr_cyc_dead(s);
    scr_rc_destroy(s, scr_ads_destroy);
  } else scr_cyc_released(s);
}

static void scr_ads_push(ScrAdsStack *s, ScrDyn *value, ScrDyn *method, unsigned kind) {
  if (s->len == s->cap) {
    size_t cap = s->cap ? s->cap * 2 : 4;
    ScrAdsResource *items = realloc(s->items, cap * sizeof *items);
    if (!items) scr_trap("scriptc: out of memory\n");
    s->items = items;
    s->cap = cap;
  }
  s->items[s->len++] = (ScrAdsResource){value, method, kind, false, false};
}

static ScrAdsStack *scr_ads_of(const ScrDyn *value) {
  return value && value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_ASYNC_DISPOSABLE_STACK
    ? value->v.handle.ptr : NULL;
}

bool scr_async_disposable_stack_is(const ScrDyn *value) { return scr_ads_of(value) != NULL; }

static ScrAdsStack *scr_ads_receiver(const ScrDyn *self, const char *name) {
  ScrAdsStack *s = scr_ads_of(self);
  ScrJsonBuf message;
  if (!s) {
    scr_jb_init(&message);
    scr_jb_puts(&message, "Method AsyncDisposableStack.prototype.");
    scr_jb_puts(&message, name);
    scr_jb_puts(&message, " called on incompatible receiver ");
    scr_ds_put_value(&message, self);
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
    return NULL;
  }
  if (s->disposed) {
    scr_jb_init(&message);
    scr_jb_puts(&message, "Cannot call AsyncDisposableStack.prototype.");
    scr_jb_puts(&message, name);
    scr_jb_puts(&message, " on an already-disposed DisposableStack");
    scr_throw_error(SCR_ERR_REFERENCE, scr_jb_finish(&message));
    return NULL;
  }
  return s;
}

bool scr_async_disposable_stack_use(const ScrDyn *stack, const ScrDyn *value) {
  ScrAdsStack *s = scr_ads_receiver(stack, "use");
  if (!s) return false;
  if (value->kind == SCR_DYN_NULL || value->kind == SCR_DYN_UNDEF) {
    scr_ads_push(s, scr_dyn_retain((ScrDyn *)value), NULL, SCR_ADS_USE);
    return true;
  }
  ScrDyn *method = scr_dyn_using_method(value, true);
  if (!method) return false;
  scr_ads_push(s, scr_dyn_retain((ScrDyn *)value), method, SCR_ADS_USE);
  return true;
}

static bool scr_ads_use_callback(const ScrDyn *stack, const ScrDyn *value,
                                 const ScrDyn *dispose, unsigned kind) {
  ScrAdsStack *s = scr_ads_receiver(stack, "use");
  if (!s) return false;
  scr_ads_push(s, scr_dyn_retain((ScrDyn *)value), scr_dyn_retain((ScrDyn *)dispose), kind);
  return true;
}

bool scr_async_disposable_stack_use_callback(const ScrDyn *stack, const ScrDyn *value,
                                             const ScrDyn *dispose) {
  return scr_ads_use_callback(stack, value, dispose, SCR_ADS_ADOPT);
}

bool scr_async_disposable_stack_use_fallback(const ScrDyn *stack, const ScrDyn *value,
                                             const ScrDyn *dispose) {
  return scr_ads_use_callback(stack, value, dispose, SCR_ADS_FALLBACK);
}

bool scr_async_disposable_stack_adopt(const ScrDyn *stack, const ScrDyn *value,
                                      const ScrDyn *on_dispose) {
  ScrAdsStack *s = scr_ads_receiver(stack, "adopt");
  if (!s || !scr_disposable_callable(on_dispose)) return false;
  scr_ads_push(s, scr_dyn_retain((ScrDyn *)value), scr_dyn_retain((ScrDyn *)on_dispose), SCR_ADS_ADOPT);
  return true;
}

static bool scr_ads_defer(const ScrDyn *stack, const ScrDyn *on_dispose) {
  ScrAdsStack *s = scr_ads_receiver(stack, "defer");
  if (!s || !scr_disposable_callable(on_dispose)) return false;
  scr_ads_push(s, NULL, scr_dyn_retain((ScrDyn *)on_dispose), SCR_ADS_DEFER);
  return true;
}

typedef struct {
  size_t rc;
  ScrDyn *stack;
  ScrDyn *parked;
  size_t index;
  ScrCaught *error;
  ScrPromise *result;
  ScrAlsCtx *als;
  bool stack_traced, parked_traced, error_traced, result_traced, als_traced;
} ScrAdsJob;

static void scr_ads_job_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  ScrAdsJob *job = ptr;
  job->stack_traced = job->stack != NULL;
  if (job->stack_traced) visit(job->stack, ctx);
  job->parked_traced = job->parked != NULL;
  if (job->parked_traced) visit(job->parked, ctx);
  job->error_traced = job->error != NULL;
  if (job->error_traced) visit(job->error, ctx);
  job->result_traced = job->result != NULL;
  if (job->result_traced) visit(job->result, ctx);
  job->als_traced = job->als != NULL;
  if (job->als_traced) visit(job->als, ctx);
}

static void scr_ads_job_gcfree(void *ptr) {
  ScrAdsJob *job = ptr;
  if (!job->stack_traced) scr_dyn_release(job->stack);
  if (!job->parked_traced) scr_dyn_release(job->parked);
  if (!job->error_traced) scr_caught_release(job->error);
  if (!job->result_traced) scr_promise_release(job->result);
  if (!job->als_traced) scr_als_ctx_release(job->als);
  scr_cyc_free(job);
}

static void scr_ads_job_free(void *ptr) {
  ScrAdsJob *job = ptr;
  scr_dyn_release(job->stack);
  scr_dyn_release(job->parked);
  scr_caught_release(job->error);
  scr_promise_release(job->result);
  scr_als_ctx_release(job->als);
  scr_cyc_free(job);
}

static ScrCycType scr_ads_job_type = {&scr_ads_job_trace, &scr_ads_job_gcfree, SCR_CYC_KIND_NONE};

static ScrDyn *scr_ads_box(ScrAdsStack *s);

static void scr_ads_job_release(ScrAdsJob *job) {
  if (--job->rc == 0) {
    scr_cyc_dead(job);
    scr_ads_job_free(job);
  } else {
    scr_cyc_released(job);
  }
}

static void scr_ads_record(ScrAdsJob *job, ScrCaught *caught) {
  if (!caught) return;
  if (!job->error) {
    job->error = caught;
    return;
  }
  scr_rethrow(caught);
  scr_caught_release(caught);
  scr_exc_suppress(job->error);
  job->error = scr_exc_take();
}

static void scr_ads_step(ScrAdsJob *job);

static void scr_ads_react(void *ctx, ScrPromise *settled) {
  ScrAdsJob *job = ctx;
  ScrAlsCtx *prev_als = scr_als_dispatch_enter(job->als);
  ScrAdsStack *s = scr_ads_of(job->parked);
  job->stack = scr_dyn_retain(job->parked);
  if (s != NULL) {
    job->error = s->parked_error;
    s->parked_error = NULL;
    job->result = s->parked_result;
    s->parked_result = NULL;
  }
  job->parked = NULL;
  scr_promise_settled_now(settled);
  if (scr_exc_pending()) scr_ads_record(job, scr_exc_take());
  job->rc++;
  scr_ads_step(job);
  scr_ads_job_release(job);
  scr_als_dispatch_leave(prev_als);
}

static void scr_ads_drop(void *ctx) { scr_ads_job_release(ctx); }

static const ScrPromiseReaction scr_ads_reaction = {&scr_ads_react, &scr_ads_drop, true};

static void scr_ads_step(ScrAdsJob *job) {
  ScrAdsStack *s = scr_ads_of(job->stack);
  while (s != NULL && job->index > 0) {
    ScrAdsResource *slot = &s->items[--job->index];
    ScrAdsResource r = *slot;
    ScrDyn *out;
    bool fallback = r.kind == SCR_ADS_FALLBACK;
    if (r.kind == SCR_ADS_USE && r.method == NULL) {
      out = scr_dyn_retain(scr_dyn_undefined());
    } else if (r.kind == SCR_ADS_USE) {
      fallback = scr_dyn_using_sync_fallback(r.method);
      out = scr_dyn_using_dispose(r.method, r.value);
    } else {
      ScrDyn *args[1] = {r.value};
      scr_dyn_this_push_dyn(scr_dyn_undefined());
      out = r.kind == SCR_ADS_ADOPT || r.kind == SCR_ADS_FALLBACK
                ? scr_dyn_call(r.method, args, 1, "onDisposeAsync")
                : scr_dyn_call(r.method, NULL, 0, "onDisposeAsync");
      scr_dyn_this_pop();
    }
    scr_dyn_consumer_ops_acquire()->release(r.value);
    if (r.method) scr_dyn_consumer_ops_acquire()->release(r.method);
    slot->value = NULL;
    slot->method = NULL;
    if (!out) {
      scr_ads_record(job, scr_exc_take());
      if (!fallback) continue;
      out = scr_dyn_retain(scr_dyn_undefined());
    }
    ScrPromise *wait = scr_dyn_promise_resolve(out, NULL);
    scr_dyn_consumer_ops_acquire()->release(out);
    job->rc++;
    s->parked_error = job->error;
    job->error = NULL;
    s->parked_result = job->result;
    job->result = NULL;
    job->parked = job->stack;
    job->stack = NULL;
    scr_promise_react_dyn(wait, &scr_ads_reaction, job, NULL);
    scr_promise_release(wait);
    return;
  }
  if (job->error) {
    scr_rethrow(job->error);
    scr_promise_reject_pending(job->result);
  } else {
    scr_promise_fulfill_void(job->result);
  }
}

static ScrDyn *scr_ads_rejected_promise(void) {
  ScrPromise *p = scr_promise_new();
  scr_promise_reject_pending(p);
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

static ScrDyn *scr_ads_dispose_async(const ScrDyn *self) {
  ScrAdsStack *s = scr_ads_of(self);
  if (!s) {
    static const char message[] = "Receiver is not an AsyncDisposableStack";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return scr_ads_rejected_promise();
  }
  if (s->disposed) {
    ScrPromise *p = scr_promise_new();
    scr_promise_fulfill_void(p);
    ScrDyn *out = scr_dyn_new_promise(p);
    scr_promise_release(p);
    return out;
  }
  s->disposed = true;
  ScrAdsJob *job = scr_cyc_alloc(sizeof *job, &scr_ads_job_type);
  job->rc = 1;
  job->stack = scr_ads_box(s);
  job->index = s->len;
  job->error = NULL;
  job->als = scr_als_capture();
  job->result = scr_promise_new();
  ScrPromise *result = scr_promise_retain(job->result);
  scr_ads_step(job);
  scr_ads_job_release(job);
  ScrDyn *out = scr_dyn_new_promise(result);
  scr_promise_release(result);
  return out;
}

static SCR_TL ScrDyn *scr_ads_method_values[5];
static const char *const scr_ads_method_names[] = {"use", "adopt", "defer", "move", "disposeAsync"};
static const uint32_t scr_ads_method_lengths[] = {1, 2, 1, 0, 0};
enum { SCR_ADS_M_USE, SCR_ADS_M_ADOPT, SCR_ADS_M_DEFER, SCR_ADS_M_MOVE, SCR_ADS_M_DISPOSE_ASYNC };

static ScrAdsStack *scr_ads_alloc(void);

static ScrDyn *scr_ads_method_call(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  unsigned index = (unsigned)scr_box_get_f64(clo->caps[0]);
  ScrDyn *self = scr_dyn_this_get();
  const ScrDyn *arg0 = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *arg1 = argc > 1 ? args[1] : scr_dyn_undefined();
  ScrDyn *out = NULL;
  switch (index) {
  case SCR_ADS_M_USE:
    if (scr_async_disposable_stack_use(self, arg0)) out = scr_dyn_retain((ScrDyn *)arg0);
    break;
  case SCR_ADS_M_ADOPT:
    if (scr_async_disposable_stack_adopt(self, arg0, arg1)) out = scr_dyn_retain((ScrDyn *)arg0);
    break;
  case SCR_ADS_M_DEFER:
    if (scr_ads_defer(self, arg0)) out = scr_dyn_retain(scr_dyn_undefined());
    break;
  case SCR_ADS_M_MOVE: {
    ScrAdsStack *s = scr_ads_receiver(self, "move");
    if (!s) break;
    ScrAdsStack *moved = scr_ads_alloc();
    moved->items = s->items;
    moved->len = s->len;
    moved->cap = s->cap;
    s->items = NULL;
    s->len = s->cap = 0;
    s->disposed = true;
    out = scr_ads_box(moved);
    scr_ads_release(moved);
    break;
  }
  default:
    out = scr_ads_dispose_async(self);
    break;
  }
  scr_dyn_consumer_ops_acquire()->release(self);
  return out;
}

static ScrDyn *scr_ads_method_value(unsigned index) {
  if (!scr_ads_method_values[index]) {
    ScrClosure *clo = scr_closure_new(NULL, 1);
    clo->caps[0] = scr_box_new(SCR_BOX_F64);
    scr_box_set_f64(clo->caps[0], (double)index);
    scr_ads_method_values[index] = scr_dyn_new_func(clo, scr_ads_method_call, scr_ads_method_lengths[index],
                                                    "", scr_ads_method_names[index]);
  }
  return scr_dyn_retain(scr_ads_method_values[index]);
}

static ScrDyn *scr_ads_get(void *ptr, const char *key, size_t len) {
  ScrAdsStack *s = ptr;
  if (len == 8 && memcmp(key, "disposed", 8) == 0) return scr_dyn_new_bool(s->disposed);
  for (unsigned i = 0; i < sizeof scr_ads_method_names / sizeof scr_ads_method_names[0]; i++) {
    if (strlen(scr_ads_method_names[i]) == len && memcmp(key, scr_ads_method_names[i], len) == 0)
      return scr_ads_method_value(i);
  }
  return NULL;
}

static bool scr_ads_set(void *ptr, const char *key, size_t len, const ScrDyn *value) {
  (void)ptr;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

static ScrDyn *scr_ads_symbol_get(void *ptr, const ScrDyn *key) {
  (void)ptr;
  if (scr_dyn_is_async_dispose_symbol(key)) return scr_ads_method_value(SCR_ADS_M_DISPOSE_ASYNC);
  if (key->kind != SCR_DYN_SYMBOL) return NULL;
  const ScrDyn *tag = scr_dyn_to_string_tag_symbol();
  if (tag && key->v.symbol.value == tag->v.symbol.value) {
    ScrStr *text = scr_str_new("AsyncDisposableStack", 20);
    ScrDyn *value = scr_dyn_new_str(text);
    scr_str_release(text);
    return value;
  }
  return NULL;
}

static ScrDyn *scr_ads_inspect_view(void *ptr) {
  (void)ptr;
  return scr_dyn_new_obj();
}

static void scr_ads_teardown(void) {
  for (size_t i = 0; i < sizeof scr_ads_method_values / sizeof scr_ads_method_values[0]; i++) {
    scr_dyn_consumer_ops_acquire()->release(scr_ads_method_values[i]);
    scr_ads_method_values[i] = NULL;
  }
}

static const ScrDynHandleOps scr_ads_ops = {
    .cls = "AsyncDisposableStack",
    .retain = scr_ads_retain,
    .release = scr_ads_release,
    .get = scr_ads_get,
    .set = scr_ads_set,
    .inspect_view = scr_ads_inspect_view,
    .to_string_tag = "AsyncDisposableStack",
    .json_empty_object = true,
    .inspect_view_empty = true,
    .symbol_get = scr_ads_symbol_get,
};

static ScrAdsStack *scr_ads_alloc(void) {
  static SCR_TL bool installed;
  if (!installed) {
    installed = true;
    scr_dyn_handle_install(SCR_DYNH_ASYNC_DISPOSABLE_STACK, &scr_ads_ops);
    scr_atexit(scr_ads_teardown);
  }
  static ScrCycType cyc_type = {&scr_ads_trace, &scr_ads_gcfree, SCR_CYC_KIND_NONE, 0};
  ScrAdsStack *s = scr_cyc_alloc(sizeof *s, &cyc_type);
  s->rc = 1;
  scr_obj_alloc_note();
  return s;
}

static ScrDyn *scr_ads_box(ScrAdsStack *s) {
  return scr_dyn_new_handle(s, SCR_DYNH_ASYNC_DISPOSABLE_STACK);
}

ScrDyn *scr_async_disposable_stack_new(void) {
  ScrAdsStack *s = scr_ads_alloc();
  ScrDyn *out = scr_ads_box(s);
  scr_ads_release(s);
  return out;
}
