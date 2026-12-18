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
static size_t hosted_before_count, hosted_after_count;
static double hosted_tick_ids[8];
static size_t hosted_tick_ids_len;
static uint32_t hosted_tick_tokens[16];
static size_t hosted_tick_count, hosted_tick_run;
static int hosted_host_loop_calls, hosted_checkpoints;

static void hosted_init_hook(double id, const char *type, size_t type_len, double trigger,
                             ScrDyn *resource) {
  (void)trigger;
  (void)resource;
  hosted_init_count++;
  if (type_len == 10 && memcmp(type, "TickObject", 10) == 0) {
    assert(hosted_tick_ids_len < sizeof hosted_tick_ids / sizeof hosted_tick_ids[0]);
    hosted_tick_ids[hosted_tick_ids_len++] = id;
  }
}

static void hosted_before_hook(double id) {
  (void)id;
  hosted_before_count++;
}

static void hosted_after_hook(double id) {
  (void)id;
  hosted_after_count++;
}

static void hosted_destroy_hook(double id) {
  hosted_destroy_count++;
  for (size_t i = 0; i < hosted_tick_ids_len; i++) {
    if (hosted_tick_ids[i] != id) continue;
    hosted_tick_ids[i] = hosted_tick_ids[--hosted_tick_ids_len];
    break;
  }
}

static const ScrAsyncHookOps hosted_ops = {hosted_init_hook, hosted_before_hook,
                                           hosted_after_hook, hosted_destroy_hook, NULL};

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

static double hosted_handoff_id;
static size_t hosted_handoff_destroys;

static void hosted_handoff_init(double id, const char *type, size_t type_len, double trigger,
                                ScrDyn *resource) {
  (void)id;
  (void)type;
  (void)type_len;
  (void)trigger;
  (void)resource;
}

static void hosted_handoff_destroy(double id) {
  if (id == hosted_handoff_id) hosted_handoff_destroys++;
}

static const ScrAsyncHookOps hosted_handoff_ops = {hosted_handoff_init, NULL, NULL,
                                                   hosted_handoff_destroy, NULL};

static ScrDyn *hosted_handoff_resource(const char *name, size_t len) {
  ScrStr *text = scr_str_new(name, len);
  ScrDyn *type = scr_dyn_new_str(text);
  scr_str_release(text);
  ScrDyn *resource = scr_ar_new(type, NULL);
  scr_dyn_release(type);
  assert(resource != NULL);
  return resource;
}

static ScrDyn *hosted_handoff_count_destroy(ScrClosure *self, ScrDyn *const *args, size_t argc) {
  (void)self;
  if (argc > 0 && args[0]->kind == SCR_DYN_NUM && args[0]->v.num == hosted_handoff_id)
    hosted_handoff_destroys++;
  return scr_dyn_undefined();
}

static size_t hosted_nested_ran;

static void hosted_nested_handoff(void) {
  scr_loop_host(&hosted_bridge, 0);
  hosted_nested_ran++;
}

static void hosted_nested_tail(void) { hosted_nested_ran++; }

static void hosted_destroy_notifications_survive_the_handoff(void) {
  assert(!scr_loop_is_hosted());
  scr_async_hook_ops = &hosted_handoff_ops;
  ScrDyn *destroy = scr_dyn_new_func(scr_closure_new(NULL, 0), hosted_handoff_count_destroy, 1,
                                     "(asyncId)", "destroy");
  ScrDyn *hook = scr_ah_parts(NULL, NULL, NULL, destroy, NULL);
  scr_dyn_release(destroy);
  scr_dyn_release(scr_ah_enable(hook));

  ScrDyn *first = hosted_handoff_resource("HANDOFF1", 8);
  hosted_handoff_id = scr_ar_async_id(first);
  scr_dyn_release(scr_ar_emit_destroy(first));
  scr_dyn_release(first);
  assert(hosted_handoff_destroys == 0);
  assert(hosted_tick_count == 0);

  scr_set_check_raw(hosted_nested_handoff);
  scr_set_check_raw(hosted_nested_tail);
  scr_check_raw_flush();
  assert(scr_check_raw_len == 0);
  assert(hosted_handoff_destroys == 1);
  assert(hosted_nested_ran == 1);
  assert(hosted_tick_count == 1);
  assert(scr_loop_is_hosted());

  hosted_stub_checkpoint(0);
  assert(hosted_nested_ran == 2);
  assert(hosted_ticks_queued() == 0);

  ScrDyn *second = hosted_handoff_resource("HANDOFF2", 8);
  hosted_handoff_id = scr_ar_async_id(second);
  scr_dyn_release(scr_ar_emit_destroy(second));
  scr_dyn_release(second);
  assert(hosted_handoff_destroys == 1);
  assert(hosted_ticks_queued() == 1);

  hosted_stub_checkpoint(0);
  assert(hosted_handoff_destroys == 2);
  assert(hosted_ticks_queued() == 0);

  scr_dyn_release(scr_ah_disable(hook));
  scr_dyn_release(hook);
  scr_async_hook_ops = &hosted_ops;
  hosted_tick_count = hosted_tick_run = 0;
  hosted_tick_ids_len = 0;
  printf("destroy notifications survive the switch to Node's loop\n");
}

static size_t hosted_ran;

static void hosted_tick_callback(ScrClosure *cb) {
  (void)cb;
  hosted_ran++;
}

/* Hosted ticks report their hooks and release their ids, run or dropped. */
static void hosted_ticks_report_their_hooks(void) {
  assert(scr_loop_is_hosted());
  assert(hosted_ticks_queued() == 0);
  assert(hosted_tick_ids_len == 0);
  size_t init_before = hosted_init_count, destroy_before = hosted_destroy_count;
  size_t before_before = hosted_before_count, after_before = hosted_after_count;

  scr_next_tick(scr_closure_new((void *)hosted_tick_callback, 0));
  assert(hosted_ticks_queued() == 1);
  assert(hosted_init_count == init_before + 1);
  assert(hosted_tick_ids_len == 1);

  hosted_stub_checkpoint(0);
  assert(hosted_ticks_queued() == 0);
  assert(hosted_ran == 1);
  assert(hosted_destroy_count == destroy_before + 1);
  assert(hosted_before_count == before_before + 1);
  assert(hosted_after_count == after_before + 1);
  assert(hosted_tick_ids_len == 0);

  scr_process_in_exit = true;
  scr_next_tick(scr_closure_new((void *)hosted_tick_callback, 0));
  assert(hosted_ticks_queued() == 0);
  assert(hosted_ran == 1);
  assert(hosted_init_count == init_before + 1);
  assert(hosted_destroy_count == destroy_before + 1);
  assert(hosted_before_count == before_before + 1);
  assert(hosted_after_count == after_before + 1);
  assert(hosted_tick_ids_len == 0);

  ScrNtick *migrated = scr_mem_calloc(sizeof *migrated);
  assert(migrated != NULL);
  migrated->cb = scr_closure_new((void *)hosted_tick_callback, 0);
  migrated->async_ids = scr_async_track("TickObject", 10, scr_dyn_new_obj());
  assert(hosted_tick_ids_len == 1);
  scr_hosted_tick(migrated);
  scr_process_in_exit = false;
  assert(hosted_ticks_queued() == 0);
  assert(hosted_ran == 1);
  assert(hosted_init_count == init_before + 2);
  assert(hosted_destroy_count == destroy_before + 2);
  assert(hosted_before_count == before_before + 1);
  assert(hosted_after_count == after_before + 1);
  assert(hosted_tick_ids_len == 0);

  size_t live_ticks = 0;
  for (uint32_t i = 0; i < scr_hjobs_len; i++)
    if (scr_hjobs[i].kind == SCR_HJ_TICK) live_ticks++;
  assert(live_ticks == 0);
  printf("hosted ticks report their hooks and release their ids\n");
}

int main(void) {
  hosted_destroy_notifications_survive_the_handoff();
  hosted_promise_destroy_waits_for_a_dispatch();
  hosted_promise_destroys_share_one_drain();
  hosted_idle_handle_destroy_drains_without_timers();
  hosted_ticks_report_their_hooks();
  return 0;
}
