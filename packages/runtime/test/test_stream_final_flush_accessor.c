/* The completion that runs a Transform's `_flush` after the receiver's
 * `_final` answers must read the property once and call what it answered.
 *
 * A second read is observable, and it crashed the dispatcher: it probed
 * `_flush` for a function and then read the property again for the call, so an
 * accessor that answered a function and raised on the next read handed NULL to
 * the call, which dereferenced it. A throwing accessor was read twice too, and
 * the exception the second read raised escaped through the frame the
 * receiver's `_final` ran in: a `_final` that answers its completion inside
 * `try { cb() } catch` swallowed it and the stream stalled, with neither the
 * flush nor the writable side completing.
 *
 * The fixture drives the dispatcher through a constructor-function Transform:
 * the options set `transform`, the fixture assigns `_final` as an own function
 * that answers its completion inside a catch, defines `_flush` as an accessor,
 * ends the stream, and runs the loop. Each case uses a fresh stream, and the
 * accessor answers the flush function for the reads before the configured one:
 *
 *   - stateful: reads 1 and 2 answer the flush function and read 3 raises;
 *     the flush runs, `finish` is emitted, and the accessor ran for exactly the
 *     flush it answered — the second read the dispatcher made for the call was
 *     the one that raised.
 *   - throwing: read 1 answers and read 2 raises, so the exception is the
 *     completion's own read. The completion ends the flush with that error, as
 *     it already does for a `_flush` call that throws: the stream reports the
 *     error once and `finish` never runs, and a swallowing `_final` sees
 *     nothing to catch.
 *   - final-error: `_final` answers `cb(new Error('final failed'))`, so the
 *     completion has nothing to look up. Read 1 is the dispatcher's presence
 *     probe, the property is not read again, and the reported error is the
 *     one `_final` answered. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

/* One line per case: what the case observed. */
static void check(const char *label, const char *detail, int ok) {
  if (!ok) failures++;
  printf("%s %s %s\n", label, ok ? "ok" : "FAILED", detail);
}

/* ── the hooks the fixture installs ─────────────────────────────────── */

static int final_calls;
static int flush_calls;
static int flush_reads;
/* The read that raises, counting from one; zero never raises. */
static int flush_reads_before_throw;
/* When set, `_final` answers its completion with a `final failed` Error. */
static int final_reports_error;
static int finish_events;
static char error_message[128];

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

/* Calls args[0] with no arguments, the way a hook answers its completion.
 * NULL with the exception pending when the completion threw. */
static ScrDyn *answer_completion(ScrDyn *const *args, size_t argc) {
  if (argc == 0) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *result = scr_dyn_call(args[0], NULL, 0, "callback");
  if (result) scr_dyn_release(result);
  if (scr_exc_pending()) return NULL;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* _final(onFinish): counts the call and answers it inside a catch, the way a
 * compiled `_final` that wraps `cb()` in try/catch does. A throwing
 * completion is therefore swallowed here instead of escaping through the
 * receiver's frame. The final-error case answers the completion with an
 * Error instead of calling it bare. */
static ScrDyn *final_body(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  final_calls++;
  ScrDyn *answered = NULL;
  if (final_reports_error) {
    /* cb(new Error('final failed')): the completion ends the flush with the
     * error instead of reaching `_flush`. */
    static const char message[] = "final failed";
    ScrStr *text = scr_str_new(message, sizeof message - 1);
    ScrError *failure = scr_error_new(SCR_ERR_ERROR, text);
    scr_str_release(text);
    ScrDyn *value = scr_dyn_from_error(failure);
    scr_error_release(failure);
    if (argc != 0) answered = scr_dyn_call(args[0], &value, 1, "callback");
    scr_dyn_release(value);
  } else {
    answered = answer_completion(args, argc);
  }
  if (answered != NULL) {
    scr_dyn_release(answered);
  } else if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    scr_caught_release(caught);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The function the accessor answers: _flush(callback). */
static ScrDyn *flush_body(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  flush_calls++;
  return answer_completion(args, argc);
}

/* The `_flush` accessor: answers the flush function for the reads before the
 * configured one, then raises. */
static ScrDyn *flush_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  flush_reads++;
  if (flush_reads_before_throw != 0 && flush_reads >= flush_reads_before_throw) {
    static const char message[] = "flush getter threw";
    scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
    return NULL;
  }
  return function_value(flush_body, "_flush");
}

static ScrDyn *on_finish(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  finish_events++;
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *on_error(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  error_message[0] = 0;
  if (argc > 0 && args[0] != NULL && args[0]->kind != SCR_DYN_NULL &&
      args[0]->kind != SCR_DYN_UNDEF) {
    ScrDyn *message = scr_dyn_obj_read(args[0], "message", 7);
    if (message != NULL && message->kind == SCR_DYN_STR &&
        message->v.str->len < sizeof error_message) {
      memcpy(error_message, message->v.str->data, message->v.str->len);
      error_message[message->v.str->len] = 0;
    }
    scr_dyn_release(message);
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *transform_body(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  /* _transform(chunk, encoding, callback): pass the chunk on untouched. */
  if (argc < 3) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *pass[2];
  pass[0] = scr_dyn_new_null();
  pass[1] = scr_dyn_retain(args[0]);
  ScrDyn *result = scr_dyn_call(args[2], pass, 2, "callback");
  scr_dyn_release(pass[0]);
  scr_dyn_release(pass[1]);
  if (result) scr_dyn_release(result);
  if (scr_exc_pending()) return NULL;
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *text_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

/* node:stream's Transform value (scr_dyn_builtin_class.c's BC_TRANSFORM). */
enum { BC_TRANSFORM = 5 };

static bool add_listener(ScrDyn *stream, const char *event, ScrDynThunk thunk) {
  ScrDyn *listeners[2];
  listeners[0] = text_value(event);
  listeners[1] = function_value(thunk, event);
  ScrDyn *registered = scr_dyn_invoke(stream, "on", listeners, 2, "on");
  scr_dyn_release(listeners[0]);
  scr_dyn_release(listeners[1]);
  if (registered) scr_dyn_release(registered);
  return !scr_exc_pending();
}

/* A constructor-function Transform with `transform` in its options, the
 * fixture's `_final` as an own property, its `_flush` accessor, and its
 * listeners, or NULL with the exception pending. */
static ScrDyn *make_transform(void) {
  ScrDyn *ctor = scr_dyn_builtin_stream_class(BC_TRANSFORM);
  if (!ctor) return NULL;
  ScrDyn *options = scr_dyn_new_obj();
  scr_dyn_obj_set(options, "transform", 9, function_value(transform_body, "transform"));
  ScrDyn *args = scr_dyn_new_arr();
  scr_dyn_arr_push(args, options);
  ScrStr *what = scr_str_new("Transform", 9);
  ScrDyn *stream = scr_dyn_construct(ctor, args, what);
  scr_str_release(what);
  scr_dyn_release(args);
  scr_dyn_release(ctor);
  if (!stream) return NULL;
  scr_dyn_obj_set(stream, "_final", 6, function_value(final_body, "_final"));
  scr_dyn_obj_set_accessor(stream, "_flush", 6, function_value(flush_getter, "_flush"), NULL);
  bool ok = add_listener(stream, "finish", on_finish) && add_listener(stream, "error", on_error);
  if (!ok || scr_exc_pending()) {
    scr_dyn_release(stream);
    return NULL;
  }
  return stream;
}

/* Ends the stream and runs the loop until nothing is left to run. */
static bool end_and_run(ScrDyn *stream) {
  ScrDyn *result = scr_dyn_invoke(stream, "end", NULL, 0, "end");
  if (result) scr_dyn_release(result);
  if (scr_exc_pending()) return false;
  scr_loop_run(NULL); /* no module root: run to loop exhaustion */
  return true;
}

static void reset_case(int reads_before_throw) {
  final_calls = 0;
  flush_calls = 0;
  flush_reads = 0;
  flush_reads_before_throw = reads_before_throw;
  final_reports_error = 0;
  finish_events = 0;
  error_message[0] = 0;
}

/* An accessor that answers a function on the two reads before the dispatcher
 * calls it: the flush runs and the stream finishes. */
static void stateful_case(void) {
  reset_case(3);
  ScrDyn *stream = make_transform();
  char detail[192];
  if (!stream) {
    printf("stateful FAILED construction threw\n");
    failures++;
    return;
  }
  int ok = end_and_run(stream);
  snprintf(detail, sizeof detail, "reads=%d flush=%d final=%d finish=%d error=%s", flush_reads,
           flush_calls, final_calls, finish_events, error_message[0] ? error_message : "-");
  check("stateful", detail, ok && flush_reads == 2 && flush_calls == 1 && final_calls == 1 &&
                            finish_events == 1 && error_message[0] == 0);
  scr_dyn_release(stream);
}

/* An accessor that answers its function once and raises on the completion's
 * read: the flush ends with that error and the stream never finishes. */
static void throwing_case(void) {
  reset_case(2);
  ScrDyn *stream = make_transform();
  char detail[192];
  if (!stream) {
    printf("throwing FAILED construction threw\n");
    failures++;
    return;
  }
  int ok = end_and_run(stream);
  snprintf(detail, sizeof detail, "reads=%d flush=%d final=%d finish=%d error=%s", flush_reads,
           flush_calls, final_calls, finish_events, error_message[0] ? error_message : "-");
  check("throwing", detail, ok && flush_reads == 2 && flush_calls == 0 && final_calls == 1 &&
                            finish_events == 0 &&
                            strcmp(error_message, "flush getter threw") == 0);
  scr_dyn_release(stream);
}

/* `_final` answers `cb(new Error('final failed'))` while a `_flush` accessor
 * is installed: the completion has nothing to look up, so the accessor is only
 * read by the dispatcher's presence probe, the flush never runs, and the error
 * `_final` reported is the one the stream emits. */
static void final_error_case(void) {
  reset_case(0);
  final_reports_error = 1;
  ScrDyn *stream = make_transform();
  char detail[192];
  if (!stream) {
    printf("final-error FAILED construction threw\n");
    failures++;
    return;
  }
  int ok = end_and_run(stream);
  snprintf(detail, sizeof detail, "reads=%d flush=%d final=%d finish=%d error=%s", flush_reads,
           flush_calls, final_calls, finish_events, error_message[0] ? error_message : "-");
  check("final-error", detail, ok && flush_reads == 1 && flush_calls == 0 && final_calls == 1 &&
                                 finish_events == 0 &&
                                 strcmp(error_message, "final failed") == 0);
  scr_dyn_release(stream);
}

int main(void) {
  stateful_case();
  throwing_case();
  final_error_case();
  if (failures != 0) {
    printf("%d case(s) failed\n", failures);
    return 1;
  }
  printf("stream final flush accessor checks passed\n");
  return 0;
}
