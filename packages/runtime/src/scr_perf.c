/* node:perf_hooks user timing: performance.mark / measure, the global
 * performance timeline (getEntries / getEntriesByName / getEntriesByType)
 * and clearMarks / clearMeasures — lib/internal/perf/usertiming.js and
 * observe.js's buffers, per thread like Node's per-isolate state.
 *
 * Arguments arrive as one dyn argument vector so Node's validation runs
 * here in its own order. Each producing call leaves its answer in the
 * thread's VIEW (one entry for mark/measure, the filtered and sorted list
 * for the getters). The compiler builds the record for a new entry from
 * the view through the field accessors and hands it back to keep in the
 * buffer; the getters answer those kept records, so entries keep their
 * identity like Node's. */

#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The data a PerformanceResourceTiming carries beyond PerformanceEntry
 * (internal/perf/resource_timing.js's getters). Marks and measures keep a
 * NULL pointer; the field accessors answer their defaults. */
typedef struct {
  size_t rc;
  double start, end;
  double redirect_start, redirect_end, post_redirect_start;
  double service_worker_start;
  double network_request_start, network_response_start, interim_response_start;
  bool has_connection;
  /* Bit i set: the field with selector i was present in the timing info
   * Node reads it from; reading it otherwise answers undefined. */
  uint32_t present;
  double dns_start, dns_end, connection_start, connection_end, secure_connection_start;
  ScrStr *alpn; /* owned */
  double encoded_body_size, decoded_body_size;
  bool render_blocking;
  ScrStr *content_type, *content_encoding; /* owned */
  bool cache_local, cache_validated;
  double response_status;
  ScrStr *delivery_type; /* owned */
  ScrStr *initiator_type; /* owned */
} ScrPerfResource;

typedef struct {
  ScrStr *name;   /* owned */
  ScrDyn *detail; /* owned; the dyn null when the call had none */
  ScrDyn *ref;    /* owned: the program's entry object, once kept */
  double start;
  double duration;
  /* 0 mark, 1 measure, 2 function (timerify): the entry type the timeline
   * selectors and the observers answer. */
  int kind;
  /* The producing call's serial: buffers and observer copies of the same
   * mark or measure share it, so the compiler's entryKeep finds them. */
  size_t id;
  ScrPerfResource *resource; /* owned (refcounted); NULL for mark/measure */
  ScrDyn *shape; /* owned: the record a 'function' entry answers the checked selectors */
} ScrPerfEntry;

/* The entry type name for `kind`. */
static ScrStr *scr_perf_kind_name(int kind) {
  if (kind == 1) return scr_str_new("measure", 7);
  if (kind == 2) return scr_str_new("function", 8);
  return scr_str_new("mark", 4);
}

typedef struct {
  ScrPerfEntry *items; /* owned */
  size_t len;
  size_t cap;
} ScrPerfEntries;

typedef struct {
  ScrPerfEntry *items;
  size_t len;
  size_t cap;
  bool warned; /* the MaxPerformanceEntryBufferExceededWarning went out */
} ScrPerfBuffer;

static SCR_TL ScrPerfBuffer scr_perf_marks;
static SCR_TL ScrPerfBuffer scr_perf_measures;
/* Resource timing entries (observe.js's resourceTimingBuffer): Node's
 * default limit is 250, raised or lowered by setResourceTimingBufferSize. */
static SCR_TL ScrPerfBuffer scr_perf_resources;
static SCR_TL size_t scr_perf_resource_limit = 250;
/* The buffer the last mark or measure went into (its entry is last). */
static SCR_TL ScrPerfBuffer *scr_perf_last;
/* The serial the next produced entry takes (see ScrPerfEntry.id). */
static SCR_TL size_t scr_perf_next_id;
/* The last answer: borrowed copies of buffered entries, valid until the
 * next timeline call. */
static SCR_TL ScrPerfEntry *scr_perf_view;
static SCR_TL size_t scr_perf_view_len;
static SCR_TL size_t scr_perf_view_cap;
/* usertiming.js's markTimings: the latest time each mark name was set,
 * kept apart from the buffer (clearMarks clears both; a mark whose
 * detail fails to clone still records its time, like Node). */
static SCR_TL ScrMap *scr_perf_timings;
static SCR_TL bool scr_perf_cleanup_armed;
/* new PerformanceMark's entry: owned here, borrowed by the view. */
static SCR_TL ScrPerfEntry scr_perf_scratch;
static SCR_TL bool scr_perf_scratch_set;
static SCR_TL ScrPerfBuffer scr_perf_pending_resources;
static SCR_TL bool scr_perf_resource_full_pending;
static SCR_TL ScrEventTargetCore scr_perf_events;
static SCR_TL bool scr_perf_events_ready;
/* takeRecords' entries: owned here, borrowed by the view until the next
 * timeline call, like the scratch entry. */
static SCR_TL ScrPerfEntries scr_perf_taken;
/* Node warns once per entry type past this many buffered entries. */
#define SCR_PERF_WARN_SIZE 1000000

static void scr_perf_resource_release(ScrPerfResource *r) {
  if (r == NULL || --r->rc > 0) return;
  scr_str_release(r->alpn);
  scr_str_release(r->content_type);
  scr_str_release(r->content_encoding);
  scr_str_release(r->delivery_type);
  scr_str_release(r->initiator_type);
  free(r);
}

static ScrPerfResource *scr_perf_resource_retain(ScrPerfResource *r) {
  if (r != NULL) r->rc++;
  return r;
}

static void scr_perf_entry_release(ScrPerfEntry *e) {
  scr_str_release(e->name);
  scr_dyn_release(e->detail);
  scr_dyn_release(e->ref);
  scr_dyn_release(e->shape);
  scr_perf_resource_release(e->resource);
}

static void scr_perf_buffer_clear(ScrPerfBuffer *b) {
  for (size_t i = 0; i < b->len; i++) scr_perf_entry_release(&b->items[i]);
  b->len = 0;
}

static void scr_perf_entry_release(ScrPerfEntry *e);

static void scr_perf_scratch_clear(void) {
  if (!scr_perf_scratch_set) return;
  scr_str_release(scr_perf_scratch.name);
  scr_dyn_release(scr_perf_scratch.detail);
  scr_perf_scratch = (ScrPerfEntry){0};
  scr_perf_scratch_set = false;
}

static void scr_perf_observers_cleanup(void);
static void scr_perf_entries_clear(ScrPerfEntries *l);
static void scr_perf_observers_adopt_kept(size_t id, ScrDyn *ref);

static void scr_perf_cleanup(void) {
  scr_perf_observers_cleanup();
  scr_perf_scratch_clear();
  scr_perf_entries_clear(&scr_perf_taken);
  free(scr_perf_taken.items);
  scr_perf_taken = (ScrPerfEntries){0};
  scr_perf_buffer_clear(&scr_perf_marks);
  scr_perf_buffer_clear(&scr_perf_measures);
  scr_perf_buffer_clear(&scr_perf_resources);
  scr_perf_buffer_clear(&scr_perf_pending_resources);
  free(scr_perf_marks.items);
  free(scr_perf_measures.items);
  free(scr_perf_resources.items);
  free(scr_perf_pending_resources.items);
  free(scr_perf_view);
  scr_map_release(scr_perf_timings);
  scr_perf_marks = (ScrPerfBuffer){0};
  scr_perf_measures = (ScrPerfBuffer){0};
  scr_perf_resources = (ScrPerfBuffer){0};
  scr_perf_pending_resources = (ScrPerfBuffer){0};
  scr_perf_resource_full_pending = false;
  scr_perf_resource_limit = 250;
  scr_perf_view = NULL;
  scr_perf_view_len = scr_perf_view_cap = 0;
  scr_perf_timings = NULL;
  scr_perf_last = NULL;
  scr_perf_cleanup_armed = false;
}

static void scr_perf_arm(void) {
  if (scr_perf_cleanup_armed) return;
  scr_perf_cleanup_armed = true;
  scr_atexit(scr_perf_cleanup);
}

static ScrMap *scr_perf_timing_map(void) {
  if (!scr_perf_timings) scr_perf_timings = scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_F64, NULL);
  return scr_perf_timings;
}

static void scr_perf_view_reserve(size_t n) {
  if (n <= scr_perf_view_cap) return;
  size_t cap = scr_perf_view_cap ? scr_perf_view_cap : 8;
  while (cap < n) cap *= 2;
  ScrPerfEntry *items = realloc(scr_perf_view, cap * sizeof *items);
  if (!items) scr_trap("scriptc: out of memory\n");
  scr_perf_view = items;
  scr_perf_view_cap = cap;
}

static void scr_perf_observers_enqueue(const ScrPerfEntry *entry);
static void scr_perf_buffer_append(ScrPerfBuffer *b, ScrPerfEntry entry);
static ScrPerfEntry scr_perf_entry_copy(const ScrPerfEntry *e);

static void scr_perf_push(ScrPerfBuffer *b, ScrPerfEntry entry) {
  /* The serial exists before any observer copy is made. */
  entry.id = ++scr_perf_next_id;
  scr_perf_buffer_append(b, entry);
  scr_perf_last = b;
  scr_perf_view_reserve(1);
  scr_perf_view[0] = entry;
  scr_perf_view_len = 1;
  if (b->len > SCR_PERF_WARN_SIZE && !b->warned) {
    b->warned = true;
    const char *type = entry.kind == 1 ? "measure" : "mark";
    char msg[256];
    int n = snprintf(msg, sizeof msg,
                     "Possible perf_hooks memory leak detected. %zu %s entries added to the global "
                     "performance entry buffer. Use performance.%s to clear the buffer.",
                     b->len, type, entry.kind == 1 ? "clearMeasures" : "clearMarks");
    ScrStr *text = scr_str_new(msg, (size_t)n);
    scr_emit_warning("MaxPerformanceEntryBufferExceededWarning", NULL, text);
    scr_str_release(text);
  }
  /* observe.js's enqueue: the observers watching this type buffer it. */
  scr_perf_observers_enqueue(&b->items[b->len - 1]);
}

/* The entry points take their arguments as one dyn array. Anything else
 * throws a TypeError before the vector is read. */
static bool scr_perf_args_ok(const ScrDyn *args, const char *what) {
  if (args && args->kind == SCR_DYN_ARR) return true;
  char message[96];
  snprintf(message, sizeof message, "performance.%s received a non-array argument list", what);
  scr_throw_error_msg(SCR_ERR_TYPE, message, strlen(message));
  return false;
}

/* Argument i of a vector that passed scr_perf_args_ok. */
static ScrDyn *scr_perf_arg(const ScrDyn *args, size_t i) {
  return i < args->v.arr.len ? args->v.arr.items[i] : scr_dyn_undefined();
}

static bool scr_perf_nullish(const ScrDyn *v) {
  return v->kind == SCR_DYN_UNDEF || v->kind == SCR_DYN_NULL;
}

/* validateObject's view of an options value: Node rejects null and every
 * array, and a boxed typed ref that answers an array is still an array. A
 * Proxy is judged by its target, which scr_dyn_proxy_new limits to a plain
 * object, a function or a plain native record, so an unwrapped Proxy is
 * never an array here. The shape decides the rejection; the message still
 * names a callable through the original value (scr_perf_options_type_fail),
 * because a Proxy's `name` trap is observably part of the Received tail. */
static const ScrDyn *scr_perf_options_shape(const ScrDyn *options) {
  while (options != NULL && options->kind == SCR_DYN_PROXY)
    options = scr_dyn_proxy_target(options, "IsArray");
  return options;
}

static bool scr_perf_options_bad(const ScrDyn *options) {
  const ScrDyn *shape = scr_perf_options_shape(options);
  if (scr_exc_pending()) return true;
  return shape->kind == SCR_DYN_NULL || shape->kind == SCR_DYN_ARR ||
         scr_dyn_ref_is_array(shape) || !scr_dyn_is_object(shape);
}

/* Raises the rejected options argument's ERR_INVALID_ARG_TYPE. A callable
 * (an ordinary function or a Proxy over one) is named as Node's
 * determineSpecificType does, `function ${value.name}`: `name` is read
 * through the value itself, so a Proxy's get trap runs, and the result is
 * interpolated with ToString, so a throwing trap or a symbol name surfaces
 * in place of the argument error and this returns. Every other rejected
 * shape (null, an array, a typed ref answering an array) is named directly
 * on the unwrapped shape, which is also what the Received tail shows. */
static void scr_perf_options_type_fail(const ScrDyn *options) {
  if (scr_exc_pending()) return;
  const ScrDyn *shape = scr_perf_options_shape(options);
  if (scr_exc_pending()) return;
  if (shape->kind != SCR_DYN_FUNC) {
    scr_dyn_arg_type_fail("options", "of type object", shape);
    return;
  }
  ScrDyn *name = scr_dyn_option_read(options, "name", sizeof "name" - 1);
  if (name == NULL) return;                   /* the getter or trap threw */
  ScrStr *text = scr_dyn_string_coerce(name); /* +1 */
  scr_dyn_release(name);
  if (text == NULL) return; /* ToString threw */
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "The \"options\" argument must be of type object. Received function ");
  scr_jb_put_str(&b, text);
  scr_str_release(text);
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_ARG_TYPE");
  scr_str_release(msg);
}

/* The template-literal ToString Node applies to names and types; NULL
 * with the exception pending (a Symbol). */
static ScrStr *scr_perf_string(const ScrDyn *v) { return scr_dyn_string_coerce_js(v); }

/* `value.key` on an object value (+1; NULL with the exception pending).
 * Native objects without such members read undefined. */
static ScrDyn *scr_perf_member(ScrDyn *object, const char *key) {
  if (object->kind != SCR_DYN_OBJ && object->kind != SCR_DYN_ARR &&
      object->kind != SCR_DYN_TYPED_REF && object->kind != SCR_DYN_PROXY)
    return scr_dyn_undefined();
  ScrStr *name = scr_str_new(key, strlen(key));
  ScrDyn *boxed = scr_dyn_new_str(name);
  scr_str_release(name);
  ScrDyn *out = scr_dyn_reflect_get(object, boxed, object);
  scr_dyn_release(boxed);
  return out;
}

static void scr_perf_missing(const char *name) {
  char msg[96];
  int n = snprintf(msg, sizeof msg, "The \"%s\" argument must be specified", name);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_MISSING_ARGS");
}

static void scr_perf_invalid_timestamp(double t) {
  char num[40];
  size_t len = scr_f64_to_str(t, num);
  char msg[96];
  int n = snprintf(msg, sizeof msg, "%.*s is not a valid timestamp", (int)len, num);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_PERFORMANCE_INVALID_TIMESTAMP");
}

static void scr_perf_invalid_options(const char *message) {
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, strlen(message),
                           "ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS");
}

/* nodeTimingReadOnlyAttributes: names that read performance.nodeTiming
 * instead of a mark, and that marks may not take. */
static bool scr_perf_node_timing_name(const ScrStr *name) {
  static const char *const names[] = {"nodeStart", "v8Start", "environment",
                                      "loopStart", "loopExit", "bootstrapComplete"};
  for (size_t i = 0; i < sizeof names / sizeof names[0]; i++) {
    if (name->len == strlen(names[i]) && memcmp(name->data, names[i], name->len) == 0) return true;
  }
  return false;
}

/* performance.nodeTiming's milestone values, as performance.measure reads
 * them: the startup milestones a compiled program does not have are 0, and
 * the loop's start and end are -1 until their moment (like Node). */
static double scr_perf_node_timing_value(const ScrStr *name) {
  if (name->len == 9 && memcmp(name->data, "loopStart", 9) == 0) return scr_perf_node_loop_start();
  if (name->len == 8 && memcmp(name->data, "loopExit", 8) == 0) return scr_perf_loop_exit();
  return 0;
}

static void scr_perf_reserved_name(ScrStr *name) {
  ScrDyn *got = scr_dyn_new_str(name);
  scr_dyn_arg_value_fail("name", NULL, got);
  scr_dyn_release(got);
}

/* structuredClone(detail) for a present detail, null otherwise. +1, or
 * NULL with the DataCloneError pending. */
static ScrDyn *scr_perf_detail(const ScrDyn *detail) {
  if (detail == NULL || scr_perf_nullish(detail)) return scr_dyn_new_null();
  return scr_structured_clone(detail, NULL);
}

/* usertiming.js getMark for a defined value: numbers are timestamps
 * (negative ones throw), anything else names a mark. */
static bool scr_perf_get_mark(const ScrDyn *value, double *out) {
  if (value->kind == SCR_DYN_NUM) {
    if (value->v.num < 0) {
      scr_perf_invalid_timestamp(value->v.num);
      return false;
    }
    *out = value->v.num;
    return true;
  }
  ScrStr *name = scr_perf_string(value);
  if (!name) return false;
  bool ok = false;
  if (scr_perf_node_timing_name(name)) {
    /* A Node timing milestone (usertiming.js getMark): its value, which
     * measure subtracts like any mark. */
    *out = scr_perf_node_timing_value(name);
    ok = true;
  } else if (scr_perf_timings && scr_map_get_str_f64(scr_perf_timings, name, out)) {
    ok = true;
  } else {
    ScrStr *head = scr_str_new("The \"", 5);
    ScrStr *tail = scr_str_new("\" performance mark has not been set", 35);
    ScrStr *quoted = scr_str_concat(head, name);
    ScrStr *message = scr_str_concat(quoted, tail);
    scr_str_release(head);
    scr_str_release(tail);
    scr_str_release(quoted);
    scr_throw_domex_str("SyntaxError", message);
  }
  scr_str_release(name);
  return ok;
}

/* performance.mark (which buffers the entry and queues it for observers,
 * as usertiming.js's mark does) and new PerformanceMark (which only
 * records the mark timing): the same validation, in Node's order. The
 * unbuffered entry stays readable through the view for the record the
 * compiler builds from it. */
static double scr_perf_mark_impl(ScrDyn *args, bool buffer) {
  if (!scr_perf_args_ok(args, "mark")) return 0;
  if (args->v.arr.len == 0) {
    scr_perf_missing("name");
    return 0;
  }
  ScrStr *name = scr_perf_string(scr_perf_arg(args, 0));
  if (!name) return 0;
  if (scr_perf_node_timing_name(name)) {
    scr_perf_reserved_name(name);
    scr_str_release(name);
    return 0;
  }
  ScrDyn *options = scr_perf_arg(args, 1);
  bool has_options = !scr_perf_nullish(options);
  if (has_options && scr_perf_options_bad(options)) {
    scr_perf_options_type_fail(options);
    scr_str_release(name);
    return 0;
  }
  ScrDyn *start = has_options ? scr_perf_member(options, "startTime") : NULL;
  if (has_options && !start) {
    scr_str_release(name);
    return 0;
  }
  double t;
  if (start == NULL || scr_perf_nullish(start)) {
    t = scr_perf_now();
  } else if (start->kind != SCR_DYN_NUM) {
    scr_dyn_arg_type_fail("startTime", "of type number", start);
    scr_dyn_release(start);
    scr_str_release(name);
    return 0;
  } else {
    t = start->v.num;
  }
  scr_dyn_release(start);
  if (t < 0) {
    scr_perf_invalid_timestamp(t);
    scr_str_release(name);
    return 0;
  }
  scr_perf_arm();
  scr_map_set_str_f64(scr_perf_timing_map(), name, t);
  ScrDyn *detail = has_options ? scr_perf_member(options, "detail") : NULL;
  ScrDyn *cloned = has_options && !detail ? NULL : scr_perf_detail(detail);
  if (detail) scr_dyn_release(detail);
  if (!cloned) {
    scr_str_release(name);
    return 0;
  }
  ScrPerfEntry entry = {name, cloned, NULL, t, 0, false, 0};
  if (buffer) {
    scr_perf_push(&scr_perf_marks, entry);
  } else {
    /* The view borrows the scratch entry, which owns the name and detail
     * until the next constructor call or exit. */
    scr_perf_scratch_clear();
    scr_perf_scratch = entry;
    scr_perf_scratch_set = true;
    scr_perf_view_reserve(1);
    scr_perf_view[0] = entry;
    scr_perf_view_len = 1;
    scr_perf_last = NULL;
  }
  return 1;
}

double scr_perf_mark(ScrDyn *args) { return scr_perf_mark_impl(args, true); }

double scr_perf_mark_new(ScrDyn *args) { return scr_perf_mark_impl(args, false); }

double scr_perf_measure(ScrDyn *args) {
  if (!scr_perf_args_ok(args, "measure")) return 0;
  if (args->v.arr.len == 0) {
    scr_perf_missing("name");
    return 0;
  }
  ScrDyn *name_arg = scr_perf_arg(args, 0);
  if (name_arg->kind != SCR_DYN_STR) {
    scr_dyn_arg_type_fail("name", "of type string", name_arg);
    return 0;
  }
  /* The startOrMeasureOptions default (an empty object) and its `??= 0`. */
  ScrDyn *so = scr_perf_arg(args, 1);
  bool so_object = so->kind == SCR_DYN_UNDEF || (so->kind != SCR_DYN_NULL && scr_dyn_is_object(so));
  ScrDyn *end_mark = scr_perf_arg(args, 2);
  bool has_end_mark = end_mark->kind != SCR_DYN_UNDEF;
  ScrDyn *o_start = NULL, *o_end = NULL, *o_duration = NULL, *o_detail = NULL;
  bool ok = true;
  if (so_object && so->kind != SCR_DYN_UNDEF) {
    o_start = scr_perf_member(so, "start");
    ok = o_start != NULL;
    if (ok) ok = (o_end = scr_perf_member(so, "end")) != NULL;
    if (ok) ok = (o_duration = scr_perf_member(so, "duration")) != NULL;
  }
  bool has_start = o_start && o_start->kind != SCR_DYN_UNDEF;
  bool has_end = o_end && o_end->kind != SCR_DYN_UNDEF;
  bool has_duration = o_duration && o_duration->kind != SCR_DYN_UNDEF;
  bool options_valid = has_start || has_end;
  if (ok && options_valid) {
    if (has_end_mark) {
      scr_perf_invalid_options("endMark must not be specified");
      ok = false;
    } else if (has_start && has_end && has_duration) {
      scr_perf_invalid_options("Must not have options.start, options.end, and options.duration specified");
      ok = false;
    }
  }
  double start = 0, end = 0, duration = 0;
  if (ok) {
    if (has_end_mark) {
      ok = scr_perf_get_mark(end_mark, &end);
    } else if (options_valid && has_end) {
      ok = scr_perf_get_mark(o_end, &end);
    } else if (options_valid && has_start && has_duration) {
      double a = 0, b = 0;
      ok = scr_perf_get_mark(o_start, &a) && scr_perf_get_mark(o_duration, &b);
      end = a + b;
    } else {
      end = scr_perf_now();
    }
  }
  if (ok) {
    if (so->kind == SCR_DYN_STR) {
      ok = scr_perf_get_mark(so, &start);
    } else if (options_valid && has_start) {
      ok = scr_perf_get_mark(o_start, &start);
    } else if (options_valid && has_duration) {
      double d = 0;
      ok = scr_perf_get_mark(o_duration, &d);
      start = end - d;
    } else {
      start = 0;
    }
  }
  duration = end - start;
  /* `startOrMeasureOptions?.detail`: strings and numbers have none. */
  if (ok && so_object && so->kind != SCR_DYN_UNDEF) ok = (o_detail = scr_perf_member(so, "detail")) != NULL;
  scr_dyn_release(o_start);
  scr_dyn_release(o_end);
  scr_dyn_release(o_duration);
  ScrDyn *cloned = ok ? scr_perf_detail(o_detail) : NULL;
  scr_dyn_release(o_detail);
  if (!cloned) return 0;
  scr_perf_arm();
  ScrStr *name = scr_str_retain(name_arg->v.str);
  scr_perf_push(&scr_perf_measures, (ScrPerfEntry){name, cloned, NULL, start, duration, 1, 0});
  return 1;
}

/* Stable merge by startTime (observe.js sorts with a startTime
 * difference; ties keep buffer order). */
static void scr_perf_sort(ScrPerfEntry *items, size_t n) {
  if (n < 2) return;
  ScrPerfEntry *tmp = malloc(n * sizeof *tmp);
  if (!tmp) scr_trap("scriptc: out of memory\n");
  for (size_t width = 1; width < n; width *= 2) {
    for (size_t lo = 0; lo < n; lo += 2 * width) {
      size_t mid = lo + width < n ? lo + width : n;
      size_t hi = lo + 2 * width < n ? lo + 2 * width : n;
      size_t i = lo, j = mid, k = lo;
      while (i < mid && j < hi) {
        if (items[j].start - items[i].start < 0) tmp[k++] = items[j++];
        else tmp[k++] = items[i++];
      }
      while (i < mid) tmp[k++] = items[i++];
      while (j < hi) tmp[k++] = items[j++];
    }
    memcpy(items, tmp, n * sizeof *items);
  }
  free(tmp);
}

static void scr_perf_view_add(const ScrPerfBuffer *b, const ScrStr *name) {
  for (size_t i = 0; i < b->len; i++) {
    if (name && !scr_str_eq((ScrStr *)b->items[i].name, (ScrStr *)name)) continue;
    scr_perf_view_reserve(scr_perf_view_len + 1);
    scr_perf_view[scr_perf_view_len++] = b->items[i];
  }
}

/* which: 0 getEntries(), 1 getEntriesByName(name[, type]),
 * 2 getEntriesByType(type). Answers the entry count. */
double scr_perf_entries(ScrDyn *args, double which) {
  if (!scr_perf_args_ok(args, which == 0   ? "getEntries"
                              : which == 1 ? "getEntriesByName"
                                           : "getEntriesByType")) {
    return 0;
  }
  ScrStr *name = NULL, *type = NULL;
  if (which == 1) {
    if (args->v.arr.len == 0) {
      scr_perf_missing("name");
      return 0;
    }
    if (!(name = scr_perf_string(scr_perf_arg(args, 0)))) return 0;
    ScrDyn *t = scr_perf_arg(args, 1);
    if (t->kind != SCR_DYN_UNDEF && !(type = scr_perf_string(t))) {
      scr_str_release(name);
      return 0;
    }
  } else if (which == 2) {
    if (args->v.arr.len == 0) {
      scr_perf_missing("type");
      return 0;
    }
    if (!(type = scr_perf_string(scr_perf_arg(args, 0)))) return 0;
  }
  scr_perf_view_len = 0;
  bool marks = true, measures = true, resources = true;
  if (type) {
    marks = type->len == 4 && memcmp(type->data, "mark", 4) == 0;
    measures = type->len == 7 && memcmp(type->data, "measure", 7) == 0;
    resources = type->len == 8 && memcmp(type->data, "resource", 8) == 0;
  }
  if (marks) scr_perf_view_add(&scr_perf_marks, name);
  if (measures) scr_perf_view_add(&scr_perf_measures, name);
  if (resources) scr_perf_view_add(&scr_perf_resources, name);
  scr_perf_sort(scr_perf_view, scr_perf_view_len);
  scr_str_release(name);
  scr_str_release(type);
  return (double)scr_perf_view_len;
}

static void scr_perf_buffer_drop(ScrPerfBuffer *b, const ScrStr *name) {
  if (!name) {
    scr_perf_buffer_clear(b);
    return;
  }
  size_t kept = 0;
  for (size_t i = 0; i < b->len; i++) {
    ScrPerfEntry e = b->items[i];
    if (scr_str_eq(e.name, (ScrStr *)name)) {
      scr_perf_entry_release(&e);
    } else {
      b->items[kept++] = e;
    }
  }
  b->len = kept;
}

/* clearMarks([name]) / clearMeasures([name]). */
static void scr_perf_clear(ScrDyn *args, bool measures) {
  if (!scr_perf_args_ok(args, measures ? "clearMeasures" : "clearMarks")) return;
  scr_perf_view_len = 0;
  scr_perf_last = NULL;
  ScrDyn *arg = scr_perf_arg(args, 0);
  ScrStr *name = NULL;
  if (arg->kind != SCR_DYN_UNDEF && !(name = scr_perf_string(arg))) return;
  if (measures) {
    scr_perf_buffer_drop(&scr_perf_measures, name);
  } else {
    if (name && scr_perf_node_timing_name(name)) {
      scr_perf_reserved_name(name);
      scr_str_release(name);
      return;
    }
    if (scr_perf_timings) {
      if (name) scr_map_delete_str(scr_perf_timings, name);
      else scr_map_clear(scr_perf_timings);
    }
    scr_perf_buffer_drop(&scr_perf_marks, name);
  }
  scr_str_release(name);
}

void scr_perf_clear_marks(ScrDyn *args) { scr_perf_clear(args, false); }

void scr_perf_clear_measures(ScrDyn *args) { scr_perf_clear(args, true); }

static const ScrPerfEntry *scr_perf_at(double i) {
  size_t k = (size_t)i;
  if (i < 0 || k >= scr_perf_view_len) scr_trap("scriptc: performance entry read out of range\n");
  return &scr_perf_view[k];
}

/* ── resource timing (markResourceTiming / clearResourceTimings) ─────── */

/* A member of an options object as a number: absent or non-numeric values
 * take `fallback` (the timing info fields are already validated upstream,
 * like the class Node's markResourceTiming feeds). */
static double scr_perf_num_member(ScrDyn *object, const char *key, double fallback) {
  if (object == NULL || scr_perf_nullish(object)) return fallback;
  ScrDyn *v = scr_perf_member(object, key);
  if (v == NULL) return fallback;
  double out = fallback;
  if (v->kind == SCR_DYN_NUM) out = v->v.num;
  scr_dyn_release(v);
  return out;
}

static bool scr_perf_bool_member(ScrDyn *object, const char *key) {
  if (object == NULL || scr_perf_nullish(object)) return false;
  ScrDyn *v = scr_perf_member(object, key);
  if (v == NULL) return false;
  bool out = scr_dyn_truthy(v);
  scr_dyn_release(v);
  return out;
}

/* A string member; absent answers "" (the class getters' `?? ''`). */
static ScrStr *scr_perf_str_member(ScrDyn *object, const char *key) {
  if (object == NULL || scr_perf_nullish(object)) return scr_str_new("", 0);
  ScrDyn *v = scr_perf_member(object, key);
  if (v == NULL) return scr_str_new("", 0);
  if (scr_perf_nullish(v)) {
    scr_dyn_release(v);
    return scr_str_new("", 0);
  }
  ScrStr *out = scr_perf_string(v);
  scr_dyn_release(v);
  return out;
}

/* Appends `entry` to `b`'s storage without touching the view: the caller
 * has already put it there. */
static void scr_perf_buffer_append(ScrPerfBuffer *b, ScrPerfEntry entry) {
  if (b->len == b->cap) {
    size_t cap = b->cap ? b->cap * 2 : 16;
    ScrPerfEntry *items = realloc(b->items, cap * sizeof *items);
    if (!items) scr_trap("scriptc: out of memory\n");
    b->items = items;
    b->cap = cap;
  }
  b->items[b->len++] = entry;
}

/* performance's EventTarget, created on first use: the buffer-full event
 * dispatches to the listeners addEventListener registered and to the
 * onresourcetimingbufferfull attribute. Node's performance is an
 * EventTarget with the default listener limit. */
static ScrEventTargetCore *scr_perf_event_core(void) {
  if (!scr_perf_events_ready) {
    scr_et_core_init(&scr_perf_events, 10, "Performance");
    scr_perf_events_ready = true;
  }
  return &scr_perf_events;
}

/* Fires 'resourcetimingbufferfull' at performance's EventTarget. */
static void scr_perf_resource_full_event(void) {
  ScrDyn *event = scr_event_new_trusted("resourcetimingbufferfull");
  scr_et_dispatch(scr_perf_event_core(), scr_dyn_undefined(), event);
  scr_dyn_release(event);
}

/* Drains held resource entries on the check phase. Each held entry moves into
 * the timeline at most once, in arrival order: the pass keeps a cursor into
 * the held list and only asks for more room, by firing
 * 'resourcetimingbufferfull', when the timeline is full and entries are
 * still waiting. A handler that raises setResourceTimingBufferSize therefore
 * lets the rest in without the pass copying what it already moved (Node
 * recopies from the start of the held list there, which duplicates entries
 * and re-fires the handler); a handler that does not raise it leaves the rest
 * to be dropped, and the event does not repeat. */
static void scr_perf_resource_full_tick(ScrClosure *cb) {
  (void)cb;
  size_t copied = 0;
  /* The event announces that the buffer filled, once, whatever room the
   * buffer has when the drain starts (a handler may already have raised the
   * limit); after that it asks again only when entries are still waiting and
   * the timeline is full. */
  bool notified = false;
  /* The pass drains what was held when it started. A handler that clears the
   * buffer and records an entry in the same callback would otherwise extend
   * the list as fast as this loop walks it — `len` is the live length — and
   * the drain would never end. Entries a handler adds are the next pass's
   * work. */
  const size_t held = scr_perf_pending_resources.len;
  /* A pass that cannot place what it holds, whatever the handler did, makes no
   * progress: like the base, it stops there instead of asking again. A handler
   * that leaves the timeline full would otherwise schedule one continuation
   * per pass, and those immediates would pile up without bound. */
  bool progressing = true;
  while (copied < held) {
    size_t room =
        scr_perf_resources.len < scr_perf_resource_limit ? scr_perf_resource_limit - scr_perf_resources.len : 0;
    if (!notified || room == 0) {
      scr_perf_resource_full_event();
      notified = true;
      room =
          scr_perf_resources.len < scr_perf_resource_limit ? scr_perf_resource_limit - scr_perf_resources.len : 0;
      if (room == 0) {
        progressing = false;
        break;
      }
    }
    size_t remaining = held - copied;
    size_t take = remaining < room ? remaining : room;
    for (size_t i = 0; i < take; i++)
      scr_perf_buffer_append(&scr_perf_resources,
                             scr_perf_entry_copy(&scr_perf_pending_resources.items[copied + i]));
    copied += take;
  }
  if (scr_perf_pending_resources.len > held) {
    /* What a handler recorded while the pass ran stays for the next pass, in
     * arrival order; the entries the pass started with are dropped, and a
     * dropped entry releases the timing record and strings it owns. */
    ScrPerfEntry *items = scr_perf_pending_resources.items;
    for (size_t i = 0; i < held; i++) scr_perf_entry_release(&items[i]);
    memmove(items, items + held, (scr_perf_pending_resources.len - held) * sizeof(*items));
    scr_perf_pending_resources.len -= held;
    scr_perf_resource_full_pending = false;
    /* Only a pass that moved something asks for another: with the timeline
     * still full the waiting entries stay put, and the next entry pushed past
     * the limit runs the drain again. */
    if (progressing) scr_set_immediate(scr_closure_new((void *)scr_perf_resource_full_tick, 0));
  } else {
    scr_perf_buffer_clear(&scr_perf_pending_resources);
    scr_perf_resource_full_pending = false;
  }
  if (scr_perf_last == &scr_perf_pending_resources) {
    /* The last entry handed back was a held one, and the pass consumed it:
     * the next read starts from the end of the timeline. Entries still
     * waiting are the next pass's, so the view keeps naming them. */
    if (scr_perf_pending_resources.len == 0) {
      scr_perf_last = NULL;
      scr_perf_view_len = 0;
    }
  }
}

/* The appearance of the resource entries in the timeline: the buffer fills
 * to setResourceTimingBufferSize's limit, and an entry that arrives with the
 * buffer full is held for the buffer-full drain, which fires
 * 'resourcetimingbufferfull' before it keeps what still fits. Observers
 * still receive every entry. */
static void scr_perf_push_resource(ScrPerfEntry entry) {
  entry.id = ++scr_perf_next_id;
  scr_perf_view_reserve(1);
  scr_perf_view[0] = entry;
  scr_perf_view_len = 1;
  scr_perf_last = NULL;
  scr_perf_observers_enqueue(&entry);
  if (scr_perf_resources.len < scr_perf_resource_limit && !scr_perf_resource_full_pending) {
    scr_perf_buffer_append(&scr_perf_resources, entry);
    scr_perf_last = &scr_perf_resources;
    return;
  }
  if (!scr_perf_resource_full_pending) {
    scr_perf_resource_full_pending = true;
    scr_set_immediate(scr_closure_new((void *)scr_perf_resource_full_tick, 0));
  }
  scr_perf_buffer_append(&scr_perf_pending_resources, entry);
  scr_perf_last = &scr_perf_pending_resources;
}

/* performance.markResourceTiming(timingInfo, requestedUrl, initiatorType,
 * global, cacheMode, bodyInfo, responseStatus[, deliveryType]): the entry
 * internal/perf/resource_timing.js builds from fetch's timing info. It is
 * buffered and observed like mark/measure, and also handed back to the
 * caller (the view's index 0). */
/* True when the object carries `key` as a value (an absent or undefined
 * member answers false, as Node's optional-chain reads do). */
static bool scr_perf_has_member(const ScrDyn *object, const char *key, size_t len) {
  (void)len;
  ScrDyn *value = scr_perf_member(object, key);
  bool has = value != NULL && value->kind != SCR_DYN_UNDEF;
  scr_dyn_release(value);
  return has;
}

double scr_perf_resource_mark(ScrDyn *args) {
  if (!scr_perf_args_ok(args, "markResourceTiming")) return 0;
  ScrDyn *timing = scr_perf_arg(args, 0);
  ScrDyn *url = scr_perf_arg(args, 1);
  ScrDyn *initiator = scr_perf_arg(args, 2);
  ScrDyn *cache = scr_perf_arg(args, 4);
  ScrDyn *body = scr_perf_arg(args, 5);
  ScrDyn *status = scr_perf_arg(args, 6);
  ScrDyn *delivery = scr_perf_arg(args, 7);
  ScrStr *name = scr_perf_string(url);
  if (!name) return 0;
  ScrStr *initiator_type = scr_perf_string(initiator);
  if (!initiator_type) {
    scr_str_release(name);
    return 0;
  }
  ScrStr *cache_mode = scr_perf_string(cache);
  if (!cache_mode) {
    scr_str_release(name);
    scr_str_release(initiator_type);
    return 0;
  }
  /* `cacheMode === '' || cacheMode === 'local'` is asserted upstream;
   * 'validated' is accepted for the transfer-size rule the docs list. */
  ScrPerfResource *r = calloc(1, sizeof *r);
  if (r == NULL) scr_trap("scriptc: out of memory\n");
  r->rc = 1;
  r->initiator_type = initiator_type;
  r->start = scr_perf_num_member(timing, "startTime", 0);
  r->end = scr_perf_num_member(timing, "endTime", 0);
  r->redirect_start = scr_perf_num_member(timing, "redirectStartTime", 0);
  r->redirect_end = scr_perf_num_member(timing, "redirectEndTime", 0);
  r->post_redirect_start = scr_perf_num_member(timing, "postRedirectStartTime", 0);
  r->service_worker_start = scr_perf_num_member(timing, "finalServiceWorkerStartTime", 0);
  r->network_request_start = scr_perf_num_member(timing, "finalNetworkRequestStartTime", 0);
  r->network_response_start = scr_perf_num_member(timing, "finalNetworkResponseStartTime", 0);
  r->interim_response_start = scr_perf_num_member(timing, "firstInterimNetworkResponseStartTime", 0);
  r->encoded_body_size = scr_perf_num_member(timing, "encodedBodySize", 0);
  r->decoded_body_size = scr_perf_num_member(timing, "decodedBodySize", 0);
  r->render_blocking = scr_perf_bool_member(timing, "renderBlocking");
  ScrDyn *conn = scr_perf_nullish(timing) ? NULL : scr_perf_member(timing, "finalConnectionTimingInfo");
  if (conn != NULL && !scr_perf_nullish(conn)) {
    r->has_connection = true;
    r->dns_start = scr_perf_num_member(conn, "domainLookupStartTime", 0);
    r->dns_end = scr_perf_num_member(conn, "domainLookupEndTime", 0);
    r->connection_start = scr_perf_num_member(conn, "connectionStartTime", 0);
    r->connection_end = scr_perf_num_member(conn, "connectionEndTime", 0);
    r->secure_connection_start = scr_perf_num_member(conn, "secureConnectionStartTime", 0);
    r->alpn = scr_perf_str_member(conn, "ALPNNegotiatedProtocol");
  }
  /* No connection: ALPNNegotiatedProtocol stays absent (the string field
   * answers "" but nextHopProtocol reads as undefined, as Node's
   * optional-chain getter does). */
  if (scr_perf_has_member(timing, "finalServiceWorkerStartTime", 27)) r->present |= 1u << 0;
  if (scr_perf_has_member(timing, "redirectStartTime", 17)) r->present |= 1u << 1;
  if (scr_perf_has_member(timing, "redirectEndTime", 15)) r->present |= 1u << 2;
  if (scr_perf_has_member(timing, "postRedirectStartTime", 21)) r->present |= 1u << 3;
  if (r->has_connection && scr_perf_has_member(conn, "domainLookupStartTime", 21)) r->present |= 1u << 4;
  if (r->has_connection && scr_perf_has_member(conn, "domainLookupEndTime", 19)) r->present |= 1u << 5;
  if (r->has_connection && scr_perf_has_member(conn, "connectionStartTime", 19)) r->present |= 1u << 6;
  if (r->has_connection && scr_perf_has_member(conn, "connectionEndTime", 17)) r->present |= 1u << 7;
  if (r->has_connection && scr_perf_has_member(conn, "secureConnectionStartTime", 25))
    r->present |= 1u << 8;
  if (scr_perf_has_member(timing, "finalNetworkRequestStartTime", 28)) r->present |= 1u << 9;
  bool has_response_start = scr_perf_has_member(timing, "finalNetworkResponseStartTime", 29);
  if (has_response_start) r->present |= 1u << 10;
  if (r->interim_response_start != 0 || has_response_start) r->present |= 1u << 12;
  if (scr_perf_has_member(timing, "encodedBodySize", 15)) r->present |= 1u << 15;
  if (scr_perf_has_member(timing, "decodedBodySize", 15)) r->present |= 1u << 16;
  if (status != NULL && status->kind != SCR_DYN_UNDEF) r->present |= 1u << 17;
  if (r->alpn != NULL) r->present |= 1u << 18;
  scr_dyn_release(conn);
  r->cache_local = cache_mode->len == 5 && memcmp(cache_mode->data, "local", 5) == 0;
  r->cache_validated = cache_mode->len == 9 && memcmp(cache_mode->data, "validated", 9) == 0;
  r->response_status = status->kind == SCR_DYN_NUM ? status->v.num : 0;
  r->content_type = scr_perf_str_member(body, "contentType");
  r->content_encoding = scr_perf_str_member(body, "contentEncoding");
  /* deliveryType defaults to '' (the 8th argument is optional); a value
   * that cannot convert takes that default too, like the metadata fields
   * below, so the call still buffers its entry instead of returning with no
   * entry and letting the entry build read an empty timeline (which
   * aborted the process). */
  r->delivery_type = scr_perf_nullish(delivery) ? scr_str_new("", 0) : scr_perf_string(delivery);
  scr_str_release(cache_mode);
  if (!r->delivery_type) r->delivery_type = scr_str_new("", 0);
  /* A timing, connection or body value that cannot convert (a Symbol, a
   * getter that throws) recorded its field's default: the entry is buffered
   * intact rather than left half-built, which used to poison the timeline
   * and make later reads abort the process. Node buffers the call too. */
  if (scr_exc_pending()) scr_exc_clear();
  scr_perf_arm();
  ScrPerfEntry entry = {name, NULL, NULL, r->start, r->end - r->start, false, 0, r};
  scr_perf_push_resource(entry);
  return 1;
}

/* performance.clearResourceTimings([name]). */
void scr_perf_resource_clear(ScrDyn *args) {
  if (!scr_perf_args_ok(args, "clearResourceTimings")) return;
  ScrStr *name = NULL;
  ScrDyn *value = scr_perf_arg(args, 0);
  if (value->kind != SCR_DYN_UNDEF) {
    if (!(name = scr_perf_string(value))) return;
  }
  scr_perf_buffer_drop(&scr_perf_resources, name);
  scr_str_release(name);
}

/* performance.setResourceTimingBufferSize(maxSize): the webidl unsigned
 * long conversion (ToNumber modulo 2^32; a BigInt is refused). */
void scr_perf_resource_buffer_size(ScrDyn *args) {
  if (!scr_perf_args_ok(args, "setResourceTimingBufferSize")) return;
  if (args->v.arr.len == 0) {
    scr_perf_missing("maxSize");
    return;
  }
  ScrDyn *v = scr_perf_arg(args, 0);
  if (v->kind == SCR_DYN_BIGINT) {
    static const char msg[] = "maxSize is a BigInt and cannot be converted to a number.";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_INVALID_ARG_TYPE");
    return;
  }
  double num = scr_dyn_number_coerce(v);
  if (scr_exc_pending()) return;
  if (!isfinite(num)) num = 0;
  double truncated = num < 0 ? ceil(num) : floor(num);
  double mod = fmod(truncated, 4294967296.0);
  if (mod < 0) mod += 4294967296.0;
  scr_perf_resource_limit = (size_t)mod;
}

/* performance.addEventListener(type, listener[, options]): the runtime's
 * EventTarget steps, with no `this` or event target because a compiled
 * program has no value for the performance object. */
void scr_perf_add_listener(ScrDyn *args) {
  if (!scr_perf_args_ok(args, "addEventListener")) return;
  scr_perf_arm();
  scr_dyn_release(scr_et_add_listener(scr_perf_event_core(), args->v.arr.items, args->v.arr.len));
}

/* performance.onresourcetimingbufferfull = value: Node's event handler
 * attribute, which keeps the value and registers the wrapper listener that
 * calls it when the event fires. */
void scr_perf_on_handler_set(ScrDyn *value) {
  scr_perf_arm();
  scr_et_handler_set(scr_perf_event_core(), "resourcetimingbufferfull",
                     value != NULL ? value : scr_dyn_undefined());
}

/* A resource entry field: `which` follows the compiler's selector order. */
double scr_perf_entry_resource_num(double i, double which) {
  const ScrPerfEntry *e = scr_perf_at(i);
  const ScrPerfResource *r = e->resource;
  if (r == NULL) return 0;
  switch ((int)which) {
    case 0: return r->service_worker_start;
    case 1: return r->redirect_start;
    case 2: return r->redirect_end;
    case 3: return r->post_redirect_start;
    case 4: return r->dns_start;
    case 5: return r->dns_end;
    case 6: return r->connection_start;
    case 7: return r->connection_end;
    case 8: return r->secure_connection_start;
    case 9: return r->network_request_start;
    case 10: return r->network_response_start;
    case 11: return r->interim_response_start;
    case 12:
      return r->interim_response_start != 0 ? r->interim_response_start
                                            : r->network_response_start;
    case 13: return r->end;
    case 14:
      if (r->cache_local) return 0;
      if (r->cache_validated) return 300;
      if ((r->present & (1u << 15)) == 0) return NAN;
      return r->encoded_body_size + 300;
    case 15: return r->encoded_body_size;
    case 16: return r->decoded_body_size;
    default: return r->response_status;
  }
}

/* Whether the resource entry's field `which` is present (1) or absent (0):
 * the field a timing info omits reads as undefined, as Node's getters
 * answer it. A mark or measure answers present. */
double scr_perf_entry_resource_has(double i, double which) {
  const ScrPerfEntry *e = scr_perf_at(i);
  const ScrPerfResource *r = e->resource;
  if (r == NULL) return 0;
  int sel = (int)which;
  if (sel < 0 || sel > 18) return 1;
  switch (sel) {
    case 11: case 13: case 14: return 1; /* ?? 0, endTime and the transfer rule */
    default: return (r->present & (1u << sel)) != 0;
  }
}

/* A resource field as a string (+1): "" when the entry has none. */
static ScrStr *scr_perf_resource_str_field(const ScrStr *s) {
  return s ? scr_str_retain((ScrStr *)s) : scr_str_new("", 0);
}

ScrStr *scr_perf_entry_resource_str(double i, double which) {
  const ScrPerfEntry *e = scr_perf_at(i);
  const ScrPerfResource *r = e->resource;
  if (r == NULL) return scr_str_new("", 0);
  switch ((int)which) {
    case 0: return scr_perf_resource_str_field(r->initiator_type);
    case 1: return scr_perf_resource_str_field(r->alpn);
    case 2: return scr_perf_resource_str_field(r->delivery_type);
    case 3: return scr_str_new(r->render_blocking ? "blocking" : "non-blocking",
                              r->render_blocking ? 8 : 12);
    case 4: return scr_perf_resource_str_field(r->content_type);
    default: return scr_perf_resource_str_field(r->content_encoding);
  }
}

ScrStr *scr_perf_entry_name(double i) { return scr_str_retain(scr_perf_at(i)->name); }

ScrStr *scr_perf_entry_type(double i) {
  const ScrPerfEntry *e = scr_perf_at(i);
  if (e->resource != NULL) return scr_str_new("resource", 8);
  return scr_perf_kind_name(e->kind);
}

double scr_perf_entry_start(double i) { return scr_perf_at(i)->start; }

double scr_perf_entry_duration(double i) { return scr_perf_at(i)->duration; }

ScrDyn *scr_perf_entry_detail(double i) {
  ScrDyn *detail = scr_perf_at(i)->detail;
  return detail ? scr_dyn_retain(detail) : scr_dyn_new_null();
}

/* The program keeps the object it built for the last mark or measure in
 * that entry (borrowed, retained here), so the getters answer the same
 * objects. */
void scr_perf_entry_keep(ScrDyn *ref) {
  if (!scr_perf_last || scr_perf_last->len == 0) return;
  ScrPerfEntry *e = &scr_perf_last->items[scr_perf_last->len - 1];
  scr_dyn_release(e->ref);
  e->ref = scr_dyn_retain(ref);
  /* The observers watching the type buffered copies of this entry before
   * the program's object existed; each copy answers that same object, as
   * Node's entry list does. */
  scr_perf_observers_adopt_kept(e->id, ref);
  scr_perf_last = NULL;
}

static ScrDyn *scr_perf_entry_shape_object(const ScrPerfEntry *e);

ScrDyn *scr_perf_entry_ref(double i) {
  const ScrPerfEntry *e = scr_perf_at(i);
  if (!e->ref) scr_trap("scriptc: performance entry read before it was kept\n");
  if (e->kind == 2) return scr_dyn_retain(e->shape);
  return scr_dyn_retain(e->ref);
}

/* ── PerformanceObserver and PerformanceObserverEntryList ─────────────
 * observe.js as the runtime sees it: observers watch entry types, buffer
 * the entries enqueue hands them, and the first buffered entry schedules
 * one immediate that dispatches every pending observer's callback with a
 * PerformanceObserverEntryList. Both objects are native handles, so a
 * program holds them as values, the callback's `observer` is the same
 * object as the constructed one, and instanceof asks the tag. */

static void scr_perf_entries_clear(ScrPerfEntries *l) {
  for (size_t i = 0; i < l->len; i++) scr_perf_entry_release(&l->items[i]);
  l->len = 0;
}

static void scr_perf_entries_push(ScrPerfEntries *l, ScrPerfEntry entry) {
  if (l->len == l->cap) {
    size_t cap = l->cap ? l->cap * 2 : 8;
    ScrPerfEntry *items = realloc(l->items, cap * sizeof *items);
    if (!items) scr_trap("scriptc: out of memory\n");
    l->items = items;
    l->cap = cap;
  }
  l->items[l->len++] = entry;
}

static ScrPerfEntry scr_perf_entry_copy(const ScrPerfEntry *e) {
  return (ScrPerfEntry){scr_str_retain(e->name),
                        e->detail ? scr_dyn_retain(e->detail) : NULL,
                        e->ref ? scr_dyn_retain(e->ref) : NULL,
                        e->start,
                        e->duration,
                        e->kind,
                        e->id,
                        scr_perf_resource_retain(e->resource),
                        e->shape ? scr_dyn_retain(e->shape) : NULL};
}

typedef struct ScrPerfObserver {
  size_t refs;
  ScrDyn *cb;       /* owned */
  ScrStr **types;   /* owned; the observed entry types, insertion order */
  size_t ntypes, types_cap;
  int mode;         /* 0 unset, 1 single (type), 2 multiple (entryTypes) */
  ScrPerfEntries buffer;
  bool pending;     /* in the pending set */
  bool connected;   /* in the observers set */
} ScrPerfObserver;

typedef struct {
  size_t refs;
  ScrPerfEntries entries; /* owned; sorted by startTime when built */
} ScrPerfList;

static SCR_TL ScrPerfObserver **scr_perf_observers;
static SCR_TL size_t scr_perf_nobservers, scr_perf_observers_cap;
static SCR_TL ScrPerfObserver **scr_perf_pending;
static SCR_TL size_t scr_perf_npending, scr_perf_pending_cap;
static SCR_TL bool scr_perf_dispatch_scheduled;
static SCR_TL bool scr_perf_observer_installed;

static const char *const scr_perf_supported_types[] = {"dns",   "function", "gc",       "http", "http2",
                                                       "mark",  "measure",  "net",      "quic", "resource"};

static bool scr_perf_supported_type(const ScrStr *name) {
  for (size_t i = 0; i < sizeof scr_perf_supported_types / sizeof scr_perf_supported_types[0]; i++) {
    const char *type = scr_perf_supported_types[i];
    if (name->len == strlen(type) && memcmp(name->data, type, name->len) == 0) return true;
  }
  return false;
}

static ScrPerfObserver *scr_perf_observer_retain(ScrPerfObserver *o) {
  o->refs++;
  return o;
}

static void scr_perf_observer_release(ScrPerfObserver *o) {
  if (!o || --o->refs != 0) return;
  scr_dyn_release(o->cb);
  for (size_t i = 0; i < o->ntypes; i++) scr_str_release(o->types[i]);
  free(o->types);
  scr_perf_entries_clear(&o->buffer);
  free(o->buffer.items);
  free(o);
}

static ScrPerfList *scr_perf_list_retain(ScrPerfList *l) {
  l->refs++;
  return l;
}

static void scr_perf_list_release(ScrPerfList *l) {
  if (!l || --l->refs != 0) return;
  scr_perf_entries_clear(&l->entries);
  free(l->entries.items);
  free(l);
}

static void scr_perf_observer_type_add(ScrPerfObserver *o, const ScrStr *name) {
  for (size_t i = 0; i < o->ntypes; i++)
    if (scr_str_eq(o->types[i], (ScrStr *)name)) return;
  if (o->ntypes == o->types_cap) {
    size_t cap = o->types_cap ? o->types_cap * 2 : 4;
    ScrStr **types = realloc(o->types, cap * sizeof *types);
    if (!types) scr_trap("scriptc: out of memory\n");
    o->types = types;
    o->types_cap = cap;
  }
  o->types[o->ntypes++] = scr_str_retain((ScrStr *)name);
}

static bool scr_perf_observer_has_type(const ScrPerfObserver *o, const ScrStr *type) {
  for (size_t i = 0; i < o->ntypes; i++)
    if (scr_str_eq(o->types[i], (ScrStr *)type)) return true;
  return false;
}

static void scr_perf_observer_types_clear(ScrPerfObserver *o) {
  for (size_t i = 0; i < o->ntypes; i++) scr_str_release(o->types[i]);
  o->ntypes = 0;
}

/* Removes `o` from a registry, releasing the membership's reference. */
static void scr_perf_registry_remove(ScrPerfObserver ***items, size_t *len, ScrPerfObserver *o) {
  for (size_t i = 0; i < *len; i++) {
    if ((*items)[i] != o) continue;
    memmove(&(*items)[i], &(*items)[i + 1], (*len - i - 1) * sizeof **items);
    (*len)--;
    scr_perf_observer_release(o);
    return;
  }
}

static void scr_perf_dispatch_tick(ScrClosure *cb);

static void scr_perf_dispatch_schedule(void) {
  if (scr_perf_dispatch_scheduled) return;
  scr_perf_dispatch_scheduled = true;
  scr_set_immediate(scr_closure_new((void *)scr_perf_dispatch_tick, 0));
}

static void scr_perf_observer_mark_pending(ScrPerfObserver *o) {
  if (!o->pending) {
    if (scr_perf_npending == scr_perf_pending_cap) {
      size_t cap = scr_perf_pending_cap ? scr_perf_pending_cap * 2 : 8;
      ScrPerfObserver **items = realloc(scr_perf_pending, cap * sizeof *items);
      if (!items) scr_trap("scriptc: out of memory\n");
      scr_perf_pending = items;
      scr_perf_pending_cap = cap;
    }
    scr_perf_pending[scr_perf_npending++] = scr_perf_observer_retain(o);
    o->pending = true;
  }
  scr_perf_dispatch_schedule();
}

static void scr_perf_observer_connect(ScrPerfObserver *o) {
  if (o->connected) return;
  if (scr_perf_nobservers == scr_perf_observers_cap) {
    size_t cap = scr_perf_observers_cap ? scr_perf_observers_cap * 2 : 8;
    ScrPerfObserver **items = realloc(scr_perf_observers, cap * sizeof *items);
    if (!items) scr_trap("scriptc: out of memory\n");
    scr_perf_observers = items;
    scr_perf_observers_cap = cap;
  }
  scr_perf_observers[scr_perf_nobservers++] = scr_perf_observer_retain(o);
  o->connected = true;
}

/* disconnect(): the observers and pending memberships, the buffer, the
 * types and the mode all clear. */
static void scr_perf_observer_detach(ScrPerfObserver *o) {
  if (o->connected) {
    o->connected = false;
    scr_perf_registry_remove(&scr_perf_observers, &scr_perf_nobservers, o);
  }
  if (o->pending) {
    o->pending = false;
    scr_perf_registry_remove(&scr_perf_pending, &scr_perf_npending, o);
  }
  scr_perf_entries_clear(&o->buffer);
  scr_perf_observer_types_clear(o);
  o->mode = 0;
}

static void scr_perf_observers_cleanup(void) {
  /* The registries own one reference per membership; nothing else exists
   * once the program has ended. */
  while (scr_perf_nobservers) scr_perf_observer_release(scr_perf_observers[--scr_perf_nobservers]);
  while (scr_perf_npending) scr_perf_observer_release(scr_perf_pending[--scr_perf_npending]);
  free(scr_perf_observers);
  free(scr_perf_pending);
  scr_perf_observers = NULL;
  scr_perf_pending = NULL;
  scr_perf_observers_cap = scr_perf_pending_cap = 0;
  scr_perf_dispatch_scheduled = false;
}

/* observe.js's enqueue, over the buffered entry the timeline just took. */
static void scr_perf_observers_enqueue(const ScrPerfEntry *entry) {
  if (scr_perf_nobservers == 0) return;
  ScrStr *name = entry->resource != NULL ? scr_str_new("resource", 8)
                                         : scr_perf_kind_name(entry->kind);
  for (size_t i = 0; i < scr_perf_nobservers; i++) {
    ScrPerfObserver *o = scr_perf_observers[i];
    if (!scr_perf_observer_has_type(o, name)) continue;
    scr_perf_entries_push(&o->buffer, scr_perf_entry_copy(entry));
    scr_perf_observer_mark_pending(o);
  }
  scr_str_release(name);
}

/* The program's object for entry `id`, once the producing call returned:
 * the copies enqueued before it existed answer it too. */
static void scr_perf_observers_adopt_kept(size_t id, ScrDyn *ref) {
  for (size_t i = 0; i < scr_perf_nobservers; i++) {
    ScrPerfObserver *o = scr_perf_observers[i];
    for (size_t j = 0; j < o->buffer.len; j++) {
      ScrPerfEntry *copy = &o->buffer.items[j];
      if (copy->id != id || copy->ref) continue;
      copy->ref = scr_dyn_retain(ref);
    }
  }
}

/* The registered observers' pending sets, snapshotted at the tick: each
 * one's buffered entries become its entry list and its callback runs. */
static void scr_perf_dispatch_tick(ScrClosure *cb) {
  (void)cb;
  scr_perf_dispatch_scheduled = false;
  size_t n = scr_perf_npending;
  if (n == 0) return;
  ScrPerfObserver **pend = malloc(n * sizeof *pend);
  if (!pend) scr_trap("scriptc: out of memory\n");
  /* The snapshot takes the pending set's references. */
  memcpy(pend, scr_perf_pending, n * sizeof *pend);
  scr_perf_npending = 0;
  for (size_t i = 0; i < n; i++) pend[i]->pending = false;
  for (size_t i = 0; i < n; i++) {
    ScrPerfObserver *o = pend[i];
    ScrPerfList *list = malloc(sizeof *list);
    if (!list) scr_trap("scriptc: out of memory\n");
    list->refs = 1;
    list->entries = o->buffer;
    o->buffer = (ScrPerfEntries){0};
    scr_perf_sort(list->entries.items, list->entries.len);
    ScrDyn *list_box = scr_dyn_new_handle(list, SCR_DYNH_PERF_ENTRY_LIST);
    scr_perf_list_release(list);
    ScrDyn *self = scr_dyn_new_handle(o, SCR_DYNH_PERF_OBSERVER);
    ScrDyn *args[2] = {list_box, self};
    ScrDyn *result = scr_dyn_call(o->cb, args, 2, "callback");
    scr_dyn_release(list_box);
    scr_dyn_release(self);
    scr_perf_observer_release(o);
    if (result) scr_dyn_release(result);
    if (scr_exc_pending()) {
      for (size_t j = i + 1; j < n; j++) scr_perf_observer_release(pend[j]);
      free(pend);
      return;
    }
  }
  free(pend);
}

/* ── the handles ─────────────────────────────────────────────────────── */

static ScrDyn *scr_perf_handle_get(void *h, const char *key, size_t len) {
  (void)h;
  (void)key;
  (void)len;
  return NULL; /* no modeled properties: reads answer undefined */
}

static void *scr_perf_observer_op_retain(void *h) { return scr_perf_observer_retain(h); }
static void scr_perf_observer_op_release(void *h) { scr_perf_observer_release(h); }
static void *scr_perf_list_op_retain(void *h) { return scr_perf_list_retain(h); }
static void scr_perf_list_op_release(void *h) { scr_perf_list_release(h); }

static void scr_perf_invalid_this(const char *cls) {
  char msg[96];
  int n = snprintf(msg, sizeof msg, "Value of \"this\" must be of type %s", cls);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_THIS");
}

/* An array member of a converted object arrives as a live array CAPSULE
 * (the conversion keeps array identity), not a plain dyn array;
 * materialize it so the observer reads it like one. +1, or NULL with the
 * exception pending. */
static ScrDyn *scr_perf_array_member(ScrDyn *object, const char *key) {
  ScrDyn *value = scr_perf_member(object, key);
  if (!value || value->kind != SCR_DYN_TYPED_REF || !scr_dyn_ref_is_array(value)) return value;
  ScrDyn *view = scr_dyn_typed_ref_materialize(value);
  scr_dyn_release(value);
  return view;
}

/* The entry list's answer: `which` 0 getEntries, 1 getEntriesByName,
 * 2 getEntriesByType. Node requires the name/type argument, coerces it
 * with a template literal, and compares the optional type without
 * coercing it (a non-string matches no entry type). */
static double scr_perf_list_select(const ScrPerfEntries *l, ScrDyn *args, double which) {
  ScrStr *name = NULL, *type = NULL;
  bool have_type = false;
  ScrDyn *type_value = NULL;
  if (which == 1) {
    if (!args || args->kind != SCR_DYN_ARR || args->v.arr.len == 0) {
      scr_perf_missing("name");
      return 0;
    }
    if (!(name = scr_perf_string(scr_perf_arg(args, 0)))) return 0;
    type_value = scr_perf_arg(args, 1);
    have_type = !scr_perf_nullish(type_value);
  } else if (which == 2) {
    if (!args || args->kind != SCR_DYN_ARR || args->v.arr.len == 0) {
      scr_perf_missing("type");
      return 0;
    }
    if (!(type = scr_perf_string(scr_perf_arg(args, 0)))) return 0;
  }
  scr_perf_view_len = 0;
  for (size_t i = 0; i < l->len; i++) {
    const ScrPerfEntry *e = &l->items[i];
    if (name && !scr_str_eq(e->name, name)) continue;
    if (which == 1 && have_type) {
      ScrStr *own = scr_perf_kind_name(e->kind);
      bool equal = type_value->kind == SCR_DYN_STR && scr_str_eq(own, type_value->v.str);
      scr_str_release(own);
      if (!equal) continue;
    }
    if (which == 2) {
      ScrStr *own = scr_perf_kind_name(e->kind);
      bool equal = scr_str_eq(own, type);
      scr_str_release(own);
      if (!equal) continue;
    }
    scr_perf_view_reserve(scr_perf_view_len + 1);
    scr_perf_view[scr_perf_view_len++] = *e;
  }
  scr_str_release(name);
  scr_str_release(type);
  return (double)scr_perf_view_len;
}

/* The checked tier's answer for an entry: the entry's record, whose shape the
 * entry classes share (it carries the resource timing fields, which an entry
 * of another type answers as its zero values). A 'function' entry keeps its
 * readings on PerformanceNodeEntry's prototype instead, so the record is
 * built here rather than read off the observer's object. */
static ScrDyn *scr_perf_entry_shape_object(const ScrPerfEntry *e) {
  static const char *const zero_numbers[] = {
      "workerStart",     "redirectStart", "redirectEnd",     "fetchStart",
      "domainLookupStart", "domainLookupEnd", "connectStart", "connectEnd",
      "secureConnectionStart", "requestStart", "finalResponseHeadersStart",
      "firstInterimResponseStart", "responseStart", "responseEnd", "transferSize",
      "encodedBodySize", "decodedBodySize", "responseStatus",
  };
  static const char *const empty_strings[] = {
      "initiatorType", "nextHopProtocol", "deliveryType",
      "renderBlockingStatus", "contentType", "contentEncoding",
  };
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "name", 4, scr_dyn_new_str(e->name));
  ScrStr *type = scr_perf_kind_name(e->kind);
  scr_dyn_obj_set(object, "entryType", 9, scr_dyn_new_str(type));
  scr_str_release(type);
  scr_dyn_obj_set(object, "startTime", 9, scr_dyn_new_num(e->start));
  scr_dyn_obj_set(object, "duration", 8, scr_dyn_new_num(e->duration));
  scr_dyn_obj_set(object, "detail", 6, e->detail ? scr_dyn_retain(e->detail) : scr_dyn_new_null());
  for (size_t i = 0; i < sizeof zero_numbers / sizeof zero_numbers[0]; i++)
    scr_dyn_obj_set(object, zero_numbers[i], strlen(zero_numbers[i]), scr_dyn_new_num(0));
  ScrStr *empty = scr_str_new("", 0);
  for (size_t i = 0; i < sizeof empty_strings / sizeof empty_strings[0]; i++)
    scr_dyn_obj_set(object, empty_strings[i], strlen(empty_strings[i]), scr_dyn_new_str(empty));
  scr_str_release(empty);
  scr_dyn_perf_entry_finish(object);
  return object;
}

/* The object a 'function' entry hands the program (its readings behind the
 * prototype getters, its call's arguments as own index properties) or, for a
 * mark or measure, the five readings the timeline answers. A copy without a
 * kept object is built fresh. */
static ScrDyn *scr_perf_entry_object(const ScrPerfEntry *e) {
  if (e->ref) return scr_dyn_retain(e->ref);
  ScrDyn *object = scr_dyn_new_obj();
  ScrStr *type = scr_perf_kind_name(e->kind);
  if (e->kind == 2) {
    scr_dyn_perf_entry_meta(object, e->name, type, e->start, e->duration, e->detail);
    scr_str_release(type);
    return object;
  }
  scr_dyn_obj_set(object, "name", 4, scr_dyn_new_str(e->name));
  scr_dyn_obj_set(object, "entryType", 9, scr_dyn_new_str(type));
  scr_str_release(type);
  scr_dyn_obj_set(object, "startTime", 9, scr_dyn_new_num(e->start));
  scr_dyn_obj_set(object, "duration", 8, scr_dyn_new_num(e->duration));
  scr_dyn_obj_set(object, "detail", 6, scr_dyn_retain(e->detail));
  /* The object is a PerformanceMark or PerformanceMeasure instance: its
   * class prototype (scr_json.c's dyn core). */
  scr_dyn_perf_entry_finish(object);
  return object;
}

static ScrDyn *scr_perf_list_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args,
                                    size_t argc, const char *what) {
  (void)self;
  ScrPerfList *list = h;
  double which = -1;
  if (strcmp(method, "getEntries") == 0) which = 0;
  else if (strcmp(method, "getEntriesByName") == 0) which = 1;
  else if (strcmp(method, "getEntriesByType") == 0) which = 2;
  if (which < 0) {
    char buf[256];
    int n = snprintf(buf, sizeof buf, "%s is not a function", what && *what ? what : method);
    scr_throw_error_msg(SCR_ERR_TYPE, buf, (size_t)n);
    return NULL;
  }
  ScrDyn *packed = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(packed, scr_dyn_retain(args[i]));
  double count = scr_perf_list_select(&list->entries, packed, which);
  scr_dyn_release(packed);
  if (scr_exc_pending()) return NULL;
  ScrDyn *out = scr_dyn_new_arr();
  for (double i = 0; i < count; i++)
    scr_dyn_arr_push(out, scr_perf_entry_object(&scr_perf_view[(size_t)i]));
  return out;
}

static ScrDyn *scr_perf_observer_invoke(void *h, ScrDyn *self, const char *method, ScrDyn *const *args,
                                        size_t argc, const char *what) {
  (void)self;
  ScrPerfObserver *o = h;
  if (strcmp(method, "observe") == 0) {
    ScrDyn *packed = scr_dyn_new_arr();
    for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(packed, scr_dyn_retain(args[i]));
    ScrDyn *box = scr_dyn_new_handle(o, SCR_DYNH_PERF_OBSERVER);
    scr_perf_observer_observe(box, packed);
    scr_dyn_release(box);
    scr_dyn_release(packed);
    return scr_exc_pending() ? NULL : scr_dyn_undefined();
  }
  if (strcmp(method, "disconnect") == 0) {
    scr_perf_observer_detach(o);
    return scr_dyn_undefined();
  }
  if (strcmp(method, "takeRecords") == 0) {
    ScrDyn *box = scr_dyn_new_handle(o, SCR_DYNH_PERF_OBSERVER);
    double count = scr_perf_observer_take(box);
    scr_dyn_release(box);
    if (scr_exc_pending()) return NULL;
    ScrDyn *out = scr_dyn_new_arr();
    for (double i = 0; i < count; i++)
      scr_dyn_arr_push(out, scr_perf_entry_object(&scr_perf_view[(size_t)i]));
    return out;
  }
  char buf[256];
  int n = snprintf(buf, sizeof buf, "%s is not a function", what && *what ? what : method);
  scr_throw_error_msg(SCR_ERR_TYPE, buf, (size_t)n);
  return NULL;
}

static const ScrDynHandleMethod scr_perf_observer_methods[] = {
    {"observe", 1, false, NULL},
    {"disconnect", 0, false, NULL},
    {"takeRecords", 0, false, NULL},
    {NULL, 0, false, NULL},
};

static const ScrDynHandleMethod scr_perf_list_methods[] = {
    {"getEntries", 0, false, NULL},
    {"getEntriesByType", 1, false, NULL},
    {"getEntriesByName", 2, false, NULL},
    {NULL, 0, false, NULL},
};

static const ScrDynHandleOps scr_perf_observer_ops = {
    .cls = "PerformanceObserver",
    .retain = scr_perf_observer_op_retain,
    .release = scr_perf_observer_op_release,
    .invoke = scr_perf_observer_invoke,
    .get = scr_perf_handle_get,
    .json_empty_object = true,
    .to_string_tag = "PerformanceObserver",
    .methods = scr_perf_observer_methods,
};

static const ScrDynHandleOps scr_perf_list_ops = {
    .cls = "PerformanceObserverEntryList",
    .retain = scr_perf_list_op_retain,
    .release = scr_perf_list_op_release,
    .invoke = scr_perf_list_invoke,
    .get = scr_perf_handle_get,
    .json_empty_object = true,
    .to_string_tag = "PerformanceObserverEntryList",
    .methods = scr_perf_list_methods,
};

static void scr_perf_observer_install(void) {
  if (scr_perf_observer_installed) return;
  scr_perf_observer_installed = true;
  scr_dyn_handle_install(SCR_DYNH_PERF_OBSERVER, &scr_perf_observer_ops);
  scr_dyn_handle_install(SCR_DYNH_PERF_ENTRY_LIST, &scr_perf_list_ops);
}

/* ── the compiler's entry points ─────────────────────────────────────── */

ScrDyn *scr_perf_observer_new(ScrDyn *args) {
  scr_perf_observer_install();
  if (!scr_perf_args_ok(args, "PerformanceObserver")) return NULL;
  ScrDyn *callback = scr_perf_arg(args, 0);
  if (!scr_dyn_is_callable(callback)) {
    scr_dyn_arg_type_fail("callback", "of type function", callback);
    return NULL;
  }
  ScrPerfObserver *o = malloc(sizeof *o);
  if (!o) scr_trap("scriptc: out of memory\n");
  memset(o, 0, sizeof *o);
  o->refs = 1;
  o->cb = scr_dyn_retain(callback);
  scr_perf_arm();
  ScrDyn *box = scr_dyn_new_handle(o, SCR_DYNH_PERF_OBSERVER);
  scr_perf_observer_release(o);
  return box;
}

/* The `entryTypes` members that name a supported type. */
static void scr_perf_observer_add_types(ScrPerfObserver *o, const ScrDyn *entryTypes) {
  for (size_t i = 0; i < entryTypes->v.arr.len; i++) {
    const ScrDyn *item = entryTypes->v.arr.items[i];
    if (item->kind == SCR_DYN_STR && scr_perf_supported_type(item->v.str))
      scr_perf_observer_type_add(o, item->v.str);
  }
}

void scr_perf_observer_observe(ScrDyn *observer, ScrDyn *args) {
  scr_perf_observer_install();
  if (!observer || observer->kind != SCR_DYN_HANDLE ||
      observer->v.handle.tag != SCR_DYNH_PERF_OBSERVER) {
    scr_perf_invalid_this("PerformanceObserver");
    return;
  }
  ScrPerfObserver *o = observer->v.handle.ptr;
  ScrDyn *options = scr_perf_arg(args, 0);
  /* observe() and observe(undefined) are the missing-options form. null is a
   * present value of the wrong kind: validateObject rejects it before the
   * missing-members check. */
  bool empty = options->kind == SCR_DYN_UNDEF;
  if (!empty && scr_perf_options_bad(options)) {
    scr_perf_options_type_fail(options);
    return;
  }
  ScrDyn *entry_types = empty ? NULL : scr_perf_array_member(options, "entryTypes");
  if (!empty && !entry_types) return;
  ScrDyn *type = empty ? NULL : scr_perf_member(options, "type");
  if (!empty && !type) {
    scr_dyn_release(entry_types);
    return;
  }
  ScrDyn *buffered = empty ? NULL : scr_perf_member(options, "buffered");
  if (!empty && !buffered) {
    scr_dyn_release(entry_types);
    scr_dyn_release(type);
    return;
  }
  bool has_entry_types = entry_types && entry_types->kind != SCR_DYN_UNDEF;
  bool has_type = type && type->kind != SCR_DYN_UNDEF;
  bool entry_types_present = entry_types && !scr_perf_nullish(entry_types);
  bool type_present = type && !scr_perf_nullish(type);
  if (!has_entry_types && !has_type) {
    static const char msg[] = "The \"options.entryTypes\" and \"options.type\" arguments must be specified";
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, sizeof msg - 1, "ERR_MISSING_ARGS");
    goto done;
  }
  if (entry_types_present && type_present) {
    scr_dyn_arg_value_fail("options.entryTypes",
                           "options.entryTypes can not set with options.type together", entry_types);
    goto done;
  }
  switch (o->mode) {
  case 0:
    if (has_entry_types) o->mode = 2;
    if (has_type) o->mode = 1;
    break;
  case 1:
    if (has_entry_types) {
      static const char msg[] = "PerformanceObserver can not change to multiple observations";
      scr_throw_domex_str("InvalidModificationError", scr_str_new(msg, sizeof msg - 1));
      goto done;
    }
    break;
  case 2:
    if (has_type) {
      static const char msg[] = "PerformanceObserver can not change to single observation";
      scr_throw_domex_str("InvalidModificationError", scr_str_new(msg, sizeof msg - 1));
      goto done;
    }
    break;
  }
  if (o->mode == 2) {
    if (!entry_types || entry_types->kind != SCR_DYN_ARR) {
      scr_dyn_prop_type_fail("options.entryTypes", "string[]",
                             entry_types ? entry_types : scr_dyn_undefined());
      goto done;
    }
    scr_perf_observer_types_clear(o);
    scr_perf_observer_add_types(o, entry_types);
  } else {
    if (!type || type->kind != SCR_DYN_STR || !scr_perf_supported_type(type->v.str)) goto done;
    scr_perf_observer_type_add(o, type->v.str);
    if (buffered && scr_dyn_truthy(buffered)) {
      /* Node pushes the parsed global buffer's entries, in insertion
       * order, for the single type: a marker of the historical entries. */
      ScrPerfBuffer *source = NULL;
      if (type->v.str->len == 4 && memcmp(type->v.str->data, "mark", 4) == 0)
        source = &scr_perf_marks;
      else if (type->v.str->len == 7 && memcmp(type->v.str->data, "measure", 7) == 0)
        source = &scr_perf_measures;
      else if (type->v.str->len == 8 && memcmp(type->v.str->data, "resource", 8) == 0)
        source = &scr_perf_resources;
      if (source) {
        size_t first = o->buffer.len;
        for (size_t i = 0; i < source->len; i++)
          scr_perf_entries_push(&o->buffer, scr_perf_entry_copy(&source->items[i]));
        scr_perf_sort(&o->buffer.items[first], o->buffer.len - first);
      }
      scr_perf_observer_mark_pending(o);
    }
  }
  if (o->ntypes) {
    scr_perf_observer_connect(o);
  } else {
    scr_perf_observer_detach(o);
  }
done:
  scr_dyn_release(entry_types);
  scr_dyn_release(type);
  scr_dyn_release(buffered);
}

void scr_perf_observer_disconnect(ScrDyn *observer) {
  scr_perf_observer_install();
  if (!observer || observer->kind != SCR_DYN_HANDLE ||
      observer->v.handle.tag != SCR_DYNH_PERF_OBSERVER) {
    scr_perf_invalid_this("PerformanceObserver");
    return;
  }
  scr_perf_observer_detach(observer->v.handle.ptr);
}

double scr_perf_observer_take(ScrDyn *observer) {
  scr_perf_observer_install();
  if (!observer || observer->kind != SCR_DYN_HANDLE ||
      observer->v.handle.tag != SCR_DYNH_PERF_OBSERVER) {
    scr_perf_invalid_this("PerformanceObserver");
    return 0;
  }
  ScrPerfObserver *o = observer->v.handle.ptr;
  /* The previous answer stops being readable now; these entries take its
   * place. The previous answer's storage is freed rather than reused: the
   * observer's queue owns the allocation that takes its place. */
  scr_perf_entries_clear(&scr_perf_taken);
  free(scr_perf_taken.items);
  scr_perf_taken = (ScrPerfEntries){0};
  size_t n = o->buffer.len;
  if (n == 0) {
    scr_perf_view_len = 0;
    return 0;
  }
  /* The entries move out of the observer's queue: the view borrows them
   * until the next timeline call. The pending dispatch stays queued: Node's
   * takeRecords empties the queue but does not cancel the tick, so the
   * callback still runs, with the (now empty) list. */
  scr_perf_taken = o->buffer;
  o->buffer = (ScrPerfEntries){0};
  scr_perf_view_reserve(n);
  for (size_t i = 0; i < n; i++) scr_perf_view[i] = scr_perf_taken.items[i];
  scr_perf_view_len = n;
  return (double)n;
}

double scr_perf_list_entries(ScrDyn *list, ScrDyn *args, double which) {
  scr_perf_observer_install();
  if (!list || list->kind != SCR_DYN_HANDLE || list->v.handle.tag != SCR_DYNH_PERF_ENTRY_LIST) {
    scr_perf_invalid_this("PerformanceObserverEntryList");
    return 0;
  }
  return scr_perf_list_select(&((ScrPerfList *)list->v.handle.ptr)->entries, args, which);
}

/* ── performance.timerify (perf_hooks.timerify) ───────────────────────────
 * The wrapper times each call and hands the observers a 'function' entry
 * whose detail is the argument list; Node records these for observers only
 * (the global timeline does not hold them). */

/* One timerified call's entry, delivered to the observers watching
 * 'function'. The call's program object is built from the copy the list
 * answers (a function entry keeps no producing record). Node's entry keeps
 * its readings on PerformanceNodeEntry's prototype and only the call's
 * arguments as own properties. */
static void scr_perf_observe_function(const ScrStr *name, double start, double duration,
                                      ScrDyn *detail) {
  ScrDyn *object = scr_dyn_new_obj();
  ScrStr *type = scr_str_new("function", 8);
  scr_dyn_perf_entry_meta(object, name, type, start, duration, detail);
  scr_str_release(type);
  ScrPerfEntry entry;
  memset(&entry, 0, sizeof entry);
  entry.name = scr_str_retain((ScrStr *)name);
  entry.detail = scr_dyn_retain(detail);
  entry.ref = object; /* moves */
  entry.start = start;
  entry.duration = duration;
  entry.kind = 2;
  entry.id = ++scr_perf_next_id;
  entry.shape = scr_perf_entry_shape_object(&entry);
  scr_perf_arm();
  scr_perf_observers_enqueue(&entry);
  scr_perf_entry_release(&entry);
}

/* One completed call's readings: Node's processComplete records the
 * duration into the options histogram (nanoseconds, rounded up) and then
 * hands the observers the 'function' entry. A record that throws (a zero
 * duration is below the histogram's range) leaves no entry. */
static bool scr_perf_timerified_record(ScrDyn *histogram, const ScrStr *name, double start,
                                       double duration, ScrDyn *detail) {
  /* Node measures the call with its nanosecond clock, so a completed call
   * always measures at least 1ns. This runtime times calls with the
   * monotonic clock in milliseconds, whose tick can be coarser than the
   * call: a trivial call then measures 0, which the histogram's own range
   * check (integer >= 1, as Node's) would turn into an uncaught
   * ERR_OUT_OF_RANGE, and which the entry's duration would report as a bare
   * 0. Take the minimum for both. */
  if (!(duration > 1e-6)) duration = 1e-6;
  if (histogram != NULL) {
    double recorded = ceil(duration * 1e6);
    scr_histo_record_checked(histogram, recorded < 1 ? 1 : recorded);
    if (scr_exc_pending()) return false;
  }
  scr_perf_observe_function(name, start, duration, detail);
  return true;
}

/* The call's argument list as the entry's detail array. */
static ScrDyn *scr_perf_argument_detail(ScrDyn *const *args, size_t argc) {
  ScrDyn *detail = scr_dyn_new_arr();
  for (size_t i = 0; i < argc; i++) scr_dyn_arr_push(detail, scr_dyn_retain(args[i]));
  return detail;
}

/* The promise continuation's caps: [0] the original's name, [1] the call's
 * start time, [2] the argument list, [3] the options histogram (absent when
 * the options named none). */
static ScrDyn *scr_perf_timerified_settled(ScrClosure *closure, ScrDyn *const *args,
                                           size_t argc) {
  (void)args;
  (void)argc;
  ScrStr *name = scr_box_get_ref(closure->caps[0]);
  double start = scr_box_get_f64(closure->caps[1]);
  ScrDyn *detail = scr_box_get_ref(closure->caps[2]);
  ScrDyn *histogram = closure->caps[3] != NULL ? scr_box_get_ref(closure->caps[3]) : NULL;
  scr_perf_timerified_record(histogram, name, start, scr_perf_now() - start, detail);
  scr_dyn_release(histogram);
  scr_dyn_release(detail);
  scr_str_release(name);
  return scr_dyn_undefined();
}

/* Node's wrapper reads `result.finally` on every non-nullish result and
 * defers when it is callable — any promise-like, not only a native promise.
 * These are the result kinds that carry members. */
static bool scr_perf_result_carries_members(const ScrDyn *value) {
  switch (value->kind) {
    case SCR_DYN_OBJ:
    case SCR_DYN_ARR:
    case SCR_DYN_BYTES:
    case SCR_DYN_FUNC:
    case SCR_DYN_HANDLE:
    case SCR_DYN_TYPED_REF:
    case SCR_DYN_PROXY:
    case SCR_DYN_PROMISE:
      return true;
    default:
      return false;
  }
}

/* Node's wrapper answers a promise-like call with the reading attached
 * through `finally`, so the entry lands once the call settles (a rejection
 * records too, and the rejection still propagates); finally's own answer
 * replaces the call's. Answers NULL when the result is not promise-like
 * (or the read threw), so the caller records the call itself. */
static ScrDyn *scr_perf_timerified_defer(const ScrStr *name, double start, ScrDyn *detail,
                                         ScrDyn *histogram, ScrDyn *result) {
  ScrDyn *method = NULL;
  ScrStr *key = scr_str_new("finally", 7);
  if (result->kind == SCR_DYN_PROMISE) {
    /* The gated async unit installs Promise.prototype's members. */
    method = scr_dyn_promise_key_get(result, key);
  } else {
    /* An ordinary dyn read answers a missing key with undefined. A typed
     * reference boxes the program's value, whose materialized view is where
     * a member of that value answers, so a miss reads the view too. */
    method = result->kind == SCR_DYN_TYPED_REF
                 ? scr_dyn_typed_ref_bag_method(result, "finally", 7)
                 : NULL;
    if (method == NULL && !scr_exc_pending()) method = scr_dyn_obj_read(result, "finally", 7);
    if (method == NULL || method->kind == SCR_DYN_UNDEF ||
        !scr_dyn_is_callable(method)) {
      scr_dyn_release(method);
      method = NULL;
      ScrDyn *view = result->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(result) : NULL;
      if (view != NULL) {
        ScrDyn *from_view = scr_dyn_obj_read(view, "finally", 7);
        scr_dyn_release(view);
        if (from_view != NULL && from_view->kind != SCR_DYN_UNDEF &&
            scr_dyn_is_callable(from_view))
          method = from_view;
        else
          scr_dyn_release(from_view);
      }
    }
  }
  scr_str_release(key);
  if (scr_exc_pending()) {
    /* A throwing `finally` read propagates, as it does in Node. */
    scr_dyn_release(method);
    return NULL;
  }
  if (method == NULL || !scr_dyn_is_callable(method)) {
    scr_dyn_release(method);
    return NULL;
  }
  ScrClosure *closure = scr_closure_new(NULL, 4);
  closure->caps[0] = scr_box_new(SCR_BOX_STR);
  scr_box_set_ref(closure->caps[0], scr_str_retain((ScrStr *)name));
  closure->caps[1] = scr_box_new(SCR_BOX_F64);
  scr_box_set_f64(closure->caps[1], start);
  closure->caps[2] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(closure->caps[2], scr_dyn_retain(detail));
  if (histogram != NULL) {
    closure->caps[3] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(closure->caps[3], scr_dyn_retain(histogram));
  }
  ScrDyn *callback = scr_dyn_new_func(closure, scr_perf_timerified_settled, 0, "", "");
  ScrDyn *arguments[1] = {callback};
  scr_dyn_this_push_dyn(result);
  ScrDyn *settled = scr_dyn_call(method, arguments, 1, "timerified function");
  scr_dyn_this_pop();
  scr_dyn_release(method);
  scr_dyn_release(callback);
  return settled;
}

/* The wrapper: caps[0] the original function (+1), caps[1] the wrapper's
 * display name (the function box borrows its bytes), caps[2] the original's
 * name (the entry's), caps[3] the options histogram (a RecordableHistogram
 * handle, or absent). */
static ScrDyn *scr_perf_timerified_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  ScrDyn *fn = scr_box_get_ref(closure->caps[0]);
  ScrStr *name = scr_box_get_ref(closure->caps[2]);
  ScrDyn *histogram = closure->caps[3] != NULL ? scr_box_get_ref(closure->caps[3]) : NULL;
  ScrDyn *self = scr_dyn_this_get();
  double start = scr_perf_now();
  scr_dyn_this_push_dyn(self);
  ScrDyn *result = scr_dyn_call(fn, args, argc, "timerified function");
  scr_dyn_this_pop();
  scr_dyn_release(self);
  scr_dyn_release(fn);
  if (scr_exc_pending()) {
    /* A call that threw records nothing (Node's wrapper only records a call
     * that returned). */
    scr_dyn_release(histogram);
    scr_str_release(name);
    return result;
  }
  ScrDyn *detail = scr_perf_argument_detail(args, argc);
  /* A promise-like call's entry lands when its finally completes, timed
   * over the whole call. */
  if (result != NULL && scr_perf_result_carries_members(result)) {
    ScrDyn *settled = scr_perf_timerified_defer(name, start, detail, histogram, result);
    if (settled != NULL || scr_exc_pending()) {
      scr_dyn_release(detail);
      scr_dyn_release(histogram);
      scr_str_release(name);
      scr_dyn_release(result);
      return settled;
    }
  }
  bool recorded = scr_perf_timerified_record(histogram, name, start, scr_perf_now() - start, detail);
  scr_dyn_release(detail);
  scr_dyn_release(histogram);
  scr_str_release(name);
  if (!recorded) {
    scr_dyn_release(result);
    return NULL;
  }
  return result;
}

/* `new wrapper(...)`: Node's wrapper constructs its original with the
 * wrapper's arguments (new.target is the original) and records the entry,
 * answering the instance. */
static bool scr_perf_timerified_construct(const ScrDyn *callee, const ScrDyn *args,
                                          ScrDyn **out) {
  if (callee->kind != SCR_DYN_FUNC || callee->v.fn.thunk != scr_perf_timerified_call) return false;
  ScrClosure *closure = callee->v.fn.clo;
  ScrDyn *fn = scr_box_get_ref(closure->caps[0]);
  ScrStr *name = scr_box_get_ref(closure->caps[2]);
  ScrDyn *histogram = closure->caps[3] != NULL ? scr_box_get_ref(closure->caps[3]) : NULL;
  double start = scr_perf_now();
  ScrDyn *constructed = scr_dyn_construct(fn, args, name);
  scr_dyn_release(fn);
  if (constructed == NULL) {
    /* The original refused construction; its exception is the answer. */
    scr_dyn_release(histogram);
    scr_str_release(name);
    return true;
  }
  ScrDyn *detail = scr_dyn_new_arr();
  for (size_t i = 0; i < (size_t)args->v.arr.len; i++)
    scr_dyn_arr_push(detail, scr_dyn_retain(args->v.arr.items[i]));
  bool recorded = scr_perf_timerified_record(histogram, name, start, scr_perf_now() - start, detail);
  scr_dyn_release(detail);
  scr_dyn_release(histogram);
  scr_str_release(name);
  if (!recorded) {
    scr_dyn_release(constructed);
    return true;
  }
  *out = constructed;
  return true;
}

/* A member read of an argument the program passed: an ordinary dyn read,
 * with a typed reference's materialized view answering when that read misses
 * (the view is where the boxed value's own members are). */
static ScrDyn *scr_perf_argument_member(ScrDyn *value, const char *key, size_t length) {
  ScrDyn *member = scr_dyn_obj_read(value, key, length);
  if (member != NULL && member->kind != SCR_DYN_UNDEF) return member;
  scr_dyn_release(member);
  if (value->kind != SCR_DYN_TYPED_REF) return NULL;
  ScrDyn *view = scr_dyn_typed_ref_materialize(value);
  if (view == NULL) return NULL;
  member = scr_dyn_obj_read(view, key, length);
  scr_dyn_release(view);
  if (member != NULL && member->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(member);
    return NULL;
  }
  return member;
}

/* `performance.timerify(fn)` / `perf_hooks.timerify(fn, options?)` (+1):
 * Node validates the callable and the options object, then wraps the call.
 * The arguments arrive as one dyn array. */
ScrDyn *scr_perf_timerify(ScrDyn *args) {
  if (!scr_perf_args_ok(args, "timerify")) return NULL;
  ScrDyn *fn = scr_perf_arg(args, 0);
  if (!scr_dyn_is_callable(fn)) {
    char detail[128];
    char msg[224];
    int n = snprintf(msg, sizeof msg, "The \"fn\" argument must be of type function. Received %s",
                     scr_dyn_specific_type(fn, detail, sizeof detail));
    scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
  ScrDyn *options = scr_perf_arg(args, 1);
  if (options->kind != SCR_DYN_UNDEF) {
    bool object = options->kind == SCR_DYN_OBJ || options->kind == SCR_DYN_TYPED_REF;
    if (!object) {
      char detail[128];
      char msg[224];
      int n = snprintf(msg, sizeof msg,
                       "The \"options\" argument must be of type object. Received %s",
                       scr_dyn_specific_type(options, detail, sizeof detail));
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_ARG_TYPE");
      return NULL;
    }
  }
  /* options.histogram: Node takes a RecordableHistogram and records each
   * call's duration into it (nanoseconds). */
  ScrDyn *histogram = NULL; /* +1 when the options name one */
  if (options->kind != SCR_DYN_UNDEF) {
    ScrDyn *value = scr_perf_argument_member(options, "histogram", 9);
    if (value != NULL) {
      bool recordable = value->kind == SCR_DYN_HANDLE &&
                        value->v.handle.tag == SCR_DYNH_HISTOGRAM &&
                        value->v.handle.ptr != NULL;
      if (!recordable) {
        char detail[128];
        const char *received = scr_dyn_specific_type(value, detail, sizeof detail);
        /* Node names its internal event-loop class in this message. */
        if (value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_ELD_HISTOGRAM)
          received = "an instance of ELDHistogram";
        char msg[256];
        int n = snprintf(msg, sizeof msg,
                         "The \"options.histogram\" property must be an instance of "
                         "RecordableHistogram. Received %s",
                         received);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_INVALID_ARG_TYPE");
        scr_dyn_release(value);
        return NULL;
      }
      histogram = scr_dyn_retain(value);
    }
    scr_dyn_release(value);
  }
  ScrStr *raw_name = scr_str_new("", 0);
  ScrDyn *name_value = scr_dyn_obj_read(fn, "name", 4);
  if (name_value && name_value->kind == SCR_DYN_STR && name_value->v.str->len > 0) {
    scr_str_release(raw_name);
    raw_name = scr_str_retain(name_value->v.str);
  }
  scr_dyn_release(name_value);
  double arity = 0;
  ScrDyn *length_value = scr_dyn_obj_read(fn, "length", 6);
  if (length_value && length_value->kind == SCR_DYN_NUM) arity = length_value->v.num;
  scr_dyn_release(length_value);
  scr_perf_arm();
  ScrClosure *closure = scr_closure_new(NULL, 4);
  closure->caps[3] = NULL;
  closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_box_set_ref(closure->caps[0], scr_dyn_retain(fn));
  ScrStr *display = scr_str_new("timerified ", 11);
  ScrStr *joined = scr_str_concat(display, raw_name);
  scr_str_release(display);
  closure->caps[1] = scr_box_new(SCR_BOX_STR);
  scr_box_set_ref(closure->caps[1], scr_str_retain(joined));
  closure->caps[2] = scr_box_new(SCR_BOX_STR);
  scr_box_set_ref(closure->caps[2], raw_name); /* moves */
  if (histogram != NULL) {
    closure->caps[3] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(closure->caps[3], histogram); /* moves */
  }
  /* A wrapper constructs its original (Node's ReflectConstruct path); the
   * construct dispatcher asks this hook before refusing a plain function. */
  scr_dyn_timerified_construct_fn = scr_perf_timerified_construct;
  ScrDyn *wrapper =
      scr_dyn_new_func(closure, scr_perf_timerified_call, (uint32_t)arity, "", joined->data);
  scr_str_release(joined);
  /* An ordinary function's own prototype object, with the wrapper as its
   * constructor, as Node's wrapper carries (the construction itself goes
   * through the hook above, which constructs the ORIGINAL). */
  ScrDyn *prototype = scr_dyn_new_obj();
  scr_dyn_obj_set(prototype, "constructor", 11, scr_dyn_retain(wrapper));
  /* The prototype's constructor property is hidden (writable and
   * configurable, not enumerable), as on any function's prototype. */
  size_t ctor_index = scr_dyn_obj_index_of(prototype, "constructor", 11);
  if (ctor_index != SIZE_MAX)
    scr_dyn_obj_set_attrs_at(prototype, ctor_index, true, false, true);
  scr_dyn_fn_seed_prototype(wrapper, prototype);
  /* The seed's builtin recipe makes a constructor's prototype read-only;
   * an ordinary function's is writable in Node, and only its sameness and
   * attributes' enumerable/configurable bits are fixed. */
  ScrDyn *table = scr_dyn_function_properties(wrapper); /* +1 */
  if (table != NULL) {
    size_t proto_index = scr_dyn_obj_index_of(table, "prototype", 9);
    if (proto_index != SIZE_MAX) {
      ScrDynProp prop = scr_dyn_obj_prop_at(table, proto_index);
      scr_dyn_obj_set_attrs_at(table, proto_index, true, prop.enumerable, prop.configurable);
    }
    scr_dyn_release(table);
  }
  return wrapper;
}
