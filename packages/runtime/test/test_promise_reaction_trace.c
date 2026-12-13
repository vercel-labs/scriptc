#include "scr_closure.h"
#include "scr_async.h"
#include "scr_readline.h"
#include "scr_rc.h"

#include <stdio.h>
#include <stdlib.h>

static int traced_react_v, traced_drop_v, plain_react_v, plain_drop_v, other_drop_v;

static void *own_box(ScrPromise *p) {
  ScrBox *b = scr_box_new_obj(&scr_promise_retain_v, &scr_promise_release_v,
                              &scr_promise_trace_v);
  scr_box_set_ref(b, scr_promise_retain_v(p));
  return b;
}

static void traced_react(void *ctx, ScrPromise *settled) {
  (void)ctx;
  (void)settled;
  traced_react_v++;
}

static void traced_drop(void *ctx) {
  if (ctx != NULL) scr_box_release(ctx);
  traced_drop_v++;
}

static void plain_react(void *ctx, ScrPromise *settled) {
  (void)ctx;
  (void)settled;
  plain_react_v++;
}

static void plain_drop(void *ctx) {
  free(ctx);
  plain_drop_v++;
}

static void other_drop(void *ctx) {
  free(ctx);
  other_drop_v++;
}

static const ScrPromiseReaction traced_reaction = {traced_react, traced_drop, true};
static const ScrPromiseReaction plain_reaction = {plain_react, plain_drop, false};
static const ScrPromiseReaction other_reaction = {plain_react, other_drop, false};

static int failures;

static void check(int ok, const char *what) {
  if (!ok) {
    fprintf(stderr, "FAILED: %s\n", what);
    failures++;
  }
}

static void drive(void) { scr_loop_run(NULL); }

static void collect(void) { scr_cyc_collect_scheduled(); }

static void unsettled_cycle(void) {
  ScrPromise *p = scr_promise_new();
  scr_promise_react(p, &traced_reaction, own_box(p));
  scr_promise_react(p, &other_reaction, calloc(1, 1));
  scr_promise_release(p);
  collect();
  check(traced_react_v == 0 && traced_drop_v == 0, "unsettled cycle: traced context untouched");
  check(other_drop_v == 1, "unsettled cycle: untraced sibling dropped once");
  check(scr_cyc_live == 0, "unsettled cycle: collected");
}

static void null_context(void) {
  ScrPromise *p = scr_promise_new();
  scr_promise_react(p, &traced_reaction, NULL);
  scr_promise_fulfill_void(p);
  scr_promise_release(p);
  drive();
  check(traced_react_v == 1 && traced_drop_v == 1, "NULL context: react and drop run once");
}

static void settlement(void) {
  ScrPromise *settled_first = scr_promise_new();
  scr_promise_fulfill_void(settled_first);
  scr_promise_react(settled_first, &traced_reaction, NULL);
  scr_promise_react(settled_first, &plain_reaction, calloc(1, 1));
  scr_promise_release(settled_first);
  drive();

  ScrPromise *pending = scr_promise_new();
  scr_promise_react(pending, &traced_reaction, own_box(pending));
  scr_promise_react(pending, &plain_reaction, calloc(1, 1));
  scr_promise_fulfill_void(pending);
  scr_promise_release(pending);
  drive();
  check(traced_react_v == 3 && traced_drop_v == 3, "settlement: traced react and drop per settlement");
  check(plain_react_v == 2 && plain_drop_v == 2, "settlement: untraced react and drop per settlement");
  collect();
  check(scr_cyc_live == 0, "settlement: released");
}

static void unsettled_release(void) {
  ScrPromise *p = scr_promise_new();
  ScrBox *ctx = scr_box_new_obj(&scr_promise_retain_v, &scr_promise_release_v,
                                &scr_promise_trace_v);
  scr_promise_react(p, &traced_reaction, ctx);
  scr_promise_react(p, &plain_reaction, calloc(1, 1));
  scr_promise_release(p);
  collect();
  check(traced_react_v == 3 && traced_drop_v == 4, "unsettled release: traced drop once");
  check(plain_react_v == 2 && plain_drop_v == 3, "unsettled release: untraced drop once");
  check(scr_cyc_live == 0, "unsettled release: freed");
}

int main(void) {
  unsettled_cycle();
  null_context();
  settlement();
  unsettled_release();
  if (failures != 0) return 1;
  fprintf(stderr, "reaction trace checks passed: 4/4\n");
  return 0;
}
