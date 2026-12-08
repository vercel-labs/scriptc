/* White-box regression for the hosted (Node island) promise destroy queue.
 * A promise's last reference is released inside a reference-count drop or a
 * collector pass, and on SCR_NODE_ISLANDS the drain is a Node nextTick, which
 * runs a TickObject's async_hooks init hook inside the call. Scheduling it
 * from the release would therefore run user code on the releasing stack; the
 * ids are recorded there and scheduled from a runtime checkpoint between
 * Node's callbacks instead. The stub bridge below records the schedules and
 * runs nothing. */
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
static uint32_t hosted_tick_tokens[8];
static size_t hosted_tick_count;
static int hosted_host_loop_calls;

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
}

static const ScrAsyncHookOps hosted_ops = {hosted_init_hook, NULL, NULL, hosted_destroy_hook, NULL};

static void hosted_stub_host_loop(void) { hosted_host_loop_calls++; }

static void hosted_stub_tick(uint32_t token) {
  assert(hosted_tick_count < sizeof hosted_tick_tokens / sizeof hosted_tick_tokens[0]);
  hosted_tick_tokens[hosted_tick_count++] = token;
}

static const ScrNodeBridge hosted_bridge = {
    .abi = SCR_NODE_BRIDGE_ABI,
    .host_loop = hosted_stub_host_loop,
    .tick = hosted_stub_tick,
};

/* The release records the id and reaches no Node queue; the drain is
 * scheduled at a loop phase boundary and run from Node's tick queue. */
static void hosted_promise_destroy_waits_for_a_checkpoint(void) {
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

  /* The microtask-checkpoint report is not a runtime checkpoint: Node is
   * inside V8's microtask scope there, so nothing is scheduled from it. The
   * pending destroy must still read as live, ready work with a zero cap so
   * the bridge keeps prepare ref'd and wakes at once for a phase boundary. */
  ScrNodeIoState state;
  memset(&state, 0, sizeof state);
  state.phase = SCR_NODE_IO_JOBS;
  scr_loop_hosted_io_state(&state);
  assert(hosted_tick_count == 0);
  assert(scr_async_prom_destroy_pending);
  assert(state.alive == 1);
  assert(state.ready == 1);
  assert(state.cap_ms == 0);

  /* A loop phase boundary is: the drain joins Node's tick queue. */
  state.phase = SCR_NODE_IO_PREPARE;
  scr_loop_hosted_io_state(&state);
  assert(!scr_async_prom_destroy_pending);
  assert(hosted_tick_count == 1);

  /* Node runs it, and the destroy reaches the hook exactly once. A second
   * checkpoint finds nothing left to schedule, and the loop reports no
   * remaining live or ready work, so it can exit cleanly. */
  scr_loop_hosted_run(SCR_HJ_TICK, hosted_tick_tokens[0]);
  assert(hosted_destroy_count == 1);
  state.phase = SCR_NODE_IO_CHECK;
  scr_loop_hosted_io_state(&state);
  assert(hosted_tick_count == 1);
  assert(state.alive == 0);
  assert(state.ready == 0);
  assert(!scr_async_prom_destroy_scheduled);
  assert(scr_async_prom_destroy_len == 0 && scr_async_prom_destroy_ids == NULL);
  assert(scr_async_proms_len == 0);

  printf("a hosted promise destroy waits for a loop checkpoint\n");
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
  ScrNodeIoState state;
  memset(&state, 0, sizeof state);
  state.phase = SCR_NODE_IO_PREPARE;
  scr_loop_hosted_io_state(&state);
  assert(hosted_tick_count == 2);
  scr_loop_hosted_run(SCR_HJ_TICK, hosted_tick_tokens[1]);
  assert(hosted_destroy_count == 3);
  printf("hosted promise destroys share one drain\n");
}

int main(void) {
  hosted_promise_destroy_waits_for_a_checkpoint();
  hosted_promise_destroys_share_one_drain();
  return 0;
}
