/* White-box regression for the hosted (Node island) promise destroy queue.
 * A promise's last reference is released inside a reference-count drop or a
 * collector pass, and on SCR_NODE_ISLANDS the drain is a Node nextTick, which
 * runs a TickObject's async_hooks init hook inside the call. Scheduling it
 * from the release would therefore run user code on the releasing stack; the
 * ids are recorded there and scheduled from the runtime's dispatch pass on
 * Node's loop instead, whose callback-scope checkpoint runs the drain at once.
 * The stub bridge below models Node's tick queue: `tick` only queues (a plain
 * process.nextTick call), and only `checkpoint` (a callback scope's close)
 * runs what is queued. */
#undef NDEBUG
#include "scr_async.c"
#include <assert.h>

/* The island unit itself is not linked into this binary: the units built
 * beside it only need these entry points to exist. */
void scr_node_island_leave_stack(uintptr_t sp) { (void)sp; }
void scr_node_island_emit(uint32_t event, uint32_t listener, ScrStr *name, int arg) {
  (void)event;
  (void)listener;
  (void)name;
  (void)arg;
}
void scr_ni_process_listen(int mode, const char *event, ScrDyn *listener) {
  (void)mode;
  (void)event;
  (void)listener;
}
/* process.listeners and friends answer through the island handle and events
 * units; this binary links neither, and never calls these. */
ScrDyn *scr_ni_get(ScrDyn *obj, ScrDyn *key) {
  (void)obj;
  (void)key;
  return scr_dyn_undefined();
}
ScrDyn *scr_ni_get_str(ScrDyn *obj, const char *key, size_t len) {
  (void)obj;
  (void)key;
  (void)len;
  return scr_dyn_undefined();
}
ScrDyn *scr_ni_process_listeners(ScrStr *event) {
  (void)event;
  return scr_dyn_undefined();
}
double scr_ni_process_listener_count(ScrStr *event) {
  (void)event;
  return 0;
}
void scr_ni_process_remove_all_listeners(ScrStr *event) { (void)event; }
int scr_ni_uncaught(bool from_promise) {
  (void)from_promise;
  return 0;
}
void scr_ni_promise_unhandled(ScrPromise *p) { (void)p; }
void scr_ni_promise_handled(ScrPromise *p) { (void)p; }
bool scr_ni_warning(ScrDyn *warning, ScrDyn *code, ScrDyn *detail, bool no_deprecation,
                    bool trace_warnings, bool trace_deprecation) {
  (void)warning;
  (void)code;
  (void)detail;
  (void)no_deprecation;
  (void)trace_warnings;
  (void)trace_deprecation;
  return false;
}
ScrDyn *scr_dyn_invoke(ScrDyn *recv, const char *method, ScrDyn *const *args, size_t argc,
                       const char *what) {
  (void)recv;
  (void)method;
  (void)args;
  (void)argc;
  (void)what;
  return scr_dyn_undefined();
}

static size_t hosted_init_count, hosted_destroy_count;
static uint32_t hosted_tick_tokens[16];
static size_t hosted_tick_count, hosted_tick_run;
static int hosted_host_loop_calls, hosted_checkpoints;
static size_t hosted_before_count, hosted_after_count;
static double hosted_hook_id, hosted_run_id;
static char hosted_hook_order[8];
static size_t hosted_hook_len;

static void hosted_init_hook(double id, const char *type, size_t type_len, double trigger,
                             ScrDyn *resource) {
  (void)id;
  (void)type;
  (void)type_len;
  (void)trigger;
  (void)resource;
  hosted_init_count++;
}

static void hosted_destroy_hook(double id) {
  (void)id;
  hosted_destroy_count++;
  hosted_hook_order[hosted_hook_len++] = 'd';
}

static void hosted_before_hook(double id) {
  hosted_hook_id = id;
  hosted_before_count++;
  hosted_hook_order[hosted_hook_len++] = 'b';
}

static void hosted_after_hook(double id) {
  assert(id == hosted_hook_id);
  hosted_after_count++;
  hosted_hook_order[hosted_hook_len++] = 'a';
}

static const ScrAsyncHookOps hosted_ops = {hosted_init_hook, NULL, NULL, hosted_destroy_hook, NULL};
static const ScrAsyncHookOps hosted_tick_ops = {hosted_init_hook, hosted_before_hook,
                                                hosted_after_hook, hosted_destroy_hook, NULL};

/* A tick's callback records the execution id it runs under, between the
 * before and after hooks. */
static void hosted_tick_callback(ScrClosure *self) {
  (void)self;
  hosted_run_id = scr_async_execution_id();
  hosted_hook_order[hosted_hook_len++] = 'c';
}

static void hosted_stub_host_loop(void) { hosted_host_loop_calls++; }

/* process.nextTick from C: the tick joins Node's queue and nothing runs. */
static void hosted_stub_tick(uint32_t token) {
  assert(hosted_tick_count < sizeof hosted_tick_tokens / sizeof hosted_tick_tokens[0]);
  hosted_tick_tokens[hosted_tick_count++] = token;
}

/* A Node callback scope's close: the queued ticks run, those they queue
 * included. */
static void hosted_stub_checkpoint(int microtasks_first) {
  (void)microtasks_first;
  hosted_checkpoints++;
  while (hosted_tick_run < hosted_tick_count)
    scr_loop_hosted_run(SCR_HJ_TICK, hosted_tick_tokens[hosted_tick_run++]);
}

static size_t hosted_ticks_queued(void) { return hosted_tick_count - hosted_tick_run; }

static const ScrNodeBridge hosted_bridge = {
    .abi = SCR_NODE_BRIDGE_ABI,
    .host_loop = hosted_stub_host_loop,
    .tick = hosted_stub_tick,
    .checkpoint = hosted_stub_checkpoint,
};

static ScrNodeIoState hosted_state(int phase) {
  ScrNodeIoState state;
  memset(&state, 0, sizeof state);
  state.phase = phase;
  scr_loop_hosted_io_state(&state);
  return state;
}

/* The release records the id and reaches no Node queue; no state report
 * schedules it (they run from loop phase handles and the microtask hook,
 * where a queued tick would wait for an unrelated wakeup), and the
 * runtime's dispatch pass schedules and runs it. */
static void hosted_promise_destroy_waits_for_a_dispatch(void) {
  scr_async_hook_ops = &hosted_ops;
  scr_loop_host(&hosted_bridge, 0);
  assert(scr_loop_is_hosted());
  assert(hosted_host_loop_calls == 1);

  ScrPromise *p = scr_promise_new();
  assert(hosted_init_count == 1);
  scr_promise_release(p);
  /* Deferred: process.nextTick here would run the TickObject's init hook on
   * the releasing stack. */
  assert(hosted_destroy_count == 0);
  assert(hosted_tick_count == 0);
  assert(scr_async_prom_destroy_pending);
  assert(scr_async_prom_destroy_scheduled);

  /* Every state report leaves it pending and reads it as live, ready work
   * with a zero cap: the bridge keeps prepare ref'd and the idle handle
   * running, so the loop neither exits nor sleeps before the dispatch. */
  const int phases[] = {SCR_NODE_IO_JOBS, SCR_NODE_IO_PREPARE, SCR_NODE_IO_CHECK};
  for (size_t i = 0; i < sizeof phases / sizeof phases[0]; i++) {
    ScrNodeIoState state = hosted_state(phases[i]);
    assert(hosted_tick_count == 0);
    assert(scr_async_prom_destroy_pending);
    assert(state.alive == 1);
    assert(state.ready == 1);
    assert(state.cap_ms == 0);
  }

  /* The dispatch pass queues the drain and its checkpoint runs it: the
   * destroy reaches the hook exactly once, with nothing left queued. */
  scr_loop_hosted_io();
  assert(hosted_tick_count == 1);
  assert(hosted_ticks_queued() == 0);
  assert(hosted_destroy_count == 1);
  assert(!scr_async_prom_destroy_pending);
  assert(!scr_async_prom_destroy_scheduled);

  /* Nothing remains: the loop reports no live or ready work, and a second
   * pass schedules nothing. */
  ScrNodeIoState state = hosted_state(SCR_NODE_IO_CHECK);
  assert(state.alive == 0);
  assert(state.ready == 0);
  assert(state.cap_ms < 0);
  scr_loop_hosted_io();
  assert(hosted_tick_count == 1);
  assert(scr_async_prom_destroy_len == 0 && scr_async_prom_destroy_ids == NULL);
  assert(scr_async_proms_len == 0);

  printf("a hosted promise destroy waits for a dispatch\n");
}

/* A second promise dropped while a drain is already scheduled shares it: the
 * marker is armed once and closes both ids. */
static void hosted_promise_destroys_share_one_drain(void) {
  ScrPromise *a = scr_promise_new();
  ScrPromise *b = scr_promise_new();
  scr_promise_release(a);
  scr_promise_release(b);
  assert(hosted_tick_count == 1);
  assert(scr_async_prom_destroy_len == 2);
  scr_loop_hosted_io();
  assert(hosted_tick_count == 2);
  assert(hosted_destroy_count == 3);
  printf("hosted promise destroys share one drain\n");
}

/* One iteration of Node's loop as the bridge drives it, with an idle
 * referenced handle of Node's own (a listening TCP server nobody connects
 * to) and no timer: the loop never exits, and nothing but the runtime's
 * handles wakes its poll. Mirrors the bridge's OnIdle / OnPrepare / OnCheck
 * and its SyncIo handle updates. */
typedef enum {
  HOSTED_RUNS,   /* poll does not block: the runtime's handles wake it */
  HOSTED_SLEEPS, /* poll blocks on the idle server, with nothing queued */
  HOSTED_STALLS, /* poll blocks forever with a destroy still queued: the bug */
} HostedPoll;

static bool hosted_idle, hosted_prepare_ref, hosted_cap;
static bool hosted_dispatched;

static void hosted_sync(int phase) {
  ScrNodeIoState state = hosted_state(phase);
  hosted_prepare_ref = state.alive != 0;
  hosted_idle = state.ready != 0;
  hosted_cap = state.cap_ms >= 0;
}

static void hosted_dispatch(void) {
  if (hosted_dispatched) return;
  hosted_dispatched = true;
  scr_loop_hosted_io();
}

static HostedPoll hosted_iteration(void (*before_poll)(void)) {
  /* timers phase: there are none */
  if (hosted_idle) {
    hosted_dispatch();
    hosted_sync(SCR_NODE_IO_JOBS);
  }
  if (hosted_prepare_ref) hosted_dispatch();
  hosted_sync(SCR_NODE_IO_PREPARE);
  if (before_poll != NULL) before_poll();
  /* poll: with the idle handle running or the cap timer at zero, poll does
   * not block; otherwise only the idle server's fd could wake it, and it
   * never becomes readable. */
  if (!hosted_idle && !hosted_cap) {
    bool queued = hosted_ticks_queued() > 0 || scr_async_prom_destroy_pending ||
                  scr_async_prom_destroy_scheduled;
    return queued ? HOSTED_STALLS : HOSTED_SLEEPS;
  }
  if (hosted_cap) {
    hosted_dispatch();
    hosted_sync(SCR_NODE_IO_JOBS);
  }
  hosted_dispatched = false;
  hosted_sync(SCR_NODE_IO_CHECK);
  return HOSTED_RUNS;
}

static ScrPromise *hosted_late;

static void hosted_release_late(void) {
  if (hosted_late == NULL) return;
  /* This iteration's dispatch already ran (the bridge dispatches at most
   * once per iteration), and a Node callback after it released the promise. */
  hosted_dispatched = true;
  scr_promise_release(hosted_late);
  hosted_late = NULL;
  /* the microtask hook's report after the callback that released it */
  hosted_sync(SCR_NODE_IO_JOBS);
}

/* The liveness regression: a destroy queued while Node's loop holds only an
 * idle referenced handle and no timer drains without any unrelated wakeup,
 * both when it is released from a Node callback (the microtask hook reports
 * it) and when it is released after the iteration's dispatch already ran
 * (just before poll). The loop goes to sleep only with nothing queued. */
static void hosted_idle_handle_destroy_drains_without_timers(void) {
  size_t before = hosted_destroy_count;
  hosted_dispatched = false;
  hosted_sync(SCR_NODE_IO_CHECK);
  assert(!hosted_prepare_ref && !hosted_idle && !hosted_cap);

  /* Released in a Node callback (a connection handler's continuation): the
   * next iteration's idle phase dispatches and drains it, and its poll then
   * sleeps on the server alone. */
  ScrPromise *p = scr_promise_new();
  scr_promise_release(p);
  hosted_sync(SCR_NODE_IO_JOBS);
  assert(hosted_prepare_ref && hosted_idle);
  assert(hosted_iteration(NULL) == HOSTED_SLEEPS);
  assert(hosted_destroy_count == before + 1);
  assert(hosted_ticks_queued() == 0);

  /* Released after this iteration's dispatch already ran: the poll does not
   * block, and the next iteration's idle phase drains it. */
  hosted_dispatched = false;
  hosted_late = scr_promise_new();
  assert(hosted_iteration(hosted_release_late) == HOSTED_RUNS);
  assert(hosted_destroy_count == before + 1);
  assert(hosted_iteration(NULL) == HOSTED_SLEEPS);
  assert(hosted_destroy_count == before + 2);
  assert(hosted_ticks_queued() == 0);
  assert(!scr_async_prom_destroy_pending && !scr_async_prom_destroy_scheduled);
  printf("an idle handle's destroy drains without timers\n");
}

/* A hosted tick keeps the TickObject ids scr_next_tick tracked: it runs
 * inside its own execution id with before and after around the callback, and
 * destroys those ids. A tick scheduled during 'exit' is dropped before it is
 * tracked, so it reports neither init nor destroy. */
static void hosted_tick_fires_and_frees_its_ids(void) {
  extern SCR_TL bool scr_process_in_exit;
  const ScrAsyncHookOps *prev = scr_async_hook_ops;
  scr_async_hook_ops = &hosted_tick_ops;
  size_t init_before = hosted_init_count;
  size_t destroy_before = hosted_destroy_count;
  size_t ticks_before = hosted_tick_count;

  hosted_hook_len = 0;
  hosted_before_count = hosted_after_count = 0;
  scr_next_tick(scr_closure_new((void *)&hosted_tick_callback, 0));
  assert(hosted_init_count == init_before + 1);
  assert(hosted_tick_count == ticks_before + 1);

  scr_loop_hosted_run(SCR_HJ_TICK, hosted_tick_tokens[hosted_tick_run++]);
  assert(hosted_hook_len == 4);
  assert(hosted_hook_order[0] == 'b' && hosted_hook_order[1] == 'c');
  assert(hosted_hook_order[2] == 'a' && hosted_hook_order[3] == 'd');
  assert(hosted_before_count == 1 && hosted_after_count == 1);
  assert(hosted_run_id == hosted_hook_id);
  assert(hosted_destroy_count == destroy_before + 1);

  init_before = hosted_init_count;
  destroy_before = hosted_destroy_count;
  ticks_before = hosted_tick_count;
  scr_process_in_exit = true;
  scr_next_tick(scr_closure_new((void *)&hosted_tick_callback, 0));
  scr_process_in_exit = false;
  assert(hosted_init_count == init_before);
  assert(hosted_tick_count == ticks_before);
  assert(hosted_destroy_count == destroy_before);

  scr_async_hook_ops = prev;
  printf("a hosted tick fires its hooks and frees its ids\n");
}

static double hosted_als_store_id;
static char hosted_als_order[8][32];
static size_t hosted_als_len;

/* The store value's text, or "none" outside the store: the hook order below
 * records which store each async_hooks stage ran in. */
static const char *hosted_als_label(void) {
  static char label[32];
  ScrDyn *value = scr_als_peek(hosted_als_store_id);
  if (value == NULL || value->kind != SCR_DYN_STR) return "none";
  size_t n = value->v.str->len;
  if (n > sizeof label - 1) n = sizeof label - 1;
  memcpy(label, value->v.str->data, n);
  label[n] = 0;
  return label;
}

static void hosted_als_note(const char *stage) {
  snprintf(hosted_als_order[hosted_als_len++], sizeof hosted_als_order[0], "%s:%s", stage,
           hosted_als_label());
}

static void hosted_als_init_hook(double id, const char *type, size_t type_len, double trigger,
                                 ScrDyn *resource) {
  (void)id;
  (void)type;
  (void)type_len;
  (void)trigger;
  (void)resource;
  hosted_als_note("init");
}

static void hosted_als_before_hook(double id) {
  (void)id;
  hosted_als_note("before");
}

static void hosted_als_after_hook(double id) {
  (void)id;
  hosted_als_note("after");
}

static void hosted_als_destroy_hook(double id) {
  (void)id;
  hosted_als_note("destroy");
}

static void hosted_als_tick_callback(ScrClosure *self) {
  (void)self;
  hosted_als_note("callback");
}

static const ScrAsyncHookOps hosted_als_ops = {hosted_als_init_hook, hosted_als_before_hook,
                                               hosted_als_after_hook, hosted_als_destroy_hook,
                                               NULL};

/* Node runs a tick's init, before, callback and after inside the store the
 * tick captured, and its destroy outside that store. */
static void hosted_tick_keeps_its_captured_store_for_before_and_after(void) {
  const ScrAsyncHookOps *prev = scr_async_hook_ops;
  const long live_before = scr_als_live_contexts();
  scr_async_hook_ops = &hosted_als_ops;
  hosted_als_len = 0;
  hosted_als_store_id = scr_als_new();
  ScrStr *name = scr_str_new("creation", 8);
  ScrDyn *value = scr_dyn_new_str(name);
  scr_str_release(name);
  ScrAlsCtx *prev_ctx = scr_als_enter(hosted_als_store_id, value);
  scr_dyn_release(value);
  scr_next_tick(scr_closure_new((void *)&hosted_als_tick_callback, 0));
  scr_als_restore(prev_ctx);

  scr_loop_hosted_run(SCR_HJ_TICK, hosted_tick_tokens[hosted_tick_run++]);
  assert(hosted_als_len == 5);
  assert(strcmp(hosted_als_order[0], "init:creation") == 0);
  assert(strcmp(hosted_als_order[1], "before:creation") == 0);
  assert(strcmp(hosted_als_order[2], "callback:creation") == 0);
  assert(strcmp(hosted_als_order[3], "after:creation") == 0);
  assert(strcmp(hosted_als_order[4], "destroy:none") == 0);
  assert(scr_als_live_contexts() == live_before);

  scr_async_hook_ops = prev;
  printf("a hosted tick keeps its captured store through before and after\n");
}

/* A tick queued under a store before the runtime hosts Node's loop is
 * migrated by scr_loop_host; dropped at exit it must release the store it
 * captured. */
static void hosted_migration_drops_a_queued_tick_store(void) {
  extern SCR_TL bool scr_process_in_exit;
  const long live_before = scr_als_live_contexts();
  const double store_id = scr_als_new();
  ScrStr *name = scr_str_new("creation", 8);
  ScrDyn *value = scr_dyn_new_str(name);
  scr_str_release(name);
  ScrAlsCtx *prev_ctx = scr_als_enter(store_id, value);
  scr_dyn_release(value);
  scr_next_tick(scr_closure_new((void *)&hosted_tick_callback, 0));
  scr_als_restore(prev_ctx);
  assert(scr_als_live_contexts() == live_before + 1);

  scr_process_in_exit = true;
  scr_loop_host(&hosted_bridge, 0);
  scr_process_in_exit = false;
  assert(hosted_tick_count == 0);
  assert(scr_als_live_contexts() == live_before);
  printf("a tick migrated at exit releases its store\n");
}

int main(void) {
  hosted_migration_drops_a_queued_tick_store();
  hosted_promise_destroy_waits_for_a_dispatch();
  hosted_promise_destroys_share_one_drain();
  hosted_idle_handle_destroy_drains_without_timers();
  hosted_tick_fires_and_frees_its_ids();
  hosted_tick_keeps_its_captured_store_for_before_and_after();
  return 0;
}
