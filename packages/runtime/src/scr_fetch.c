/* Native Fetch, AbortSignal, Headers, and ReadableStream implementations.
 * Requests use the native socket, TLS, and event-loop runtime. */
/* Fetch's bad-port table applies to the initial request and each redirect. */
#define SCR_FETCH_BAD_PORTS \
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, \
  77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, \
  123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515,   \
  526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990,   \
  993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566,   \
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080

#include "scr_runtime.h"
#include "scr_abort_signal.h"
#include "scr_system_errors.h"
#include "scr_url_internal.h"

#if defined(__APPLE__)
/* scr_dyn_invoke.c, scr_http.c and scr_test.c define this weakly for Mach-O's
 * linker; the abort unit's strong definition tells them it is available. */
int scr_dyn_abort_unit_linked = 1;
#endif

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifndef SCR_FETCH_SIGNAL_ONLY
#include <zlib.h>
#else
static void sf_signal_install(void);
#endif

typedef struct SfTransfer SfTransfer;
typedef struct SfStream SfStream;
typedef struct SfReader SfReader;
typedef struct SfResponse SfResponse;
typedef struct SfHeaders SfHeaders;
typedef struct SfCollector SfCollector;
typedef struct SfReadRequest SfReadRequest;
typedef struct SfPullWait SfPullWait;
typedef struct SfStartWait SfStartWait;
typedef struct SfCancelWait SfCancelWait;
typedef struct SfTypedRef SfTypedRef;

typedef struct SfChunk {
  ScrDyn *value;
  struct SfChunk *next;
} SfChunk;

struct SfReadRequest {
  ScrPromise *promise;            /* or NULL for a sink request */
  const ScrFetchReadSink *sink;   /* readableStreamDefaultReaderRead's read request */
  void *sink_ctx;
  /* A chunk was queued when read() was called: Node answers it on its
   * fast path, whose result is { done, value }; a read request's is
   * { value, done }. */
  bool buffered;
  SfReadRequest *next;
};

struct SfTypedRef {
  ScrDyn *value;
  SfTypedRef *next;
};

struct SfReader {
  size_t rc;
  size_t handle_refs;
  SfStream *stream; /* weak; handle refs retain it while the lock is live */
  SfReadRequest *pending_head;
  SfReadRequest *pending_tail;
  ScrPromise *closed;
};

enum {
  SF_COLLECT_JSON,
  SF_COLLECT_TEXT,
  SF_COLLECT_BYTES,
  SF_COLLECT_ARRAY_BUFFER,
  SF_COLLECT_BLOB,
  SF_COLLECT_WASM,
};

enum {
  SF_REDIRECT_FOLLOW,
  SF_REDIRECT_ERROR,
  SF_REDIRECT_MANUAL,
};

struct SfCollector {
  ScrPromise *promise;
  SfStream *held_stream;
  char *data;
  size_t len;
  size_t cap;
  int mode;
  /* A blob() collection's header list (+1, NULL when the response has
   * none). The type is read from it when the read settles, as the body
   * readers do: a Content-Type set after the call applies. */
  SfHeaders *blob_headers;
  size_t limit;
  bool has_limit;
  bool overflow;
};

static SfHeaders *sf_headers_retain(SfHeaders *h);
static void sf_headers_release(SfHeaders *h);
static ScrStr *sf_response_blob_type(SfHeaders *h);

struct SfPullWait {
  SfStream *stream;
  ScrPromise *promise;
};

struct SfStartWait {
  SfStream *stream;
  ScrPromise *promise;
};

struct SfCancelWait {
  ScrPromise *source;
  ScrPromise *result;
};

typedef struct SfThenState {
  size_t rc;
  bool called;
  ScrPromise *promise;
} SfThenState;

struct SfStream {
  size_t rc;
  SfChunk *head;
  SfChunk *tail;
  size_t queued;
  bool started;
  bool close_requested;
  bool closed;
  bool disturbed;
  bool internal_lock;
  bool initial_pull_pending;
  bool enqueue_draining;
  bool pulling;
  bool pull_again;
  bool discarded;
  bool request_discarding;
  /* A zero high-water mark (a TransformStream's readable side): pull only
   * while a read is pending. */
  bool hwm_zero;
  ScrDyn *error;
  SfReader *reader;       /* owned while locked */
  SfCollector *collector; /* owned while a body reader is active */
  ScrDyn *pull_cb;
  ScrDyn *cancel_cb;
  ScrDyn *source_this;
  ScrDyn *from_dyn;
#ifdef SCR_HANDLE_CLASSES
  /* A body made from a checked-dynamic web ReadableStream: that stream's
   * reader (+1), read one chunk per pull through scr_web_stream_bridge. */
  ScrDyn *web_reader;
  /* Consuming the body takes Uint8Array chunks only: set on a body from a
   * web ReadableStream and on the tee branches of such a body. */
  bool u8_chunks;
  /* The web ReadableStream this stream's checked-dynamic handles stand
   * for once a member the fetch stream lacks is used (+1, or NULL; see
   * sf_stream_web_view). It reads this stream; from then on every member
   * and every use of the body go through it. */
  ScrDyn *web_view;
  /* A reader of web_view (+1) that keeps it locked while this stream was
   * locked when web_view was made: by a reader of its own, released
   * later, or by reading the body. */
  ScrDyn *web_view_lock;
  /* web_view's reader of this stream, taken at its first pull (owned
   * through `reader`). */
  SfReader *view_reader;
  /* web_view's source holds a reference to this stream. */
  bool view_source_live;
#endif
  ScrArr *from_array;
  ScrBytes *from_bytes;
  ScrStr *from_string;
  ScrDyn *(*from_array_item)(ScrArr *, double);
  double from_index;
  /* Canonical transit capsules for repeated references in a typed source
   * array. Keeping one capsule per source identity gives both typed
   * structural conversions and unknown/any reads one stable JS object. */
  SfTypedRef *typed_refs;
  SfTransfer *request_owner;  /* weak; transfer owns the stream */
  SfTransfer *response_owner; /* weak; transfer owns the stream */
  bool callbacks_tracked;
  SfStream *callbacks_next;
  /* Told when the stream errors (a tee watching its source's closed
   * promise); ctx is borrowed and the watcher clears it before it goes. */
  void (*error_watch)(void *ctx, ScrDyn *reason);
  void *error_watch_ctx;
};

/* Header tables are small: a proxy request holds tens of entries, not
 * hundreds. Keeping the first SF_HEADERS_INLINE entries in the handle
 * itself removes the ScrArr allocation and its push bookkeeping from every
 * `new Headers()`, and the 32-bit name hash turns each lookup into one
 * unsigned compare before the byte compare. */
#define SF_HEADERS_INLINE 16

typedef struct SfHeaderEntry {
  ScrStr *name;
  ScrStr *value;
  /* FNV-1a over the stored name bytes. Names in a canonical table are
   * lowercase already; append/delete lookups fold the query the same way,
   * so a hash difference rules a pair out without a memcmp. */
  uint32_t hash;
} SfHeaderEntry;

struct SfHeaders {
  size_t rc;
  size_t len;
  size_t cap;
  SfHeaderEntry *entries; /* inline_entries until cap exceeds the inline size */
  SfHeaderEntry inline_entries[SF_HEADERS_INLINE];
  /* One bit per hash byte, set on insertion. A clear bit proves the name is
   * absent; a set bit needs the hash and byte compares. Deletions leave the
   * bit set, so it can only produce a false positive. */
  uint64_t bloom;
  /* Fetch's "sort and combine" list, built on the first iteration step and
   * dropped by every mutation. */
  SfHeaderEntry *sorted;
  size_t sorted_len;
  size_t sorted_cap;
  SfHeaderEntry inline_sorted[SF_HEADERS_INLINE];
  bool sorted_valid;
  bool immutable;
  /* The entries are in the form sf_add_converted_headers builds: lowercase
   * valid names, trimmed valid UTF-8 values, one combined pair per name
   * except set-cookie. Headers built from wire lines are not (duplicates
   * stay). */
  bool canonical;
  /* The own-property table (+1), adopted from scr_dyn_handle_props.c and
   * traced with the native object, so a property that refers back to this
   * Headers is a cycle the collector can reclaim. NULL until the first
   * property write. */
  ScrDyn *props;
};

struct SfResponse {
  size_t rc;
  SfStream *body;
  SfHeaders *headers;
  ScrStr *url;
  ScrStr *status_text;
  int status;
  bool redirected;
  bool null_body;
  /* Response.type: 0 "default" (constructed, Response.json,
   * Response.redirect), 1 "basic" (a fetch result), 2 "error"
   * (Response.error). */
  int8_t response_type;
  /* @hono/node-server's lightweight-response state (scr_fetch_response_light):
   * whether a constructed Response is still one the package would write
   * from its constructor arguments, and in which header form. 0: not (it
   * was materialized by a body/metadata read, or never qualified); 1: no
   * init headers; 2: a Headers (or pair list) form; 3: a plain record,
   * whose raw entries light_record keeps in order. */
  int8_t light;
  /* Form 2 reached from form 1 by a headers read: the package's Headers
   * start with its default text content type when the body is not null. */
  bool light_default_ct;
  /* The constructor added the text content type (a string body without
   * one), which the package's lightweight headers never hold. */
  bool auto_ct;
  /* The body's byte length (string or Uint8Array), -1 for a null body,
   * -2 for a stream. */
  double light_length;
  ScrArr *light_record;
  /* The own-property table (+1), adopted and traced (see SfHeaders.props). */
  ScrDyn *props;
};

#ifndef SCR_FETCH_SIGNAL_ONLY
struct SfTransfer {
  size_t rc;                 /* live registry + one per listener closure */
  ScrPromise *promise;       /* owned */
  ScrUrl *url;               /* current hop, owned */
  ScrStr *method;            /* current method, owned */
  ScrArr *headers;           /* user header pairs, owned */
  ScrDyn *body;              /* replayable body or source stream, owned */
  int redirect_mode;
  int hops;
  bool redirected;
  ScrHttpClientReq *client;  /* owned */
  ScrNetSocket *response_socket; /* owned while the response is live */
  bool response_paused;
  bool response_null_body;
  SfSignal *signal;          /* owned */
  SfSignalWatch *signal_watch;
  SfStream *request_stream;  /* owned */
  SfStream *response_stream; /* owned */
  bool request_has_content_length;
  size_t request_content_length;
  size_t request_body_sent;
  z_stream zs;
  ScrBytes *inflate_pending;
  bool inflating;
  bool inflate_member_end;
  bool inflate_needs_drain;
  bool inflate_draining;
  bool response_ended;
  bool response_sent;
  bool done;
  bool live; /* listed in sf_live */
  struct SfTransfer *prev, *next;
};

/* the transfers in flight: +1 each, most recent first */
static SfTransfer *sf_live;
#endif
/* Weak registries: owners unlink themselves on destruction. They let the
 * fetch teardown sever opaque native→dyn edges before final cycle collection,
 * including otherwise-untraceable callback/reason→handle backedges. */
static SfSignal *sf_reason_signals;
#ifndef SCR_FETCH_SIGNAL_ONLY
static SfStream *sf_callback_streams;
#endif

static void sf_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

static bool sf_name(const char *key, size_t len, const char *want) {
  return strlen(want) == len && memcmp(key, want, len) == 0;
}

static void sf_type_error(const char *message) {
  scr_throw_error_msg(SCR_ERR_TYPE, message, strlen(message));
}

/* The blob unit defines this; a fetch program that never builds or reads a
 * Blob links none, so the reference is weak — the sanitized runtime has no
 * section collection to drop it. A Blob handle exists only where the unit
 * is linked. */
extern bool scr_blob_body_info(const ScrDyn *value, ScrBytes **bytes,
                               ScrStr **type) __attribute__((weak));

static ScrStr *sf_trim_header_value(const ScrStr *value);
static bool sf_header_value_ok(const ScrStr *value);
static bool sf_http_whitespace(char c);
/* A Blob or File body is not BodyInit's USVString fallback: extractBody sends
 * the blob's bytes, and a non-empty type becomes Content-Type when the
 * headers do not set one. Both outputs are +1 (NULL `type` when the blob
 * has none); the caller releases them. */
static bool sf_blob_body(const ScrDyn *body, ScrBytes **bytes, ScrStr **type) {
  if (!body || body->kind != SCR_DYN_HANDLE) return false;
  if (body->v.handle.tag != SCR_DYNH_BLOB &&
      body->v.handle.tag != SCR_DYNH_FILE)
    return false;
  if (scr_blob_body_info == NULL) return false;
  return scr_blob_body_info(body, bytes, type);
}
#ifdef SCR_WEB_BODIES
/* The automatic Content-Type a Blob body contributes, as Node's Headers
 * applies it: the value's leading and trailing HTTP whitespace is dropped,
 * and a value still holding NUL, CR or LF is not a header value at all —
 * Node throws `Headers.append: "<trimmed value>" is an invalid header
 * value.` and the request never starts, instead of serializing a split
 * header. false with the TypeError pending; otherwise *out is the trimmed
 * value (+1, possibly empty). */
static bool sf_auto_content_type(ScrStr *type, ScrStr **out) {
  ScrStr *trimmed = sf_trim_header_value(type);
  if (!sf_header_value_ok(trimmed)) {
    static const char prefix[] = "Headers.append: \"";
    static const char suffix[] = "\" is an invalid header value.";
    ScrStr *p = scr_str_new(prefix, sizeof prefix - 1);
    ScrStr *joined = scr_str_concat(p, trimmed);
    ScrStr *s = scr_str_new(suffix, sizeof suffix - 1);
    ScrStr *whole = scr_str_concat(joined, s);
    scr_str_release(p);
    scr_str_release(joined);
    scr_str_release(s);
    scr_throw_error_msg(SCR_ERR_TYPE, whole->data, whole->len);
    scr_str_release(whole);
    scr_str_release(trimmed);
    return false;
  }
  *out = trimmed;
  return true;
}
#endif

static void sf_not_function(const char *what) {
  size_t n = strlen(what);
  char *message = malloc(n + 19);
  if (!message) sf_oom();
  memcpy(message, what, n);
  memcpy(message + n, " is not a function", 19);
  scr_throw_error_msg(SCR_ERR_TYPE, message, n + 18);
  free(message);
}

static bool sf_is_error_dyn(const ScrDyn *d) {
  if (!d || d->kind != SCR_DYN_OBJ) return false;
  const ScrDyn *mark = scr_dyn_obj_get(d, "%error", 6);
  return mark && mark->kind == SCR_DYN_BOOL && mark->v.b;
}

static void sf_throw_dyn_reason(ScrDyn *reason) {
  if (sf_is_error_dyn(reason)) {
    ScrError *e = scr_error_from_dyn(reason);
    scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v,
                  scr_error_trace_arg());
    return;
  }
  switch (reason ? reason->kind : SCR_DYN_UNDEF) {
  case SCR_DYN_NUM:
    scr_throw_f64(reason->v.num);
    return;
  case SCR_DYN_BOOL:
    scr_throw_bool(reason->v.b);
    return;
  case SCR_DYN_STR:
    scr_throw_str(scr_str_retain(reason->v.str));
    return;
  default:
    scr_dyn_publish_consumers();
    scr_throw_ref_classified(scr_dyn_retain(reason ? reason : scr_dyn_undefined()),
                             &scr_dyn_retain_v, &scr_dyn_release_v, NULL,
                             scr_dyn_is_object(reason ? reason : scr_dyn_undefined()));
    return;
  }
}

static void sf_reject_promise_reason(ScrPromise *p, ScrDyn *reason) {
  sf_throw_dyn_reason(reason);
  scr_promise_reject_pending(p);
}

static ScrDyn *sf_dom_reason(const char *name, const char *message,
                            ScrError **error_out) {
  ScrStr *message_str = scr_str_new(message, strlen(message));
  ScrStr *name_str = scr_str_new(name, strlen(name));
  ScrDyn *m = scr_dyn_new_str(message_str);
  ScrDyn *n = scr_dyn_new_str(name_str);
  scr_str_release(message_str);
  scr_str_release(name_str);
  ScrError *e = scr_domex_new(m, n);
  scr_dyn_release(m);
  scr_dyn_release(n);
  ScrDyn *d = scr_dyn_from_error(e);
  *error_out = e; /* constructor +1 moves to the signal */
  return d;
}

static ScrDyn *sf_type_reason(const char *message, ScrError **error_out) {
  ScrStr *message_str = scr_str_new(message, strlen(message));
  ScrError *e = scr_error_new(SCR_ERR_TYPE, message_str);
  scr_str_release(message_str);
  ScrDyn *d = scr_dyn_from_error(e);
  *error_out = e;
  return d;
}

/* Request's URL parse failure: with the URL parser's TypeError pending,
 * replace it by undici's TypeError "Failed to parse URL from <input>"
 * whose (non-enumerable) cause is the parser error. */
static void sf_throw_url_parse_failure(const ScrStr *input) {
  ScrCaught *caught = scr_exc_take();
  ScrDyn *cause = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  /* Sized without the NUL so it stays out of the unit's shared mergeable
   * string section (which every program linking this unit carries). */
  static const char prefix[25] = "Failed to parse URL from ";
  size_t message_len = sizeof prefix + input->len;
  char *message = malloc(message_len);
  if (!message) sf_oom();
  memcpy(message, prefix, sizeof prefix);
  memcpy(message + sizeof prefix, input->data, input->len);
  ScrStr *text = scr_str_new(message, message_len);
  free(message);
  ScrError *e = scr_error_new(SCR_ERR_TYPE, text);
  scr_str_release(text);
  scr_error_set_cause(e, cause);
  e->cause_enumerable = false;
  scr_dyn_release(cause);
  scr_throw_obj(e, &scr_error_retain_v, &scr_error_release_v, scr_error_trace_arg());
}

/* ── AbortSignal ─────────────────────────────────────────────────── */

static void sf_signal_track_reason(SfSignal *s) {
  if (s->reason_tracked) return;
  s->reason_tracked = true;
  s->reason_next = sf_reason_signals;
  sf_reason_signals = s;
}

static void sf_signal_untrack_reason(SfSignal *s) {
  if (!s->reason_tracked) return;
  for (SfSignal **at = &sf_reason_signals; *at;
       at = &(*at)->reason_next) {
    if (*at == s) {
      *at = s->reason_next;
      break;
    }
  }
  s->reason_tracked = false;
  s->reason_next = NULL;
}

/* A controller may abort with itself or its own signal as the reason.
 * Those handles point back to this SfSignal, so retaining their ScrDyn box
 * would create an opaque RC cycle. Remember the identity as tag + pointer
 * instead and mint an equivalent handle whenever the reason is observed;
 * checked-dynamic strict equality uses that same pair. Other reasons stay
 * strongly owned and join the teardown registry so larger reason/handle
 * cycles can be severed once no Web object remains observable. */
static ScrDyn *sf_signal_reason_ref(SfSignal *s) {
  if (s->reason_self) {
    return scr_dyn_new_handle(s, s->reason_self_tag);
  }
  return scr_dyn_retain(s->reason);
}

static void sf_signal_drop_reason(SfSignal *s) {
  ScrDyn *reason = s->reason;
  ScrError *error_reason = s->error_reason;
  sf_signal_untrack_reason(s);
  s->reason = NULL;
  s->error_reason = NULL;
  s->reason_self = false;
  scr_error_release(error_reason);
  /* May release a handle that owns s and destroy it reentrantly. All s
   * fields used by this cleanup are therefore cleared before this call. */
  scr_dyn_release(reason);
}

static SfSignal *sf_signal_new(void) {
#ifdef SCR_FETCH_SIGNAL_ONLY
  sf_signal_install();
#endif
  SfSignal *s = calloc(1, sizeof *s);
  if (!s) sf_oom();
  s->rc = 1;
  /* AbortSignal sets kMaxEventTargetListeners to 0: no leak warning. */
  scr_et_core_init(&s->core, 0, "AbortSignal");
  return s;
}

static SfSignal *sf_signal_retain(SfSignal *s) {
  s->rc++;
  return s;
}

typedef struct SfSignalDependency SfSignalDependency;
struct SfSignalDependency {
  SfSignal *source;    /* kept alive by the dependent's direct inputs */
  SfSignal *dependent; /* weak; unlinks the edge before releasing inputs */
  SfSignalDependency *next_source;
  SfSignalDependency *prev_dependent;
  SfSignalDependency *next_dependent;
};

#ifndef SCR_FETCH_SIGNAL_ONLY
static void sf_watch_free(SfSignalWatch *w) {
  if (!w) return;
  if (w->source) {
    for (SfSignalWatch **at = &w->source->watchers; *at; at = &(*at)->next) {
      if (*at == w) {
        *at = w->next;
        break;
      }
    }
  }
  free(w);
}
#endif

static void sf_signal_release(SfSignal *s) {
  if (!s || --s->rc > 0) return;
  while (s->dependencies) {
    SfSignalDependency *d = s->dependencies;
    s->dependencies = d->next_source;
    if (d->prev_dependent) d->prev_dependent->next_dependent = d->next_dependent;
    else d->source->dependents = d->next_dependent;
    if (d->next_dependent) d->next_dependent->prev_dependent = d->prev_dependent;
    else d->source->dependents_tail = d->prev_dependent;
    free(d);
  }
  for (size_t i = 0; i < s->source_count; i++) sf_signal_release(s->sources[i]);
  free(s->sources);
  scr_et_core_drop(&s->core);
  sf_signal_drop_reason(s);
  free(s);
}

static void *sf_signal_retain_v(void *p) {
  return sf_signal_retain((SfSignal *)p);
}
static void sf_signal_release_v(void *p) {
  sf_signal_release((SfSignal *)p);
}

#ifndef SCR_FETCH_SIGNAL_ONLY
static SfSignalWatch *sf_signal_watch(SfSignal *source, void *owner,
                                     void (*fire)(SfSignalWatch *,
                                                  SfSignal *)) {
  SfSignalWatch *w = calloc(1, sizeof *w);
  if (!w) sf_oom();
  w->source = source;
  w->owner = owner;
  w->fire = fire;
  w->next = source->watchers;
  source->watchers = w;
  return w;
}
#endif

/* runAbort: a trusted 'abort' Event through the signal's EventTarget. */
static void sf_signal_dispatch_abort(SfSignal *s) {
  ScrDyn *event = scr_event_new_trusted("abort");
  ScrDyn *self = scr_dyn_new_handle(s, SCR_DYNH_ABORT_SIGNAL);
  scr_et_dispatch(&s->core, self, event);
  scr_dyn_release(self);
  scr_dyn_release(event);
}

static void sf_signal_mark_aborted(SfSignal *s, ScrDyn *reason,
                                   ScrError *error_reason) {
  s->aborted = true;
  if (reason && reason->kind == SCR_DYN_HANDLE &&
      reason->v.handle.ptr == s &&
      (reason->v.handle.tag == SCR_DYNH_ABORT_SIGNAL ||
       reason->v.handle.tag == SCR_DYNH_ABORT_CONTROLLER)) {
    s->reason_self = true;
    s->reason_self_tag = reason->v.handle.tag;
  } else {
    s->reason = scr_dyn_retain(reason);
    sf_signal_track_reason(s);
  }
  s->error_reason = error_reason ? scr_error_retain(error_reason) : NULL;
}

static void sf_signal_run_abort(SfSignal *s) {
  while (s->watchers) {
    SfSignalWatch *w = s->watchers;
    s->watchers = w->next;
    w->source = NULL;
    w->fire(w, s); /* the owner may free w */
  }
  sf_signal_dispatch_abort(s);
}

static void sf_signal_abort_full(SfSignal *s, ScrDyn *reason,
                                 ScrError *error_reason) {
  if (s->aborted) return;
  sf_signal_mark_aborted(s, reason, error_reason);
  sf_signal_retain(s);

  /* The flattened dependent set is already in registration order. Mark and
   * retain every pending signal before any abort algorithm or event runs:
   * callbacks may release a dependent or abort another source reentrantly. */
  SfSignal **tail = &s->abort_next;
  for (SfSignalDependency *d = s->dependents; d; d = d->next_dependent) {
    SfSignal *out = d->dependent;
    if (out->aborted) continue;
    sf_signal_mark_aborted(out, reason, error_reason);
    *tail = sf_signal_retain(out);
    tail = &out->abort_next;
  }
  while (s) {
    SfSignal *next = s->abort_next;
    s->abort_next = NULL;
    sf_signal_run_abort(s);
    sf_signal_release(s);
    s = next;
  }
}

static void sf_signal_abort_default(SfSignal *s, bool timeout) {
  ScrError *e = NULL;
  ScrDyn *reason = sf_dom_reason(
      timeout ? "TimeoutError" : "AbortError",
      timeout ? "The operation was aborted due to timeout"
              : "This operation was aborted",
      &e);
  sf_signal_abort_full(s, reason, e);
  scr_dyn_release(reason);
  scr_error_release(e);
}

static SfSignal *sf_signal_of(const ScrDyn *d, const char *where) {
  if (!d || d->kind != SCR_DYN_HANDLE ||
      d->v.handle.tag != SCR_DYNH_ABORT_SIGNAL) {
    sf_type_error(where);
    return NULL;
  }
  return (SfSignal *)d->v.handle.ptr;
}

/* options.signal for the EventTarget engine. */
static ScrEventTargetCore *sf_signal_core_of(const ScrDyn *d, bool *aborted) {
  if (!d || d->kind != SCR_DYN_HANDLE || d->v.handle.tag != SCR_DYNH_ABORT_SIGNAL) return NULL;
  SfSignal *s = (SfSignal *)d->v.handle.ptr;
  *aborted = s->aborted;
  return &s->core;
}

static void sf_signal_timer_fire(ScrClosure *cb) {
  SfSignal *s = (SfSignal *)scr_box_get_ref(cb->caps[0]);
  if (!s) return;
  s->timer_id = 0;
  sf_signal_abort_default(s, true);
  sf_signal_release(s);
}

/* The mocked AbortSignal.timeout's timer: Node's mock calls abort() on
 * the signal's controller, so the reason is the AbortError. */
static void sf_signal_mock_timer_fire(ScrClosure *cb) {
  SfSignal *s = (SfSignal *)scr_box_get_ref(cb->caps[0]);
  if (!s) return;
  if (!s->aborted) sf_signal_abort_default(s, false);
  sf_signal_release(s);
}

ScrDyn *scr_fetch_abort_timeout(ScrDyn *delay) {
  if (!delay || delay->kind != SCR_DYN_NUM) {
    if (delay) {
      scr_dyn_arg_type_fail("delay", "of type number", delay);
    } else {
      static const char message[] =
          "The \"delay\" argument must be of type number. Received undefined";
      scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1,
                               "ERR_INVALID_ARG_TYPE");
    }
    return NULL;
  }
  double ms = delay->v.num;
  if (!isfinite(ms) || trunc(ms) != ms || ms < 0 || ms > 4294967295.0) {
    char received[48];
    scr_num_received(ms, received);
    const char *range =
        !isfinite(ms) || trunc(ms) != ms
            ? "an integer"
            : ">= 0 && <= 4294967295";
    char message[224];
    int len = snprintf(
        message, sizeof message,
        "The value of \"delay\" is out of range. It must be %s. Received %s",
        range, received);
    if (len < 0 || (size_t)len >= sizeof message) sf_oom();
    scr_throw_error_msg_code(SCR_ERR_RANGE, message, (size_t)len,
                             "ERR_OUT_OF_RANGE");
    return NULL;
  }
  SfSignal *s = sf_signal_new();
  bool mocked = scr_mt_abort_timeout_arm != NULL;
  ScrClosure *cb = scr_closure_new(
      mocked ? (void *)&sf_signal_mock_timer_fire : (void *)&sf_signal_timer_fire, 1);
  ScrBox *box =
      scr_box_new_obj(&sf_signal_retain_v, &sf_signal_release_v, NULL);
  scr_box_set_ref(box, sf_signal_retain(s));
  cb->caps[0] = box;
  if (mocked) {
    scr_mt_abort_timeout_arm(cb, ms);
  } else {
    s->timer_id = scr_set_timeout_handle(cb, ms);
    scr_timer_unref(s->timer_id);
  }
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_ABORT_SIGNAL);
  sf_signal_release(s);
  return out;
}

ScrDyn *scr_fetch_abort_now(ScrDyn *reason) {
  SfSignal *s = sf_signal_new();
  if (!reason || reason->kind == SCR_DYN_UNDEF) {
    sf_signal_abort_default(s, false);
  } else {
    ScrError *e = sf_is_error_dyn(reason) ? scr_error_from_dyn(reason) : NULL;
    sf_signal_abort_full(s, reason, e);
    scr_error_release(e);
  }
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_ABORT_SIGNAL);
  sf_signal_release(s);
  return out;
}

static void sf_any_add_source(SfSignal *out, SfSignal *source) {
  SfSignalDependency *tail = source->dependents_tail;
  /* Construction is synchronous, so a duplicate root is still at the tail. */
  if (tail && tail->dependent == out) return;
  SfSignalDependency *d = calloc(1, sizeof *d);
  if (!d) sf_oom();
  d->source = source;
  d->dependent = out;
  d->next_source = out->dependencies;
  out->dependencies = d;
  d->prev_dependent = tail;
  if (tail) tail->next_dependent = d;
  else source->dependents = d;
  source->dependents_tail = d;
}

static SfSignal *sf_any_source_of(const ScrDyn *value, size_t index);

static bool sf_any_object(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_FUNC:
  case SCR_DYN_HANDLE:
  case SCR_DYN_TYPED_REF:
  case SCR_DYN_PROMISE:
  case SCR_DYN_BYTES:
  case SCR_DYN_PROXY:
    return true;
  default:
    return false;
  }
}

/* AbortSignal.any's `signals` sequence: an array (or a materialized
 * typed-ref array) is taken as it is; a typed array and the native
 * collections (Set, Map) drain in iteration order; another object with an
 * iterator is stepped in iteration order and each value checked as it is
 * read; primitives (strings included), null, undefined, a DataView, the
 * ArrayBuffer objects and other non-iterables throw Node's sequence
 * TypeError. +1 array, or NULL with the exception pending. */
static ScrDyn *sf_any_signal_list(const ScrDyn *signals) {
  if (signals != NULL && signals->kind == SCR_DYN_ARR)
    return scr_dyn_retain((ScrDyn *)signals);
  if (signals != NULL && signals->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_is_array(signals)) {
    ScrDyn *view = scr_dyn_typed_ref_materialize(signals);
    if (view && view->kind == SCR_DYN_ARR) return view;
    scr_dyn_release(view);
    if (scr_exc_pending()) return NULL;
  }
  if (signals != NULL && signals->kind == SCR_DYN_BYTES) {
    /* A typed array (Buffer included) is iterable; a DataView and the
     * ArrayBuffer objects, shared included, are not — Node throws the
     * sequence TypeError before any element is read. */
    if (signals->v.bytes->is_data_view || scr_array_buffer_is(signals) ||
        scr_shared_array_buffer_is(signals))
      goto not_a_sequence;
    return scr_dyn_iter_pack(signals, NULL);
  }
  if (signals != NULL && signals->kind == SCR_DYN_HANDLE &&
      scr_dyn_handle_ops_of(signals)->iter_pack)
    return scr_dyn_iter_pack(signals, NULL);
  bool primitive = signals == NULL || signals->kind == SCR_DYN_UNDEF ||
                   signals->kind == SCR_DYN_NULL || signals->kind == SCR_DYN_BOOL ||
                   signals->kind == SCR_DYN_NUM || signals->kind == SCR_DYN_STR ||
                   signals->kind == SCR_DYN_BIGINT || signals->kind == SCR_DYN_SYMBOL;
  if (!primitive) {
    ScrDyn *next = NULL;
    ScrDyn *iterator = scr_dyn_sequence_iterator(signals, &next);
    if (iterator) {
      ScrDyn *out = scr_dyn_new_arr();
      bool done = false;
      size_t index = 0;
      while (!done) {
        ScrDyn *value;
        if (scr_dyn_iterator_can_step(iterator, next)) {
          value = scr_dyn_iterator_step(iterator);
          if (!value) goto iterator_fail;
          done = scr_dyn_iterator_step_done(iterator);
        } else {
          scr_dyn_this_push_dyn(iterator);
          ScrDyn *raw = scr_dyn_call(next, NULL, 0, "iterator.next");
          scr_dyn_this_pop();
          if (!raw) goto iterator_fail;
          if (!sf_any_object(raw)) {
            scr_dyn_release(raw);
            scr_dyn_release(out);
            scr_dyn_release(next);
            scr_dyn_release(iterator);
            goto not_a_sequence;
          }
          ScrDyn *finished = scr_dyn_iterator_result_get(raw, "done", 4);
          if (!finished) {
            scr_dyn_release(raw);
            goto iterator_fail;
          }
          done = scr_dyn_truthy(finished);
          scr_dyn_release(finished);
          value = done ? scr_dyn_retain(scr_dyn_undefined())
                       : scr_dyn_iterator_result_get(raw, "value", 5);
          scr_dyn_release(raw);
          if (!value) goto iterator_fail;
        }
        if (!done) {
          if (!sf_any_source_of(value, index)) {
            scr_dyn_release(value);
            goto iterator_fail;
          }
          scr_dyn_arr_push(out, value);
          index++;
        } else {
          scr_dyn_release(value);
        }
      }
      scr_dyn_release(next);
      scr_dyn_release(iterator);
      return out;
iterator_fail:
      scr_dyn_release(out);
      scr_dyn_release(next);
      scr_dyn_release(iterator);
      return NULL;
    }
    if (scr_exc_pending()) return NULL;
  }
not_a_sequence:
  static const char message[] = "signals cannot be converted to sequence.";
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_INVALID_ARG_TYPE");
  return NULL;
}

/* The sequence's element conversion (WebIDL): anything but an AbortSignal
 * throws Node's "signals[<i>] is not of type AbortSignal." */
static SfSignal *sf_any_source_of(const ScrDyn *value, size_t index) {
  if (value == NULL || value->kind != SCR_DYN_HANDLE ||
      value->v.handle.tag != SCR_DYNH_ABORT_SIGNAL) {
    char message[64];
    int n = snprintf(message, sizeof message, "signals[%zu] is not of type AbortSignal.", index);
    scr_throw_error_msg_code(SCR_ERR_TYPE, message, (size_t)n, "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
  return (SfSignal *)value->v.handle.ptr;
}

/* The roots a composite listens to, inserted once each. A scan of the roots
 * collected so far made one batch quadratic, and folding one signal at a time
 * (each fold re-reads the previous composite's whole root list) cubic; open
 * addressing on the signal's address keeps every insertion constant time. */
typedef struct {
  SfSignal **slots; /* power-of-two capacity, NULL entries empty */
  size_t cap;
  size_t live;
} SfRootSet;

/* Test-only: the slot comparisons the dedup makes, so a fixture can hold it to
 * a constant per root instead of a quadratic pair count. */
static unsigned long long scr_test_abort_any_probes;
unsigned long long scr_test_abort_any_probes_get(void) { return scr_test_abort_any_probes; }
void scr_test_abort_any_probes_reset(void) { scr_test_abort_any_probes = 0; }
#define SF_ANY_PROBE() (scr_test_abort_any_probes++)

static size_t sf_root_set_home(const SfSignal *root, size_t cap) {
  uintptr_t hash = (uintptr_t)root >> 4;
  hash ^= hash >> 17;
  hash *= (uintptr_t)0x9e3779b1;
  return (size_t)(hash & (cap - 1));
}

static void sf_root_set_free(SfRootSet *set) {
  free(set->slots);
  set->slots = NULL;
  set->cap = 0;
  set->live = 0;
}

/* True when `root` joins the set, which is the case its caller keeps. */
static bool sf_root_set_insert(SfRootSet *set, SfSignal *root) {
  SF_ANY_PROBE();
  if (set->cap == 0 || (set->live + 1) * 2 > set->cap) {
    size_t cap = set->cap == 0 ? 16 : set->cap * 2;
    SfSignal **grown = (SfSignal **)calloc(cap, sizeof *grown);
    if (grown == NULL) sf_oom();
    for (size_t i = 0; i < set->cap; i++) {
      SfSignal *moved = set->slots[i];
      if (moved == NULL) continue;
      size_t at = sf_root_set_home(moved, cap);
      while (grown[at] != NULL) {
        SF_ANY_PROBE();
        at = (at + 1) & (cap - 1);
      }
      grown[at] = moved;
    }
    free(set->slots);
    set->slots = grown;
    set->cap = cap;
  }
  size_t at = sf_root_set_home(root, set->cap);
  for (;;) {
    SfSignal *slot = set->slots[at];
    if (slot == NULL) break;
    if (slot == root) return false;
    SF_ANY_PROBE();
    at = (at + 1) & (set->cap - 1);
  }
  set->slots[at] = root;
  set->live++;
  return true;
}

ScrDyn *scr_fetch_abort_any(ScrDyn *signals) {
  ScrDyn *list = sf_any_signal_list(signals);
  if (!list) return NULL;
  SfSignal *out = sf_signal_new();
  out->is_composite = true;
  size_t count = list->v.arr.len;
  /* The follower keeps the ROOTS it listens to, never the composite inputs it
   * read them through. Retaining an input composite kept that composite's own
   * root list alive as well, so folding a signal in one at a time kept every
   * earlier list: n folds held n lists with growing root sets. The roots are
   * what the abort travels over, and they are deduped. */
  SfSignal **roots = NULL;
  size_t root_count = 0;
  SfRootSet seen_roots = {NULL, 0, 0};
  SfSignal *first_aborted = NULL;
  for (size_t i = 0; i < count; i++) {
    const ScrDyn *item = scr_dyn_arr_has_index(list, i) ? list->v.arr.items[i] : scr_dyn_undefined();
    SfSignal *source = sf_any_source_of(item, i);
    if (!source) {
      for (size_t r = 0; r < root_count; r++) sf_signal_release(roots[r]);
      free(roots);
      sf_root_set_free(&seen_roots);
      sf_signal_release(out);
      scr_dyn_release(list);
      return NULL;
    }
    if (!source->is_composite) {
      if (sf_root_set_insert(&seen_roots, source)) {
        SfSignal **grown = realloc(roots, (root_count + 1) * sizeof *roots);
        if (!grown) sf_oom();
        roots = grown;
        roots[root_count++] = sf_signal_retain(source);
      }
    } else {
      for (SfSignalDependency *d = source->dependencies; d; d = d->next_source) {
        if (!sf_root_set_insert(&seen_roots, d->source)) continue;
        SfSignal **grown = realloc(roots, (root_count + 1) * sizeof *roots);
        if (!grown) sf_oom();
        roots = grown;
        roots[root_count++] = sf_signal_retain(d->source);
      }
    }
    if (source->aborted && !first_aborted) first_aborted = source;
  }
  sf_root_set_free(&seen_roots);
  out->sources = roots;
  out->source_count = root_count;
  if (first_aborted) {
    ScrDyn *reason = sf_signal_reason_ref(first_aborted);
    sf_signal_mark_aborted(out, reason, first_aborted->error_reason);
    scr_dyn_release(reason);
  } else {
    /* Depend directly on the non-composite roots. This registers nested
     * composites in the same FIFO as their siblings, not in tree order. */
    for (size_t i = 0; i < root_count; i++) sf_any_add_source(out, roots[i]);
  }
  scr_dyn_release(list);
  ScrDyn *boxed = scr_dyn_new_handle(out, SCR_DYNH_ABORT_SIGNAL);
  sf_signal_release(out);
  return boxed;
}

/* AbortController is a distinct public handle over the same native signal
 * state fetch and AbortSignal.any observe. Reading `.signal` boxes that
 * state with the AbortSignal tag, so repeated reads preserve JS identity
 * through the checked-dynamic handle equality rule (tag + pointer). */
ScrDyn *scr_fetch_abort_controller_new(void) {
  SfSignal *s = sf_signal_new();
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_ABORT_CONTROLLER);
  sf_signal_release(s);
  return out;
}

/* `value instanceof AbortSignal`: the handles this unit boxes are the only
 * values that carry the signal tag, so a signal answers true and every other
 * value — undefined, null, a controller, a plain object — answers false, as
 * Node's prototype chain does for the interfaces' real instances. */
bool scr_dyn_abort_signal_is(const ScrDyn *value) {
  return value != NULL && value->kind == SCR_DYN_HANDLE &&
      value->v.handle.tag == SCR_DYNH_ABORT_SIGNAL;
}

/* ── the test runner's t.signal ────────────────────────────────────────
 * The same native signal, exposed to scr_test.c, which reaches these through
 * weak declarations. They live in the fetch unit's shared part so the
 * signal-only build (scr_abort.c) and the full fetch build both define
 * them: a program that reads t.signal and one that also uses fetch each
 * resolve the runner's references. */
ScrDyn *scr_test_abort_controller_new(void) { return scr_fetch_abort_controller_new(); }

ScrDyn *scr_test_abort_controller_signal(ScrDyn *controller);
void scr_test_abort_controller_abort(ScrDyn *controller);

/* The same native controller, reached by scr_http.c's IncomingMessage.signal
 * through weak declarations: a program that never reads req.signal links
 * neither the abort unit nor fetch. */
ScrDyn *scr_abort_signal_controller_new(void) { return scr_fetch_abort_controller_new(); }

ScrDyn *scr_abort_signal_signal(ScrDyn *controller) { return scr_test_abort_controller_signal(controller); }

void scr_abort_signal_abort(ScrDyn *controller) { scr_test_abort_controller_abort(controller); }

/* The request teardown's signal cleanup: an abort listener a request's
 * signal collected usually captures the request (and often the response),
 * and the request owns the signal, so the listener list is a reference cycle
 * the runtime's counts cannot collect. Dropping the listeners when the
 * request closes releases what they captured; the signal itself stays
 * usable (addEventListener on it still works), as the box Node GCs would. */
void scr_abort_signal_drop_listeners(ScrDyn *controller) {
  if (controller == NULL || controller->kind != SCR_DYN_HANDLE ||
      controller->v.handle.tag != SCR_DYNH_ABORT_CONTROLLER)
    return;
  SfSignal *s = controller->v.handle.ptr;
  scr_et_core_drop(&s->core);
  scr_et_core_init(&s->core, 0, "AbortSignal");
}

ScrDyn *scr_test_abort_controller_signal(ScrDyn *controller) {
  if (controller == NULL || controller->kind != SCR_DYN_HANDLE ||
      controller->v.handle.tag != SCR_DYNH_ABORT_CONTROLLER)
    return scr_dyn_undefined();
  return scr_dyn_new_handle(controller->v.handle.ptr, SCR_DYNH_ABORT_SIGNAL);
}

void scr_test_abort_controller_abort(ScrDyn *controller) {
  if (controller == NULL || controller->kind != SCR_DYN_HANDLE ||
      controller->v.handle.tag != SCR_DYNH_ABORT_CONTROLLER)
    return;
  SfSignal *s = controller->v.handle.ptr;
  if (!s->aborted) sf_signal_abort_default(s, false);
}

/* util.transferableAbortSignal(signal): node checks the argument and
 * answers the same signal. The transfer marking it leaves on the signal is
 * read only by structuredClone/postMessage, which copy any AbortSignal the
 * same way, so the same box (+1) is the whole observable behavior. */
ScrDyn *scr_util_transferable_abort_signal(ScrDyn *signal) {
  if (signal == NULL) signal = scr_dyn_undefined();
  if (signal->kind != SCR_DYN_HANDLE ||
      signal->v.handle.tag != SCR_DYNH_ABORT_SIGNAL) {
    scr_dyn_arg_type_fail("signal", "an instance of AbortSignal", signal);
    return NULL;
  }
  return scr_dyn_retain(signal);
}

/* util.transferableAbortController(): an ordinary AbortController (+1),
 * whose signal carries the same (unobserved) transfer marking. */
ScrDyn *scr_util_transferable_abort_controller(void) {
  return scr_fetch_abort_controller_new();
}

static ScrDyn *sf_abort_controller_invoke(
    void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args,
    size_t argc, const char *what) {
  SfSignal *s = ptr;
  if (strcmp(method, "abort") == 0) {
    if (!s->aborted) {
      ScrDyn *reason = argc > 0 ? args[0] : NULL;
      if (!reason || reason->kind == SCR_DYN_UNDEF) {
        sf_signal_abort_default(s, false);
      } else {
        ScrError *e = sf_is_error_dyn(reason) ? scr_error_from_dyn(reason) : NULL;
        sf_signal_abort_full(s, reason, e);
        scr_error_release(e);
      }
    }
    return scr_dyn_retain(scr_dyn_undefined());
  }
  (void)self;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_abort_controller_get(
    void *ptr, const char *key, size_t len) {
  if (sf_name(key, len, "signal")) {
    return scr_dyn_new_handle(ptr, SCR_DYNH_ABORT_SIGNAL);
  }
  return NULL;
}

static ScrDyn *sf_signal_invoke(void *ptr, ScrDyn *self, const char *method,
                                ScrDyn *const *args, size_t argc,
                                const char *what) {
  SfSignal *s = ptr;
  if (strcmp(method, "throwIfAborted") == 0) {
    if (s->aborted) {
      ScrDyn *reason = sf_signal_reason_ref(s);
      sf_throw_dyn_reason(reason);
      scr_dyn_release(reason);
      return NULL;
    }
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "addEventListener") == 0) return scr_et_add_listener(&s->core, args, argc);
  if (strcmp(method, "removeEventListener") == 0)
    return scr_et_remove_listener(&s->core, args, argc);
  if (strcmp(method, "dispatchEvent") == 0)
    return scr_et_dispatch_event(&s->core, self, args, argc);
  (void)self;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_signal_get(void *ptr, const char *key, size_t len) {
  SfSignal *s = ptr;
  if (sf_name(key, len, "aborted")) return scr_dyn_new_bool(s->aborted);
  if (sf_name(key, len, "reason")) {
    return s->aborted ? sf_signal_reason_ref(s)
                      : scr_dyn_retain(scr_dyn_undefined());
  }
  if (sf_name(key, len, "onabort")) return scr_et_handler_get(&s->core, "abort");
  /* Inherited from EventTarget: the function every target shares. */
  return scr_event_target_method_value(key, len);
}

static bool sf_signal_set(void *ptr, const char *key, size_t len,
                          const ScrDyn *value) {
  SfSignal *s = ptr;
  if (!sf_name(key, len, "onabort")) return false;
  scr_et_handler_set(&s->core, "abort", value);
  return true;
}

/* ── Typed AbortSignal / AbortController members ───────────────────────
 * The compiler lowers the fixed members of a typed signal or controller to
 * these entries instead of a checked-dynamic property read or method
 * invoke. A receiver that is not the interface's handle gets Node's
 * "Illegal invocation" TypeError, exactly as the prototype getters and
 * methods do; the values are otherwise the same ones the handle's dynamic
 * surface answers. */
bool scr_abort_signal_aborted(ScrDyn *signal) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  return s != NULL && s->aborted;
}

ScrDyn *scr_abort_signal_reason(ScrDyn *signal) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  if (!s) return NULL;
  return s->aborted ? sf_signal_reason_ref(s)
                    : scr_dyn_retain(scr_dyn_undefined());
}

ScrDyn *scr_abort_signal_onabort(ScrDyn *signal) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  if (!s) return NULL;
  return scr_et_handler_get(&s->core, "abort");
}

void scr_abort_signal_set_onabort(ScrDyn *signal, const ScrDyn *value) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  if (!s) return;
  scr_et_handler_set(&s->core, "abort", value);
}

void scr_abort_signal_throw_if_aborted(ScrDyn *signal) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  if (!s || !s->aborted) return;
  ScrDyn *reason = sf_signal_reason_ref(s);
  sf_throw_dyn_reason(reason);
  scr_dyn_release(reason);
}

/* The EventTarget methods over the signal's core. `type`, `listener` and
 * `options` are borrowed dyn values; `options` is dyn undefined when the
 * caller omitted it. */
static ScrDyn *sf_signal_target_call(ScrDyn *signal, const char *method,
                                     ScrDyn *type, ScrDyn *listener,
                                     ScrDyn *options) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  if (!s) return NULL;
  ScrDyn *args[3] = {type, listener, options};
  size_t argc = options && options->kind != SCR_DYN_UNDEF ? 3 : 2;
  if (strcmp(method, "addEventListener") == 0)
    return scr_et_add_listener(&s->core, args, argc);
  return scr_et_remove_listener(&s->core, args, argc);
}

void scr_abort_signal_add_listener(ScrDyn *signal, ScrDyn *type,
                                   ScrDyn *listener, ScrDyn *options) {
  scr_dyn_release(
      sf_signal_target_call(signal, "addEventListener", type, listener, options));
}

void scr_abort_signal_remove_listener(ScrDyn *signal, ScrDyn *type,
                                      ScrDyn *listener, ScrDyn *options) {
  scr_dyn_release(sf_signal_target_call(signal, "removeEventListener", type,
                                        listener, options));
}

bool scr_abort_signal_dispatch(ScrDyn *signal, ScrDyn *event) {
  SfSignal *s = sf_signal_of(signal, "Illegal invocation");
  if (!s) return false;
  ScrDyn *self = scr_dyn_new_handle(s, SCR_DYNH_ABORT_SIGNAL);
  ScrDyn *args[1] = {event};
  ScrDyn *result = scr_et_dispatch_event(&s->core, self, args, 1);
  scr_dyn_release(self);
  if (!result) return false;
  bool dispatched = result->kind == SCR_DYN_BOOL && result->v.b;
  scr_dyn_release(result);
  return dispatched;
}

/* AbortSignal.any over a compiler-built array of signal handles (borrowed
 * elements): the runtime's checked-dynamic sequence, built without the
 * caller entering the dynamic tier. */
ScrDyn *scr_abort_signal_any_array(ScrArr *signals) {
  ScrDyn *array = scr_dyn_new_arr();
  if (signals) {
    for (uint32_t i = 0; i < signals->len; i++) {
      ScrDyn *value = scr_arr_borrow_ref(signals, (double)i);
      scr_dyn_arr_push(array, scr_dyn_retain(value));
    }
  }
  ScrDyn *out = scr_fetch_abort_any(array);
  scr_dyn_release(array);
  return out;
}

ScrDyn *scr_abort_controller_signal(ScrDyn *controller) {
  if (!controller || controller->kind != SCR_DYN_HANDLE ||
      controller->v.handle.tag != SCR_DYNH_ABORT_CONTROLLER) {
    sf_type_error("Illegal invocation");
    return NULL;
  }
  return scr_dyn_new_handle(controller->v.handle.ptr, SCR_DYNH_ABORT_SIGNAL);
}

void scr_abort_controller_abort(ScrDyn *controller, ScrDyn *reason) {
  if (!controller || controller->kind != SCR_DYN_HANDLE ||
      controller->v.handle.tag != SCR_DYNH_ABORT_CONTROLLER) {
    sf_type_error("Illegal invocation");
    return;
  }
  SfSignal *s = controller->v.handle.ptr;
  if (s->aborted) return;
  if (!reason || reason->kind == SCR_DYN_UNDEF) {
    sf_signal_abort_default(s, false);
    return;
  }
  ScrError *e = sf_is_error_dyn(reason) ? scr_error_from_dyn(reason) : NULL;
  sf_signal_abort_full(s, reason, e);
  scr_error_release(e);
}

/* ── ReadableStream ──────────────────────────────────────────────── */

#ifndef SCR_FETCH_SIGNAL_ONLY

/* The handle-properties unit's released hook (scr_dyn.h): a unit reports the
 * final release that frees one of its handles, and the unit drops the handle's
 * own-property table with it. A fetch handle's entry is not retained, so a
 * table no release dropped would outlive the object it describes. The pointer
 * is defined by scr_json.c's SCR_JS_OBJECT_MODEL build, which a program that
 * installs the table selects (handleProps implies jsObjectModel); a program
 * that links this unit without the table — a library built from a fetch-using
 * module — resolves the reference weakly to NULL and reports release to no
 * one. */
extern SCR_TL const ScrDynHandlePropsHooks *scr_dyn_handle_props_hooks __attribute__((weak));
static void sf_notify_released(const void *handle) {
  if (scr_dyn_handle_props_hooks && scr_dyn_handle_props_hooks->released)
    scr_dyn_handle_props_hooks->released(handle);
}

static void sf_stream_track_callbacks(SfStream *s) {
  if (s->callbacks_tracked || (!s->pull_cb && !s->cancel_cb)) return;
  s->callbacks_tracked = true;
  s->callbacks_next = sf_callback_streams;
  sf_callback_streams = s;
}

static void sf_stream_untrack_callbacks(SfStream *s) {
  if (!s->callbacks_tracked) return;
  for (SfStream **at = &sf_callback_streams; *at;
       at = &(*at)->callbacks_next) {
    if (*at == s) {
      *at = s->callbacks_next;
      break;
    }
  }
  s->callbacks_tracked = false;
  s->callbacks_next = NULL;
}

static SfStream *sf_stream_new_native(void) {
  SfStream *s = calloc(1, sizeof *s);
  if (!s) sf_oom();
  s->rc = 1;
  s->started = true;
  return s;
}

static SfStream *sf_stream_retain(SfStream *s) {
  s->rc++;
  return s;
}

static SfReader *sf_reader_retain(SfReader *r) {
  r->rc++;
  return r;
}

static SfReadRequest *sf_reader_take_request(SfReader *r) {
  SfReadRequest *request = r->pending_head;
  if (!request) return NULL;
  r->pending_head = request->next;
  if (!r->pending_head) r->pending_tail = NULL;
  request->next = NULL;
  return request;
}

static void sf_reader_reject_message_all(SfReader *r, const char *message) {
  SfReadRequest *request;
  while ((request = sf_reader_take_request(r)) != NULL) {
    if (request->sink) {
      request->sink->error(request->sink_ctx, NULL);
      free(request);
      continue;
    }
    sf_type_error(message);
    scr_promise_reject_pending(request->promise);
    scr_promise_release(request->promise);
    free(request);
  }
}

static void sf_reader_release(SfReader *r) {
  if (!r || --r->rc > 0) return;
  sf_reader_reject_message_all(r, "ReadableStream was released");
  scr_promise_release(r->closed);
  free(r);
}

static void sf_chunk_release(SfChunk *c) {
  if (!c) return;
  scr_dyn_release(c->value);
  free(c);
}

static void sf_stream_drop_chunks(SfStream *s) {
  while (s->head) {
    SfChunk *c = s->head;
    s->head = c->next;
    sf_chunk_release(c);
  }
  s->tail = NULL;
  s->queued = 0;
}

static void sf_inflate_finish_if_ended(SfTransfer *t);

/*
 * The live transfer owns one stream reference. When every user-visible
 * Response/body/reader/collector reference is gone, only that transfer
 * reference remains. Stop queueing at that point and drain the wire so a
 * paused unread response cannot keep the process alive forever.
 *
 * A pending read remains a consumer even if its reader handle was dropped:
 * fulfill that request first, then reconsider from sf_stream_drain().
 */
static void sf_response_discard_if_unobserved(SfStream *s) {
  if (s->rc != 1 || s->discarded || !s->response_owner ||
      s->collector || (s->reader && s->reader->pending_head)) {
    return;
  }
  s->discarded = true;
  sf_stream_drop_chunks(s);
  SfTransfer *t = s->response_owner;
  scr_bytes_release(t->inflate_pending);
  t->inflate_pending = NULL;
  t->inflate_needs_drain = false;
  if (!t->inflate_draining) {
    t->zs.next_in = Z_NULL;
    t->zs.avail_in = 0;
  }
  /*
   * EOF may already have arrived while the decoded high-water-mark chunk
   * kept sf_inflate_finish_if_ended() from settling. Dropping that last
   * chunk removes the only remaining blocker. Finish before attempting to
   * resume an already-ended socket; settlement may release both t and s.
   */
  if (t->response_ended) {
    sf_inflate_finish_if_ended(t);
    return;
  }
  if (!t->done && t->response_paused && t->response_socket) {
    t->response_paused = false;
    scr_net_sock_release(scr_net_sock_resume(t->response_socket));
  }
}

static void sf_stream_drop_source_callbacks(
    SfStream *s, bool include_cancel) {
  ScrDyn *pull = s->pull_cb;
  ScrDyn *cancel = include_cancel ? s->cancel_cb : NULL;
  ScrDyn *source_this = NULL;
  s->pull_cb = NULL;
  if (include_cancel) s->cancel_cb = NULL;
  if (!s->pull_cb && !s->cancel_cb) {
    source_this = s->source_this;
    s->source_this = NULL;
    sf_stream_untrack_callbacks(s);
  }
  /* Unlink both edges before either closure release can re-enter through a
   * captured stream handle. */
  scr_dyn_release(pull);
  scr_dyn_release(cancel);
  scr_dyn_release(source_this);
}

static void sf_stream_release(SfStream *s) {
  if (!s) return;
  if (--s->rc > 0) {
#ifdef SCR_HANDLE_CLASSES
    /* Only the web view's source still holds the stream, with the transfer
     * that fills it while the response runs: the view no longer needs to be
     * found from it, and the view, which reads it, keeps it while anything
     * else holds the view. A view nothing else holds releases its source,
     * and the stream then takes the unobserved-response discard below. */
    if (s->rc == (s->response_owner ? 2u : 1u) && s->view_source_live && s->web_view) {
      ScrDyn *view = s->web_view, *lock = s->web_view_lock;
      s->web_view = s->web_view_lock = NULL;
      scr_dyn_release(lock);
      scr_dyn_release(view); /* may release s */
      return;
    }
#endif
    sf_response_discard_if_unobserved(s);
    return;
  }
  scr_weak_dispose_inline(s);
  sf_stream_drop_chunks(s);
  if (s->reader) {
    s->reader->stream = NULL;
    sf_reader_reject_message_all(s->reader, "ReadableStream was released");
    sf_reader_release(s->reader);
    s->reader = NULL;
  }
  scr_dyn_release(s->error);
  sf_stream_drop_source_callbacks(s, true);
  scr_dyn_release(s->from_dyn);
#ifdef SCR_HANDLE_CLASSES
  scr_dyn_release(s->web_reader);
  scr_dyn_release(s->web_view_lock);
  scr_dyn_release(s->web_view);
#endif
  scr_arr_release(s->from_array);
  scr_bytes_release(s->from_bytes);
  scr_str_release(s->from_string);
  while (s->typed_refs) {
    SfTypedRef *ref = s->typed_refs;
    s->typed_refs = ref->next;
    scr_dyn_release(ref->value);
    free(ref);
  }
  free(s);
}

static void *sf_stream_retain_v(void *p) {
  return sf_stream_retain((SfStream *)p);
}
static void sf_stream_release_v(void *p) {
  sf_stream_release((SfStream *)p);
}

/*
 * The stream owns its active reader so the lock survives loss of the
 * user-visible reader box. Conversely, every reader HANDLE retains the
 * stream while the lock is live. Keeping those two ownership classes
 * distinct avoids a permanent stream↔reader cycle while making chained
 * expressions such as `new ReadableStream(...).getReader()` safe.
 */
static void *sf_reader_handle_retain_v(void *p) {
  SfReader *r = p;
  sf_reader_retain(r);
  r->handle_refs++;
  if (r->stream) sf_stream_retain(r->stream);
  return r;
}

static void sf_reader_handle_release_v(void *p) {
  SfReader *r = p;
  SfStream *stream = r->stream;
  if (r->handle_refs > 0) r->handle_refs--;
  sf_reader_release(r);
  sf_stream_release(stream);
}

static ScrBytes *sf_chunk_bytes(const ScrDyn *chunk) {
  if (chunk && chunk->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *materialized = scr_dyn_typed_ref_materialize(chunk);
    ScrBytes *bytes = sf_chunk_bytes(materialized);
    scr_dyn_release(materialized);
    return bytes;
  }
  if (chunk && scr_dyn_bytes_is(chunk, SCR_BYTES_U8)) {
    return scr_bytes_copy(chunk->v.bytes);
  }
  if (chunk && chunk->kind == SCR_DYN_STR) {
    ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)chunk->v.str->len);
    memcpy(b->data, chunk->v.str->data, chunk->v.str->len);
    if (!chunk->v.str->ascii) scr_wtf8_to_utf8((char *)b->data, chunk->v.str->len);
    return b;
  }
  sf_type_error("ReadableStream chunks must be Uint8Array or string values");
  return NULL;
}

/* Whether `bytes` more would pass the collection's byte budget. */
static bool sf_collector_over_limit(const SfCollector *c, size_t bytes) {
  if (!c->has_limit) return false;
  return c->len > c->limit || bytes > c->limit - c->len;
}

/* The BufferSource one streaming WebAssembly chunk holds, borrowed (a typed
 * reference is materialized into `held`, +1, for the caller to release), or
 * NULL with V8's chunk TypeError pending. Unlike the body readers, which take
 * Uint8Array chunks only as Node's body mixin does, the streaming compiler
 * accepts any view or ArrayBuffer. */
static const ScrBytes *sf_chunk_buffer_source(const ScrDyn *chunk, ScrDyn **held) {
  *held = NULL;
  const ScrDyn *value = chunk;
  if (value && value->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *materialized = scr_dyn_typed_ref_materialize(chunk);
    if (!materialized) return NULL;
    *held = materialized;
    value = materialized;
  }
  if (value && value->kind == SCR_DYN_BYTES) return value->v.bytes;
  if (value && value->kind == SCR_DYN_HANDLE && scr_array_buffer_is(value))
    return value->v.handle.ptr;
  static const char message[] = "chunk must be an ArrayBufferView or an ArrayBuffer";
  scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_INVALID_ARG_TYPE");
  return NULL;
}

/* One streaming WebAssembly chunk's bytes: its BufferSource is resolved and
 * validated first, so a value that is no BufferSource rejects with V8's
 * TypeError even when the collection's budget is exhausted, then the bytes are
 * copied only when they fit the budget (`*overflow` set otherwise). */
static ScrBytes *sf_wasm_chunk_bytes(SfCollector *c, const ScrDyn *chunk, bool *overflow) {
  ScrDyn *held = NULL;
  const ScrBytes *source = sf_chunk_buffer_source(chunk, &held);
  if (!source) {
    scr_dyn_release(held);
    return NULL;
  }
  size_t size = scr_bytes_byte_len((ScrBytes *)source);
  if (!sf_collector_over_limit(c, size)) {
    ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)size);
    if (size != 0) memcpy(bytes->data, source->data, size);
    scr_dyn_release(held);
    return bytes;
  }
  scr_dyn_release(held);
  *overflow = true;
  return NULL;
}

static ScrDyn *sf_read_result(bool done, ScrDyn *value, bool done_first) {
  ScrDyn *result = scr_dyn_new_obj();
  if (done_first) scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(done));
  scr_dyn_obj_set(result, "value", 5,
                  value ? scr_dyn_retain(value)
                        : scr_dyn_retain(scr_dyn_undefined()));
  if (!done_first) scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(done));
  return result;
}

static void sf_reader_fulfill_one(SfReader *r, bool done, ScrDyn *value) {
  if (!r) return;
  SfReadRequest *request = sf_reader_take_request(r);
  if (!request) return;
  if (request->sink) {
    if (done) request->sink->close(request->sink_ctx);
    else request->sink->chunk(request->sink_ctx, value);
    free(request);
    return;
  }
  scr_promise_fulfill_ref(request->promise, sf_read_result(done, value, !done && request->buffered),
                          &scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_promise_release(request->promise);
  free(request);
}

static void sf_reader_reject_all(SfReader *r, ScrDyn *reason) {
  if (!r) return;
  SfReadRequest *request;
  while ((request = sf_reader_take_request(r)) != NULL) {
    if (request->sink) {
      request->sink->error(request->sink_ctx, reason);
      free(request);
      continue;
    }
    sf_reject_promise_reason(request->promise, reason);
    scr_promise_release(request->promise);
    free(request);
  }
}

static void sf_collector_append(SfCollector *c, const ScrBytes *bytes) {
  if (bytes->len == 0) return;
  if (sf_collector_over_limit(c, bytes->len)) {
    c->overflow = true;
    return;
  }
  if (c->len > SIZE_MAX - bytes->len) sf_oom();
  size_t need = c->len + bytes->len;
  if (need > c->cap) {
    size_t cap = c->cap ? c->cap : 4096;
    while (cap < need) {
      if (cap > SIZE_MAX / 2) {
        cap = need;
        break;
      }
      cap *= 2;
    }
    char *next = realloc(c->data, cap);
    if (!next) sf_oom();
    c->data = next;
    c->cap = cap;
  }
  scr_bytes_read(bytes, 0, c->data + c->len, bytes->len);
  c->len = need;
}

static void sf_collector_free(SfCollector *c) {
  /*
   * Body-mixin consumption acquires a reader that is never exposed or
   * released. Keep that lock after text()/json()/bytes() settles: Node
   * reports response.body.locked === true and rejects a later getReader(),
   * on both fulfillment and rejection.
   */
  scr_promise_release(c->promise);
  free(c->data);
  sf_headers_release(c->blob_headers);
  SfStream *held = c->held_stream;
  free(c);
  sf_stream_release(held);
}

static void sf_collector_drop(SfStream *s) {
  SfCollector *c = s->collector;
  if (!c) return;
  s->collector = NULL;
  sf_collector_free(c);
}

/*
 * The type blob() gives its payload. undici re-reads the response's
 * content-type header when the read settles: the header values are split on
 * commas outside quoted strings, each is parsed as a MIME type, the last one
 * that parses (and is not the wildcard type) wins, and the parsed type is
 * serialized again. So the essence comes back lowercased, whitespace outside
 * quoted values disappears, a quoted value keeps its bytes and is re-quoted
 * when it is not an HTTP token, and a value that does not parse is ignored.
 */
static bool sf_mime_ws(char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

static bool sf_mime_token_char(unsigned char c) {
  if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
      (c >= '0' && c <= '9'))
    return true;
  return c != 0 && strchr("!#$%&'*+-.^_|~", (int)c) != NULL;
}

static bool sf_mime_token_run(const char *s, size_t n) {
  if (n == 0) return false;
  for (size_t i = 0; i < n; i++)
    if (!sf_mime_token_char((unsigned char)s[i])) return false;
  return true;
}

/* HTTP quoted-string token code points: TAB, U+0020..U+007E, and
 * U+0080..U+00FF, the latter two bytes in UTF-8. */
static bool sf_mime_quoted_run(const char *s, size_t n) {
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)s[i];
    if (c == '\t' || (c >= 0x20 && c <= 0x7e)) continue;
    if ((c == 0xc2 || c == 0xc3) && i + 1 < n &&
        ((unsigned char)s[i + 1] & 0xc0) == 0x80) {
      i++;
      continue;
    }
    return false;
  }
  return true;
}

typedef struct {
  char *name;
  size_t name_len;
  char *value;
  size_t value_len;
} SfMimeParam;

/* A parsed MIME type: the essence and its parameters, the record
 * "parse a MIME type" answers. */
typedef struct {
  char *type;
  size_t type_len;
  char *subtype;
  size_t subtype_len;
  SfMimeParam *params;
  size_t count;
} SfMime;

static void sf_mime_free(SfMime *m) {
  free(m->type);
  free(m->subtype);
  for (size_t i = 0; i < m->count; i++) {
    free(m->params[i].name);
    free(m->params[i].value);
  }
  free(m->params);
  memset(m, 0, sizeof *m);
}

/* A lowercased copy of the bytes (+1). */
static char *sf_mime_lower(const char *s, size_t n) {
  char *out = malloc(n > 0 ? n : 1);
  if (!out) sf_oom();
  for (size_t i = 0; i < n; i++) {
    char c = s[i];
    out[i] = c >= 'A' && c <= 'Z' ? (char)(c - 'A' + 'a') : c;
  }
  return out;
}

static const SfMimeParam *sf_mime_param(const SfMime *m, const char *name,
                                        size_t name_len) {
  for (size_t i = 0; i < m->count; i++) {
    if (m->params[i].name_len == name_len &&
        memcmp(m->params[i].name, name, name_len) == 0)
      return &m->params[i];
  }
  return NULL;
}

static bool sf_mime_same_essence(const SfMime *a, const SfMime *b) {
  return a->type_len == b->type_len && a->subtype_len == b->subtype_len &&
         memcmp(a->type, b->type, a->type_len) == 0 &&
         memcmp(a->subtype, b->subtype, a->subtype_len) == 0;
}

/* Appends a parameter the value already borrowed (copied in). */
static void sf_mime_set_param(SfMime *m, const char *name, size_t name_len,
                              const char *value, size_t value_len) {
  SfMimeParam *grown = realloc(m->params, (m->count + 1) * sizeof *grown);
  if (!grown) sf_oom();
  m->params = grown;
  SfMimeParam *p = &m->params[m->count++];
  p->name = sf_mime_lower(name, name_len);
  p->name_len = name_len;
  p->value = malloc(value_len > 0 ? value_len : 1);
  if (!p->value) sf_oom();
  if (value_len) memcpy(p->value, value, value_len);
  p->value_len = value_len;
}

/* The parameter de-duplication set: open addressing keyed by the lowercased
 * name's hash, holding a parameter's index + 1 (0 is empty). The parser then
 * keeps its parameters in time linear in the header's length, rather than
 * scanning every parameter already kept for each new one. The hash is a
 * keyed PRF (below), so names chosen by whoever wrote the header cannot be
 * made to collide and turn a probe into that scan. */
typedef struct {
  size_t *slots;
  size_t cap;
} SfMimeSeen;

/* The set's hash is a keyed PRF (SipHash-1-3, below) with two random
 * per-thread words: a name crafted ahead of time cannot be made to land on
 * the names already kept, and the table index depends on the whole key
 * rather than on a few of its bits. The keys are drawn once per thread and
 * never leave the process. */
static void sf_mime_hash_keys(uint64_t *k0, uint64_t *k1) {
  static SCR_TL uint64_t keys[2];
  static SCR_TL bool drawn;
  if (!drawn) {
    arc4random_buf(keys, sizeof keys);
    drawn = true;
  }
  *k0 = keys[0];
  *k1 = keys[1];
}

static uint64_t sf_mime_rotl(uint64_t x, int b) { return (x << b) | (x >> (64 - b)); }

#define SF_MIME_SIPROUND \
  do { \
    v0 += v1; v1 = sf_mime_rotl(v1, 13); v1 ^= v0; v0 = sf_mime_rotl(v0, 32); \
    v2 += v3; v3 = sf_mime_rotl(v3, 16); v3 ^= v2; \
    v0 += v3; v3 = sf_mime_rotl(v3, 21); v3 ^= v0; \
    v2 += v1; v1 = sf_mime_rotl(v1, 17); v1 ^= v2; v2 = sf_mime_rotl(v2, 32); \
  } while (0)

static uint64_t sf_mime_name_hash(const char *name, size_t n) {
  uint64_t k0, k1;
  sf_mime_hash_keys(&k0, &k1);
  uint64_t v0 = 0x736f6d6570736575ull ^ k0;
  uint64_t v1 = 0x646f72616e646f6dull ^ k1;
  uint64_t v2 = 0x6c7967656e657261ull ^ k0;
  uint64_t v3 = 0x7465646279746573ull ^ k1;
  size_t i = 0;
  for (; i + 8 <= n; i += 8) {
    uint64_t m = 0;
    for (int j = 0; j < 8; j++) m |= (uint64_t)(unsigned char)name[i + j] << (8 * j);
    v3 ^= m;
    SF_MIME_SIPROUND;
    v0 ^= m;
  }
  uint64_t last = ((uint64_t)n & 0xff) << 56;
  for (size_t j = 0; i + j < n; j++)
    last |= (uint64_t)(unsigned char)name[i + j] << (8 * j);
  v3 ^= last;
  SF_MIME_SIPROUND;
  v0 ^= last;
  v2 ^= 0xff;
  SF_MIME_SIPROUND;
  SF_MIME_SIPROUND;
  SF_MIME_SIPROUND;
  return v0 ^ v1 ^ v2 ^ v3;
}

static void sf_mime_seen_put(SfMimeSeen *seen, const SfMimeParam *params,
                             size_t index) {
  size_t mask = seen->cap - 1;
  const SfMimeParam *p = &params[index];
  size_t at = (size_t)sf_mime_name_hash(p->name, p->name_len) & mask;
  while (seen->slots[at] != 0) at = (at + 1) & mask;
  seen->slots[at] = index + 1;
}

/* Room for one more name, rehashing the kept ones when the table would pass
 * half full (which also bounds a probe walk). */
static void sf_mime_seen_reserve(SfMimeSeen *seen, const SfMimeParam *params,
                                 size_t count) {
  if (seen->cap != 0 && (count + 1) * 2 <= seen->cap) return;
  size_t cap = seen->cap != 0 ? seen->cap * 2 : 16;
  while ((count + 1) * 2 > cap) cap *= 2;
  free(seen->slots);
  seen->slots = calloc(cap, sizeof *seen->slots);
  if (!seen->slots) sf_oom();
  seen->cap = cap;
  for (size_t i = 0; i < count; i++) sf_mime_seen_put(seen, params, i);
}

static bool sf_mime_seen_has(const SfMimeSeen *seen, const SfMimeParam *params,
                             const char *name, size_t name_len) {
  if (seen->cap == 0) return false;
  size_t mask = seen->cap - 1;
  size_t at = (size_t)sf_mime_name_hash(name, name_len) & mask;
  while (seen->slots[at] != 0) {
    const SfMimeParam *p = &params[seen->slots[at] - 1];
    if (p->name_len == name_len && memcmp(p->name, name, name_len) == 0)
      return true;
    at = (at + 1) & mask;
  }
  return false;
}

/* "parse a MIME type": false when the value does not parse. */
static bool sf_mime_parse(const ScrStr *input, SfMime *out) {
  memset(out, 0, sizeof *out);
  const char *s = input->data;
  size_t n = input->len, pos = 0;
  while (pos < n && sf_mime_ws(s[pos])) pos++;
  while (n > pos && sf_mime_ws(s[n - 1])) n--;

  size_t type_start = pos;
  while (pos < n && s[pos] != '/') pos++;
  size_t type_len = pos - type_start;
  if (!sf_mime_token_run(s + type_start, type_len)) return false;
  if (pos >= n) return false;
  pos++; /* '/' */
  size_t sub_start = pos;
  while (pos < n && s[pos] != ';') pos++;
  size_t sub_end = pos;
  while (sub_end > sub_start && sf_mime_ws(s[sub_end - 1])) sub_end--;
  size_t sub_len = sub_end - sub_start;
  if (!sf_mime_token_run(s + sub_start, sub_len)) return false;

  SfMimeParam *params = NULL;
  size_t count = 0;
  size_t params_cap = 0;
  SfMimeSeen seen = {NULL, 0};

  while (pos < n) {
    pos++; /* ';' */
    while (pos < n && sf_mime_ws(s[pos])) pos++;
    size_t name_start = pos;
    while (pos < n && s[pos] != ';' && s[pos] != '=') pos++;
    size_t name_len = pos - name_start;
    if (pos < n) {
      if (s[pos] == ';') continue;
      pos++; /* '=' */
    }
    if (pos >= n) break;
    char *value = NULL;
    size_t value_len = 0;
    if (s[pos] == '"') {
      /* Grow with the value instead of reserving the rest of the header:
       * a header with many quoted parameters must cost its own length, not
       * a suffix-sized allocation per parameter. */
      size_t cap = 16;
      char *buf = malloc(cap);
      if (!buf) sf_oom();
      pos++; /* opening quote */
      while (pos < n) {
        char c = s[pos];
        if (c == '"') {
          pos++;
          break;
        }
        if (value_len == cap) {
          size_t next = cap > (SIZE_MAX / 2) ? SIZE_MAX : cap * 2;
          if (next <= cap) sf_oom();
          char *grown = realloc(buf, next);
          if (!grown) sf_oom();
          buf = grown;
          cap = next;
        }
        if (c == '\\') {
          pos++;
          if (pos >= n) {
            buf[value_len++] = '\\';
            break;
          }
          buf[value_len++] = s[pos++];
          continue;
        }
        buf[value_len++] = s[pos++];
      }
      value = buf;
      while (pos < n && s[pos] != ';') pos++;
    } else {
      size_t start = pos;
      while (pos < n && s[pos] != ';') pos++;
      size_t end = pos;
      while (end > start && sf_mime_ws(s[end - 1])) end--;
      if (end == start) continue;
      value = malloc(end - start);
      if (!value) sf_oom();
      memcpy(value, s + start, end - start);
      value_len = end - start;
    }
    bool keep = name_len > 0 && sf_mime_token_run(s + name_start, name_len) &&
                (value_len == 0 || sf_mime_quoted_run(value, value_len));
    char *name = NULL;
    if (keep) {
      name = malloc(name_len);
      if (!name) sf_oom();
      for (size_t i = 0; i < name_len; i++) {
        char c = s[name_start + i];
        name[i] = c >= 'A' && c <= 'Z' ? (char)(c - 'A' + 'a') : c;
      }
      /* The first value of a name wins. */
      sf_mime_seen_reserve(&seen, params, count);
      if (sf_mime_seen_has(&seen, params, name, name_len)) keep = false;
    }
    if (keep) {
      if (count == params_cap) {
        /* Geometric growth: appending is amortized constant, so the whole
         * parameter list costs its own length. */
        size_t next = params_cap != 0 ? params_cap * 2 : 8;
        SfMimeParam *grown = realloc(params, next * sizeof *grown);
        if (!grown) sf_oom();
        params = grown;
        params_cap = next;
      }
      params[count].name = name;
      params[count].name_len = name_len;
      params[count].value = value;
      params[count].value_len = value_len;
      sf_mime_seen_put(&seen, params, count);
      count++;
    } else {
      free(value);
      free(name);
    }
  }

  free(seen.slots);

  out->type = sf_mime_lower(s + type_start, type_len);
  out->type_len = type_len;
  out->subtype = sf_mime_lower(s + sub_start, sub_len);
  out->subtype_len = sub_len;
  out->params = params;
  out->count = count;
  return true;
}

/* "serialize a MIME type" (+1). */
static ScrStr *sf_mime_serialize(const SfMime *m) {
  size_t out_len = m->type_len + 1 + m->subtype_len;
  for (size_t i = 0; i < m->count; i++) {
    const SfMimeParam *p = &m->params[i];
    out_len += 1 + p->name_len + 1;
    if (p->value_len > 0 && sf_mime_token_run(p->value, p->value_len))
      out_len += p->value_len;
    else
      out_len += 2 + 2 * p->value_len;
  }
  char *out = malloc(out_len > 0 ? out_len : 1);
  if (!out) sf_oom();
  size_t at = 0;
  memcpy(out, m->type, m->type_len);
  at += m->type_len;
  out[at++] = '/';
  memcpy(out + at, m->subtype, m->subtype_len);
  at += m->subtype_len;
  for (size_t i = 0; i < m->count; i++) {
    const SfMimeParam *p = &m->params[i];
    out[at++] = ';';
    memcpy(out + at, p->name, p->name_len);
    at += p->name_len;
    out[at++] = '=';
    if (p->value_len > 0 && sf_mime_token_run(p->value, p->value_len)) {
      memcpy(out + at, p->value, p->value_len);
      at += p->value_len;
    } else {
      out[at++] = '"';
      for (size_t j = 0; j < p->value_len; j++) {
        char c = p->value[j];
        if (c == '"' || c == '\\') out[at++] = '\\';
        out[at++] = c;
      }
      out[at++] = '"';
    }
  }
  ScrStr *serialized = scr_str_new(out, at);
  free(out);
  return serialized;
}

/* The content-type header's values split on commas outside quoted strings
 * (+1 each into the answer), keeping the last that parses and is not the
 * wildcard type. A value with the essence of the one before it that names
 * no charset inherits that value's charset, as extractMimeType does. */
static ScrStr *sf_mime_extract(const ScrStr *joined) {
  const char *s = joined->data;
  size_t n = joined->len, pos = 0, tlen = 0;
  char *tmp = malloc(n > 0 ? n : 1);
  if (!tmp) sf_oom();
  SfMime chosen;
  memset(&chosen, 0, sizeof chosen);
  bool have = false;
  /* The essence's charset, kept from the value that last changed the
   * essence (a same-essence value's own charset does not update it). */
  char *essence_charset = NULL;
  size_t essence_charset_len = 0;
  bool essence_charset_present = false;
  for (;;) {
    while (pos < n && s[pos] != '"' && s[pos] != ',') tmp[tlen++] = s[pos++];
    bool at_end = pos >= n;
    if (!at_end) {
      if (s[pos] == '"') {
        size_t quote = pos++;
        while (pos < n) {
          char c = s[pos++];
          if (c == '\\') {
            if (pos < n) pos++;
          } else if (c == '"') {
            break;
          }
        }
        memcpy(tmp + tlen, s + quote, pos - quote);
        tlen += pos - quote;
        if (pos < n) continue;
      } else {
        pos++; /* ',' */
      }
    }
    ScrStr *value = scr_str_new(tmp, tlen);
    SfMime parsed;
    if (sf_mime_parse(value, &parsed)) {
      bool wildcard = parsed.type_len == 1 && parsed.type[0] == '*' &&
                      parsed.subtype_len == 1 && parsed.subtype[0] == '*';
      if (!wildcard) {
        if (!have || !sf_mime_same_essence(&parsed, &chosen)) {
          free(essence_charset);
          essence_charset = NULL;
          essence_charset_len = 0;
          essence_charset_present = false;
          const SfMimeParam *charset = sf_mime_param(&parsed, "charset", 7);
          if (charset) {
            essence_charset = malloc(charset->value_len > 0 ? charset->value_len : 1);
            if (!essence_charset) sf_oom();
            if (charset->value_len)
              memcpy(essence_charset, charset->value, charset->value_len);
            essence_charset_len = charset->value_len;
            essence_charset_present = true;
          }
        }
        if (have) sf_mime_free(&chosen);
        chosen = parsed;
        have = true;
      } else {
        sf_mime_free(&parsed);
      }
    }
    scr_str_release(value);
    if (at_end) break;
    tlen = 0;
  }
  free(tmp);
  /* The chosen value inherits the essence's charset once, here: copying it
   * into every intermediate same-essence value instead would cost one
   * charset-length copy per entry, which is quadratic for one long charset
   * beside many short entries. */
  if (have && essence_charset_present && !sf_mime_param(&chosen, "charset", 7)) {
    sf_mime_set_param(&chosen, "charset", 7, essence_charset, essence_charset_len);
  }
  free(essence_charset);
  if (!have) return NULL;
  ScrStr *serialized = sf_mime_serialize(&chosen);
  sf_mime_free(&chosen);
  return serialized;
}

static ScrStr *sf_headers_get_value(SfHeaders *h, const ScrStr *name);

/* The type blob() answers with (+1), NULL when the response has none. */
static ScrStr *sf_response_blob_type(SfHeaders *h) {
  ScrStr *name = scr_str_new("content-type", 12);
  ScrStr *joined = sf_headers_get_value(h, name);
  scr_str_release(name);
  if (!joined) return NULL;
  ScrStr *type = sf_mime_extract(joined);
  scr_str_release(joined);
  return type;
}

/* blob() builds its Blob in the blob unit. The reference is weak so a
 * fetch program that never reads a body as a Blob links no blob unit —
 * the sanitized runtime has no section collection to drop an unused strong
 * reference. */
extern ScrDyn *scr_blob_new(ScrDyn *args) __attribute__((weak));

/* new Blob([bytes], { type }) (+1): the Response.blob() payload, whose
 * type is the serialized MIME type of the content type ("" when there is
 * none, since Blob clears a non-ASCII type of its own). */
static ScrDyn *sf_blob_value(ScrBytes *bytes, ScrStr *type) {
  ScrDyn *list = scr_dyn_new_arr();
  scr_dyn_arr_push(list, scr_dyn_new_bytes(bytes));
  ScrDyn *args = scr_dyn_new_arr();
  scr_dyn_arr_push(args, list);
  if (type != NULL) {
    ScrDyn *options = scr_dyn_new_obj();
    scr_dyn_obj_set(options, "type", 4, scr_dyn_new_str(type));
    scr_dyn_arr_push(args, options);
  }
  if (scr_blob_new == NULL) {
    scr_dyn_release(args);
    sf_type_error("Blob is not available in this build");
    return NULL;
  }
  ScrDyn *blob = scr_blob_new(args);
  scr_dyn_release(args);
  return blob;
}

static void sf_collector_settle_react(void *ctx, ScrPromise *settled) {
  (void)settled;
  SfCollector *c = ctx;
  ScrDyn *value = NULL;
  if (c->overflow) {
    scr_promise_fulfill_ref(c->promise, scr_dyn_new_null(), &scr_dyn_retain_v,
                            &scr_dyn_release_v, NULL);
    return;
  }
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)c->len);
  if (c->len) memcpy(bytes->data, c->data, c->len);
  if (c->mode == SF_COLLECT_JSON) {
    ScrStr *text = scr_text_decode(bytes);
    value = scr_json_parse(text);
    scr_str_release(text);
  } else if (c->mode == SF_COLLECT_TEXT) {
    ScrStr *text = scr_text_decode(bytes);
    value = scr_dyn_new_str(text);
    scr_str_release(text);
  } else if (c->mode == SF_COLLECT_ARRAY_BUFFER) {
    value = scr_array_buffer_from_bytes(bytes);
  } else if (c->mode == SF_COLLECT_BLOB) {
    /* The type is the header's value at the settle: a Content-Type set
     * after the call applies, as Node's reader re-reads the header. */
    ScrStr *type = c->blob_headers ? sf_response_blob_type(c->blob_headers) : NULL;
    value = sf_blob_value(bytes, type);
    scr_str_release(type);
  } else {
    value = scr_dyn_new_bytes(bytes);
  }
  scr_bytes_release(bytes);
  if (scr_exc_pending()) {
    scr_dyn_release(value);
    scr_promise_reject_pending(c->promise);
  } else {
    scr_promise_fulfill_ref(c->promise, value, &scr_dyn_retain_v,
                            &scr_dyn_release_v, NULL);
  }
  /* The reaction's drop, which runs right after these steps, frees the
   * collector. */
}

static void sf_collector_settle_drop(void *ctx) {
  sf_collector_free((SfCollector *)ctx);
}

static const ScrPromiseReaction sf_collector_settle = {
    sf_collector_settle_react, sf_collector_settle_drop};

/* Gives a streaming read's reader back, so its body ends unlocked. */
static void sf_collector_release_reader(SfStream *s) {
  s->internal_lock = false;
#ifdef SCR_HANDLE_CLASSES
  if (s->web_reader) {
    ScrDyn *released =
        scr_dyn_invoke(s->web_reader, "releaseLock", NULL, 0, "ReadableStreamDefaultReader.releaseLock");
    scr_dyn_release(released);
    if (scr_exc_pending()) scr_exc_clear();
  }
#endif
}

/* A streaming WebAssembly read takes the body's reader and gives it back when
 * it settles, as the reader loop Node's wasm_web_api runs leaves it; every
 * other collection keeps its lock, as Node's body mixin does. */
static void sf_collector_unlock(SfStream *s) {
  SfCollector *c = s->collector;
  if (!c || c->mode != SF_COLLECT_WASM) return;
  sf_collector_release_reader(s);
}

/* A body reader awaits the body's stream before it builds its value, so a
 * read settles one microtask after the body's last chunk, and a blob()
 * reads the Content-Type at that settle. The completion job runs there;
 * the queue is FIFO, so reads keep the order their bodies completed in. */
static void sf_collector_finish(SfStream *s) {
  SfCollector *c = s->collector;
  if (!c) return;
  sf_collector_unlock(s);
  s->collector = NULL;
  ScrPromise *hop = scr_promise_new();
  scr_promise_fulfill_void(hop);
  scr_promise_react(hop, &sf_collector_settle, c);
  scr_promise_release(hop);
}

static void sf_collector_reject(SfStream *s, ScrDyn *reason) {
  if (!s->collector) return;
  sf_collector_unlock(s);
  sf_reject_promise_reason(s->collector->promise, reason);
  sf_collector_drop(s);
}

static void sf_stream_request_flush(SfStream *s);
static void sf_transfer_stream_error(SfTransfer *t, ScrDyn *reason);
static void sf_settle(SfTransfer *t);
static SfTransfer *sf_retain(SfTransfer *t);
static void sf_release(SfTransfer *t);
static void sf_inflate_resume(SfTransfer *t);
static void sf_stream_pull(SfStream *s);
static void sf_stream_schedule_initial_pull(SfStream *s);
static ScrPromise *sf_stream_cancel(SfStream *s, ScrDyn *reason, bool through_reader);

/* An abandoned body whose cancellation is still running: the read settles
 * once the cancellation does, as the iterator Node's wasm_web_api runs awaits
 * it, and keeps the error the read failed with whatever `cancel` answers. */
typedef struct SfAbandonWait {
  SfStream *stream;
  ScrPromise *result;
  ScrDyn *reason;
  bool overflow;
} SfAbandonWait;

static void sf_abandon_settle(void *ctx, ScrPromise *settled) {
  (void)settled;
  SfAbandonWait *w = ctx;
  sf_stream_drop_chunks(w->stream);
  if (w->overflow) {
    scr_promise_fulfill_ref(w->result, scr_dyn_new_null(), &scr_dyn_retain_v,
                            &scr_dyn_release_v, NULL);
  } else if (w->reason) {
    sf_reject_promise_reason(w->result, w->reason);
  } else {
    scr_promise_reject_pending(w->result);
  }
}

static void sf_abandon_release(void *ctx) {
  SfAbandonWait *w = ctx;
  sf_stream_release(w->stream);
  scr_promise_release(w->result);
  scr_dyn_release(w->reason);
  free(w);
}

static const ScrPromiseReaction sf_abandon_settle_reaction = {
    sf_abandon_settle, sf_abandon_release};

/* Ends a streaming read that gives up on an open body: the source is
 * cancelled while its reader is still attached, the reader is given back at
 * once, and the read settles once the cancellation ends, so a producer the
 * program holds is told nothing more is read and the body ends used and
 * unlocked, as the iterator Node's wasm_web_api cancels and releases it.
 * `overflow` fulfills the read with null (a body past the byte budget);
 * otherwise it rejects with `reason`, NULL taking the pending exception. */
static void sf_collector_abandon(SfStream *s, bool overflow, ScrDyn *reason) {
  SfCollector *c = s->collector;
  if (!c) return;
  bool wasm = c->mode == SF_COLLECT_WASM;
  ScrPromise *promise = scr_promise_retain(c->promise);
  sf_collector_drop(s);
  if (wasm) {
    ScrPromise *canceled = sf_stream_cancel(s, NULL, true);
    SfAbandonWait *w = calloc(1, sizeof *w);
    if (!w) sf_oom();
    w->stream = sf_stream_retain(s);
    w->result = promise;
    w->reason = reason ? scr_dyn_retain(reason) : NULL;
    w->overflow = overflow;
    scr_promise_react(canceled, &sf_abandon_settle_reaction, w);
    scr_promise_release(canceled);
    sf_collector_release_reader(s);
    return;
  }
  sf_stream_drop_chunks(s);
  if (overflow) {
    scr_promise_fulfill_ref(promise, scr_dyn_new_null(), &scr_dyn_retain_v,
                            &scr_dyn_release_v, NULL);
  } else if (reason) {
    sf_reject_promise_reason(promise, reason);
  } else {
    scr_promise_reject_pending(promise);
  }
  scr_promise_release(promise);
}

/*
 * A default ReadableStream has a one-chunk high-water mark. Apply that
 * bound to the transport itself: pausing the IncomingMessage only moves
 * bytes into its parser-side buffer, while pausing the socket leaves them
 * in the kernel/TCP window. resume() merely re-arms the poller, so calling
 * it while satisfying a read never re-enters this stack.
 */
static void sf_response_pause_if_full(SfStream *s) {
  SfTransfer *t = s->response_owner;
  if (s->discarded || !t || t->done || t->response_paused ||
      !t->response_socket ||
      s->queued < 1) {
    return;
  }
  t->response_paused = true;
  scr_net_sock_release(scr_net_sock_pause(t->response_socket));
}

static void sf_response_resume_if_ready(SfStream *s) {
  SfTransfer *t = s->response_owner;
  if (!t || t->done || s->queued >= 1 || s->close_requested || s->closed ||
      s->error || t->inflate_draining) {
    return;
  }
  /* Compressed input or decoder output still buffered drains on demand:
   * while the socket is paused, and after 'end', when the transfer no
   * longer holds the socket and no more data arrives. */
  if (t->inflating && (t->inflate_pending || t->inflate_needs_drain) &&
      (t->response_paused || t->response_ended)) {
    sf_inflate_resume(t);
    return;
  }
  if (!t->response_paused || !t->response_socket) return;
  t->response_paused = false;
  scr_net_sock_release(scr_net_sock_resume(t->response_socket));
}

static void sf_stream_finish_close(SfStream *s) {
  if (!s->close_requested || s->head || s->closed || s->error) return;
  s->closed = true;
  sf_stream_drop_source_callbacks(s, true);
  if (s->reader) scr_promise_fulfill_void(s->reader->closed);
}

static void sf_stream_drain(SfStream *s) {
  if (s->request_owner) {
    sf_stream_request_flush(s);
    return;
  }
  if (s->request_discarding) {
    /* Fetch keeps a reader attached to an upload body after aborting the
     * transfer. Its chunks are no longer written, but demand continues
     * until the source closes/errors; notably, source.cancel is not run. */
    sf_stream_drop_chunks(s);
    sf_stream_finish_close(s);
    return;
  }
  if (s->collector) {
    while (s->head) {
      SfChunk *c = s->head;
      s->head = c->next;
      if (!s->head) s->tail = NULL;
      s->queued--;
#ifdef SCR_HANDLE_CLASSES
      ScrBytes *bytes = NULL;
      if (s->collector->mode == SF_COLLECT_WASM) {
        bytes = sf_wasm_chunk_bytes(s->collector, c->value, &s->collector->overflow);
      } else if (s->u8_chunks && !scr_dyn_bytes_is(c->value, SCR_BYTES_U8)) {
        /* A body read from a JavaScript ReadableStream, or from a clone or
         * tee branch of one, takes Uint8Array chunks only, as Node's body
         * mixin does. */
        sf_type_error("Received non-Uint8Array chunk");
      } else {
        bytes = sf_chunk_bytes(c->value);
      }
#else
      ScrBytes *bytes = s->collector->mode == SF_COLLECT_WASM
                            ? sf_wasm_chunk_bytes(s->collector, c->value, &s->collector->overflow)
                            : sf_chunk_bytes(c->value);
#endif
      if (!bytes && !s->collector->overflow) {
        ScrCaught *caught = scr_exc_pending() ? scr_exc_take() : NULL;
        ScrDyn *reason = caught ? scr_caught_to_dyn(caught) : NULL;
        sf_chunk_release(c);
        sf_collector_abandon(s, false, reason);
        scr_dyn_release(reason);
        scr_caught_release(caught);
        return;
      }
      sf_chunk_release(c);
      if (s->collector->overflow) {
        sf_collector_abandon(s, true, NULL);
        return;
      }
      sf_collector_append(s->collector, bytes);
      scr_bytes_release(bytes);
    }
    sf_stream_finish_close(s);
    sf_response_resume_if_ready(s);
    if (s->error) sf_collector_reject(s, s->error);
    else if (s->closed) sf_collector_finish(s);
    return;
  }
  if (s->reader) {
    bool dequeued = false;
    while (s->reader->pending_head && s->head) {
      SfChunk *c = s->head;
      s->head = c->next;
      if (!s->head) s->tail = NULL;
      s->queued--;
      dequeued = true;
      sf_reader_fulfill_one(s->reader, false, c->value);
      sf_chunk_release(c);
    }
    sf_stream_finish_close(s);
    if (s->error) {
      sf_reader_reject_all(s->reader, s->error);
    } else if (s->closed) {
      while (s->reader->pending_head) {
        sf_reader_fulfill_one(s->reader, true, NULL);
      }
    }
    /* Consuming the last queued chunk raises desiredSize above zero even
     * when no read request remains. That transition is fresh demand and
     * must replenish the queue up to its default high-water mark. */
    if (dequeued && !s->enqueue_draining && !s->head &&
        !s->close_requested && !s->closed && !s->error) {
      sf_stream_pull(s);
    }
    sf_response_resume_if_ready(s);
    sf_response_discard_if_unobserved(s);
    return;
  }
  sf_stream_finish_close(s);
  sf_response_resume_if_ready(s);
}

static void sf_stream_enqueue_value(SfStream *s, ScrDyn *value) {
  if (s->close_requested || s->closed || s->error) {
    sf_type_error("Invalid state: the ReadableStream is already closed");
    return;
  }
  SfChunk *c = calloc(1, sizeof *c);
  if (!c) sf_oom();
  ScrDyn *stored = value;
  if (value->kind == SCR_DYN_TYPED_REF) {
    for (SfTypedRef **at = &s->typed_refs; *at;) {
      SfTypedRef *ref = *at;
      /* A typed ReadableStream.from(array) retains the source array for the
       * stream's lifetime, so a source object can recur after an arbitrary
       * number of pulls and must still denote the same JS object. Keep its
       * capsule as long as that source is live. Callback-fed streams have no
       * such bounded owner; drop an otherwise-unobserved capsule there so a
       * long-running producer does not retain every object it ever emitted. */
      if (!s->from_array && ref->value->rc == 1) {
        *at = ref->next;
        scr_dyn_release(ref->value);
        free(ref);
        continue;
      }
      if (scr_dyn_strict_eq(ref->value, value)) {
        stored = ref->value;
        break;
      }
      at = &ref->next;
    }
    if (stored == value) {
      SfTypedRef *ref = malloc(sizeof *ref);
      if (!ref) sf_oom();
      ref->value = scr_dyn_retain(value);
      ref->next = s->typed_refs;
      s->typed_refs = ref;
    }
  }
  c->value = scr_dyn_retain(stored);
  if (s->tail) s->tail->next = c;
  else s->head = c;
  s->tail = c;
  s->queued++;
  bool was_enqueue_draining = s->enqueue_draining;
  s->enqueue_draining = true;
  sf_stream_drain(s);
  s->enqueue_draining = was_enqueue_draining;
  /* Enqueue is the event that can create fresh demand after a deferred
   * pull. Merely having a waiting reader/request is not: looping on that
   * state re-enters pull synchronously and starves timers. */
  if (
    s->started &&
    !s->close_requested &&
    !s->closed &&
    !s->error &&
    (s->request_owner || s->request_discarding ||
     (s->reader && s->reader->pending_head) || !s->head)
  ) {
    sf_stream_pull(s);
  }
  sf_response_pause_if_full(s);
}

static void sf_stream_enqueue_bytes(SfStream *s, ScrBytes *bytes) {
  ScrDyn *value = scr_dyn_new_bytes(bytes);
  sf_stream_enqueue_value(s, value);
  scr_dyn_release(value);
}

static void sf_stream_close(SfStream *s) {
  if (s->close_requested || s->closed || s->error) return;
  s->close_requested = true;
  /* pull can never run again once close is requested. Keep cancel until
   * the queued tail drains because cancel() may still invoke it. */
  sf_stream_drop_source_callbacks(s, false);
  sf_stream_drain(s);
  sf_stream_finish_close(s);
}

static void sf_stream_error(SfStream *s, ScrDyn *reason) {
  if (s->closed || s->error) return;
  s->error = scr_dyn_retain(reason);
  sf_stream_drop_chunks(s);
  sf_stream_drain(s);
  if (s->reader) {
    sf_reject_promise_reason(s->reader->closed, reason);
  }
  if (s->error_watch) s->error_watch(s->error_watch_ctx, reason);
  if (s->request_owner) {
    sf_transfer_stream_error(s->request_owner, reason);
  }
  sf_stream_drop_source_callbacks(s, true);
}

/* Web Streams adopts promise-like results from start/pull/cancel through
 * PromiseResolve, not merely native Promise instances. Keep that adoption
 * local to this surface: the checked-dynamic language intentionally does
 * not otherwise assimilate arbitrary objects carrying a `then` member. */
static SfThenState *sf_then_state_retain(SfThenState *state) {
  state->rc++;
  return state;
}

static void sf_then_state_release(SfThenState *state) {
  if (--state->rc > 0) return;
  scr_promise_release(state->promise);
  free(state);
}

static void *sf_then_state_retain_v(void *ptr) {
  return sf_then_state_retain((SfThenState *)ptr);
}

static void sf_then_state_release_v(void *ptr) {
  sf_then_state_release((SfThenState *)ptr);
}

static ScrBox *sf_then_state_box(SfThenState *state) {
  ScrBox *box = scr_box_new_obj(
      &sf_then_state_retain_v, &sf_then_state_release_v, NULL);
  scr_box_set_ref(box, sf_then_state_retain(state));
  return box;
}

static void sf_then_adopt(ScrPromise *target, ScrDyn *value);

static ScrDyn *sf_then_resolve_thunk(
    ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  SfThenState *state = (SfThenState *)scr_box_get_ref(cb->caps[0]);
  if (!state->called) {
    state->called = true;
    sf_then_adopt(
        state->promise, argc ? args[0] : scr_dyn_undefined());
  }
  sf_then_state_release(state);
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *sf_then_reject_thunk(
    ScrClosure *cb, ScrDyn *const *args, size_t argc) {
  SfThenState *state = (SfThenState *)scr_box_get_ref(cb->caps[0]);
  if (!state->called) {
    state->called = true;
    sf_reject_promise_reason(
        state->promise, argc ? args[0] : scr_dyn_undefined());
  }
  sf_then_state_release(state);
  return scr_dyn_retain(scr_dyn_undefined());
}

static void sf_then_call_task(ScrClosure *cb) {
  SfThenState *state = (SfThenState *)scr_box_get_ref(cb->caps[0]);
  ScrDyn *thenable = (ScrDyn *)scr_box_get_ref(cb->caps[1]);
  ScrDyn *then_fn = (ScrDyn *)scr_box_get_ref(cb->caps[2]);

  ScrClosure *resolve_cb =
      scr_closure_new((void *)&sf_then_resolve_thunk, 1);
  resolve_cb->caps[0] = sf_then_state_box(state);
  ScrDyn *resolve = scr_dyn_new_func(
      resolve_cb, &sf_then_resolve_thunk, 1, "(value)", "resolve");

  ScrClosure *reject_cb =
      scr_closure_new((void *)&sf_then_reject_thunk, 1);
  reject_cb->caps[0] = sf_then_state_box(state);
  ScrDyn *reject = scr_dyn_new_func(
      reject_cb, &sf_then_reject_thunk, 1, "(reason)", "reject");

  ScrDyn *args[2] = {resolve, reject};
  scr_dyn_this_push_dyn(thenable);
  ScrDyn *result =
      scr_dyn_call(then_fn, args, 2, "thenable.then");
  scr_dyn_this_pop();
  if (result) {
    scr_dyn_release(result);
  } else if (!state->called) {
    state->called = true;
    scr_promise_reject_pending(state->promise);
  } else {
    /* A throw after either resolving function ran is ignored. */
    scr_exc_clear();
  }

  scr_dyn_release(resolve);
  scr_dyn_release(reject);
  scr_dyn_release(then_fn);
  scr_dyn_release(thenable);
  sf_then_state_release(state);
}

static void sf_then_schedule(
    ScrPromise *target, ScrDyn *thenable, ScrDyn *then_fn) {
  SfThenState *state = calloc(1, sizeof *state);
  if (!state) sf_oom();
  state->rc = 1;
  state->promise = scr_promise_retain(target);

  ScrClosure *task =
      scr_closure_new((void *)&sf_then_call_task, 3);
  task->caps[0] = sf_then_state_box(state);
  task->caps[1] =
      scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_box_set_ref(task->caps[1], scr_dyn_retain(thenable));
  task->caps[2] =
      scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_box_set_ref(task->caps[2], scr_dyn_retain(then_fn));
  sf_then_state_release(state);
  scr_queue_microtask(task);
}

/* Resolves `target` with a stream callback's result, as a promise's
 * resolve function does. A record or array result of a compiled closure
 * crosses the dynamic boundary as a live typed-reference capsule (see
 * scr_dyn_thenable_function), so the thenable stance is the resolution
 * procedure's rather than "a plain object with a then method". */
static void sf_then_adopt(ScrPromise *target, ScrDyn *value) {
  if (value->kind == SCR_DYN_PROMISE) {
    scr_promise_race_add(
        target, value->v.promise, &scr_promise_adapt_copy);
    return;
  }
  ScrDyn *then_fn = scr_dyn_thenable_function(value, NULL);
  if (scr_exc_pending()) {
    scr_promise_reject_pending(target);
    return;
  }
  if (then_fn) {
    sf_then_schedule(target, value, then_fn);
    scr_dyn_release(then_fn);
    return;
  }
  scr_promise_fulfill_ref(
      target, scr_dyn_retain(value), &scr_dyn_retain_v,
      &scr_dyn_release_v, NULL);
}

/* +1 when the callback result must be awaited; NULL for a plain value. A
 * throwing `then` read answers a rejected promise exactly as the await
 * would reject. */
static ScrPromise *sf_stream_callback_promise(ScrDyn *value) {
  if (value->kind == SCR_DYN_PROMISE) {
    return scr_promise_retain(value->v.promise);
  }
  ScrDyn *then_fn = scr_dyn_thenable_function(value, NULL);
  if (scr_exc_pending()) {
    ScrPromise *rejected = scr_promise_new();
    scr_promise_reject_pending(rejected);
    return rejected;
  }
  if (!then_fn) return NULL;
  ScrPromise *promise = scr_promise_new();
  sf_then_schedule(promise, value, then_fn);
  scr_dyn_release(then_fn);
  return promise;
}

static void sf_stream_pull_wait_entry(ScrFiber *self, void *arg) {
  (void)self;
  SfPullWait *wait = arg;
  SfStream *s = wait->stream;
  ScrDyn *value = scr_await_dyn(wait->promise);
  bool rejected = scr_exc_pending();
  ScrCaught *caught = rejected ? scr_exc_take() : NULL;
  scr_dyn_release(value);
  scr_promise_release(wait->promise);
  free(wait);

  s->pulling = false;
  if (rejected) {
    s->pull_again = false;
    ScrDyn *reason = scr_caught_to_dyn(caught);
    sf_stream_error(s, reason);
    scr_dyn_release(reason);
  } else {
    bool again = s->pull_again;
    s->pull_again = false;
    if (again && !s->close_requested && !s->closed && !s->error) {
      sf_stream_pull(s);
    }
  }
  scr_caught_release(caught);
  sf_stream_release(s);
}

static void sf_stream_start_wait_entry(ScrFiber *self, void *arg) {
  (void)self;
  SfStartWait *wait = arg;
  SfStream *s = wait->stream;
  ScrDyn *value = scr_await_dyn(wait->promise);
  bool rejected = scr_exc_pending();
  ScrCaught *caught = rejected ? scr_exc_take() : NULL;
  scr_dyn_release(value);
  scr_promise_release(wait->promise);
  free(wait);

  if (rejected) {
    ScrDyn *reason = scr_caught_to_dyn(caught);
    sf_stream_error(s, reason);
    scr_dyn_release(reason);
  } else {
    s->started = true;
    sf_stream_drain(s);
    if (!s->close_requested && !s->closed && !s->error &&
        s->queued == 0) {
      sf_stream_pull(s);
      sf_stream_drain(s);
    }
  }
  scr_caught_release(caught);
  sf_stream_release(s);
}

static ScrDyn *sf_controller_box(SfStream *s) {
  return scr_dyn_new_handle(s, SCR_DYNH_WEB_CONTROLLER);
}

static bool sf_stream_has_from_source(const SfStream *s) {
#ifdef SCR_HANDLE_CLASSES
  if (s->web_reader) return true;
#endif
  return s->from_dyn || s->from_array || s->from_bytes || s->from_string;
}

/* A Response, Request or fetch body of a ReadableStream: the fetch unit's
 * own streams, and in the build that programs with JavaScript web streams
 * link (SCR_HANDLE_CLASSES), theirs. */
static bool sf_is_stream_body(const ScrDyn *body) {
  if (body->kind != SCR_DYN_HANDLE) return false;
#ifdef SCR_HANDLE_CLASSES
  if (body->v.handle.tag == SCR_DYNH_WS_READABLE) return true;
#endif
  return body->v.handle.tag == SCR_DYNH_WEB_STREAM;
}

#ifdef SCR_HANDLE_CLASSES
static void sf_stream_schedule_pull_complete(SfStream *s);

/* The web stream reader's answer to one pull. */
static void sf_web_chunk(void *ctx, ScrDyn *chunk) {
  SfStream *s = ctx;
  if (!s->close_requested && !s->closed && !s->error) {
    sf_stream_enqueue_value(s, chunk);
    sf_stream_drain(s);
  }
  sf_stream_schedule_pull_complete(s);
  sf_stream_release(s);
}

static void sf_web_close(void *ctx) {
  SfStream *s = ctx;
  s->pulling = false;
  sf_stream_close(s);
  sf_stream_release(s);
}

static void sf_web_error(void *ctx, ScrDyn *reason) {
  SfStream *s = ctx;
  s->pulling = false;
  sf_stream_error(s, reason ? reason : scr_dyn_undefined());
  sf_stream_release(s);
}

static const ScrFetchReadSink sf_web_sink = {sf_web_chunk, sf_web_close, sf_web_error};

static void sf_stream_pull_from_web(SfStream *s) {
  s->pulling = true;
  sf_stream_retain(s);
  if (!scr_web_stream_bridge->reader_read_into(s->web_reader, &sf_web_sink, s)) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *reason = scr_caught_to_dyn(caught);
    scr_caught_release(caught);
    sf_web_error(s, reason);
    scr_dyn_release(reason);
  }
}

/* A body from a checked-dynamic web ReadableStream (borrowed): a native
 * stream that reads it (+1 handle), or NULL with the TypeError pending
 * for one that is locked or disturbed. */
static ScrDyn *sf_web_body(const ScrDyn *body) {
  if (!scr_web_stream_bridge || scr_web_stream_bridge->unusable(body)) {
    sf_type_error("Response body object should not be disturbed or locked");
    return NULL;
  }
  ScrDyn *reader = scr_dyn_invoke((ScrDyn *)body, "getReader", NULL, 0, "ReadableStream.getReader");
  if (!reader) return NULL;
  SfStream *s = sf_stream_new_native();
  s->web_reader = reader;
  s->u8_chunks = true;
  sf_stream_schedule_initial_pull(s);
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_WEB_STREAM);
  sf_stream_release(s);
  return out;
}

static bool sf_is_web_body(const ScrDyn *body) {
  return body && body->kind == SCR_DYN_HANDLE && body->v.handle.tag == SCR_DYNH_WS_READABLE;
}

static SfReader *sf_stream_get_reader(SfStream *s);
static bool sf_reader_read_request(SfReader *r, ScrPromise *p, const ScrFetchReadSink *sink, void *sink_ctx);

/* The web view's source (scr_webstream_readable_over): it reads the stream
 * through a reader of its own, taken at the first pull. */
static bool sf_view_read_into(void *ctx, const ScrFetchReadSink *sink, void *sink_ctx) {
  SfStream *s = ctx;
  if (!s->view_reader) {
    SfReader *r = sf_stream_get_reader(s);
    if (!r) return false;
    s->view_reader = r; /* the stream owns it as its reader */
    sf_reader_release(r);
  }
  /* A chunk the request takes at once can close the view, whose source
   * then lets the stream go while it still drains. */
  sf_stream_retain(s);
  bool ok = sf_reader_read_request(s->view_reader, NULL, sink, sink_ctx);
  sf_stream_release(s);
  return ok;
}

static ScrPromise *sf_view_cancel(void *ctx, ScrDyn *reason) {
  SfStream *s = ctx;
  return sf_stream_cancel(s, reason, s->view_reader != NULL && s->reader == s->view_reader);
}

static void sf_view_release(void *ctx) {
  SfStream *s = ctx;
  s->view_source_live = false;
  sf_stream_release(s);
}

static const ScrWebStreamSource sf_view_source = {sf_view_read_into, sf_view_cancel, sf_view_release};

/* The web ReadableStream the stream's checked-dynamic handles stand for
 * (borrowed), made on first use. Node's Response.body is one; the fetch
 * stream answers getReader, cancel and locked itself until a member it
 * lacks is used, and a lock it holds then keeps the view locked. */
static ScrDyn *sf_stream_web_view(SfStream *s) {
  if (s->web_view) return s->web_view;
  s->web_view = scr_webstream_readable_over(&sf_view_source, sf_stream_retain(s));
  s->view_source_live = true;
  if (s->reader || s->internal_lock) {
    s->web_view_lock = scr_dyn_invoke(s->web_view, "getReader", NULL, 0, "ReadableStream.getReader");
    if (!s->web_view_lock) return NULL;
  }
  return s->web_view;
}

/* Whether `key` names one of the fetch stream's own methods (its ops'
 * method table). */
static bool sf_stream_own_method(const char *key, size_t len) {
  ScrDyn probe;
  memset(&probe, 0, sizeof probe);
  probe.kind = SCR_DYN_HANDLE;
  probe.v.handle.tag = SCR_DYNH_WEB_STREAM;
  for (const ScrDynHandleMethod *m = scr_dyn_handle_ops_of(&probe)->methods; m && m->name; m++)
    if (sf_name(key, len, m->name)) return true;
  return false;
}

/* scr_dyn_handle_class_alias_view for the stream's handles (+1). */
static ScrDyn *sf_stream_view_of(ScrDyn *handle) {
  ScrDyn *view = sf_stream_web_view((SfStream *)handle->v.handle.ptr);
  return view ? scr_dyn_retain(view) : NULL;
}

/* A body whose stream has a web view is read through the view, which
 * locks it as reading a body locks Node's stream: a native stream that
 * reads the view (+1), or NULL with the TypeError pending. Otherwise the
 * stream itself (+1). */
static SfStream *sf_stream_body_source(SfStream *s) {
  if (!s->web_view) return sf_stream_retain(s);
  ScrDyn *reading = sf_web_body(s->web_view);
  if (!reading) return NULL;
  SfStream *out = sf_stream_retain((SfStream *)reading->v.handle.ptr);
  scr_dyn_release(reading);
  return out;
}
#endif

/* Whether a body's web view is locked or disturbed, which makes the body
 * unusable as one, as its own lock and disturbed state do. */
#ifdef SCR_HANDLE_CLASSES
static bool sf_view_unusable(const SfStream *s) {
  return s->web_view && scr_web_stream_bridge->unusable(s->web_view);
}

/* Whether a reader holds the body's web view: streaming a Response reads the
 * body through the view, which reports a taken reader as a locked stream. */
static bool sf_view_locked(const SfStream *s) {
  return s->web_view && scr_web_stream_bridge->locked(s->web_view);
}
#else
#define sf_view_unusable(s) false
#define sf_view_locked(s) false
#endif

static void sf_stream_pull_from_source(SfStream *s) {
  ScrDyn *value = NULL;
  if (s->from_array) {
    if (s->from_index >= scr_arr_len(s->from_array)) {
      sf_stream_close(s);
      return;
    }
    value = s->from_array_item(s->from_array, s->from_index++);
  } else if (s->from_bytes) {
    if (s->from_index >= scr_bytes_len(s->from_bytes)) {
      sf_stream_close(s);
      return;
    }
    value = scr_dyn_new_num(
        scr_bytes_get(s->from_bytes, s->from_index++));
  } else if (s->from_string) {
    double len = scr_str_utf16_len(s->from_string);
    if (s->from_index >= len) {
      sf_stream_close(s);
      return;
    }
    ScrStr *cp = scr_str_cp_at(s->from_string, s->from_index);
    s->from_index += scr_str_utf16_len(cp);
    value = scr_dyn_new_str(cp);
    scr_str_release(cp);
  } else if (s->from_dyn->kind == SCR_DYN_ARR) {
    if (s->from_index >= (double)s->from_dyn->v.arr.len) {
      sf_stream_close(s);
      return;
    }
    value = scr_dyn_retain(
        s->from_dyn->v.arr.items[(size_t)s->from_index++]);
  } else if (s->from_dyn->kind == SCR_DYN_BYTES) {
    if (s->from_index >= scr_bytes_len(s->from_dyn->v.bytes)) {
      sf_stream_close(s);
      return;
    }
    value = scr_dyn_new_num(
        scr_bytes_get(s->from_dyn->v.bytes, s->from_index++));
  } else {
    double len = scr_str_utf16_len(s->from_dyn->v.str);
    if (s->from_index >= len) {
      sf_stream_close(s);
      return;
    }
    ScrStr *cp = scr_str_cp_at(s->from_dyn->v.str, s->from_index);
    s->from_index += scr_str_utf16_len(cp);
    value = scr_dyn_new_str(cp);
    scr_str_release(cp);
  }
  sf_stream_enqueue_value(s, value);
  scr_dyn_release(value);
}

static void sf_stream_initial_pull_task(ScrClosure *cb) {
  SfStream *s = (SfStream *)scr_box_get_ref(cb->caps[0]);
  if (!s) return;
  s->initial_pull_pending = false;
  if (s->started && !s->close_requested && !s->closed && !s->error &&
      s->queued == 0) {
    sf_stream_pull(s);
    sf_stream_drain(s);
  }
  sf_stream_release(s);
}

static void sf_stream_schedule_initial_pull(SfStream *s) {
  if ((!s->pull_cb && !sf_stream_has_from_source(s)) ||
      s->initial_pull_pending || s->close_requested || s->closed ||
      s->error) {
    return;
  }
  s->initial_pull_pending = true;
  ScrClosure *cb =
      scr_closure_new((void *)&sf_stream_initial_pull_task, 1);
  ScrBox *box =
      scr_box_new_obj(&sf_stream_retain_v, &sf_stream_release_v, NULL);
  scr_box_set_ref(box, sf_stream_retain(s));
  cb->caps[0] = box;
  scr_queue_microtask(cb);
}

/* Web Streams wraps an underlying source's plain pull return in a resolved
 * promise. Its fulfillment step therefore runs as a promise job, never in
 * the pull callback's stack. In particular, enqueueing into a pending read
 * wakes that read's awaiter before a desiredSize-driven repull: the awaiter
 * can cancel or release the reader first. Keep pulling=true through this
 * microtask so demand raised by enqueue/read records pull_again exactly as
 * it does while awaiting a genuinely asynchronous pull result. */
static void sf_stream_pull_complete_task(ScrClosure *cb) {
  SfStream *s = (SfStream *)scr_box_get_ref(cb->caps[0]);
  if (!s) return;
  s->pulling = false;
  bool again = s->pull_again;
  s->pull_again = false;
  if (again && !s->close_requested && !s->closed && !s->error) {
    sf_stream_pull(s);
  }
  sf_stream_release(s);
}

static void sf_stream_schedule_pull_complete(SfStream *s) {
  ScrClosure *cb =
      scr_closure_new((void *)&sf_stream_pull_complete_task, 1);
  ScrBox *box =
      scr_box_new_obj(&sf_stream_retain_v, &sf_stream_release_v, NULL);
  scr_box_set_ref(box, sf_stream_retain(s));
  cb->caps[0] = box;
  scr_queue_microtask(cb);
}

/* A consumer waiting for the stream's next chunk: a pending read, a body
 * collector, or a fetch upload (fetch keeps reading the request body,
 * including after an aborted transfer stops writing it). */
static bool sf_stream_has_consumer(const SfStream *s) {
  return s->collector || (s->reader && s->reader->pending_head) || s->request_owner ||
         s->request_discarding;
}

static void sf_stream_pull(SfStream *s) {
  if (!s->started ||
      (!s->pull_cb && !sf_stream_has_from_source(s)) ||
      s->initial_pull_pending || s->close_requested || s->closed ||
      s->error) {
    return;
  }
  /* ReadableStreamDefaultControllerShouldCallPull: with no room in the
   * queue, only a consumer asks for a chunk: a pending read, a body
   * collector, or a fetch upload, whose reader is always waiting. */
  if (s->hwm_zero && !sf_stream_has_consumer(s)) return;
  if (s->pulling) {
    s->pull_again = true;
    return;
  }
#ifdef SCR_HANDLE_CLASSES
  if (s->web_reader) {
    sf_stream_pull_from_web(s);
    return;
  }
#endif
  if (sf_stream_has_from_source(s)) {
    s->pulling = true;
    sf_stream_pull_from_source(s);
    sf_stream_schedule_pull_complete(s);
    return;
  }
  s->pulling = true;
  ScrDyn *controller = sf_controller_box(s);
  ScrDyn *args[1] = {controller};
  ScrDyn *pull_cb = scr_dyn_retain(s->pull_cb);
  scr_dyn_this_push_dyn(s->source_this);
  ScrDyn *r =
      scr_dyn_call(pull_cb, args, 1, "underlyingSource.pull");
  scr_dyn_this_pop();
  scr_dyn_release(pull_cb);
  scr_dyn_release(controller);
  if (!r) {
    s->pulling = false;
    s->pull_again = false;
    ScrCaught *caught = scr_exc_take();
    ScrDyn *reason = scr_caught_to_dyn(caught);
    sf_stream_error(s, reason);
    scr_dyn_release(reason);
    scr_caught_release(caught);
    return;
  }
  ScrPromise *callback_promise = sf_stream_callback_promise(r);
  if (callback_promise) {
    SfPullWait *wait = malloc(sizeof *wait);
    if (!wait) sf_oom();
    wait->stream = sf_stream_retain(s);
    wait->promise = callback_promise;
    ScrPromise *watcher =
        scr_async_spawn(&sf_stream_pull_wait_entry, wait);
    scr_promise_release(watcher);
    scr_dyn_release(r);
    return;
  }
  scr_dyn_release(r);
  sf_stream_schedule_pull_complete(s);
}

static SfReader *sf_stream_get_reader(SfStream *s) {
  if (s->reader || s->internal_lock) {
    sf_type_error("Invalid state: ReadableStream is locked");
    return NULL;
  }
  SfReader *r = calloc(1, sizeof *r);
  if (!r) sf_oom();
  r->rc = 1;
  r->stream = s;
  r->closed = scr_promise_new();
  /* A reader's internal closed capability never reports as an unhandled
   * rejection merely because user code does not read the property. */
  scr_promise_mark_handled(r->closed);
  if (s->closed) scr_promise_fulfill_void(r->closed);
  else if (s->error) sf_reject_promise_reason(r->closed, s->error);
  s->reader = sf_reader_retain(r);
  return r;
}

/* readableStreamDefaultReaderRead: queue the request, then serve it from
 * the queue or a pull. false (TypeError pending) for a released reader. */
static bool sf_reader_read_request(SfReader *r, ScrPromise *p, const ScrFetchReadSink *sink,
                                   void *sink_ctx) {
  SfStream *s = r->stream;
  if (!s || s->reader != r) {
    sf_type_error("This reader has been released");
    return false;
  }
  s->disturbed = true;
  SfReadRequest *request = calloc(1, sizeof *request);
  if (!request) sf_oom();
  request->promise = p ? scr_promise_retain(p) : NULL;
  request->sink = sink;
  request->sink_ctx = sink_ctx;
  request->buffered = s->head != NULL && !s->closed && !s->error;
  if (r->pending_tail) r->pending_tail->next = request;
  else r->pending_head = request;
  r->pending_tail = request;
  sf_stream_drain(s);
  if (r->pending_head && !s->head && !s->closed && !s->error) {
    sf_stream_pull(s);
    sf_stream_drain(s);
  }
  return true;
}

static ScrPromise *sf_reader_read(SfReader *r) {
  ScrPromise *p = scr_promise_new();
  if (!sf_reader_read_request(r, p, NULL, NULL)) scr_promise_reject_pending(p);
  return p;
}

static void sf_reader_release_lock(SfReader *r) {
  SfStream *s = r->stream;
  if (!s || s->reader != r) return;

  ScrPromise *old_closed = r->closed;
  if (!s->closed && !s->error) {
    sf_type_error("Invalid state: Reader released");
    scr_promise_reject_pending(old_closed);
  } else {
    r->closed = scr_promise_new();
    scr_promise_mark_handled(r->closed);
    sf_type_error("Invalid state: Reader released");
    scr_promise_reject_pending(r->closed);
    scr_promise_release(old_closed);
  }

  sf_reader_reject_message_all(r, "Invalid state: Releasing reader");

#ifdef SCR_HANDLE_CLASSES
  /* The web view was made while this reader held the lock. */
  ScrDyn *view_lock = r != s->view_reader ? s->web_view_lock : NULL;
  if (view_lock) s->web_view_lock = NULL;
#endif
  size_t handle_refs = r->handle_refs;
  s->reader = NULL;
  r->stream = NULL;
  sf_reader_release(r); /* stream's ownership */
#ifdef SCR_HANDLE_CLASSES
  if (view_lock) {
    ScrDyn *released = scr_dyn_invoke(view_lock, "releaseLock", NULL, 0, "ReadableStreamDefaultReader.releaseLock");
    if (released) scr_dyn_release(released);
    scr_dyn_release(view_lock);
  }
#endif
  while (handle_refs-- > 0) sf_stream_release(s);
}

static void sf_stream_cancel_wait_entry(ScrFiber *self, void *arg) {
  (void)self;
  SfCancelWait *wait = arg;
  ScrDyn *value = scr_await_dyn(wait->source);
  bool rejected = scr_exc_pending();
  ScrCaught *caught = rejected ? scr_exc_take() : NULL;
  scr_dyn_release(value);
  if (rejected) {
    ScrDyn *reason = scr_caught_to_dyn(caught);
    sf_reject_promise_reason(wait->result, reason);
    scr_dyn_release(reason);
  } else {
    scr_promise_fulfill_void(wait->result);
  }
  scr_caught_release(caught);
  scr_promise_release(wait->source);
  scr_promise_release(wait->result);
  free(wait);
}

static ScrPromise *sf_stream_cancel(SfStream *s, ScrDyn *reason,
                                    bool through_reader) {
  ScrPromise *p = scr_promise_new();
  if (!through_reader && (s->reader || s->internal_lock)) {
    sf_type_error("Invalid state: cannot cancel a locked ReadableStream");
    scr_promise_reject_pending(p);
    return p;
  }
  /*
   * ReadableStreamCancel disturbs the stream before inspecting its state.
   * This remains observable through Response.bodyUsed even when the
   * stream had already closed or errored.
   */
  s->disturbed = true;
  if (s->closed) {
    /* WHATWG cancel is a no-op once the stream is closed. */
    scr_promise_fulfill_void(p);
    return p;
  }
  if (s->error) {
    /* An errored stream preserves and rejects with its stored reason. */
    sf_reject_promise_reason(p, s->error);
    return p;
  }
  ScrDyn *cancel_cb =
      s->cancel_cb ? scr_dyn_retain(s->cancel_cb) : NULL;
  ScrDyn *cancel_this =
      cancel_cb ? scr_dyn_retain(s->source_this) : NULL;
#ifdef SCR_HANDLE_CLASSES
  ScrDyn *web_reader = s->web_reader ? scr_dyn_retain(s->web_reader) : NULL;
#endif
  sf_stream_drop_chunks(s);
  SfTransfer *response_owner = s->response_owner;
  if (response_owner && response_owner->client) {
    scr_http_client_destroy(response_owner->client);
  }
  if (s->close_requested) sf_stream_finish_close(s);
  else sf_stream_close(s);
  if (response_owner && !response_owner->done) sf_settle(response_owner);

#ifdef SCR_HANDLE_CLASSES
  if (cancel_cb || web_reader) {
    ScrDyn *args[1] = {reason ? reason : scr_dyn_undefined()};
    ScrDyn *r;
    if (web_reader) {
      /* The web stream's cancel through its reader. */
      r = scr_dyn_invoke(web_reader, "cancel", args, 1, "ReadableStreamDefaultReader.cancel");
      scr_dyn_release(web_reader);
    } else {
      scr_dyn_this_push_dyn(cancel_this);
      r = scr_dyn_call(cancel_cb, args, 1, "underlyingSource.cancel");
      scr_dyn_this_pop();
      scr_dyn_release(cancel_cb);
      scr_dyn_release(cancel_this);
    }
#else
  if (cancel_cb) {
    ScrDyn *args[1] = {reason ? reason : scr_dyn_undefined()};
    scr_dyn_this_push_dyn(cancel_this);
    ScrDyn *r =
        scr_dyn_call(cancel_cb, args, 1, "underlyingSource.cancel");
    scr_dyn_this_pop();
    scr_dyn_release(cancel_cb);
    scr_dyn_release(cancel_this);
#endif
    if (!r) {
      scr_promise_reject_pending(p);
      return p;
    }
    ScrPromise *callback_promise = sf_stream_callback_promise(r);
    if (callback_promise) {
      SfCancelWait *wait = malloc(sizeof *wait);
      if (!wait) sf_oom();
      wait->source = callback_promise;
      wait->result = scr_promise_retain(p);
      ScrPromise *watcher =
          scr_async_spawn(&sf_stream_cancel_wait_entry, wait);
      scr_promise_release(watcher);
      scr_dyn_release(r);
      return p;
    }
    scr_dyn_release(r);
  } else {
    scr_dyn_release(cancel_cb);
  }
  scr_promise_fulfill_void(p);
  return p;
}

static ScrPromise *sf_stream_collect(SfStream *s, int mode, SfHeaders *blob_headers, size_t limit) {
#ifdef SCR_HANDLE_CLASSES
  if (s->web_view && !(s->disturbed || s->reader || s->internal_lock || sf_view_unusable(s))) {
    SfStream *source = sf_stream_body_source(s);
    if (!source) {
      ScrPromise *p = scr_promise_new();
      scr_promise_reject_pending(p);
      return p;
    }
    ScrPromise *p = sf_stream_collect(source, mode, blob_headers, limit);
    sf_stream_release(source);
    return p;
  }
#endif
  ScrPromise *p = scr_promise_new();
  if (s->disturbed || s->reader || s->internal_lock || sf_view_unusable(s)) {
    sf_type_error("Body is unusable: Body has already been read");
    scr_promise_reject_pending(p);
    return p;
  }
  s->disturbed = true;
  s->internal_lock = true;
  SfCollector *c = calloc(1, sizeof *c);
  if (!c) sf_oom();
  c->promise = scr_promise_retain(p);
  c->held_stream = sf_stream_retain(s);
  c->mode = mode;
  c->blob_headers = blob_headers ? sf_headers_retain(blob_headers) : NULL;
  c->limit = limit;
  c->has_limit = mode == SF_COLLECT_WASM;
  s->collector = c;
  sf_stream_drain(s);
  /* The collector reads to the end: a queue it emptied asks the source
   * for the next chunk, also when the queue had filled before. */
  if (!s->head) sf_stream_pull(s);
  return p;
}

/* ── ReadableStreamDefaultTee ────────────────────────────────────── */

/*
 * The streams spec's ReadableStreamDefaultTee over a native stream: the
 * tee locks the source with a reader and feeds two native branches whose
 * pull and cancel algorithms are native functions. A pull on either branch
 * reads one chunk from the source and enqueues it into every branch that
 * was not canceled; canceling both branches cancels the source with both
 * reasons. Response.clone and Request.clone use it (undici's cloneBody).
 *
 * Ownership: the tee owns the source, its reader and both branches; each
 * branch's callbacks and every pending read own the tee. Closing, erroring
 * or canceling a branch drops its callbacks (sf_stream_drop_source_callbacks),
 * and fetch teardown drops the callbacks of branches nobody finished.
 */
typedef struct SfTee {
  size_t rc;
  SfStream *source;
  SfReader *reader;
  SfStream *branch[2];
  bool reading;
  bool read_again;
  bool canceled[2];
  ScrDyn *reason[2];
  ScrPromise *cancel_promise;
} SfTee;

static SfTee *sf_tee_retain(SfTee *t) {
  t->rc++;
  return t;
}

static void sf_tee_release(SfTee *t) {
  if (!t || --t->rc > 0) return;
  if (t->source->error_watch_ctx == t) {
    t->source->error_watch = NULL;
    t->source->error_watch_ctx = NULL;
  }
  sf_stream_release(t->branch[0]);
  sf_stream_release(t->branch[1]);
  sf_reader_release(t->reader);
  sf_stream_release(t->source);
  scr_dyn_release(t->reason[0]);
  scr_dyn_release(t->reason[1]);
  scr_promise_release(t->cancel_promise);
  free(t);
}

static void *sf_tee_retain_v(void *p) { return sf_tee_retain((SfTee *)p); }
static void sf_tee_release_v(void *p) { sf_tee_release((SfTee *)p); }

static ScrBox *sf_tee_box(SfTee *t) {
  ScrBox *box = scr_box_new_obj(&sf_tee_retain_v, &sf_tee_release_v, NULL);
  scr_box_set_ref(box, sf_tee_retain(t));
  return box;
}

static void sf_tee_pull(SfTee *t);

/* The read request's chunk steps run in a microtask (spec: "queue a
 * microtask"), after the read that produced the chunk settles. */
static void sf_tee_chunk_task(ScrClosure *cb) {
  SfTee *t = (SfTee *)scr_box_get_ref(cb->caps[0]);
  ScrDyn *chunk = (ScrDyn *)scr_box_get_ref(cb->caps[1]);
  t->read_again = false;
  for (int i = 0; i < 2; i++) {
    if (t->canceled[i]) continue;
    SfStream *b = t->branch[i];
    if (b->close_requested || b->closed || b->error) continue;
    sf_stream_enqueue_value(b, chunk);
    if (scr_exc_pending()) scr_exc_clear();
  }
  t->reading = false;
  if (t->read_again) sf_tee_pull(t);
  scr_dyn_release(chunk);
  sf_tee_release(t);
}

static void sf_tee_sink_chunk(void *ctx, ScrDyn *value) {
  SfTee *t = ctx;
  ScrClosure *cb = scr_closure_new((void *)&sf_tee_chunk_task, 2);
  cb->caps[0] = sf_tee_box(t);
  cb->caps[1] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_box_set_ref(cb->caps[1], scr_dyn_retain(value));
  scr_queue_microtask(cb);
  sf_tee_release(t); /* the read request's reference */
}

static void sf_tee_sink_close(void *ctx) {
  SfTee *t = ctx;
  t->reading = false;
  for (int i = 0; i < 2; i++) {
    if (!t->canceled[i]) sf_stream_close(t->branch[i]);
  }
  if (!t->canceled[0] || !t->canceled[1]) {
    scr_promise_fulfill_void(t->cancel_promise);
  }
  sf_tee_release(t);
}

/* The source reader's closed promise rejected (spec: upon its rejection
 * with r, error both branches, and resolve cancelPromise unless both
 * branches were canceled), as a promise reaction: in a microtask. */
static void sf_tee_source_errored_task(ScrClosure *cb) {
  SfTee *t = (SfTee *)scr_box_get_ref(cb->caps[0]);
  ScrDyn *reason = (ScrDyn *)scr_box_get_ref(cb->caps[1]);
  sf_stream_error(t->branch[0], reason);
  sf_stream_error(t->branch[1], reason);
  if (!t->canceled[0] || !t->canceled[1]) scr_promise_fulfill_void(t->cancel_promise);
  scr_dyn_release(reason);
  sf_tee_release(t);
}

/* The source errored, with or without a read of it pending. */
static void sf_tee_source_errored(void *ctx, ScrDyn *reason) {
  SfTee *t = ctx;
  t->source->error_watch = NULL;
  t->source->error_watch_ctx = NULL;
  ScrClosure *cb = scr_closure_new((void *)&sf_tee_source_errored_task, 2);
  cb->caps[0] = sf_tee_box(t);
  cb->caps[1] = scr_box_new_obj(&scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_box_set_ref(cb->caps[1], scr_dyn_retain(reason));
  scr_queue_microtask(cb);
}

/* A read request's error steps only end the read: the source's error
 * reaches the branches through sf_tee_source_errored. */
static void sf_tee_sink_error(void *ctx, ScrDyn *reason) {
  (void)reason;
  SfTee *t = ctx;
  t->reading = false;
  sf_tee_release(t);
}

static const ScrFetchReadSink sf_tee_sink = {
    &sf_tee_sink_chunk, &sf_tee_sink_close, &sf_tee_sink_error};

static void sf_tee_pull(SfTee *t) {
  if (t->reading) {
    t->read_again = true;
    return;
  }
  t->reading = true;
  sf_tee_retain(t); /* owned by the read request */
  if (!sf_reader_read_request(t->reader, NULL, &sf_tee_sink, t)) {
    scr_exc_clear();
    t->reading = false;
    sf_tee_release(t);
  }
}

static ScrDyn *sf_tee_pull_thunk(ScrClosure *cb, ScrDyn *const *args,
                                 size_t argc) {
  (void)args;
  (void)argc;
  SfTee *t = (SfTee *)scr_box_get_ref(cb->caps[0]);
  sf_tee_pull(t);
  sf_tee_release(t);
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *sf_tee_cancel(SfTee *t, int i, ScrDyn *reason) {
  t->canceled[i] = true;
  scr_dyn_release(t->reason[i]);
  t->reason[i] = scr_dyn_retain(reason);
  if (t->canceled[0] && t->canceled[1]) {
    ScrDyn *composite = scr_dyn_new_arr();
    scr_dyn_arr_push(composite, scr_dyn_retain(t->reason[0]));
    scr_dyn_arr_push(composite, scr_dyn_retain(t->reason[1]));
    ScrPromise *result = sf_stream_cancel(t->source, composite, true);
    scr_dyn_release(composite);
    ScrDyn *boxed = scr_dyn_new_promise(result);
    scr_promise_release(result);
    sf_then_adopt(t->cancel_promise, boxed);
    scr_dyn_release(boxed);
  }
  return scr_dyn_new_promise(t->cancel_promise);
}

static ScrDyn *sf_tee_cancel_thunk_0(ScrClosure *cb, ScrDyn *const *args,
                                     size_t argc) {
  SfTee *t = (SfTee *)scr_box_get_ref(cb->caps[0]);
  ScrDyn *out = sf_tee_cancel(t, 0, argc ? args[0] : scr_dyn_undefined());
  sf_tee_release(t);
  return out;
}

static ScrDyn *sf_tee_cancel_thunk_1(ScrClosure *cb, ScrDyn *const *args,
                                     size_t argc) {
  SfTee *t = (SfTee *)scr_box_get_ref(cb->caps[0]);
  ScrDyn *out = sf_tee_cancel(t, 1, argc ? args[0] : scr_dyn_undefined());
  sf_tee_release(t);
  return out;
}

static ScrDyn *sf_tee_func(SfTee *t, ScrDynThunk thunk, const char *name) {
  ScrClosure *cb = scr_closure_new((void *)thunk, 1);
  cb->caps[0] = sf_tee_box(t);
  return scr_dyn_new_func(cb, thunk, 1, "(controller)", name);
}

/* Tees an unlocked, undisturbed stream: +1 branches in out[0] and out[1].
 * The source stays locked by the tee. */
static void sf_stream_tee(SfStream *s, SfStream *out[2]) {
  SfTee *t = calloc(1, sizeof *t);
  if (!t) sf_oom();
  t->rc = 1;
  t->source = sf_stream_retain(s);
  t->reader = sf_stream_get_reader(s);
  s->error_watch = &sf_tee_source_errored;
  s->error_watch_ctx = t;
  t->cancel_promise = scr_promise_new();
  scr_promise_mark_handled(t->cancel_promise);
  for (int i = 0; i < 2; i++) {
    SfStream *b = sf_stream_new_native();
    b->pull_cb = sf_tee_func(t, &sf_tee_pull_thunk, "pull");
    b->cancel_cb = sf_tee_func(
        t, i == 0 ? &sf_tee_cancel_thunk_0 : &sf_tee_cancel_thunk_1, "cancel");
    b->source_this = scr_dyn_retain(scr_dyn_undefined());
#ifdef SCR_HANDLE_CLASSES
    b->u8_chunks = s->u8_chunks;
#endif
    sf_stream_track_callbacks(b);
    t->branch[i] = sf_stream_retain(b);
    out[i] = b;
  }
  /* An errored source's closed promise has already rejected. */
  if (s->error) sf_tee_source_errored(t, s->error);
  /* The branches start at once; a branch with room then pulls. */
  sf_stream_schedule_initial_pull(out[0]);
  sf_stream_schedule_initial_pull(out[1]);
  sf_tee_release(t);
}

ScrDyn *scr_fetch_stream_new(ScrDyn *source) {
  ScrDyn *source_view = source;
  ScrDyn *materialized = NULL;
  if (source && source->kind == SCR_DYN_TYPED_REF) {
    materialized = scr_dyn_typed_ref_materialize(source);
    source_view = materialized;
  }
  if (source_view && source_view->kind != SCR_DYN_UNDEF &&
      source_view->kind != SCR_DYN_OBJ) {
    scr_dyn_release(materialized);
    sf_type_error("ReadableStream source must be an object");
    return NULL;
  }
  SfStream *s = sf_stream_new_native();
  if (source_view && source_view->kind == SCR_DYN_OBJ) {
    const ScrDyn *type = scr_dyn_obj_get(source_view, "type", 4);
    if (type && type->kind != SCR_DYN_UNDEF) {
      sf_stream_release(s);
      scr_dyn_release(materialized);
      { static const char refused[] = "byte streams are not supported by static ReadableStream"; scr_throw_error_msg_code(SCR_ERR_TYPE, refused, sizeof refused - 1, "SC2020"); }
      return NULL;
    }
    const ScrDyn *pull = scr_dyn_obj_get(source_view, "pull", 4);
    const ScrDyn *cancel = scr_dyn_obj_get(source_view, "cancel", 6);
    const ScrDyn *start = scr_dyn_obj_get(source_view, "start", 5);
    if (pull && pull->kind != SCR_DYN_UNDEF) {
      if (pull->kind != SCR_DYN_FUNC) {
        sf_stream_release(s);
        scr_dyn_release(materialized);
        sf_type_error("ReadableStream source.pull must be a function");
        return NULL;
      }
      s->pull_cb = scr_dyn_retain((ScrDyn *)pull);
    }
    if (cancel && cancel->kind != SCR_DYN_UNDEF) {
      if (cancel->kind != SCR_DYN_FUNC) {
        sf_stream_release(s);
        scr_dyn_release(materialized);
        sf_type_error("ReadableStream source.cancel must be a function");
        return NULL;
      }
      s->cancel_cb = scr_dyn_retain((ScrDyn *)cancel);
    }
    if (s->pull_cb || s->cancel_cb) {
      s->source_this = scr_dyn_retain(source);
    }
    sf_stream_track_callbacks(s);
    if (start && start->kind != SCR_DYN_UNDEF) {
      if (start->kind != SCR_DYN_FUNC) {
        sf_stream_release(s);
        scr_dyn_release(materialized);
        sf_type_error("ReadableStream source.start must be a function");
        return NULL;
      }
      s->started = false;
      /* `this` may be a live typed capsule. A property write from start()
       * refreshes its cached object and releases the old field snapshot,
       * so retain the borrowed callback across that refresh. */
      ScrDyn *start_cb = scr_dyn_retain((ScrDyn *)start);
      ScrDyn *controller = sf_controller_box(s);
      ScrDyn *args[1] = {controller};
      scr_dyn_this_push_dyn(source);
      ScrDyn *r =
          scr_dyn_call(start_cb, args, 1, "underlyingSource.start");
      scr_dyn_this_pop();
      scr_dyn_release(start_cb);
      scr_dyn_release(controller);
      if (!r) {
        sf_stream_release(s);
        scr_dyn_release(materialized);
        return NULL;
      }
      ScrPromise *callback_promise = sf_stream_callback_promise(r);
      if (callback_promise) {
        SfStartWait *wait = malloc(sizeof *wait);
        if (!wait) sf_oom();
        wait->stream = sf_stream_retain(s);
        wait->promise = callback_promise;
        ScrPromise *watcher =
            scr_async_spawn(&sf_stream_start_wait_entry, wait);
        scr_promise_release(watcher);
      } else {
        s->started = true;
      }
      scr_dyn_release(r);
    }
  }
  if (s->started) sf_stream_schedule_initial_pull(s);
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_WEB_STREAM);
  sf_stream_release(s);
  scr_dyn_release(materialized);
  return out;
}

ScrDyn *scr_fetch_stream_from(ScrDyn *iterable) {
  if (!iterable) {
    sf_type_error("ReadableStream.from requires an iterable");
    return NULL;
  }
  if (iterable->kind == SCR_DYN_UNDEF) {
    sf_type_error(
        "Cannot read properties of undefined (reading 'Symbol(Symbol.asyncIterator)')");
    return NULL;
  }
  if (iterable->kind != SCR_DYN_ARR && iterable->kind != SCR_DYN_BYTES && iterable->kind != SCR_DYN_STR) {
    /* Reuse the checked-dynamic iterable error wording. */
    ScrDyn *packed = scr_dyn_iter_pack(iterable, NULL);
    scr_dyn_release(packed);
    return NULL;
  }
  ScrDyn *source = iterable;

  SfStream *s = sf_stream_new_native();
  s->from_dyn = scr_dyn_retain(source);
  sf_stream_schedule_initial_pull(s);
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_WEB_STREAM);
  sf_stream_release(s);
  if (source != iterable) scr_dyn_release(source);
  return out;
}

ScrDyn *scr_fetch_stream_from_array(
    ScrArr *iterable, ScrDyn *(*item)(ScrArr *, double)) {
  SfStream *s = sf_stream_new_native();
  s->from_array = scr_arr_retain(iterable);
  s->from_array_item = item;
  sf_stream_schedule_initial_pull(s);
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_WEB_STREAM);
  sf_stream_release(s);
  return out;
}

ScrDyn *scr_fetch_stream_from_bytes(ScrBytes *iterable) {
  SfStream *s = sf_stream_new_native();
  s->from_bytes = scr_bytes_retain(iterable);
  sf_stream_schedule_initial_pull(s);
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_WEB_STREAM);
  sf_stream_release(s);
  return out;
}

ScrDyn *scr_fetch_stream_from_string(ScrStr *iterable) {
  SfStream *s = sf_stream_new_native();
  s->from_string = scr_str_retain(iterable);
  sf_stream_schedule_initial_pull(s);
  ScrDyn *out = scr_dyn_new_handle(s, SCR_DYNH_WEB_STREAM);
  sf_stream_release(s);
  return out;
}

bool scr_fetch_reader_read_into(ScrDyn *reader, const ScrFetchReadSink *sink, void *ctx) {
#ifdef SCR_HANDLE_CLASSES
  if (scr_web_stream_bridge && reader && reader->kind == SCR_DYN_HANDLE &&
      reader->v.handle.tag == SCR_DYNH_WS_READER)
    return scr_web_stream_bridge->reader_read_into(reader, sink, ctx);
#endif
  if (!reader || reader->kind != SCR_DYN_HANDLE ||
      reader->v.handle.tag != SCR_DYNH_WEB_READER) {
    sf_type_error("Expected a ReadableStreamDefaultReader");
    return false;
  }
  return sf_reader_read_request((SfReader *)reader->v.handle.ptr, NULL, sink, ctx);
}

ScrPromise *scr_fetch_reader_read(ScrDyn *reader) {
#ifdef SCR_HANDLE_CLASSES
  /* A checked-dynamic web stream's reader answers its own read(). */
  if (reader && reader->kind == SCR_DYN_HANDLE && reader->v.handle.tag == SCR_DYNH_WS_READER) {
    ScrDyn *result = scr_dyn_invoke(reader, "read", NULL, 0, "reader.read");
    if (!result) {
      ScrPromise *p = scr_promise_new();
      scr_promise_reject_pending(p);
      return p;
    }
    ScrPromise *p = scr_promise_retain(result->v.promise);
    scr_dyn_release(result);
    return p;
  }
#endif
  if (!reader || reader->kind != SCR_DYN_HANDLE ||
      reader->v.handle.tag != SCR_DYNH_WEB_READER) {
    sf_type_error("Expected a ReadableStreamDefaultReader");
    ScrPromise *p = scr_promise_new();
    scr_promise_reject_pending(p);
    return p;
  }
  return sf_reader_read((SfReader *)reader->v.handle.ptr);
}

static SfStream *sf_stream_of(const ScrDyn *d) {
  if (!d || d->kind != SCR_DYN_HANDLE ||
      d->v.handle.tag != SCR_DYNH_WEB_STREAM) {
    sf_type_error("Expected a ReadableStream");
    return NULL;
  }
  return (SfStream *)d->v.handle.ptr;
}

static ScrDyn *sf_stream_invoke(void *ptr, ScrDyn *self, const char *method,
                                ScrDyn *const *args, size_t argc,
                                const char *what) {
  SfStream *s = ptr;
#ifdef SCR_HANDLE_CLASSES
  /* Any other member, and every member once the web view exists, is the
   * view's. */
  if (s->web_view || !sf_stream_own_method(method, strlen(method))) {
    ScrDyn *view = sf_stream_web_view(s);
    return view ? scr_dyn_invoke(view, method, args, argc, what) : NULL;
  }
#endif
  if (strcmp(method, "getReader") == 0) {
    ScrDyn *options = argc ? args[0] : NULL;
    ScrDyn *materialized = NULL;
    ScrDyn *mode = NULL;
    if (options && options->kind == SCR_DYN_TYPED_REF) {
      materialized = scr_dyn_typed_ref_materialize(options);
      options = materialized;
    }
    if (options && options->kind == SCR_DYN_OBJ) {
      mode = scr_dyn_obj_get(options, "mode", 4);
    }
    bool byob = mode && mode->kind != SCR_DYN_UNDEF;
    scr_dyn_release(materialized);
    if (scr_exc_pending()) return NULL;
    if (byob) {
      { static const char refused[] = "BYOB readers are not supported"; scr_throw_error_msg_code(SCR_ERR_TYPE, refused, sizeof refused - 1, "SC2020"); }
      return NULL;
    }
    SfReader *r = sf_stream_get_reader(s);
    if (!r) return NULL;
    ScrDyn *out = scr_dyn_new_handle(r, SCR_DYNH_WEB_READER);
    sf_reader_release(r);
    return out;
  }
  if (strcmp(method, "cancel") == 0) {
    ScrPromise *p =
        sf_stream_cancel(s, argc ? args[0] : scr_dyn_undefined(), false);
    ScrDyn *out = scr_dyn_new_promise(p);
    scr_promise_release(p);
    return out;
  }
  (void)self;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_stream_get(void *ptr, const char *key, size_t len) {
  SfStream *s = ptr;
#ifdef SCR_HANDLE_CLASSES
  /* The stream's own members are its own until the web view exists; any
   * other member makes the view and is the view's. */
  if (s->web_view || !(sf_name(key, len, "locked") || sf_stream_own_method(key, len))) {
    ScrDyn *view = sf_stream_web_view(s);
    if (!view) return NULL;
    ScrStr *name = scr_str_new(key, len);
    ScrDyn *value = scr_dyn_handle_key_get(view, name);
    scr_str_release(name);
    return value;
  }
#endif
  if (sf_name(key, len, "locked")) {
    return scr_dyn_new_bool(s->reader != NULL || s->internal_lock);
  }
  return NULL;
}

#ifdef SCR_HANDLE_CLASSES
/* Symbol.asyncIterator is the web view's. */
static ScrDyn *sf_stream_symbol_get(void *ptr, const ScrDyn *key) {
  if (!scr_dyn_is_async_iterator_symbol(key)) return NULL;
  ScrDyn *view = sf_stream_web_view(ptr);
  if (!view) return NULL;
  const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(view);
  return ops->symbol_get ? ops->symbol_get(view->v.handle.ptr, key) : NULL;
}
#endif

static ScrDyn *sf_reader_invoke(void *ptr, ScrDyn *self, const char *method,
                                ScrDyn *const *args, size_t argc,
                                const char *what) {
  SfReader *r = ptr;
  if (strcmp(method, "read") == 0) {
    ScrPromise *p = sf_reader_read(r);
    ScrDyn *out = scr_dyn_new_promise(p);
    scr_promise_release(p);
    return out;
  }
  if (strcmp(method, "cancel") == 0) {
    ScrPromise *p;
    if (!r->stream) {
      sf_type_error("This reader has been released");
      p = scr_promise_new();
      scr_promise_reject_pending(p);
    } else {
      p = sf_stream_cancel(
          r->stream, argc ? args[0] : scr_dyn_undefined(), true);
    }
    ScrDyn *out = scr_dyn_new_promise(p);
    scr_promise_release(p);
    return out;
  }
  if (strcmp(method, "releaseLock") == 0) {
    sf_reader_release_lock(r);
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  (void)self;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_reader_get(void *ptr, const char *key, size_t len) {
  SfReader *r = ptr;
  if (sf_name(key, len, "closed")) return scr_dyn_new_promise(r->closed);
  return NULL;
}

static ScrDyn *sf_controller_invoke(void *ptr, ScrDyn *self,
                                    const char *method,
                                    ScrDyn *const *args, size_t argc,
                                    const char *what) {
  SfStream *s = ptr;
  if (strcmp(method, "enqueue") == 0) {
    sf_stream_enqueue_value(
        s, argc ? args[0] : scr_dyn_undefined());
    if (scr_exc_pending()) return NULL;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "close") == 0) {
    if (s->close_requested || s->closed || s->error) {
      sf_type_error("Invalid state: Controller is already closed");
      return NULL;
    }
    sf_stream_close(s);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "error") == 0) {
    sf_stream_error(s, argc ? args[0] : scr_dyn_undefined());
    return scr_dyn_retain(scr_dyn_undefined());
  }
  (void)self;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_controller_get(void *ptr, const char *key, size_t len) {
  SfStream *s = ptr;
  if (sf_name(key, len, "desiredSize")) {
    if (s->error) return scr_dyn_new_null();
    if (s->closed) return scr_dyn_new_num(0);
    return scr_dyn_new_num(1.0 - (double)s->queued);
  }
  return NULL;
}

/* ── Headers ─────────────────────────────────────────────────────── */

static bool sf_header_name_ok(const char *s, size_t len);

/* A borrowed element of a runtime-built header pair array. These arrays are
 * only ever appended to or rewritten whole, so they are dense. */
static inline ScrStr *sf_pair_at(ScrArr *pairs, size_t i) {
  if (i < pairs->filled) return (ScrStr *)(uintptr_t)scr_arr_dense_get(pairs, i);
  return (ScrStr *)scr_arr_peek_ref(pairs, (double)i);
}

static ScrStr *sf_header_name_lower(const char *data, size_t len);

/* `name` in lowercase, +1: the same string when it has no uppercase byte. */
static ScrStr *sf_header_name_lower_str(ScrStr *name) {
  for (size_t i = 0; i < name->len; i++) {
    char c = name->data[i];
    if (c >= 'A' && c <= 'Z') return sf_header_name_lower(name->data, name->len);
  }
  return scr_str_retain(name);
}

static ScrStr *sf_header_name_lower(const char *data, size_t len) {
  char *lower = malloc(len ? len : 1);
  if (!lower) sf_oom();
  for (size_t i = 0; i < len; i++) {
    char c = data[i];
    lower[i] = c >= 'A' && c <= 'Z' ? (char)(c - 'A' + 'a') : c;
  }
  ScrStr *out = scr_str_new(lower, len);
  free(lower);
  return out;
}

/* HTTP field values are ByteStrings: each wire octet becomes the same
 * U+00XX code point in the JS string. ScrStr stores UTF-8, so obs-text
 * bytes need a real Latin-1→UTF-8 expansion before they enter a Headers
 * handle (and before string methods assume the storage invariant). */
static ScrStr *sf_latin1_to_utf8(const ScrStr *raw) {
  size_t extra = 0;
  for (size_t i = 0; i < raw->len; i++) {
    if ((unsigned char)raw->data[i] >= 0x80) extra++;
  }
  if (extra == 0) return scr_str_retain((ScrStr *)raw);
  char *utf8 = malloc(raw->len + extra);
  if (!utf8) sf_oom();
  size_t at = 0;
  for (size_t i = 0; i < raw->len; i++) {
    unsigned char byte = (unsigned char)raw->data[i];
    if (byte < 0x80) {
      utf8[at++] = (char)byte;
    } else {
      utf8[at++] = (char)(0xc0 | (byte >> 6));
      utf8[at++] = (char)(0x80 | (byte & 0x3f));
    }
  }
  ScrStr *out = scr_str_new(utf8, at);
  free(utf8);
  return out;
}

/*
 * Redirect Location values are byte sequences until Fetch's header-value
 * extraction decodes them as UTF-8. Invalid wire sequences become U+FFFD;
 * treating the bytes as an already-valid ScrStr instead percent-encodes
 * each invalid octet and can follow a different resource.
 */
static ScrStr *sf_location_to_utf8(const ScrStr *raw) {
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)raw->len);
  if (raw->len > 0) memcpy(bytes->data, raw->data, raw->len);
  ScrStr *encoding = scr_str_new("utf8", 4);
  ScrStr *out = scr_bytes_to_str(bytes, encoding);
  scr_str_release(encoding);
  scr_bytes_release(bytes);
  return out;
}

/* The native characters of a fetch class and the own-property table it
 * adopted are one node of the cycle graph: the table's references are
 * edges the collector follows, so an expando that names its own handle
 * (directly, through an object, or through a closure) is reclaimed with
 * the handle instead of keeping it alive until the thread exits. The
 * collector frees the traced table itself; the native release path
 * releases it (gcfree runs only for a collected node). */
static void sf_headers_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  SfHeaders *h = ptr;
  if (h->props) visit(h->props, ctx);
}

/* Drop the cached sort-and-combine list. Every mutation calls this before
 * it changes an entry: iteration is live, so the next step must read the
 * entries the callback left behind. */
static void sf_headers_invalidate_sorted(SfHeaders *h) {
  if (!h->sorted_valid) return;
  for (size_t i = 0; i < h->sorted_len; i++) {
    scr_str_release(h->sorted[i].name);
    scr_str_release(h->sorted[i].value);
  }
  h->sorted_len = 0;
  h->sorted_valid = false;
}

static void sf_headers_gcfree(void *ptr) {
  SfHeaders *h = ptr;
  sf_notify_released(h);
  sf_headers_invalidate_sorted(h);
  for (size_t i = 0; i < h->len; i++) {
    scr_str_release(h->entries[i].name);
    scr_str_release(h->entries[i].value);
  }
  if (h->entries != h->inline_entries) free(h->entries);
  if (h->sorted != h->inline_sorted) free(h->sorted);
  scr_cyc_free(h);
}

static void sf_headers_destroy(void *ptr) {
  SfHeaders *h = ptr;
  scr_dyn_release(h->props);
  h->props = NULL;
  sf_headers_gcfree(h);
}

static ScrCycType sf_headers_cyc_type = {
    &sf_headers_trace, &sf_headers_gcfree, SCR_CYC_KIND_NONE, 0};

/* ScrDynHandleOps.adopt_props: the table (+1) is the native object's now. */
static void sf_headers_adopt_props(void *h, ScrDyn *props) {
  ((SfHeaders *)h)->props = props;
}

static SfHeaders *sf_headers_alloc(void) {
  SfHeaders *h = scr_cyc_alloc(sizeof *h, &sf_headers_cyc_type);
  if (!h) sf_oom();
  h->rc = 1;
  h->cap = SF_HEADERS_INLINE;
  h->entries = h->inline_entries;
  h->sorted = h->inline_sorted;
  h->sorted_cap = SF_HEADERS_INLINE;
  return h;
}

static void sf_headers_reserve(SfHeaders *h, size_t need) {
  if (need <= h->cap) return;
  size_t cap = h->cap;
  while (cap < need) {
    if (cap > SIZE_MAX / 2) sf_oom();
    cap *= 2;
  }
  SfHeaderEntry *entries = malloc(cap * sizeof *entries);
  if (!entries) sf_oom();
  memcpy(entries, h->entries, h->len * sizeof *entries);
  if (h->entries != h->inline_entries) free(h->entries);
  h->entries = entries;
  h->cap = cap;
}

static void sf_headers_reserve_sorted(SfHeaders *h, size_t need) {
  if (need <= h->sorted_cap) return;
  size_t cap = h->sorted_cap;
  while (cap < need) {
    if (cap > SIZE_MAX / 2) sf_oom();
    cap *= 2;
  }
  SfHeaderEntry *sorted = malloc(cap * sizeof *sorted);
  if (!sorted) sf_oom();
  if (h->sorted != h->inline_sorted) free(h->sorted);
  h->sorted = sorted;
  h->sorted_cap = cap;
}

/* FNV-1a over the name bytes. Every name the table stores or looks up has
 * already been lowercased by sf_headers_name_from_str, so no folding is
 * needed and a different hash proves the names differ. */
static uint32_t sf_headers_bytes_hash(const char *data, size_t len) {
  uint32_t hash = 2166136261u;
  for (size_t i = 0; i < len; i++) {
    hash ^= (unsigned char)data[i];
    hash *= 16777619u;
  }
  return hash;
}

static uint32_t sf_headers_name_hash(const ScrStr *name) {
  return sf_headers_bytes_hash(name->data, name->len);
}

static bool sf_headers_key_eq(const ScrStr *left, const ScrStr *right) {
  return left->len == right->len &&
         memcmp(left->data, right->data, left->len) == 0;
}

/* Appends a pair whose two references the table takes over (+1 each). */
static void sf_headers_push_owned(SfHeaders *h, ScrStr *name, ScrStr *value) {
  sf_headers_invalidate_sorted(h);
  sf_headers_reserve(h, h->len + 1);
  SfHeaderEntry *entry = &h->entries[h->len++];
  entry->name = name;
  entry->value = value;
  entry->hash = sf_headers_name_hash(name);
  h->bloom |= (uint64_t)1 << (entry->hash & 63);
}

static SfHeaders *sf_headers_new(ScrArr *pairs, bool immutable) {
  SfHeaders *h = sf_headers_alloc();
  h->immutable = immutable;
  size_t n = (size_t)scr_arr_len(pairs);
  if (n / 2) {
    sf_headers_reserve(h, n / 2);
    for (size_t i = 0; i + 1 < n; i += 2) {
      sf_headers_push_owned(h, scr_str_retain(sf_pair_at(pairs, i)),
                            scr_str_retain(sf_pair_at(pairs, i + 1)));
    }
  }
  scr_arr_release(pairs);
  return h;
}

static SfHeaders *sf_headers_new_response(ScrArr *raw_pairs) {
  size_t n = (size_t)scr_arr_len(raw_pairs);
  SfHeaders *h = sf_headers_alloc();
  h->immutable = true;
  if (n / 2) {
    sf_headers_reserve(h, n / 2);
    for (size_t i = 0; i + 1 < n; i += 2) {
      sf_headers_push_owned(h, sf_header_name_lower_str(sf_pair_at(raw_pairs, i)),
                            sf_latin1_to_utf8(sf_pair_at(raw_pairs, i + 1)));
    }
  }
  scr_arr_release(raw_pairs);
  return h;
}

/* A copy that shares no mutable state: Response.clone and request copies. */
static SfHeaders *sf_headers_copy(const SfHeaders *source) {
  SfHeaders *h = sf_headers_alloc();
  h->immutable = source->immutable;
  h->canonical = source->canonical;
  size_t n = source->len;
  if (n) {
    sf_headers_reserve(h, n);
    for (size_t i = 0; i < n; i++) {
      sf_headers_push_owned(h, scr_str_retain(source->entries[i].name),
                            scr_str_retain(source->entries[i].value));
    }
  }
  return h;
}

static SfHeaders *sf_headers_retain(SfHeaders *h) {
  h->rc++;
  return h;
}

static void sf_headers_release(SfHeaders *h) {
  if (!h) return;
  if (--h->rc == 0) {
    scr_cyc_dead(h);
    scr_rc_destroy(h, sf_headers_destroy);
  } else {
    scr_cyc_released(h);
  }
}

/* Every mutation of the entries calls this first. */
static void sf_headers_changed(SfHeaders *h) {
  sf_headers_invalidate_sorted(h);
}

static void *sf_headers_retain_v(void *p) {
  return sf_headers_retain((SfHeaders *)p);
}

static void sf_headers_release_v(void *p) {
  sf_headers_release((SfHeaders *)p);
}

static ScrStr *sf_header_value_bytestring(ScrStr *value);

static void sf_headers_invalid(
    const char *method, const ScrStr *value, const char *kind) {
  size_t cap = strlen(method) + value->len + strlen(kind) + 48;
  char *message = malloc(cap);
  if (!message) sf_oom();
  int head = snprintf(message, cap, "Headers.%s: \"", method);
  if (head < 0 || (size_t)head >= cap) sf_oom();
  size_t at = (size_t)head;
  memcpy(message + at, value->data, value->len);
  at += value->len;
  int tail = snprintf(
      message + at, cap - at,
      "\" is an invalid header %s.", kind);
  if (tail < 0 || (size_t)tail >= cap - at) sf_oom();
  scr_throw_error_msg(SCR_ERR_TYPE, message, at + (size_t)tail);
  free(message);
}

/* One table answers both halves of a header-name check: whether the byte
 * is a token character and whether it is an uppercase letter. Built once
 * per process; the values are constant, so racing writers cannot disagree. */
static uint8_t sf_header_name_lut[256];
static bool sf_header_name_lut_ready;

static void sf_header_name_lut_init(void) {
  if (sf_header_name_lut_ready) return;
  for (int c = 0; c < 256; c++) {
    uint8_t flags = 0;
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
        (c >= '0' && c <= '9') || strchr("!#$%&'*+-.^_`|~", c) != NULL)
      flags |= 1;
    if (c >= 'A' && c <= 'Z') flags |= 2;
    sf_header_name_lut[c] = flags;
  }
  sf_header_name_lut_ready = true;
}

/* Node's trimHTTPWhitespace: SP, HT, CR and LF come off a header value's
 * ends (an interior CR or LF is rejected afterwards). */
static bool sf_header_trim_space(char c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

/* The name a method stores: Node's token check, then lowercase when the
 * caller spelled an uppercase byte. Returns +1, or NULL with an exception
 * pending. The pass is one byte walk in the common already-lowercase case. */
static ScrStr *sf_headers_name_from_str(ScrStr *raw, const char *method) {
  sf_header_name_lut_init();
  if (raw->len == 0) {
    sf_headers_invalid(method, raw, "name");
    return NULL;
  }
  const unsigned char *data = (const unsigned char *)raw->data;
  bool upper = false;
  for (size_t i = 0; i < raw->len; i++) {
    uint8_t flags = sf_header_name_lut[data[i]];
    if (!(flags & 1)) {
      sf_headers_invalid(method, raw, "name");
      return NULL;
    }
    upper |= (flags & 2) != 0;
  }
  if (!upper) return scr_str_retain(raw);
  char *lower = malloc(raw->len ? raw->len : 1);
  if (!lower) sf_oom();
  for (size_t i = 0; i < raw->len; i++) {
    unsigned char c = data[i];
    lower[i] = (char)((c >= 'A' && c <= 'Z') ? c - 'A' + 'a' : c);
  }
  ScrStr *out = scr_str_new(lower, raw->len);
  free(lower);
  return out;
}

static ScrStr *sf_headers_name(const ScrDyn *value, const char *method) {
  ScrStr *raw =
      scr_dyn_string_coerce_js(value ? value : scr_dyn_undefined());
  if (!raw) return NULL;
  ScrStr *out = sf_headers_name_from_str(raw, method);
  scr_str_release(raw);
  return out;
}

static SfHeaderEntry *sf_headers_find(SfHeaders *h, const ScrStr *name) {
  uint32_t hash = sf_headers_name_hash(name);
  if (!(h->bloom & ((uint64_t)1 << (hash & 63)))) return NULL;
  for (size_t i = 0; i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->hash == hash && sf_headers_key_eq(entry->name, name)) return entry;
  }
  return NULL;
}

static ScrStr *sf_headers_get_value(SfHeaders *h, const ScrStr *name) {
  uint32_t hash = sf_headers_name_hash(name);
  if (!(h->bloom & ((uint64_t)1 << (hash & 63)))) return NULL;
  size_t count = 0;
  size_t total = 0;
  ScrStr *first = NULL;
  for (size_t i = 0; i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->hash != hash || !sf_headers_key_eq(entry->name, name)) continue;
    if (count > 0) total += 2;
    else first = entry->value;
    total += entry->value->len;
    count++;
  }
  if (count == 0) return NULL;
  if (count == 1) return scr_str_retain(first);

  char *joined = malloc(total > 0 ? total : 1);
  if (!joined) sf_oom();
  size_t at = 0;
  size_t emitted = 0;
  for (size_t i = 0; i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->hash != hash || !sf_headers_key_eq(entry->name, name)) continue;
    if (emitted > 0) {
      joined[at++] = ',';
      joined[at++] = ' ';
    }
    memcpy(joined + at, entry->value->data, entry->value->len);
    at += entry->value->len;
    emitted++;
  }
  ScrStr *out = scr_str_new(joined, total);
  free(joined);
  return out;
}

static void sf_headers_delete_name(SfHeaders *h, const ScrStr *name) {
  uint32_t hash = sf_headers_name_hash(name);
  if (!(h->bloom & ((uint64_t)1 << (hash & 63)))) return;
  bool present = false;
  for (size_t i = 0; i < h->len && !present; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    present = entry->hash == hash && sf_headers_key_eq(entry->name, name);
  }
  if (!present) return;
  sf_headers_invalidate_sorted(h);
  size_t out = 0;
  for (size_t i = 0; i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->hash == hash && sf_headers_key_eq(entry->name, name)) {
      scr_str_release(entry->name);
      scr_str_release(entry->value);
      continue;
    }
    if (out != i) h->entries[out] = *entry;
    out++;
  }
  h->len = out;
}

/* The value half of a mutation: ByteString conversion, HTTP whitespace
 * trimming and Node's NUL/CR/LF check. `raw` is borrowed; *value_out is +1,
 * or NULL with an exception pending. */
static bool sf_headers_value_from_str(
    ScrStr *raw, const char *method, ScrStr **value_out) {
  /* Node trims HTTP whitespace at both ends — SP, HT, CR and LF — before
   * its NUL/CR/LF check, so a value whose newlines are all at the ends is
   * stored without them while an interior one still throws. */
  size_t start = 0;
  size_t end = raw->len;
  bool ascii = true;
  for (size_t i = 0; i < raw->len; i++) {
    if ((unsigned char)raw->data[i] >= 0x80) ascii = false;
  }
  while (start < end && sf_header_trim_space(raw->data[start])) start++;
  while (end > start && sf_header_trim_space(raw->data[end - 1])) end--;
  bool invalid = false;
  for (size_t i = start; i < end; i++) {
    unsigned char c = (unsigned char)raw->data[i];
    if (c == 0x00 || c == 0x0a || c == 0x0d) invalid = true;
  }
  if (ascii) {
    if (invalid) {
      ScrStr *display = scr_str_new(raw->data + start, end - start);
      sf_headers_invalid(method, display, "value");
      scr_str_release(display);
      return false;
    }
    if (start == 0 && end == raw->len) {
      *value_out = scr_str_retain(raw);
    } else {
      *value_out = scr_str_new(raw->data + start, end - start);
    }
    return true;
  }
  ScrStr *bytes = sf_header_value_bytestring(raw);
  if (!bytes) return false;
  size_t bstart = 0;
  size_t bend = bytes->len;
  while (bstart < bend && sf_header_trim_space(bytes->data[bstart])) bstart++;
  while (bend > bstart && sf_header_trim_space(bytes->data[bend - 1])) bend--;
  bool binvalid = false;
  for (size_t i = bstart; i < bend; i++) {
    unsigned char c = (unsigned char)bytes->data[i];
    if (c == 0x00 || c == 0x0a || c == 0x0d) binvalid = true;
  }
  ScrStr *trimmed = scr_str_new(bytes->data + bstart, bend - bstart);
  scr_str_release(bytes);
  if (binvalid) {
    ScrStr *display = sf_latin1_to_utf8(trimmed);
    sf_headers_invalid(method, display, "value");
    scr_str_release(display);
    scr_str_release(trimmed);
    return false;
  }
  *value_out = sf_latin1_to_utf8(trimmed);
  scr_str_release(trimmed);
  return true;
}

static bool sf_headers_convert_pair(
    const ScrDyn *name_value, const ScrDyn *value_value,
    const char *method, ScrStr **name_out, ScrStr **value_out) {
  ScrStr *name = sf_headers_name(name_value, method);
  if (!name) return false;
  ScrStr *raw = scr_dyn_string_coerce_js(
      value_value ? value_value : scr_dyn_undefined());
  bool ok = raw && sf_headers_value_from_str(raw, method, value_out);
  scr_str_release(raw);
  if (!ok) {
    scr_str_release(name);
    return false;
  }
  *name_out = name;
  return true;
}

/* Consumes a normalized lowercase name and UTF-8 value. Headers stores one
 * joined value for ordinary fields, separate values for Set-Cookie, and the
 * Fetch-specific semicolon separator for Cookie. */
static void sf_headers_append_pair(
    SfHeaders *h, ScrStr *name, ScrStr *value) {
  if (!(name->len == 10 && memcmp(name->data, "set-cookie", 10) == 0)) {
    SfHeaderEntry *found = sf_headers_find(h, name);
    if (found) {
      ScrStr *previous = found->value;
      const char *separator =
          name->len == 6 && memcmp(name->data, "cookie", 6) == 0
              ? "; "
              : ", ";
      size_t joined_len = previous->len + 2 + value->len;
      char *joined_data = malloc(joined_len ? joined_len : 1);
      if (!joined_data) sf_oom();
      memcpy(joined_data, previous->data, previous->len);
      memcpy(joined_data + previous->len, separator, 2);
      memcpy(joined_data + previous->len + 2, value->data, value->len);
      ScrStr *joined = scr_str_new(joined_data, joined_len);
      free(joined_data);
      /* Appending an empty value leaves the separator's space at the end of
       * the combined value, which a copy trims again: the pairs are no
       * longer in their canonical, trimmed form. */
      if (value->len == 0) h->canonical = false;
      scr_str_release(name);
      scr_str_release(value);
      sf_headers_invalidate_sorted(h);
      scr_str_release(previous);
      found->value = joined;
      return;
    }
  }
  sf_headers_push_owned(h, name, value);
}

/* Headers.set replaces every value of one name. Node keeps the entry where
 * it is for an ordinary field and moves a Set-Cookie replacement to the
 * end. */
static void sf_headers_set_pair(
    SfHeaders *h, ScrStr *name, ScrStr *value) {
  if (name->len == 10 && memcmp(name->data, "set-cookie", 10) == 0) {
    sf_headers_delete_name(h, name);
    sf_headers_push_owned(h, name, value);
    return;
  }
  SfHeaderEntry *found = sf_headers_find(h, name);
  if (!found) {
    sf_headers_push_owned(h, name, value);
    return;
  }
  uint32_t hash = found->hash;
  /* The canonical form has one entry per name: replacing its value is the
   * whole mutation. Only a wire-built table can hold duplicates, and those
   * take the compacting path below. */
  bool unique = h->canonical;
  for (size_t i = (size_t)(found - h->entries) + 1; !unique && i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->hash == hash && sf_headers_key_eq(entry->name, name)) unique = false;
  }
  if (unique) {
    sf_headers_invalidate_sorted(h);
    scr_str_release(found->value);
    found->value = value;
    scr_str_release(name);
    return;
  }
  size_t keep = (size_t)(found - h->entries);
  sf_headers_invalidate_sorted(h);
  size_t out = 0;
  for (size_t i = 0; i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->hash == hash && sf_headers_key_eq(entry->name, name)) {
      scr_str_release(entry->name);
      scr_str_release(entry->value);
      continue;
    }
    if (out != i) h->entries[out] = *entry;
    out++;
  }
  h->len = out;
  if (keep > out) keep = out;
  sf_headers_reserve(h, out + 1);
  memmove(&h->entries[keep + 1], &h->entries[keep],
          (out - keep) * sizeof *h->entries);
  SfHeaderEntry *slot = &h->entries[keep];
  slot->name = name;
  slot->value = value;
  slot->hash = hash;
  h->bloom |= (uint64_t)1 << (hash & 63);
  h->len = out + 1;
}

static int sf_headers_name_cmp(const void *left, const void *right) {
  const SfHeaderEntry *a = left;
  const SfHeaderEntry *b = right;
  size_t shared = a->name->len < b->name->len ? a->name->len : b->name->len;
  int cmp = memcmp(a->name->data, b->name->data, shared);
  if (cmp != 0) return cmp;
  return a->name->len < b->name->len ? -1 : a->name->len > b->name->len ? 1 : 0;
}

static bool sf_headers_is_set_cookie(const ScrStr *name) {
  return name->len == 10 && memcmp(name->data, "set-cookie", 10) == 0;
}

/* Fetch's "sort and combine" list: names in byte order, each with its
 * combined value, except that every set-cookie value is its own entry (in
 * insertion order), as Node's Headers iterator yields them. Built on the
 * first iteration step and dropped by every mutation; borrowed. */
static void sf_headers_sort_build(SfHeaders *h) {
  size_t n = h->len;
  sf_headers_reserve_sorted(h, n ? n : SF_HEADERS_INLINE);
  if (n == 0) {
    h->sorted_len = 0;
    h->sorted_valid = true;
    return;
  }
  size_t stack_order[SF_HEADERS_INLINE];
  size_t *order = stack_order;
  if (n > SF_HEADERS_INLINE) {
    order = malloc(n * sizeof *order);
    if (!order) sf_oom();
  }
  for (size_t i = 0; i < n; i++) order[i] = i;
  /* Stable insertion sort by name: duplicate names stay in insertion
   * order, which set-cookie iteration and value joining both need. */
  for (size_t i = 1; i < n; i++) {
    size_t at = order[i];
    size_t j = i;
    while (j > 0 &&
           sf_headers_name_cmp(&h->entries[order[j - 1]], &h->entries[at]) > 0) {
      order[j] = order[j - 1];
      j--;
    }
    order[j] = at;
  }
  size_t out = 0;
  for (size_t i = 0; i < n;) {
    SfHeaderEntry *first = &h->entries[order[i]];
    size_t j = i + 1;
    while (j < n &&
           sf_headers_key_eq(h->entries[order[j]].name, first->name)) j++;
    if (sf_headers_is_set_cookie(first->name)) {
      for (size_t k = i; k < j; k++) {
        SfHeaderEntry *pair = &h->entries[order[k]];
        SfHeaderEntry *entry = &h->sorted[out++];
        entry->name = scr_str_retain(pair->name);
        entry->value = scr_str_retain(pair->value);
        entry->hash = 0;
      }
    } else if (j == i + 1) {
      SfHeaderEntry *entry = &h->sorted[out++];
      entry->name = scr_str_retain(first->name);
      entry->value = scr_str_retain(first->value);
      entry->hash = 0;
    } else {
      size_t total = 0;
      for (size_t k = i; k < j; k++) total += h->entries[order[k]].value->len;
      total += (j - i - 1) * 2;
      char *joined = malloc(total ? total : 1);
      if (!joined) sf_oom();
      size_t at_len = 0;
      for (size_t k = i; k < j; k++) {
        ScrStr *value = h->entries[order[k]].value;
        if (k > i) {
          joined[at_len++] = ',';
          joined[at_len++] = ' ';
        }
        memcpy(joined + at_len, value->data, value->len);
        at_len += value->len;
      }
      SfHeaderEntry *entry = &h->sorted[out++];
      entry->name = scr_str_retain(first->name);
      entry->value = scr_str_new(joined, total);
      entry->hash = 0;
      free(joined);
    }
    i = j;
  }
  if (order != stack_order) free(order);
  h->sorted_len = out;
  h->sorted_valid = true;
}

/* The `index`th entry of the sort-and-combine list. False past the end.
 * Outputs are +1. */
static bool sf_headers_sorted_entry(SfHeaders *h, size_t index,
                                    ScrStr **name_out,
                                    ScrStr **value_out) {
  if (!h->sorted_valid) sf_headers_sort_build(h);
  if (index >= h->sorted_len) return false;
  *name_out = scr_str_retain(h->sorted[index].name);
  *value_out = scr_str_retain(h->sorted[index].value);
  return true;
}

/* One step of a live Headers iterator (entries, keys or values): the
 * `*index`th entry of the current sorted list, as Node's iterator re-reads
 * the list on every step. The result is { value, done }. */
static ScrDyn *sf_headers_step(void *ptr, double *index, unsigned selection) {
  ScrStr *name = NULL;
  ScrStr *value = NULL;
  bool found = sf_headers_sorted_entry(ptr, (size_t)*index, &name, &value);
  ScrDyn *item;
  if (found) {
    (*index)++;
    if (selection == 2) {
      item = scr_dyn_new_arr();
      scr_dyn_arr_push(item, scr_dyn_new_str(name));
      scr_dyn_arr_push(item, scr_dyn_new_str(value));
    } else {
      item = scr_dyn_new_str(selection == 1 ? name : value);
    }
    scr_str_release(name);
    scr_str_release(value);
  } else {
    item = scr_dyn_retain(scr_dyn_undefined());
  }
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "value", 5, item);
  scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(!found));
  return result;
}

/* The live forEach walk. The callback may mutate the table: every step
 * re-reads the rebuilt sort list, so deleting a future name skips it,
 * inserting a later name visits it, and inserting before the current index
 * can make the current name appear again. */
static bool sf_headers_for_each_impl(SfHeaders *h, ScrDyn *self,
                                     ScrDyn *callback,
                                     const ScrDyn *this_arg) {
  for (size_t i = 0;; i++) {
    ScrStr *name = NULL;
    ScrStr *value = NULL;
    if (!sf_headers_sorted_entry(h, i, &name, &value)) break;
    ScrDyn *boxed_value = scr_dyn_new_str(value);
    ScrDyn *boxed_name = scr_dyn_new_str(name);
    scr_str_release(name);
    ScrDyn *call_args[3] = {boxed_value, boxed_name, self};
    scr_dyn_this_push_dyn(this_arg);
    ScrDyn *result =
        scr_dyn_call(callback, call_args, 3, "Headers.forEach callback");
    scr_dyn_this_pop();
    scr_dyn_release(boxed_value);
    scr_dyn_release(boxed_name);
    scr_str_release(value);
    if (!result) return false;
    scr_dyn_release(result);
  }
  return true;
}

static ScrDyn *sf_headers_invoke(void *ptr, ScrDyn *self,
                                 const char *method,
                                 ScrDyn *const *args, size_t argc,
                                 const char *what) {
  SfHeaders *h = ptr;
  switch (method[0]) {
    case 'e':
    case 'k':
    case 'v':
      if (strcmp(method, "entries") == 0 || strcmp(method, "keys") == 0 ||
          strcmp(method, "values") == 0) {
        return scr_dyn_native_handle_iterator(
            self, strcmp(method, "entries") == 0 ? 2 : strcmp(method, "keys") == 0 ? 1 : 0);
      }
      break;
    default:
      break;
  }
  if (strcmp(method, "get") == 0 || strcmp(method, "has") == 0) {
    if (argc < 1) {
      sf_type_error("Headers.get/has requires a header name");
      return NULL;
    }
    ScrStr *name = sf_headers_name(args[0], method);
    if (!name) return NULL;
    ScrStr *value = sf_headers_get_value(h, name);
    scr_str_release(name);
    if (strcmp(method, "has") == 0) {
      bool present = value != NULL;
      scr_str_release(value);
      return scr_dyn_new_bool(present);
    }
    if (!value) return scr_dyn_new_null();
    ScrDyn *out = scr_dyn_new_str(value);
    scr_str_release(value);
    return out;
  }
  if (strcmp(method, "getSetCookie") == 0) {
    ScrDyn *out = scr_dyn_new_arr();
    for (size_t i = 0; i < h->len; i++) {
      if (sf_headers_is_set_cookie(h->entries[i].name))
        scr_dyn_arr_push(out, scr_dyn_new_str(h->entries[i].value));
    }
    return out;
  }
  if (strcmp(method, "forEach") == 0) {
    if (argc < 1 || args[0]->kind != SCR_DYN_FUNC) {
      sf_type_error("Headers.forEach requires a callback function");
      return NULL;
    }
    const ScrDyn *this_arg = argc > 1 ? args[1] : scr_dyn_undefined();
    if (!sf_headers_for_each_impl(h, self, args[0], this_arg)) return NULL;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  if (strcmp(method, "append") == 0 || strcmp(method, "delete") == 0 ||
      strcmp(method, "set") == 0) {
    size_t required = strcmp(method, "delete") == 0 ? 1 : 2;
    if (argc < required) {
      sf_type_error("Headers mutation requires its declared arguments");
      return NULL;
    }
    if (strcmp(method, "delete") == 0) {
      ScrStr *name = sf_headers_name(args[0], method);
      if (!name) return NULL;
      if (h->immutable) {
        scr_str_release(name);
        sf_type_error("immutable");
        return NULL;
      }
      sf_headers_delete_name(h, name);
      scr_str_release(name);
      return scr_dyn_retain(scr_dyn_undefined());
    }
    ScrStr *name = NULL;
    ScrStr *value = NULL;
    if (!sf_headers_convert_pair(args[0], args[1], method, &name, &value)) {
      return NULL;
    }
    if (h->immutable) {
      scr_str_release(name);
      scr_str_release(value);
      sf_type_error("immutable");
      return NULL;
    }
    if (strcmp(method, "set") == 0) sf_headers_set_pair(h, name, value);
    else sf_headers_append_pair(h, name, value);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_headers_get(void *ptr, const char *key, size_t len) {
  (void)ptr;
  (void)key;
  (void)len;
  return NULL;
}

/* ── the typed Headers methods ────────────────────────────────────── */

/* Defined below beside the existing typed entries. */
static SfHeaders *sf_headers_receiver(ScrDyn *headers);
static bool sf_headers_member_overridden(SfHeaders *h, const char *key, size_t len);

/* The typed entries take the name and value at their static string type,
 * so the common `headers.set("name", value)` call never materializes a
 * checked-dynamic argument. A receiver that is not the native handle, or
 * that overrode the member, takes the ordinary dispatch with boxed
 * arguments. */
ScrDyn *scr_fetch_headers_get_str(ScrDyn *headers, ScrStr *name) {
  if (!headers) {
    sf_type_error("Illegal invocation");
    return NULL;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!h || sf_headers_member_overridden(h, "get", 3)) {
    ScrDyn *boxed = scr_dyn_new_str(name);
    ScrDyn *args[1] = {boxed};
    ScrDyn *result = scr_dyn_invoke(headers, "get", args, 1, "Headers.get");
    scr_dyn_release(boxed);
    return result;
  }
  ScrStr *lookup = sf_headers_name_from_str(name, "get");
  if (!lookup) return NULL;
  ScrStr *value = sf_headers_get_value(h, lookup);
  scr_str_release(lookup);
  if (!value) return scr_dyn_new_null();
  ScrDyn *out = scr_dyn_new_str(value);
  scr_str_release(value);
  return out;
}

bool scr_fetch_headers_has_str(ScrDyn *headers, ScrStr *name) {
  if (!headers) {
    sf_type_error("Illegal invocation");
    return false;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!h || sf_headers_member_overridden(h, "has", 3)) {
    ScrDyn *boxed = scr_dyn_new_str(name);
    ScrDyn *args[1] = {boxed};
    ScrDyn *result = scr_dyn_invoke(headers, "has", args, 1, "Headers.has");
    scr_dyn_release(boxed);
    if (!result) return false;
    bool present = scr_dyn_truthy(result);
    scr_dyn_release(result);
    return present;
  }
  ScrStr *lookup = sf_headers_name_from_str(name, "has");
  if (!lookup) return false;
  ScrStr *value = sf_headers_get_value(h, lookup);
  scr_str_release(lookup);
  bool present = value != NULL;
  scr_str_release(value);
  return present;
}

/* The mutation entries check the receiver before converting their
 * arguments: an overridden member (or a Node island) must see the exact
 * strings the program passed, while the native path converts them in
 * Node's order (name, value, immutable guard). */
static bool sf_headers_native_member(SfHeaders *h, const char *key, size_t len) {
  return h && !sf_headers_member_overridden(h, key, len);
}

static ScrDyn *sf_headers_invoke_mutation(
    ScrDyn *headers, ScrStr *name, ScrStr *value, const char *method) {
  ScrDyn *boxed_name = scr_dyn_new_str(name);
  ScrDyn *boxed_value = value ? scr_dyn_new_str(value) : NULL;
  ScrDyn *args[2] = {boxed_name, boxed_value};
  ScrDyn *result = scr_dyn_invoke(headers, method, args, value ? 2 : 1,
                                  value ? "Headers.set" : "Headers.delete");
  scr_dyn_release(boxed_name);
  scr_dyn_release(boxed_value);
  return result;
}

void scr_fetch_headers_set_str(ScrDyn *headers, ScrStr *name, ScrStr *value) {
  if (!headers) {
    sf_type_error("Illegal invocation");
    return;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!sf_headers_native_member(h, "set", 3)) {
    ScrDyn *result = sf_headers_invoke_mutation(headers, name, value, "set");
    scr_dyn_release(result);
    return;
  }
  ScrStr *stored_name = sf_headers_name_from_str(name, "set");
  if (!stored_name) return;
  ScrStr *stored_value = NULL;
  if (!sf_headers_value_from_str(value, "set", &stored_value)) {
    scr_str_release(stored_name);
    return;
  }
  if (h->immutable) {
    scr_str_release(stored_name);
    scr_str_release(stored_value);
    sf_type_error("immutable");
    return;
  }
  sf_headers_set_pair(h, stored_name, stored_value);
}

void scr_fetch_headers_append_str(ScrDyn *headers, ScrStr *name, ScrStr *value) {
  if (!headers) {
    sf_type_error("Illegal invocation");
    return;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!sf_headers_native_member(h, "append", 6)) {
    ScrDyn *result = sf_headers_invoke_mutation(headers, name, value, "append");
    scr_dyn_release(result);
    return;
  }
  ScrStr *stored_name = sf_headers_name_from_str(name, "append");
  if (!stored_name) return;
  ScrStr *stored_value = NULL;
  if (!sf_headers_value_from_str(value, "append", &stored_value)) {
    scr_str_release(stored_name);
    return;
  }
  if (h->immutable) {
    scr_str_release(stored_name);
    scr_str_release(stored_value);
    sf_type_error("immutable");
    return;
  }
  sf_headers_append_pair(h, stored_name, stored_value);
}

void scr_fetch_headers_delete_str(ScrDyn *headers, ScrStr *name) {
  if (!headers) {
    sf_type_error("Illegal invocation");
    return;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!h || sf_headers_member_overridden(h, "delete", 6)) {
    ScrDyn *boxed = scr_dyn_new_str(name);
    ScrDyn *args[1] = {boxed};
    ScrDyn *result = scr_dyn_invoke(headers, "delete", args, 1, "Headers.delete");
    scr_dyn_release(boxed);
    scr_dyn_release(result);
    return;
  }
  ScrStr *stored_name = sf_headers_name_from_str(name, "delete");
  if (!stored_name) return;
  if (h->immutable) {
    scr_str_release(stored_name);
    sf_type_error("immutable");
    return;
  }
  sf_headers_delete_name(h, stored_name);
  scr_str_release(stored_name);
}

void scr_fetch_headers_for_each_typed(ScrDyn *headers, ScrDyn *callback,
                                      ScrDyn *this_arg) {
  if (!headers) {
    sf_type_error("Illegal invocation");
    return;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!h || sf_headers_member_overridden(h, "forEach", 7)) {
    ScrDyn *args[2] = {callback, this_arg};
    ScrDyn *result =
        scr_dyn_invoke(headers, "forEach", args, 2, "Headers.forEach");
    scr_dyn_release(result);
    return;
  }
  if (callback->kind != SCR_DYN_FUNC) {
    sf_type_error("Headers.forEach requires a callback function");
    return;
  }
  if (!sf_headers_for_each_impl(h, headers, callback, this_arg)) return;
}

/* ── TransformStream / WritableStream ────────────────────────────── */

/*
 * The identity TransformStream (`new TransformStream()`): a native
 * readable side (an SfStream with a zero high-water mark, fed by the
 * transform) and a writable side implemented here with the streams spec's
 * WritableStream state machine (default high-water mark 1, chunk size 1).
 * The writable side has no other sink, so the TransformStream object, its
 * WritableStream and the sink share one SfTransform; the handles differ
 * only by tag. Promise reactions the spec chains on already-settled
 * promises run after the same number of microtask turns as in Node's
 * implementation (lib/internal/webstreams), so interleavings with user
 * code match.
 *
 * Ownership: the transform owns its readable side and its writer; the
 * readable side's pull/cancel callbacks own the transform until that side
 * closes or errors (fetch teardown drops the callbacks of transforms
 * nobody finished). A writer handle retains the transform while bound,
 * like a reader handle retains its stream.
 */
enum { SFW_WRITABLE, SFW_ERRORING, SFW_ERRORED, SFW_CLOSED };

typedef struct SfTransform SfTransform;

typedef struct SfWriteReq {
  ScrDyn *chunk;
  ScrPromise *promise;
  struct SfWriteReq *next;
} SfWriteReq;

typedef struct SfWriter {
  size_t rc;
  size_t handle_refs;
  SfTransform *stream; /* weak; handle refs retain it while bound */
  ScrPromise *ready;
  ScrPromise *closed;
} SfWriter;

struct SfTransform {
  size_t rc;
  SfStream *readable;
  /* WritableStream */
  bool started; /* the start algorithm's promise settled (one turn) */
  int state;
  ScrDyn *stored_error;
  SfWriter *writer; /* owned while locked */
  SfWriteReq *head; /* queued writes (chunk + request promise) */
  SfWriteReq *tail;
  SfWriteReq *in_flight;
  size_t queue_size; /* queueTotalSize: queued chunks + the in-flight one */
  bool close_queued; /* the close sentinel is in the queue */
  ScrPromise *close_request;
  ScrPromise *in_flight_close;
  bool has_pending_abort;
  ScrPromise *pending_abort;
  /* The sink abort found a finish promise from a cancel or close, which
   * settles the abort instead (Node returns that promise). */
  bool abort_joins_finish;
  /* The abort request's outcome between SFT_ABORT_DONE and
   * SFT_ABORT_SETTLE: a rejection reason (+1), or NULL to fulfill. */
  ScrDyn *abort_settle_error;
  /* The close's readable-side error (+1) carried from SFT_CLOSE_DONE to
   * SFT_CLOSE_SETTLE, where the sink's finish settles. */
  ScrDyn *close_settle_error;
  ScrDyn *pending_abort_reason;
  bool pending_abort_was_erroring;
  bool backpressure;
  /* TransformStream */
  bool t_backpressure;
  ScrPromise *bp_change;
  bool write_waiting; /* the in-flight write waits for bp_change */
  ScrDyn *write_error; /* the in-flight write's failure, if any */
  ScrDyn *cancel_reason; /* the readable side's cancel reason, until it reacts */
  ScrPromise *finish; /* finishPromise of close/abort/cancel */
};

static SfTransform *sf_transform_retain(SfTransform *t) {
  t->rc++;
  return t;
}

static void sf_write_req_free(SfWriteReq *w) {
  if (!w) return;
  scr_dyn_release(w->chunk);
  scr_promise_release(w->promise);
  free(w);
}

static void sf_writer_release(SfWriter *w) {
  if (!w || --w->rc > 0) return;
  scr_promise_release(w->ready);
  scr_promise_release(w->closed);
  free(w);
}

static void sf_transform_release(SfTransform *t) {
  if (!t || --t->rc > 0) return;
  sf_stream_release(t->readable);
  scr_dyn_release(t->stored_error);
  if (t->writer) {
    t->writer->stream = NULL;
    sf_writer_release(t->writer);
  }
  while (t->head) {
    SfWriteReq *w = t->head;
    t->head = w->next;
    sf_write_req_free(w);
  }
  sf_write_req_free(t->in_flight);
  scr_promise_release(t->close_request);
  scr_promise_release(t->in_flight_close);
  scr_promise_release(t->pending_abort);
  scr_dyn_release(t->pending_abort_reason);
  scr_dyn_release(t->abort_settle_error);
  scr_dyn_release(t->close_settle_error);
  scr_promise_release(t->bp_change);
  scr_promise_release(t->finish);
  scr_dyn_release(t->write_error);
  scr_dyn_release(t->cancel_reason);
  free(t);
}

static void *sf_transform_retain_v(void *p) {
  return sf_transform_retain((SfTransform *)p);
}
static void sf_transform_release_v(void *p) {
  sf_transform_release((SfTransform *)p);
}

static void *sf_writer_handle_retain_v(void *p) {
  SfWriter *w = p;
  w->rc++;
  w->handle_refs++;
  if (w->stream) sf_transform_retain(w->stream);
  return w;
}

static void sf_writer_handle_release_v(void *p) {
  SfWriter *w = p;
  SfTransform *t = w->stream;
  if (w->handle_refs > 0) w->handle_refs--;
  sf_writer_release(w);
  sf_transform_release(t);
}

static ScrBox *sf_transform_box(SfTransform *t) {
  ScrBox *box = scr_box_new_obj(&sf_transform_retain_v,
                                &sf_transform_release_v, NULL);
  scr_box_set_ref(box, sf_transform_retain(t));
  return box;
}

static void sf_invalid_state(const char *message) {
  char buf[96];
  int n = snprintf(buf, sizeof buf, "Invalid state: %s", message);
  scr_throw_error_msg_code(SCR_ERR_TYPE, buf, (size_t)n, "ERR_INVALID_STATE");
}

static ScrPromise *sf_promise_invalid_state(const char *message) {
  ScrPromise *p = scr_promise_new();
  sf_invalid_state(message);
  scr_promise_reject_pending(p);
  return p;
}

static ScrPromise *sf_promise_rejected_with(ScrDyn *reason) {
  ScrPromise *p = scr_promise_new();
  sf_reject_promise_reason(p, reason);
  return p;
}

static ScrPromise *sf_promise_resolved(void) {
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_void(p);
  return p;
}

/* Deferred steps: the reaction `op` after `ticks` microtask turns. */
enum {
  SFT_WRITE_DONE,
  SFT_WRITE_CONTINUE,
  SFT_CLOSE_DONE,
  SFT_CLOSE_SETTLE,
  SFT_ABORT_DONE,
  SFT_START,
  SFT_CANCEL_DONE,
  SFT_ABORT_SETTLE,
};

static void sf_transform_step(SfTransform *t, int op);

typedef struct SfTransformTask {
  size_t rc;
  SfTransform *t;
  int op;
  int ticks;
} SfTransformTask;

static void *sf_transform_task_retain_v(void *p) {
  ((SfTransformTask *)p)->rc++;
  return p;
}

static void sf_transform_task_release_v(void *p) {
  SfTransformTask *task = p;
  if (--task->rc > 0) return;
  sf_transform_release(task->t);
  free(task);
}

static void sf_transform_tick_task(ScrClosure *cb) {
  SfTransformTask *task = (SfTransformTask *)scr_box_get_ref(cb->caps[0]);
  if (--task->ticks > 0) {
    ScrClosure *next = scr_closure_new((void *)&sf_transform_tick_task, 1);
    next->caps[0] = scr_box_new_obj(&sf_transform_task_retain_v,
                                    &sf_transform_task_release_v, NULL);
    scr_box_set_ref(next->caps[0], sf_transform_task_retain_v(task));
    scr_queue_microtask(next);
  } else {
    sf_transform_step(task->t, task->op);
  }
  sf_transform_task_release_v(task);
}

static void sf_transform_defer(SfTransform *t, int op, int ticks) {
  SfTransformTask *task = calloc(1, sizeof *task);
  if (!task) sf_oom();
  task->rc = 1;
  task->t = sf_transform_retain(t);
  task->op = op;
  task->ticks = ticks;
  ScrClosure *cb = scr_closure_new((void *)&sf_transform_tick_task, 1);
  cb->caps[0] = scr_box_new_obj(&sf_transform_task_retain_v,
                                &sf_transform_task_release_v, NULL);
  scr_box_set_ref(cb->caps[0], task); /* the box takes the reference */
  scr_queue_microtask(cb);
}

/* ── WritableStream abstract operations ── */

static bool sfw_close_queued_or_in_flight(const SfTransform *t) {
  return t->close_request || t->in_flight_close;
}

static bool sfw_has_operation_in_flight(const SfTransform *t) {
  return t->in_flight || t->in_flight_close;
}

static void sfw_writer_ensure_ready_rejected(SfWriter *w, ScrDyn *reason) {
  if (!scr_promise_is_pending(w->ready)) {
    scr_promise_release(w->ready);
    w->ready = scr_promise_new();
  }
  sf_reject_promise_reason(w->ready, reason);
  scr_promise_mark_handled(w->ready);
}

static void sfw_writer_ensure_closed_rejected(SfWriter *w, ScrDyn *reason) {
  if (!scr_promise_is_pending(w->closed)) {
    scr_promise_release(w->closed);
    w->closed = scr_promise_new();
  }
  sf_reject_promise_reason(w->closed, reason);
  scr_promise_mark_handled(w->closed);
}

static void sfw_update_backpressure(SfTransform *t, bool backpressure) {
  SfWriter *w = t->writer;
  if (w && backpressure != t->backpressure) {
    if (backpressure) {
      scr_promise_release(w->ready);
      w->ready = scr_promise_new();
      scr_promise_mark_handled(w->ready);
    } else {
      scr_promise_fulfill_void(w->ready);
    }
  }
  t->backpressure = backpressure;
}

static void sfw_reject_close_and_closed(SfTransform *t) {
  if (t->close_request) {
    sf_reject_promise_reason(t->close_request, t->stored_error);
    scr_promise_release(t->close_request);
    t->close_request = NULL;
  }
  if (t->writer) {
    sf_reject_promise_reason(t->writer->closed, t->stored_error);
    scr_promise_mark_handled(t->writer->closed);
  }
}

static void sft_abort_algorithm(SfTransform *t, ScrDyn *reason);

static void sfw_finish_erroring(SfTransform *t) {
  t->state = SFW_ERRORED;
  /* The controller's queue resets; every queued write rejects. */
  while (t->head) {
    SfWriteReq *w = t->head;
    t->head = w->next;
    sf_reject_promise_reason(w->promise, t->stored_error);
    sf_write_req_free(w);
  }
  t->tail = NULL;
  t->queue_size = 0;
  t->close_queued = false;
  if (!t->has_pending_abort) {
    sfw_reject_close_and_closed(t);
    return;
  }
  if (t->pending_abort_was_erroring) {
    t->has_pending_abort = false;
    sf_reject_promise_reason(t->pending_abort, t->stored_error);
    scr_promise_release(t->pending_abort);
    t->pending_abort = NULL;
    scr_dyn_release(t->pending_abort_reason);
    t->pending_abort_reason = NULL;
    sfw_reject_close_and_closed(t);
    return;
  }
  /* The sink's abort runs; its promise settles the abort request. */
  sft_abort_algorithm(t, t->pending_abort_reason);
}

static void sfw_start_erroring(SfTransform *t, ScrDyn *reason) {
  t->state = SFW_ERRORING;
  scr_dyn_release(t->stored_error);
  t->stored_error = scr_dyn_retain(reason);
  if (t->writer) sfw_writer_ensure_ready_rejected(t->writer, reason);
  if (!sfw_has_operation_in_flight(t) && t->started) sfw_finish_erroring(t);
}

static void sfw_deal_with_rejection(SfTransform *t, ScrDyn *error) {
  if (t->state == SFW_WRITABLE) {
    sfw_start_erroring(t, error);
    return;
  }
  sfw_finish_erroring(t);
}

static void sfw_error_if_needed(SfTransform *t, ScrDyn *error) {
  if (t->state == SFW_WRITABLE) sfw_start_erroring(t, error);
}

static void sft_set_backpressure(SfTransform *t, bool backpressure);
static void sft_sink_write(SfTransform *t);
static void sft_sink_close(SfTransform *t);

static void sfw_advance_queue(SfTransform *t) {
  if (!t->started || t->in_flight || t->in_flight_close) return;
  if (t->state == SFW_ERRORING) {
    sfw_finish_erroring(t);
    return;
  }
  if (t->head) {
    SfWriteReq *w = t->head;
    t->head = w->next;
    if (!t->head) t->tail = NULL;
    w->next = NULL;
    t->in_flight = w;
    sft_sink_write(t);
    return;
  }
  if (t->close_queued) {
    t->close_queued = false;
    t->in_flight_close = t->close_request;
    t->close_request = NULL;
    sft_sink_close(t);
  }
}

static void sfw_finish_write(SfTransform *t, ScrDyn *error) {
  SfWriteReq *w = t->in_flight;
  t->in_flight = NULL;
  if (error) {
    sf_reject_promise_reason(w->promise, error);
    sf_write_req_free(w);
    sfw_deal_with_rejection(t, error);
    return;
  }
  scr_promise_fulfill_void(w->promise);
  sf_write_req_free(w);
  if (t->queue_size) t->queue_size--;
  if (!sfw_close_queued_or_in_flight(t) && t->state == SFW_WRITABLE) {
    sfw_update_backpressure(t, t->queue_size >= 1);
  }
  sfw_advance_queue(t);
}

static void sfw_finish_close(SfTransform *t, ScrDyn *error) {
  ScrPromise *p = t->in_flight_close;
  t->in_flight_close = NULL;
  if (error) {
    sf_reject_promise_reason(p, error);
    scr_promise_release(p);
    if (t->has_pending_abort) {
      t->has_pending_abort = false;
      sf_reject_promise_reason(t->pending_abort, error);
      scr_promise_release(t->pending_abort);
      t->pending_abort = NULL;
      scr_dyn_release(t->pending_abort_reason);
      t->pending_abort_reason = NULL;
    }
    sfw_deal_with_rejection(t, error);
    return;
  }
  scr_promise_fulfill_void(p);
  scr_promise_release(p);
  if (t->state == SFW_ERRORING) {
    scr_dyn_release(t->stored_error);
    t->stored_error = NULL;
    if (t->has_pending_abort) {
      t->has_pending_abort = false;
      scr_promise_fulfill_void(t->pending_abort);
      scr_promise_release(t->pending_abort);
      t->pending_abort = NULL;
      scr_dyn_release(t->pending_abort_reason);
      t->pending_abort_reason = NULL;
    }
  }
  t->state = SFW_CLOSED;
  if (t->writer) scr_promise_fulfill_void(t->writer->closed);
}

/* WritableStreamAbort: +1 promise. */
static ScrPromise *sfw_abort(SfTransform *t, ScrDyn *reason) {
  if (t->state == SFW_CLOSED || t->state == SFW_ERRORED) {
    return sf_promise_resolved();
  }
  if (t->has_pending_abort) return scr_promise_retain(t->pending_abort);
  bool was_erroring = t->state == SFW_ERRORING;
  ScrPromise *p = scr_promise_new();
  t->has_pending_abort = true;
  t->pending_abort = scr_promise_retain(p);
  t->pending_abort_reason =
      scr_dyn_retain(was_erroring ? scr_dyn_undefined() : reason);
  t->pending_abort_was_erroring = was_erroring;
  if (!was_erroring) sfw_start_erroring(t, reason);
  return p;
}

/* WritableStreamClose: +1 promise. */
static ScrPromise *sfw_close(SfTransform *t) {
  if (t->state == SFW_CLOSED || t->state == SFW_ERRORED) {
    char message[64];
    snprintf(message, sizeof message, "WritableStream is %s",
             t->state == SFW_CLOSED ? "closed" : "errored");
    return sf_promise_invalid_state(message);
  }
  ScrPromise *p = scr_promise_new();
  t->close_request = scr_promise_retain(p);
  if (t->writer && t->backpressure && t->state == SFW_WRITABLE) {
    scr_promise_fulfill_void(t->writer->ready);
  }
  t->close_queued = true;
  sfw_advance_queue(t);
  return p;
}

/* WritableStreamDefaultWriterWrite: +1 promise. */
static ScrPromise *sfw_writer_write(SfWriter *w, ScrDyn *chunk) {
  SfTransform *t = w->stream;
  if (!t) return sf_promise_invalid_state("Writer is not bound to a WritableStream");
  if (t->state == SFW_ERRORED || t->state == SFW_ERRORING) {
    return sf_promise_rejected_with(t->stored_error);
  }
  if (sfw_close_queued_or_in_flight(t) || t->state == SFW_CLOSED) {
    return sf_promise_invalid_state("WritableStream is closed");
  }
  SfWriteReq *req = calloc(1, sizeof *req);
  if (!req) sf_oom();
  req->chunk = scr_dyn_retain(chunk);
  req->promise = scr_promise_new();
  ScrPromise *p = scr_promise_retain(req->promise);
  if (t->tail) t->tail->next = req;
  else t->head = req;
  t->tail = req;
  t->queue_size++;
  sfw_update_backpressure(t, t->queue_size >= 1);
  sfw_advance_queue(t);
  return p;
}

static SfWriter *sfw_get_writer(SfTransform *t) {
  if (t->writer) {
    sf_invalid_state("WritableStream is locked");
    return NULL;
  }
  SfWriter *w = calloc(1, sizeof *w);
  if (!w) sf_oom();
  w->rc = 1;
  w->stream = t;
  w->ready = scr_promise_new();
  w->closed = scr_promise_new();
  scr_promise_mark_handled(w->ready);
  scr_promise_mark_handled(w->closed);
  switch (t->state) {
    case SFW_WRITABLE:
      if (sfw_close_queued_or_in_flight(t) || !t->backpressure) {
        scr_promise_fulfill_void(w->ready);
      }
      break;
    case SFW_ERRORING:
      sf_reject_promise_reason(w->ready, t->stored_error);
      break;
    case SFW_CLOSED:
      scr_promise_fulfill_void(w->ready);
      scr_promise_fulfill_void(w->closed);
      break;
    default:
      sf_reject_promise_reason(w->ready, t->stored_error);
      sf_reject_promise_reason(w->closed, t->stored_error);
      break;
  }
  t->writer = w;
  w->rc++; /* the stream's ownership */
  return w;
}

static void sfw_writer_release_lock(SfWriter *w) {
  SfTransform *t = w->stream;
  if (!t) return;
  sf_invalid_state("Writer has been released");
  ScrCaught *caught = scr_exc_take();
  ScrDyn *released = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  sfw_writer_ensure_ready_rejected(w, released);
  sfw_writer_ensure_closed_rejected(w, released);
  scr_dyn_release(released);
  size_t handle_refs = w->handle_refs;
  t->writer = NULL;
  w->stream = NULL;
  sf_writer_release(w); /* the stream's ownership */
  while (handle_refs-- > 0) sf_transform_release(t);
}

/* ── TransformStream algorithms (identity transformer) ── */

static void sft_set_backpressure(SfTransform *t, bool backpressure) {
  if (t->bp_change) {
    scr_promise_fulfill_void(t->bp_change);
    scr_promise_release(t->bp_change);
  }
  t->bp_change = scr_promise_new();
  t->t_backpressure = backpressure;
  if (t->write_waiting) {
    t->write_waiting = false;
    sf_transform_defer(t, SFT_WRITE_CONTINUE, 1);
  }
}

/* After an enqueue: whether a read is still waiting. A fetch upload's read
 * was just satisfied by the chunk, and it reads again through the next
 * pull, as a reader's next read() does. */
static bool sft_readable_wants_chunk(const SfStream *r) {
  return r->collector || (r->reader && r->reader->pending_head);
}

/* The readable side is closed or errored: a pull still waiting on
 * bp_change can no longer receive a chunk, so complete it. */
static void sft_finish_pull(SfTransform *t) {
  if (t->bp_change && scr_promise_is_pending(t->bp_change)) scr_promise_fulfill_void(t->bp_change);
}

static bool sft_readable_can_enqueue(const SfStream *r) {
  return !r->close_requested && !r->closed && !r->error;
}

/* TransformStreamErrorWritableAndUnblockWrite */
static void sft_error_writable(SfTransform *t, ScrDyn *error) {
  sfw_error_if_needed(t, error);
  if (t->t_backpressure) sft_set_backpressure(t, false);
}

/* The identity transform's enqueue: NULL on success, else +1 error. */
static ScrDyn *sft_perform_transform(SfTransform *t, ScrDyn *chunk) {
  SfStream *r = t->readable;
  if (!sft_readable_can_enqueue(r)) {
    sf_invalid_state("Unable to enqueue");
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    scr_caught_release(caught);
    sft_error_writable(t, error);
    return error;
  }
  sf_stream_enqueue_value(r, chunk);
  if (scr_exc_pending()) {
    ScrCaught *caught = scr_exc_take();
    ScrDyn *error = scr_caught_to_dyn(caught);
    scr_caught_release(caught);
    sf_stream_error(r, error);
    sft_error_writable(t, error);
    return error;
  }
  bool backpressure = !sft_readable_wants_chunk(r);
  if (backpressure != t->t_backpressure) sft_set_backpressure(t, true);
  return NULL;
}

static void sft_sink_write(SfTransform *t) {
  if (t->t_backpressure) {
    t->write_waiting = true;
    return;
  }
  ScrDyn *error = sft_perform_transform(t, t->in_flight->chunk);
  if (error) {
    scr_dyn_release(t->write_error);
    t->write_error = error;
  }
  sf_transform_defer(t, SFT_WRITE_DONE, 2);
}

static void sft_sink_close(SfTransform *t) {
  if (!t->finish) {
    t->finish = scr_promise_new();
    scr_promise_mark_handled(t->finish);
    sf_transform_defer(t, SFT_CLOSE_DONE, 1);
    return;
  }
  /* A cancel or abort already finished the transform. */
  sf_transform_defer(t, SFT_CLOSE_DONE, 1);
}

static void sft_abort_algorithm(SfTransform *t, ScrDyn *reason) {
  (void)reason;
  t->abort_joins_finish = t->finish != NULL;
  if (!t->finish) {
    t->finish = scr_promise_new();
    scr_promise_mark_handled(t->finish);
  }
  sf_transform_defer(t, SFT_ABORT_DONE, 1);
}

static void sf_transform_step(SfTransform *t, int op) {
  switch (op) {
    case SFT_WRITE_CONTINUE: {
      if (!t->in_flight) return;
      if (t->state == SFW_ERRORING) {
        ScrDyn *error = scr_dyn_retain(t->stored_error);
        scr_dyn_release(t->write_error);
        t->write_error = error;
      } else {
        ScrDyn *error = sft_perform_transform(t, t->in_flight->chunk);
        if (error) {
          scr_dyn_release(t->write_error);
          t->write_error = error;
        }
      }
      sf_transform_defer(t, SFT_WRITE_DONE, 3);
      return;
    }
    case SFT_WRITE_DONE: {
      if (!t->in_flight) return;
      ScrDyn *error = t->write_error;
      t->write_error = NULL;
      sfw_finish_write(t, error);
      scr_dyn_release(error);
      return;
    }
    case SFT_CLOSE_DONE: {
      SfStream *r = t->readable;
      ScrDyn *error = NULL;
      if (r->error) {
        error = scr_dyn_retain(r->error);
      } else {
        sf_stream_close(r);
      }
      sft_finish_pull(t);
      /* Node resolves the sink's finish — and with it the writer's close
       * promise — after the readable side's pending body reads settle. The
       * close above queues a body read's settle job, so the finish takes
       * the next microtask: the read's continuation keeps its place ahead
       * of the writer's. */
      t->close_settle_error = error; /* the field owns the reference */
      sf_transform_defer(t, SFT_CLOSE_SETTLE, 1);
      return;
    }
    case SFT_CLOSE_SETTLE: {
      ScrDyn *error = t->close_settle_error;
      t->close_settle_error = NULL;
      if (t->finish && scr_promise_is_pending(t->finish)) {
        if (error) sf_reject_promise_reason(t->finish, error);
        else scr_promise_fulfill_void(t->finish);
      }
      if (t->in_flight_close) sfw_finish_close(t, error);
      scr_dyn_release(error);
      return;
    }
    case SFT_ABORT_DONE: {
      SfStream *r = t->readable;
      scr_dyn_release(t->abort_settle_error);
      t->abort_settle_error = NULL;
      if (t->abort_joins_finish && !scr_promise_is_pending(t->finish)) {
        /* The cancel or close that created the finish promise settled
         * it; the abort request takes its result. */
        if (scr_promise_is_rejected(t->finish))
          t->abort_settle_error = scr_promise_reason_dyn(t->finish);
      } else {
        ScrDyn *reason = t->pending_abort_reason
                             ? scr_dyn_retain(t->pending_abort_reason)
                             : scr_dyn_retain(scr_dyn_undefined());
        bool readable_errored = r->error != NULL;
        if (!readable_errored) sf_stream_error(r, reason);
        sft_finish_pull(t);
        /* The sink abort algorithm's finish promise, which a
         * readable.cancel() after the abort answers too: rejected with the
         * readable side's stored error when it had already errored, else
         * resolved. */
        if (t->finish && scr_promise_is_pending(t->finish)) {
          if (readable_errored) sf_reject_promise_reason(t->finish, r->error);
          else scr_promise_fulfill_void(t->finish);
        }
        if (readable_errored) t->abort_settle_error = scr_dyn_retain(r->error);
        scr_dyn_release(reason);
      }
      /* WritableStreamFinishErroring settles the abort request in a
       * reaction to the sink abort's promise, two turns after it. */
      sf_transform_defer(t, SFT_ABORT_SETTLE, 2);
      return;
    }
    case SFT_ABORT_SETTLE: {
      ScrDyn *error = t->abort_settle_error;
      t->abort_settle_error = NULL;
      if (t->has_pending_abort) {
        t->has_pending_abort = false;
        if (error) sf_reject_promise_reason(t->pending_abort, error);
        else scr_promise_fulfill_void(t->pending_abort);
        scr_promise_release(t->pending_abort);
        t->pending_abort = NULL;
        scr_dyn_release(t->pending_abort_reason);
        t->pending_abort_reason = NULL;
      }
      sfw_reject_close_and_closed(t);
      scr_dyn_release(error);
      return;
    }
    case SFT_CANCEL_DONE: {
      ScrDyn *reason = t->cancel_reason;
      t->cancel_reason = NULL;
      if (t->state == SFW_ERRORED) {
        sf_reject_promise_reason(t->finish, t->stored_error);
      } else {
        sfw_error_if_needed(t, reason ? reason : scr_dyn_undefined());
        if (t->t_backpressure) sft_set_backpressure(t, false);
        sft_finish_pull(t);
        scr_promise_fulfill_void(t->finish);
      }
      scr_dyn_release(reason);
      return;
    }
    case SFT_START: {
      /* Both sides start one turn after construction, the writable side
       * first (Node registers its start reaction first). */
      t->started = true;
      sfw_advance_queue(t);
      SfStream *r = t->readable;
      r->started = true;
      if (!r->close_requested && !r->closed && !r->error) {
        sf_stream_drain(r);
        sf_stream_pull(r);
      }
      return;
    }
  }
}

/* The readable side's pull: release backpressure; the pull completes when
 * backpressure changes again. */
static ScrDyn *sft_pull_thunk(ScrClosure *cb, ScrDyn *const *args,
                              size_t argc) {
  (void)args;
  (void)argc;
  SfTransform *t = (SfTransform *)scr_box_get_ref(cb->caps[0]);
  sft_set_backpressure(t, false);
  ScrDyn *out = scr_dyn_new_promise(t->bp_change);
  sf_transform_release(t);
  return out;
}

/* The readable side's cancel (TransformStreamDefaultSourceCancelAlgorithm):
 * errors the writable side with the reason and unblocks a waiting write. */
static ScrDyn *sft_cancel_thunk(ScrClosure *cb, ScrDyn *const *args,
                                size_t argc) {
  SfTransform *t = (SfTransform *)scr_box_get_ref(cb->caps[0]);
  ScrDyn *reason = argc ? args[0] : scr_dyn_undefined();
  if (!t->finish) {
    t->finish = scr_promise_new();
    scr_promise_mark_handled(t->finish);
    scr_dyn_release(t->cancel_reason);
    t->cancel_reason = scr_dyn_retain(reason);
    /* The (identity) cancel algorithm's resolved promise reacts a turn
     * later. */
    sf_transform_defer(t, SFT_CANCEL_DONE, 1);
  }
  ScrDyn *out = scr_dyn_new_promise(t->finish);
  sf_transform_release(t);
  return out;
}

static ScrDyn *sft_func(SfTransform *t, ScrDynThunk thunk, const char *name) {
  ScrClosure *cb = scr_closure_new((void *)thunk, 1);
  cb->caps[0] = sf_transform_box(t);
  return scr_dyn_new_func(cb, thunk, 1, "(controller)", name);
}

ScrDyn *scr_fetch_transform_new(void) {
  SfTransform *t = calloc(1, sizeof *t);
  if (!t) sf_oom();
  t->rc = 1;
  t->state = SFW_WRITABLE;
  SfStream *r = sf_stream_new_native();
  r->started = false;
  r->hwm_zero = true;
  r->pull_cb = sft_func(t, &sft_pull_thunk, "pull");
  r->cancel_cb = sft_func(t, &sft_cancel_thunk, "cancel");
  r->source_this = scr_dyn_retain(scr_dyn_undefined());
  sf_stream_track_callbacks(r);
  t->readable = r;
  /* The writable side's high-water mark of 1 leaves room: no backpressure.
   * The readable side's 0 does: writes wait for a read. */
  t->backpressure = false;
  sft_set_backpressure(t, true);
  sf_transform_defer(t, SFT_START, 1);
  ScrDyn *out = scr_dyn_new_handle(t, SCR_DYNH_WEB_TRANSFORM);
  sf_transform_release(t);
  return out;
}

static ScrDyn *sf_transform_get(void *ptr, const char *key, size_t len) {
  SfTransform *t = ptr;
  if (sf_name(key, len, "readable")) {
    return scr_dyn_new_handle(t->readable, SCR_DYNH_WEB_STREAM);
  }
  if (sf_name(key, len, "writable")) {
    return scr_dyn_new_handle(t, SCR_DYNH_WEB_WRITABLE);
  }
  return NULL;
}

static ScrDyn *sf_transform_invoke(void *ptr, ScrDyn *self,
                                   const char *method, ScrDyn *const *args,
                                   size_t argc, const char *what) {
  (void)ptr;
  (void)self;
  (void)args;
  (void)argc;
  (void)method;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_promise_dyn(ScrPromise *p) {
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

static ScrDyn *sf_writable_invoke(void *ptr, ScrDyn *self,
                                  const char *method, ScrDyn *const *args,
                                  size_t argc, const char *what) {
  SfTransform *t = ptr;
  (void)self;
  if (strcmp(method, "getWriter") == 0) {
    SfWriter *w = sfw_get_writer(t);
    if (!w) return NULL;
    ScrDyn *out = scr_dyn_new_handle(w, SCR_DYNH_WEB_WRITER);
    sf_writer_release(w);
    return out;
  }
  if (strcmp(method, "abort") == 0) {
    if (t->writer) {
      return sf_promise_dyn(
          sf_promise_invalid_state("WritableStream is locked"));
    }
    return sf_promise_dyn(sfw_abort(t, argc ? args[0] : scr_dyn_undefined()));
  }
  if (strcmp(method, "close") == 0) {
    if (t->writer) {
      return sf_promise_dyn(
          sf_promise_invalid_state("WritableStream is locked"));
    }
    if (sfw_close_queued_or_in_flight(t)) {
      return sf_promise_dyn(
          sf_promise_invalid_state("WritableStream is closed"));
    }
    return sf_promise_dyn(sfw_close(t));
  }
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_writable_get(void *ptr, const char *key, size_t len) {
  SfTransform *t = ptr;
  if (sf_name(key, len, "locked")) return scr_dyn_new_bool(t->writer != NULL);
  return NULL;
}

static ScrDyn *sf_writer_invoke(void *ptr, ScrDyn *self, const char *method,
                                ScrDyn *const *args, size_t argc,
                                const char *what) {
  SfWriter *w = ptr;
  (void)self;
  if (strcmp(method, "write") == 0) {
    return sf_promise_dyn(
        sfw_writer_write(w, argc ? args[0] : scr_dyn_undefined()));
  }
  if (strcmp(method, "close") == 0) {
    SfTransform *t = w->stream;
    if (!t) {
      return sf_promise_dyn(sf_promise_invalid_state(
          "Writer is not bound to a WritableStream"));
    }
    if (sfw_close_queued_or_in_flight(t)) {
      return sf_promise_dyn(
          sf_promise_invalid_state("WritableStream is closed"));
    }
    return sf_promise_dyn(sfw_close(t));
  }
  if (strcmp(method, "abort") == 0) {
    SfTransform *t = w->stream;
    if (!t) {
      return sf_promise_dyn(sf_promise_invalid_state(
          "Writer is not bound to a WritableStream"));
    }
    return sf_promise_dyn(sfw_abort(t, argc ? args[0] : scr_dyn_undefined()));
  }
  if (strcmp(method, "releaseLock") == 0) {
    sfw_writer_release_lock(w);
    return scr_dyn_retain(scr_dyn_undefined());
  }
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_writer_get(void *ptr, const char *key, size_t len) {
  SfWriter *w = ptr;
  if (sf_name(key, len, "ready")) return scr_dyn_new_promise(w->ready);
  if (sf_name(key, len, "closed")) return scr_dyn_new_promise(w->closed);
  if (sf_name(key, len, "desiredSize")) {
    SfTransform *t = w->stream;
    if (!t) {
      sf_invalid_state("Writer is not bound to a WritableStream");
      return NULL;
    }
    if (t->state == SFW_ERRORED || t->state == SFW_ERRORING) {
      return scr_dyn_new_null();
    }
    if (t->state == SFW_CLOSED) return scr_dyn_new_num(0);
    return scr_dyn_new_num(1.0 - (double)t->queue_size);
  }
  return NULL;
}

/* ── Response ────────────────────────────────────────────────────── */

static void sf_response_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  SfResponse *r = ptr;
  if (r->headers) visit(r->headers, ctx);
  if (r->props) visit(r->props, ctx);
}

static void sf_response_gcfree(void *ptr) {
  SfResponse *r = ptr;
  sf_notify_released(r);
  scr_weak_dispose_inline(r);
  sf_stream_release(r->body);
  scr_str_release(r->url);
  scr_str_release(r->status_text);
  scr_arr_release(r->light_record);
  scr_cyc_free(r);
}

static void sf_response_destroy(void *ptr) {
  SfResponse *r = ptr;
  scr_dyn_release(r->props);
  r->props = NULL;
  sf_headers_release(r->headers);
  r->headers = NULL;
  sf_response_gcfree(r);
}

static ScrCycType sf_response_cyc_type = {
    &sf_response_trace, &sf_response_gcfree, SCR_CYC_KIND_NONE, 0};

static void sf_response_adopt_props(void *h, ScrDyn *props) {
  ((SfResponse *)h)->props = props;
}

static SfResponse *sf_response_retain(SfResponse *r) {
  r->rc++;
  return r;
}

static void sf_response_release(SfResponse *r) {
  if (!r) return;
  if (--r->rc == 0) {
    scr_cyc_dead(r);
    scr_rc_destroy(r, sf_response_destroy);
  } else {
    scr_cyc_released(r);
  }
}

static void *sf_response_retain_v(void *p) {
  return sf_response_retain((SfResponse *)p);
}
static void sf_response_release_v(void *p) {
  sf_response_release((SfResponse *)p);
}

/* A read the package's lightweight Response answers from its native
 * response materializes it; status, ok and headers keep it light, and a
 * headers read turns the header form into a Headers object. */
static void sf_response_materialize(SfResponse *r) {
  r->light = 0;
}

static ScrPromise *sf_response_collect(SfResponse *r, int mode) {
  if (!r->null_body) {
    /* The blob type is read when the read settles, so the header list
     * travels with the collector. */
    SfHeaders *blob_headers =
        mode == SF_COLLECT_BLOB && r->headers ? sf_headers_retain(r->headers) : NULL;
    ScrPromise *p = sf_stream_collect(r->body, mode, blob_headers, 0);
    sf_headers_release(blob_headers);
    return p;
  }
  /* A null body settles its payload here, so its type is the header's
   * value at the call. */
  ScrStr *blob_type = NULL;
  if (mode == SF_COLLECT_BLOB && r->headers)
    blob_type = sf_response_blob_type(r->headers);

  /*
   * A null body is not a disturbed empty stream: body stays null,
   * bodyUsed stays false, and the body readers may be called repeatedly.
   * Each call therefore consumes its own empty payload.
   */
  ScrPromise *p = scr_promise_new();
  ScrDyn *value = NULL;
  if (mode == SF_COLLECT_JSON) {
    ScrStr *empty = scr_str_new("", 0);
    value = scr_json_parse(empty);
    scr_str_release(empty);
  } else if (mode == SF_COLLECT_TEXT) {
    ScrStr *empty = scr_str_new("", 0);
    value = scr_dyn_new_str(empty);
    scr_str_release(empty);
  } else {
    ScrBytes *empty = scr_bytes_new(SCR_BYTES_U8, 0);
    if (mode == SF_COLLECT_BLOB) {
      value = sf_blob_value(empty, blob_type);
    } else {
      value = mode == SF_COLLECT_ARRAY_BUFFER ? scr_array_buffer_from_bytes(empty) : scr_dyn_new_bytes(empty);
    }
    scr_bytes_release(empty);
  }
  scr_str_release(blob_type);
  if (scr_exc_pending()) {
    scr_dyn_release(value);
    scr_promise_reject_pending(p);
  } else {
    scr_promise_fulfill_ref(p, value, &scr_dyn_retain_v,
                            &scr_dyn_release_v, NULL);
  }
  return p;
}

/* The body and metadata copy of Response.clone and Request.clone (undici
 * cloneResponse/cloneBody): the body tees, so the original and the clone
 * each keep one branch, and the clone's headers are a copy with the same
 * guard. NULL with a TypeError pending when the body is unusable. */
static SfResponse *sf_response_clone(SfResponse *r, const char *unusable) {
  if (!r->null_body &&
      (r->body->disturbed || r->body->reader || r->body->internal_lock || sf_view_unusable(r->body))) {
    sf_type_error(unusable);
    return NULL;
  }
#ifdef SCR_HANDLE_CLASSES
  /* A body with a web view tees through it; each side reads one branch. */
  SfStream *viewed[2] = {NULL, NULL};
  if (!r->null_body && r->body->web_view) {
    ScrDyn *branches = scr_dyn_invoke(r->body->web_view, "tee", NULL, 0, "ReadableStream.tee");
    if (!branches) return NULL;
    for (int i = 0; i < 2; i++) {
      ScrDyn *reading = sf_web_body(branches->v.arr.items[i]);
      if (!reading) {
        sf_stream_release(viewed[0]);
        scr_dyn_release(branches);
        return NULL;
      }
      viewed[i] = sf_stream_retain((SfStream *)reading->v.handle.ptr);
      viewed[i]->u8_chunks = r->body->u8_chunks;
      scr_dyn_release(reading);
    }
    scr_dyn_release(branches);
  }
#endif
  SfResponse *c = scr_cyc_alloc(sizeof *c, &sf_response_cyc_type);
  c->rc = 1;
  if (r->null_body) {
    c->body = sf_stream_new_native();
    sf_stream_close(c->body);
  } else {
    SfStream *branches[2];
#ifdef SCR_HANDLE_CLASSES
    if (viewed[0]) {
      branches[0] = viewed[0];
      branches[1] = viewed[1];
    } else {
      sf_stream_tee(r->body, branches);
    }
#else
    sf_stream_tee(r->body, branches);
#endif
    sf_stream_release(r->body);
    r->body = branches[0];
    c->body = branches[1];
  }
  c->headers = sf_headers_copy(r->headers);
  c->url = scr_str_retain(r->url);
  c->status_text = scr_str_retain(r->status_text);
  c->status = r->status;
  c->redirected = r->redirected;
  c->response_type = r->response_type;
  c->null_body = r->null_body;
  c->light_length = r->light_length;
  return c;
}

static ScrDyn *sf_response_invoke(void *ptr, ScrDyn *self,
                                  const char *method,
                                  ScrDyn *const *args, size_t argc,
                                  const char *what) {
  SfResponse *r = ptr;
  sf_response_materialize(r);
  if (strcmp(method, "clone") == 0) {
    SfResponse *c = sf_response_clone(
        r, "Response.clone: Body has already been consumed.");
    if (!c) return NULL;
    ScrDyn *out = scr_dyn_new_handle(c, SCR_DYNH_FETCH_RESPONSE);
    sf_response_release(c);
    return out;
  }
  int mode = -1;
  if (strcmp(method, "json") == 0) mode = SF_COLLECT_JSON;
  else if (strcmp(method, "text") == 0) mode = SF_COLLECT_TEXT;
  else if (strcmp(method, "bytes") == 0) mode = SF_COLLECT_BYTES;
  else if (strcmp(method, "arrayBuffer") == 0) mode = SF_COLLECT_ARRAY_BUFFER;
  else if (strcmp(method, "blob") == 0) mode = SF_COLLECT_BLOB;
  if (mode >= 0) {
    ScrPromise *p = sf_response_collect(r, mode);
    ScrDyn *out = scr_dyn_new_promise(p);
    scr_promise_release(p);
    return out;
  }
  (void)args;
  (void)self;
  sf_not_function(what);
  return NULL;
}

static ScrDyn *sf_response_get(void *ptr, const char *key, size_t len) {
  SfResponse *r = ptr;
  if (sf_name(key, len, "type")) {
    const char *type = r->response_type == 2 ? "error" : r->response_type == 1 ? "basic" : "default";
    ScrStr *text = scr_str_new(type, strlen(type));
    ScrDyn *out = scr_dyn_new_str(text);
    scr_str_release(text);
    return out;
  }
  if (sf_name(key, len, "status")) return scr_dyn_new_num((double)r->status);
  if (sf_name(key, len, "ok")) {
    return scr_dyn_new_bool(r->status >= 200 && r->status <= 299);
  }
  if (sf_name(key, len, "headers")) {
    if (r->light == 1) {
      r->light = 2;
      r->light_default_ct = !r->null_body;
    } else if (r->light == 3) {
      r->light = 2;
    }
    return scr_dyn_new_handle(r->headers, SCR_DYNH_FETCH_HEADERS);
  }
  if (sf_name(key, len, "body") || sf_name(key, len, "bodyUsed") ||
      sf_name(key, len, "url") || sf_name(key, len, "redirected") ||
      sf_name(key, len, "statusText"))
    sf_response_materialize(r);
  if (sf_name(key, len, "bodyUsed")) {
#ifdef SCR_HANDLE_CLASSES
    /* A read, cancel or pipe started on the web view disturbs it at once,
     * before its pull reaches this stream. */
    if (!r->null_body && r->body->web_view && scr_web_stream_bridge->disturbed(r->body->web_view))
      return scr_dyn_new_bool(true);
#endif
    return scr_dyn_new_bool(!r->null_body && r->body->disturbed);
  }
  if (sf_name(key, len, "body")) {
    return r->null_body
               ? scr_dyn_new_null()
               : scr_dyn_new_handle(r->body, SCR_DYNH_WEB_STREAM);
  }
  if (sf_name(key, len, "url")) return scr_dyn_new_str(r->url);
  if (sf_name(key, len, "redirected")) {
    return scr_dyn_new_bool(r->redirected);
  }
  if (sf_name(key, len, "statusText")) {
    return scr_dyn_new_str(r->status_text);
  }
  return NULL;
}

static ScrPromise *sf_response_collect_dyn(ScrDyn *response, int mode) {
  if (!response || response->kind != SCR_DYN_HANDLE ||
      response->v.handle.tag != SCR_DYNH_FETCH_RESPONSE) {
    sf_type_error("Illegal invocation");
    return scr_promise_settled_ref(NULL, &scr_dyn_retain_v,
                                   &scr_dyn_release_v, NULL);
  }
  SfResponse *r = response->v.handle.ptr;
  sf_response_materialize(r);
  return sf_response_collect(r, mode);
}

ScrPromise *scr_fetch_response_stream_bytes(ScrDyn *response, size_t limit) {
  if (!response || response->kind != SCR_DYN_HANDLE ||
      response->v.handle.tag != SCR_DYNH_FETCH_RESPONSE) {
    sf_type_error("Illegal invocation");
    return scr_promise_settled_ref(NULL, &scr_dyn_retain_v,
                                   &scr_dyn_release_v, NULL);
  }
  SfResponse *r = response->v.handle.ptr;
  sf_response_materialize(r);
  if (!r->null_body) return sf_stream_collect(r->body, SF_COLLECT_WASM, NULL, limit);
  ScrPromise *p = scr_promise_new();
  ScrBytes *empty = scr_bytes_new(SCR_BYTES_U8, 0);
  scr_promise_fulfill_ref(p, scr_dyn_new_bytes(empty), &scr_dyn_retain_v, &scr_dyn_release_v, NULL);
  scr_bytes_release(empty);
  return p;
}

ScrPromise *scr_fetch_response_json(ScrDyn *response) {
  return sf_response_collect_dyn(response, SF_COLLECT_JSON);
}

ScrPromise *scr_fetch_response_text(ScrDyn *response) {
  return sf_response_collect_dyn(response, SF_COLLECT_TEXT);
}

ScrPromise *scr_fetch_response_array_buffer(ScrDyn *response) {
  return sf_response_collect_dyn(response, SF_COLLECT_ARRAY_BUFFER);
}

ScrPromise *scr_fetch_response_bytes(ScrDyn *response) {
  return sf_response_collect_dyn(response, SF_COLLECT_BYTES);
}

ScrPromise *scr_fetch_response_blob(ScrDyn *response) {
  return sf_response_collect_dyn(response, SF_COLLECT_BLOB);
}

/* ── fetch transfer ──────────────────────────────────────────────── */

static SfTransfer *sf_retain(SfTransfer *t) {
  t->rc++;
  return t;
}

static void sf_release(SfTransfer *t) {
  if (--t->rc > 0) return;
  scr_promise_release(t->promise);
  scr_url_release(t->url);
  scr_str_release(t->method);
  scr_arr_release(t->headers);
  scr_dyn_release(t->body);
  if (t->client) scr_http_client_release(t->client);
  scr_net_sock_release(t->response_socket);
  scr_bytes_release(t->inflate_pending);
  if (t->inflating) inflateEnd(&t->zs);
  sf_watch_free(t->signal_watch);
  sf_signal_release(t->signal);
  sf_stream_release(t->request_stream);
  sf_stream_release(t->response_stream);
  free(t);
}

static void *sf_retain_v(void *p) { return sf_retain((SfTransfer *)p); }
static void sf_release_v(void *p) { sf_release((SfTransfer *)p); }

static ScrClosure *sf_closure(SfTransfer *t, void *fn) {
  ScrClosure *cb = scr_closure_new(fn, 1);
  ScrBox *box = scr_box_new_obj(&sf_retain_v, &sf_release_v, NULL);
  scr_box_set_ref(box, sf_retain(t));
  cb->caps[0] = box;
  return cb;
}

static SfTransfer *sf_from(ScrClosure *cb) {
  return (SfTransfer *)scr_box_get_ref(cb->caps[0]);
}

static void sf_settle(SfTransfer *t) {
  if (t->done) return;
  t->done = true;
  if (t->signal_watch) {
    sf_watch_free(t->signal_watch);
    t->signal_watch = NULL;
  }
  if (t->request_stream && t->request_stream->request_owner == t) {
    t->request_stream->request_owner = NULL;
  }
  if (t->response_stream && t->response_stream->response_owner == t) {
    t->response_stream->response_owner = NULL;
  }
  if (t->client) {
    scr_http_client_release(t->client);
    t->client = NULL;
  }
  if (t->response_socket) {
    scr_net_sock_release(t->response_socket);
    t->response_socket = NULL;
    t->response_paused = false;
  }
  if (t->live) {
#ifdef SCR_RC_AUDIT
    /* the transfer is reachable from the head and its neighbors point
     * back at it */
    const SfTransfer *it = sf_live;
    while (it != NULL && it != t) it = it->next;
    if (it == NULL || (t->prev ? t->prev->next != t : sf_live != t) ||
        (t->next != NULL && t->next->prev != t)) {
      fprintf(stderr, "scr_fetch: the live transfer list's links disagree\n");
      abort();
    }
#endif
    t->live = false;
    if (t->prev) t->prev->next = t->next;
    else sf_live = t->next;
    if (t->next) t->next->prev = t->prev;
    t->prev = t->next = NULL;
    sf_release(t); /* registry reference */
  }
}

static void sf_reject(SfTransfer *t, const char *message) {
  if (t->done) return;
  sf_type_error(message);
  scr_promise_reject_pending(t->promise);
  sf_settle(t);
}

static void sf_reject_reason(SfTransfer *t, ScrDyn *reason) {
  if (t->done) return;
  sf_reject_promise_reason(t->promise, reason);
  sf_settle(t);
}

static void sf_transfer_abort_watch(SfSignalWatch *w, SfSignal *signal) {
  SfTransfer *t = w->owner;
  if (t->done) return;
  ScrDyn *reason = sf_signal_reason_ref(signal);
  if (t->request_stream && t->request_stream->request_owner == t) {
    SfStream *request = t->request_stream;
    request->request_owner = NULL;
    if (!request->close_requested && !request->closed && !request->error) {
      request->request_discarding = true;
      sf_stream_drain(request);
      sf_stream_pull(request);
    }
  }
  if (t->client) scr_http_client_destroy(t->client);
  if (t->response_sent && t->response_stream) {
    sf_stream_error(t->response_stream, reason);
    sf_settle(t);
  } else {
    sf_reject_reason(t, reason);
  }
  scr_dyn_release(reason);
}

static void sf_transfer_stream_error(SfTransfer *t, ScrDyn *reason) {
  if (!t || t->done) return;
  if (t->client) scr_http_client_destroy(t->client);
  if (t->response_sent && t->response_stream) {
    sf_stream_error(t->response_stream, reason);
    sf_settle(t);
  } else {
    sf_reject(t, "fetch failed");
  }
}

static bool sf_eq_ci(const ScrStr *s, const char *lit) {
  size_t n = strlen(lit);
  if (s->len != n) return false;
  for (size_t i = 0; i < n; i++) {
    char c = s->data[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    if (c != lit[i]) return false;
  }
  return true;
}

static ScrStr *sf_bare_host(const ScrStr *host) {
  if (host->len >= 2 && host->data[0] == '[' &&
      host->data[host->len - 1] == ']') {
    return scr_str_new(host->data + 1, host->len - 2);
  }
  return scr_str_retain((ScrStr *)host);
}

static int sf_port(const ScrUrl *u, int dflt) {
  if (u->port->len == 0) return dflt;
  int p = 0;
  for (size_t i = 0; i < u->port->len; i++) {
    p = p * 10 + (u->port->data[i] - '0');
  }
  return p;
}

static bool sf_bad_port(int port) {
  static const int ports[] = {SCR_FETCH_BAD_PORTS};
  for (size_t i = 0; i < sizeof ports / sizeof ports[0]; i++) {
    if (port == ports[i]) return true;
  }
  return false;
}

static ScrStr *sf_path(const ScrUrl *u) {
  size_t plen = (u->path->len > 0 ? u->path->len : 1) + u->query->len;
  char *buf = malloc(plen);
  if (!buf) sf_oom();
  size_t n = 0;
  if (u->path->len > 0) {
    memcpy(buf, u->path->data, u->path->len);
    n = u->path->len;
  } else {
    buf[n++] = '/';
  }
  memcpy(buf + n, u->query->data, u->query->len);
  n += u->query->len;
  ScrStr *out = scr_str_new(buf, n);
  free(buf);
  return out;
}

static ScrStr *sf_url_serialize(const ScrUrl *u) {
  size_t cap = u->scheme->len + u->userinfo->len + u->host->len +
               u->port->len + u->path->len + u->query->len + 8;
  char *buf = malloc(cap);
  if (!buf) sf_oom();
  size_t n = 0;
  memcpy(buf + n, u->scheme->data, u->scheme->len);
  n += u->scheme->len;
  buf[n++] = ':';
  if (u->has_authority) {
    buf[n++] = '/';
    buf[n++] = '/';
    if (u->userinfo->len > 0) {
      memcpy(buf + n, u->userinfo->data, u->userinfo->len);
      n += u->userinfo->len;
      buf[n++] = '@';
    }
    memcpy(buf + n, u->host->data, u->host->len);
    n += u->host->len;
    if (u->port->len > 0) {
      buf[n++] = ':';
      memcpy(buf + n, u->port->data, u->port->len);
      n += u->port->len;
    }
  }
  if (u->path->len > 0) {
    memcpy(buf + n, u->path->data, u->path->len);
    n += u->path->len;
  } else {
    buf[n++] = '/';
  }
  memcpy(buf + n, u->query->data, u->query->len);
  n += u->query->len;
  ScrStr *out = scr_str_new(buf, n);
  free(buf);
  return out;
}

static ScrUrl *sf_url_parse_quiet(ScrStr *text) {
  ScrUrl *url = scr_url_new(text);
  if (!url) scr_exc_clear();
  return url;
}

static bool sf_proxy_enabled;
static char *sf_http_proxy;
static char *sf_https_proxy;
static char *sf_all_proxy;
static char *sf_no_proxy;

static char *sf_env_copy(const char *lower, const char *upper) {
  const char *value = scr_getenv(lower);
  if (!value || value[0] == '\0') value = scr_getenv(upper);
  if (!value || value[0] == '\0') return NULL;
  size_t len = strlen(value);
  char *copy = malloc(len + 1);
  if (!copy) sf_oom();
  memcpy(copy, value, len + 1);
  return copy;
}

static void sf_proxy_snapshot(void) {
  const char *optin = scr_getenv("NODE_USE_ENV_PROXY");
  sf_proxy_enabled = optin && strcmp(optin, "1") == 0;
  if (!sf_proxy_enabled) return;
  sf_http_proxy = sf_env_copy("http_proxy", "HTTP_PROXY");
  sf_https_proxy = sf_env_copy("https_proxy", "HTTPS_PROXY");
  sf_all_proxy = sf_env_copy("all_proxy", "ALL_PROXY");
  sf_no_proxy = sf_env_copy("no_proxy", "NO_PROXY");
}

static void sf_proxy_snapshot_free(void) {
  free(sf_http_proxy);
  free(sf_https_proxy);
  free(sf_all_proxy);
  free(sf_no_proxy);
  sf_http_proxy = sf_https_proxy = sf_all_proxy = sf_no_proxy = NULL;
}

static int sf_hex_value(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

/* EnvHttpProxyAgent sends Basic proxy authentication only when the proxy
 * URL has both a username and a password. */
static bool sf_proxy_has_credentials(const ScrStr *userinfo) {
  const char *colon = memchr(userinfo->data, ':', userinfo->len);
  return colon != NULL && colon != userinfo->data &&
         colon + 1 < userinfo->data + userinfo->len;
}

/* EnvHttpProxyAgent derives Basic proxy authentication from the proxy URL's
 * decoded username/password. ScrUrl keeps the encoded userinfo as one string,
 * so decode it here. */
static ScrStr *sf_proxy_authorization(const ScrStr *userinfo) {
  char *plain = malloc(userinfo->len + 1);
  if (!plain) sf_oom();
  size_t plain_len = 0;
  for (size_t i = 0; i < userinfo->len;) {
    char c = userinfo->data[i];
    if (c == '%' && i + 2 < userinfo->len) {
      int hi = sf_hex_value(userinfo->data[i + 1]);
      int lo = sf_hex_value(userinfo->data[i + 2]);
      if (hi >= 0 && lo >= 0) {
        plain[plain_len++] = (char)((hi << 4) | lo);
        i += 3;
        continue;
      }
    }
    plain[plain_len++] = c;
    i++;
  }

  static const char b64[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t encoded_len = ((plain_len + 2) / 3) * 4;
  char *header = malloc(6 + encoded_len);
  if (!header) sf_oom();
  memcpy(header, "Basic ", 6);
  size_t out = 6;
  for (size_t i = 0; i < plain_len; i += 3) {
    unsigned b0 = (unsigned char)plain[i];
    unsigned b1 = i + 1 < plain_len ? (unsigned char)plain[i + 1] : 0;
    unsigned b2 = i + 2 < plain_len ? (unsigned char)plain[i + 2] : 0;
    unsigned triple = (b0 << 16) | (b1 << 8) | b2;
    header[out++] = b64[(triple >> 18) & 63];
    header[out++] = b64[(triple >> 12) & 63];
    header[out++] = i + 1 < plain_len ? b64[(triple >> 6) & 63] : '=';
    header[out++] = i + 2 < plain_len ? b64[triple & 63] : '=';
  }
  free(plain);
  ScrStr *result = scr_str_new(header, out);
  free(header);
  return result;
}

/* undici 7's EnvHttpProxyAgent NO_PROXY matching (Node's bundled undici
 * under NODE_USE_ENV_PROXY): entries split on commas and any whitespace, a
 * leading `.` or `*.` is stripped, and `*` exempts every host only when it
 * is the whole value — an entry `*` beside other entries names a host that
 * matches nothing. A bare hostname exempts its apex and its subdomains
 * alike. */
static bool sf_no_proxy_space(char c) {
  return c == ',' || c == ' ' || c == '\t' || c == '\n' || c == '\r' ||
         c == '\f' || c == '\v';
}

static bool sf_no_proxy_match(const char *list, const ScrStr *host,
                              int port) {
  if (strcmp(list, "*") == 0) return true;
  const char *p = list;
  while (*p) {
    while (*p != '\0' && sf_no_proxy_space(*p)) p++;
    const char *start = p;
    while (*p != '\0' && !sf_no_proxy_space(*p)) p++;
    size_t len = (size_t)(p - start);
    if (len == 0) continue;
    size_t host_len = len;
    long entry_port = -1;
    if (start[0] == '[') {
      size_t close = 1;
      while (close < len && start[close] != ']') close++;
      if (close < len && close + 1 < len && start[close + 1] == ':') {
        host_len = close + 1;
        entry_port = strtol(start + close + 2, NULL, 10);
      }
    } else {
      for (size_t i = 0; i < len; i++) {
        if (start[i] == ':') {
          host_len = i;
          entry_port = strtol(start + i + 1, NULL, 10);
          break;
        }
      }
    }
    if (host_len >= 2 && start[0] == '*' && start[1] == '.') {
      start += 2;
      host_len -= 2;
    } else if (host_len > 0 && start[0] == '.') {
      start++;
      host_len--;
    }
    if (host_len == 0 || (entry_port >= 0 && entry_port != port)) {
      continue;
    }
    size_t offset = host->len >= host_len ? host->len - host_len : 0;
    bool boundary =
        host->len == host_len ||
        (host->len > host_len && host->data[offset - 1] == '.');
    if (!boundary) continue;
    bool equal = true;
    for (size_t i = 0; i < host_len; i++) {
      char a = host->data[offset + i];
      char b = start[i];
      if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
      if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
      if (a != b) {
        equal = false;
        break;
      }
    }
    if (equal) return true;
  }
  return false;
}

static ScrUrl *sf_proxy_for(const ScrUrl *target, bool https,
                            int target_port, bool *invalid) {
  *invalid = false;
  if (!sf_proxy_enabled) return NULL;
  const char *proxy = https ? sf_https_proxy : sf_http_proxy;
  if (!proxy) proxy = sf_all_proxy;
  if (!proxy) return NULL;
  if (sf_no_proxy &&
      sf_no_proxy_match(sf_no_proxy, target->host, target_port)) {
    return NULL;
  }
  ScrStr *text = scr_str_new(proxy, strlen(proxy));
  ScrUrl *url = sf_url_parse_quiet(text);
  scr_str_release(text);
  *invalid = url == NULL;
  return url;
}

static bool sf_same_scheme_relative(const ScrUrl *base,
                                    const ScrStr *location) {
  if (location->len <= base->scheme->len ||
      location->data[base->scheme->len] != ':') {
    return false;
  }
  for (size_t i = 0; i < base->scheme->len; i++) {
    char a = location->data[i];
    char b = base->scheme->data[i];
    if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
    if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
    if (a != b) return false;
  }
  size_t tail = base->scheme->len + 1;
  return location->len - tail < 2 ||
         !((location->data[tail] == '/' ||
            location->data[tail] == '\\') &&
           (location->data[tail + 1] == '/' ||
            location->data[tail + 1] == '\\'));
}

static ScrUrl *sf_resolve_url(const ScrUrl *base, const ScrStr *location) {
  bool same_scheme_relative = sf_same_scheme_relative(base, location);
  const char *ref_data =
      location->data +
      (same_scheme_relative ? base->scheme->len + 1 : 0);
  size_t ref_len =
      location->len -
      (same_scheme_relative ? base->scheme->len + 1 : 0);
  if (!same_scheme_relative) {
    ScrStr *absolute = scr_str_new(location->data, location->len);
    ScrUrl *parsed = sf_url_parse_quiet(absolute);
    scr_str_release(absolute);
    if (parsed) return parsed;
  }

  /*
   * Empty and fragment-only references preserve the complete base path
   * and query. The request serializer drops the resulting fragment, but
   * resolving it first is significant: `Location: #next` re-requests
   * `/a/start`, not its parent `/a/`.
   */
  if (ref_len == 0 || ref_data[0] == '#') {
    ScrStr *base_text = sf_url_serialize(base);
    size_t len = base_text->len + ref_len;
    char *joined = malloc(len);
    if (!joined) sf_oom();
    memcpy(joined, base_text->data, base_text->len);
    memcpy(joined + base_text->len, ref_data, ref_len);
    ScrStr *text = scr_str_new(joined, len);
    free(joined);
    scr_str_release(base_text);
    ScrUrl *out = sf_url_parse_quiet(text);
    scr_str_release(text);
    return out;
  }

  size_t cap = base->scheme->len + base->userinfo->len + base->host->len +
               base->port->len + base->path->len + base->query->len +
               ref_len + 16;
  char *buf = malloc(cap);
  if (!buf) sf_oom();
  size_t n = 0;
  memcpy(buf + n, base->scheme->data, base->scheme->len);
  n += base->scheme->len;
  buf[n++] = ':';
  if (ref_len >= 2 &&
      (ref_data[0] == '/' || ref_data[0] == '\\') &&
      (ref_data[1] == '/' || ref_data[1] == '\\')) {
    memcpy(buf + n, ref_data, ref_len);
    n += ref_len;
  } else {
    buf[n++] = '/';
    buf[n++] = '/';
    if (base->userinfo->len > 0) {
      memcpy(buf + n, base->userinfo->data, base->userinfo->len);
      n += base->userinfo->len;
      buf[n++] = '@';
    }
    memcpy(buf + n, base->host->data, base->host->len);
    n += base->host->len;
    if (base->port->len > 0) {
      buf[n++] = ':';
      memcpy(buf + n, base->port->data, base->port->len);
      n += base->port->len;
    }
    if (ref_len > 0 &&
        (ref_data[0] == '/' || ref_data[0] == '\\')) {
      memcpy(buf + n, ref_data, ref_len);
      n += ref_len;
    } else if (ref_len > 0 && ref_data[0] == '?') {
      memcpy(buf + n, base->path->data, base->path->len);
      n += base->path->len;
      memcpy(buf + n, ref_data, ref_len);
      n += ref_len;
    } else {
      size_t keep = 0;
      for (size_t i = 0; i < base->path->len; i++) {
        if (base->path->data[i] == '/') keep = i + 1;
      }
      memcpy(buf + n, base->path->data, keep);
      n += keep;
      if (keep == 0) buf[n++] = '/';
      memcpy(buf + n, ref_data, ref_len);
      n += ref_len;
    }
  }
  ScrStr *text = scr_str_new(buf, n);
  free(buf);
  ScrUrl *out = sf_url_parse_quiet(text);
  scr_str_release(text);
  return out;
}

static bool sf_pairs_have(ScrArr *pairs, const char *name) {
  size_t n = (size_t)scr_arr_len(pairs);
  size_t want = strlen(name);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *key = sf_pair_at(pairs, i);
    bool same = key->len == want;
    for (size_t j = 0; j < want && same; j++) {
      char c = key->data[j];
      if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
      same = c == name[j];
    }
    if (same) return true;
  }
  return false;
}

static bool sf_header_name_ok(const char *s, size_t len) {
  if (len == 0) return false;
  if (!sf_header_name_lut_ready) sf_header_name_lut_init();
  for (size_t i = 0; i < len; i++) {
    if (!(sf_header_name_lut[(unsigned char)s[i]] & 1)) return false;
  }
  return true;
}

/* Response statusText's ByteString rule: no C0 control but HT, and no DEL. */
static bool sf_status_text_ok(const ScrStr *value) {
  for (size_t i = 0; i < value->len; i++) {
    unsigned char c = (unsigned char)value->data[i];
    if ((c < 0x20 && c != '\t') || c == 0x7f) return false;
  }
  return true;
}

/* A header value once its surrounding HTTP whitespace is trimmed: NUL, CR
 * and LF are the only bytes Node's Headers refuses, and every other control
 * (and DEL) is kept as given. */
static bool sf_header_value_ok(const ScrStr *value) {
  for (size_t i = 0; i < value->len; i++) {
    unsigned char c = (unsigned char)value->data[i];
    if (c == 0x00 || c == 0x0a || c == 0x0d) return false;
  }
  return true;
}

/* A value Node's HTTP stack sends: a field value may hold no C0 control but
 * HTAB, and no DEL. Headers stores such bytes, but fetch refuses them before
 * it writes anything. */
static bool sf_wire_header_value_ok(const ScrStr *value) {
  for (size_t i = 0; i < value->len; i++) {
    unsigned char c = (unsigned char)value->data[i];
    if ((c < 0x20 && c != '\t') || c == 0x7f) return false;
  }
  return true;
}

static ScrStr *sf_header_value_bytestring(ScrStr *value) {
  /* An ASCII value is its own ByteString: each byte is one UTF-16 unit. */
  size_t ascii = 0;
  while (ascii < value->len && (unsigned char)value->data[ascii] < 0x80) ascii++;
  if (ascii == value->len) return scr_str_retain(value);
  size_t len = (size_t)scr_str_utf16_len(value);
  char *bytes = malloc(len ? len : 1);
  if (!bytes) sf_oom();
  for (size_t i = 0; i < len; i++) {
    double code = scr_str_char_code_at(value, (double)i);
    if (code > 255) {
      char message[192];
      int message_len = snprintf(
          message, sizeof message,
          "Cannot convert argument to a ByteString because the character "
          "at index %zu has a value of %.0f which is greater than 255.",
          i, code);
      free(bytes);
      if (message_len < 0 || (size_t)message_len >= sizeof message) {
        sf_oom();
      }
      sf_type_error(message);
      return NULL;
    }
    bytes[i] = (char)(unsigned char)code;
  }
  ScrStr *out = scr_str_new(bytes, len);
  free(bytes);
  return out;
}

static bool sf_header_name_ci(
    const char *name, size_t name_len, const char *want) {
  size_t want_len = strlen(want);
  if (name_len != want_len) return false;
  for (size_t i = 0; i < name_len; i++) {
    char c = name[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    if (c != want[i]) return false;
  }
  return true;
}

/* Undici's connection rule: a comma list whose trimmed entries are all
 * HTTP tokens. Answers whether one of them is "close" in *close. */
static bool sf_connection_tokens(const ScrStr *value, bool *close) {
  *close = false;
  size_t start = 0;
  for (size_t i = 0; i <= value->len; i++) {
    if (i < value->len && value->data[i] != ',') continue;
    size_t a = start, b = i;
    while (a < b && (value->data[a] == ' ' || value->data[a] == '\t')) a++;
    while (b > a && (value->data[b - 1] == ' ' || value->data[b - 1] == '\t')) b--;
    if (!sf_header_name_ok(value->data + a, b - a)) return false;
    if (sf_header_name_ci(value->data + a, b - a, "close")) *close = true;
    start = i + 1;
  }
  return true;
}

static bool sf_request_header_ok(
    const char *name, size_t name_len, const ScrStr *value) {
  if (sf_header_name_ci(name, name_len, "connection")) {
    bool close;
    return sf_connection_tokens(value, &close);
  }
  return
      !sf_header_name_ci(name, name_len, "transfer-encoding") &&
      !sf_header_name_ci(name, name_len, "keep-alive") &&
      !sf_header_name_ci(name, name_len, "upgrade") &&
      !sf_header_name_ci(name, name_len, "expect");
}

/* HTTP whitespace: the bytes Node's Headers drops from a value's two ends
 * before it checks the rest (the fetch standard's HTTP whitespace: SP, HT,
 * LF, CR). */
static bool sf_http_whitespace(char c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

/* Whether every value in `pairs` is already trimmed (sf_trim_header_value
 * would keep it): the form a copy can take unchanged (SfHeaders.canonical).
 * Combining duplicate names with an empty value leaves the separator's
 * space at the end of the combined value, which a copy trims again. */
static bool sf_header_values_trimmed(ScrArr *pairs) {
  size_t n = (size_t)scr_arr_len(pairs);
  for (size_t i = 1; i < n; i += 2) {
    const ScrStr *value = sf_pair_at(pairs, i);
    if (value->len == 0) continue;
    if (sf_http_whitespace(value->data[0]) ||
        sf_http_whitespace(value->data[value->len - 1]))
      return false;
  }
  return true;
}

/* sf_header_values_trimmed over a native table (SfHeaders.canonical). */
static bool sf_headers_values_trimmed(SfHeaders *h) {
  for (size_t i = 0; i < h->len; i++) {
    const ScrStr *value = h->entries[i].value;
    if (value->len == 0) continue;
    if (sf_http_whitespace(value->data[0]) ||
        sf_http_whitespace(value->data[value->len - 1]))
      return false;
  }
  return true;
}

static ScrStr *sf_trim_header_value(const ScrStr *value) {
  size_t start = 0;
  size_t end = value->len;
  while (start < end && sf_http_whitespace(value->data[start])) start++;
  while (end > start && sf_http_whitespace(value->data[end - 1])) end--;
  if (start == 0 && end == value->len) return scr_str_retain((ScrStr *)value);
  return scr_str_new(value->data + start, end - start);
}

static bool sf_push_header(ScrArr *pairs, ScrStr *name_str,
                           ScrStr *value, bool request_guard) {
  const char *name = name_str->data;
  size_t name_len = name_str->len;
  if (!sf_header_name_ok(name, name_len)) {
    ScrStr *display = scr_str_new(name, name_len);
    sf_headers_invalid("append", display, "name");
    scr_str_release(display);
    return false;
  }
  ScrStr *byte_value = sf_header_value_bytestring(value);
  if (!byte_value) return false;
  /* A value's HTTP whitespace comes off before Node's check, so a trailing
   * newline is part of the normal form and the message shows the trimmed
   * value. */
  ScrStr *normalized = sf_trim_header_value(byte_value);
  scr_str_release(byte_value);
  if (!sf_header_value_ok(normalized)) {
    ScrStr *display = sf_latin1_to_utf8(normalized);
    sf_headers_invalid("append", display, "value");
    scr_str_release(display);
    scr_str_release(normalized);
    return false;
  }
  if (!request_guard) {
    ScrStr *utf8 = sf_latin1_to_utf8(normalized);
    scr_str_release(normalized);
    normalized = utf8;
  }
  if (!sf_header_name_ci(name, name_len, "set-cookie")) {
    size_t n = (size_t)scr_arr_len(pairs);
    for (size_t i = 0; i + 1 < n; i += 2) {
      ScrStr *key = sf_pair_at(pairs, i);
      bool match = key->len == name_len;
      for (size_t j = 0; j < name_len && match; j++) {
        unsigned char a = (unsigned char)key->data[j];
        unsigned char b = (unsigned char)name[j];
        if (a >= 'A' && a <= 'Z') a = (unsigned char)(a - 'A' + 'a');
        if (b >= 'A' && b <= 'Z') b = (unsigned char)(b - 'A' + 'a');
        match = a == b;
      }
      if (!match) continue;

      ScrStr *previous = sf_pair_at(pairs, i + 1);
      const char *separator =
          sf_header_name_ci(name, name_len, "cookie") ? "; " : ", ";
      size_t separator_len = 2;
      size_t joined_len =
          previous->len + separator_len + normalized->len;
      char *joined_data = malloc(joined_len ? joined_len : 1);
      if (!joined_data) sf_oom();
      memcpy(joined_data, previous->data, previous->len);
      memcpy(joined_data + previous->len, separator, separator_len);
      memcpy(joined_data + previous->len + separator_len,
             normalized->data, normalized->len);
      ScrStr *joined = scr_str_new(joined_data, joined_len);
      free(joined_data);
      scr_str_release(normalized);
      if (request_guard && !sf_request_header_ok(name, name_len, joined)) {
        scr_str_release(joined);
        sf_type_error("fetch failed");
        return false;
      }
      scr_arr_set_ref(pairs, (double)(i + 1), joined);
      return true;
    }
  }
  if (request_guard && !sf_request_header_ok(name, name_len, normalized)) {
    scr_str_release(normalized);
    sf_type_error("fetch failed");
    return false;
  }
  scr_arr_push_ref(
      pairs,
      request_guard
          ? scr_str_retain(name_str)
          : sf_header_name_lower_str(name_str));
  scr_arr_push_ref(pairs, normalized);
  return true;
}

/* Replace the value of the `content-type` pair a Blob body contributed: a
 * Request appends the automatic type through Headers, which trims it, so
 * the payload the body built (a Response keeps the Blob's type as given)
 * carries the trimmed value once the request is constructed. */
static bool sf_headers_values_trimmed(SfHeaders *h);

static void sf_headers_replace_content_type(SfHeaders *h, ScrStr *value) {
  for (size_t i = 0; i < h->len; i++) {
    SfHeaderEntry *entry = &h->entries[i];
    if (entry->name->len != 12 ||
        memcmp(entry->name->data, "content-type", 12) != 0)
      continue;
    sf_headers_changed(h);
    scr_str_release(entry->value);
    entry->value = scr_str_retain(value);
    h->canonical = sf_headers_values_trimmed(h);
    return;
  }
}

static void sf_headers_constructor_type_error(void) {
  static const char message[] =
      "Headers constructor: Argument 1 could not be converted to one of: "
      "sequence<sequence<ByteString>>, record<ByteString, ByteString>.";
  sf_type_error(message);
}

static void sf_headers_pair_length_error(size_t len) {
  char message[96];
  int n = snprintf(
      message, sizeof message,
      "Headers constructor: expected name/value pair to be length 2, "
      "found %zu.", len);
  if (n < 0 || (size_t)n >= sizeof message) sf_oom();
  sf_type_error(message);
}

/* One record member as its header text (+1): ToString, the ByteString
 * conversion and the Latin-1→UTF-8 expansion; NULL with the exception
 * pending. */
static ScrStr *sf_record_member_text(const ScrDyn *member) {
  ScrStr *raw = scr_dyn_string_coerce_js(member);
  ScrStr *bytes = raw ? sf_header_value_bytestring(raw) : NULL;
  ScrStr *text = bytes ? sf_latin1_to_utf8(bytes) : NULL;
  scr_str_release(bytes);
  scr_str_release(raw);
  return text;
}

/* The WebIDL HeadersInit conversion phase. It performs the observable
 * sequence/record walk and every ByteString coercion, but deliberately
 * leaves header-name/value syntax validation for initialization. Response
 * construction converts this snapshot before status/statusText and only
 * validates it after body extraction, matching Undici's two phases. */
/* *canonical_out reports that the result copies a canonical Headers
 * object's pairs (SfHeaders.canonical). */
/* Node's message for a sequence element that is not an object with an
 * iterator: the position, and for a primitive its value in parentheses. */
static void sf_headers_element_not_iterable(size_t index, const ScrDyn *value) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Headers constructor: init[");
  char digits[24];
  int n = snprintf(digits, sizeof digits, "%zu", index);
  if (n > 0) scr_jb_write(&b, digits, (size_t)n);
  scr_jb_putc(&b, ']');
  if (value != NULL) {
    scr_jb_puts(&b, " (");
    switch (value->kind) {
      case SCR_DYN_STR: scr_jb_put_json_str(&b, value->v.str); break;
      case SCR_DYN_NUM: {
        char number[40];
        size_t len = scr_f64_to_str(value->v.num, number);
        scr_jb_write(&b, number, len);
        break;
      }
      case SCR_DYN_BOOL: scr_jb_puts(&b, value->v.b ? "true" : "false"); break;
      case SCR_DYN_NULL: scr_jb_puts(&b, "null"); break;
      case SCR_DYN_UNDEF: scr_jb_puts(&b, "undefined"); break;
      case SCR_DYN_BIGINT: {
        ScrStr *text = scr_bigint_inspect(value->v.bigint);
        scr_jb_write(&b, text->data, text->len);
        scr_str_release(text);
        break;
      }
      case SCR_DYN_SYMBOL: {
        ScrStr *text = value->v.symbol.render(value->v.symbol.value);
        scr_jb_write(&b, text->data, text->len);
        scr_str_release(text);
        break;
      }
      default: break;
    }
    scr_jb_putc(&b, ')');
  }
  scr_jb_puts(&b, " is not iterable.");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

/* Node's message for a symbol member of a pair. */
static void sf_headers_symbol_member_error(size_t index, size_t member) {
  char message[112];
  int n = snprintf(message, sizeof message,
                   "Headers constructor: init[%zu][%zu] is a symbol, which "
                   "cannot be converted to a ByteString.",
                   index, member);
  if (n < 0 || (size_t)n >= sizeof message) sf_oom();
  sf_type_error(message);
}

static bool sf_headers_primitive(const ScrDyn *value) {
  switch (value->kind) {
    case SCR_DYN_UNDEF: case SCR_DYN_NULL: case SCR_DYN_BOOL: case SCR_DYN_NUM:
    case SCR_DYN_STR: case SCR_DYN_BIGINT: case SCR_DYN_SYMBOL:
      return true;
    default:
      return false;
  }
}

/* A pair's two members as the name and value texts (+1 each): the ByteString
 * conversion of each, with Node's symbol message. False with the exception
 * pending. */
/* A pair's member `i` (+1; the immortal undefined when the pair has no such
 * index), read through the array's live storage: a member's conversion is
 * program code that can grow or shrink the pair it belongs to. */
static ScrDyn *sf_pair_member_retained(const ScrDyn *pair, size_t i) {
  size_t len = (size_t)scr_dyn_arr_len(pair);
  if (i >= len) return scr_dyn_retain(scr_dyn_undefined());
  return scr_dyn_retain(pair->v.arr.items[i]);
}

/* One pair member as its name/value text (+1): ToString, the ByteString
 * conversion and the Latin-1→UTF-8 expansion; NULL with the exception
 * pending. */
static ScrStr *sf_headers_pair_text(const ScrDyn *member) {
  ScrStr *raw = scr_dyn_string_coerce_js(member);
  ScrStr *bytes = raw ? sf_header_value_bytestring(raw) : NULL;
  ScrStr *text = bytes ? sf_latin1_to_utf8(bytes) : NULL;
  scr_str_release(bytes);
  scr_str_release(raw);
  return text;
}

/* A pair's two members as the name and value texts (+1 each). Node reads and
 * converts member 0, then member 1, and only then checks the pair's length,
 * so a member's toString sees the other member read from the live pair.
 * `drained` is a non-array pair's collected values (the caller owns the
 * array), NULL for an array pair. False with the exception pending. */
static bool sf_headers_pair_members(ScrDyn *pair, ScrDyn *drained, size_t index,
                                    ScrStr **name_out, ScrStr **value_out) {
  ScrDyn *pair_list = drained != NULL ? drained : pair;
  ScrStr *name = NULL;
  ScrStr *value = NULL;
  ScrDyn *member = sf_pair_member_retained(pair_list, 0);
  if (member->kind == SCR_DYN_SYMBOL)
    sf_headers_symbol_member_error(index, 0);
  else
    name = sf_headers_pair_text(member);
  scr_dyn_release(member);
  if (name != NULL) {
    member = sf_pair_member_retained(pair_list, 1);
    if (member->kind == SCR_DYN_SYMBOL)
      sf_headers_symbol_member_error(index, 1);
    else
      value = sf_headers_pair_text(member);
    scr_dyn_release(member);
  }
  size_t pair_len = (size_t)scr_dyn_arr_len(pair_list);
  if (name == NULL || value == NULL) {
    scr_str_release(name);
    scr_str_release(value);
    return false;
  }
  if (pair_len != 2) {
    scr_str_release(name);
    scr_str_release(value);
    sf_headers_pair_length_error(pair_len);
    return false;
  }
  *name_out = name;
  *value_out = value;
  return true;
}

/* One live read of `key` off the HeadersInit record object, with the object
 * itself as the getter's this. A byte view keeps its named properties (and
 * their accessors) in a table of its own, so the read starts there; a
 * handle's read resolves an expando accessor on the handle. */
static ScrDyn *sf_record_member_value(const ScrDyn *headers, const ScrStr *key) {
  if (headers->kind == SCR_DYN_BYTES) {
    const ScrDyn *table = headers->v.bytes->properties;
    if (table == NULL) return scr_dyn_retain(scr_dyn_undefined());
    return scr_dyn_obj_read_with_receiver(table, key->data, key->len, headers);
  }
  return scr_dyn_obj_read_with_receiver(headers, key->data, key->len, headers);
}

static ScrArr *sf_headers_convert_sequence(ScrDyn *list /*borrowed*/) {
  ScrArr *converted = scr_arr_new(SCR_ELEM_STR, 8);
  /* An array init is live: its iterator is index-based, so an element's
   * conversion that appends to the init is visited too, and each element is
   * held while it converts (its member conversions run program code). */
  for (size_t i = 0; i < (size_t)scr_dyn_arr_len(list); i++) {
    ScrDyn *pair = scr_dyn_retain(list->v.arr.items[i]);
    ScrDyn *drained = NULL;
    bool iterable = pair->kind == SCR_DYN_ARR || scr_dyn_sequence_values(pair, &drained);
    if (!iterable) {
      if (!scr_exc_pending())
        sf_headers_element_not_iterable(i, sf_headers_primitive(pair) ? pair : NULL);
      scr_dyn_release(pair);
      goto fail;
    }
    ScrStr *name = NULL;
    ScrStr *value = NULL;
    bool ok = sf_headers_pair_members(pair, drained, i, &name, &value);
    scr_dyn_release(drained);
    scr_dyn_release(pair);
    if (!ok) goto fail;
    scr_arr_push_ref(converted, name);
    scr_arr_push_ref(converted, value);
  }
  return converted;
fail:
  scr_arr_release(converted);
  return NULL;
}

/* The WebIDL HeadersInit conversion phase. It performs the observable
 * sequence/record walk and every ByteString coercion, but deliberately
 * leaves header-name/value syntax validation for initialization. Response
 * construction converts this snapshot before status/statusText and only
 * validates it after body extraction, matching Undici's two phases. */
/* *canonical_out reports that the result copies a canonical Headers
 * object's pairs (SfHeaders.canonical). */
static ScrArr *sf_headers_convert_init_inner(const ScrDyn *headers, bool *canonical_out) {
  *canonical_out = false;
  if (headers && headers->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *materialized = scr_dyn_typed_ref_materialize(headers);
    ScrArr *converted = sf_headers_convert_init_inner(materialized, canonical_out);
    scr_dyn_release(materialized);
    return converted;
  }
  if (!headers || headers->kind == SCR_DYN_UNDEF) {
    return scr_arr_new(SCR_ELEM_STR, 8);
  }
  if (headers->kind == SCR_DYN_HANDLE &&
      headers->v.handle.tag == SCR_DYNH_FETCH_HEADERS) {
    ScrArr *converted = scr_arr_new(SCR_ELEM_STR, 8);
    SfHeaders *source = (SfHeaders *)headers->v.handle.ptr;
    for (size_t i = 0; i < source->len; i++) {
      scr_arr_push_ref(converted, scr_str_retain(source->entries[i].name));
      scr_arr_push_ref(converted, scr_str_retain(source->entries[i].value));
    }
    *canonical_out = source->canonical;
    return converted;
  }
  /* The sequence branch: an array fast path, then any other object with an
   * iterator (a Map, a Set, a generator, a program's own iterable). */
  if (headers->kind == SCR_DYN_ARR)
    return sf_headers_convert_sequence((ScrDyn *)headers);
  ScrDyn *list = NULL;
  if (scr_dyn_sequence_values(headers, &list)) {
    ScrArr *converted = sf_headers_convert_sequence(list);
    scr_dyn_release(list);
    return converted;
  }
  if (scr_exc_pending()) return NULL;
  /* An object without an iterator is a record in Node: its own string keys
   * are snapshotted (a non-enumerable own property is a pair too, as Node
   * and the plain-object path have it), then each value is read and
   * converted in turn. A Date, a Promise, a DataView or an
   * ArrayBuffer with none is the empty set. The read passes the object
   * itself as a getter's this: a byte view keeps its named properties in a
   * table of its own, and a handle's accessor must run on the object the
   * program passed, not on that table. */
  if (headers->kind == SCR_DYN_OBJ || headers->kind == SCR_DYN_HANDLE ||
      headers->kind == SCR_DYN_PROMISE || headers->kind == SCR_DYN_BYTES) {
    ScrArr *converted = scr_arr_new(SCR_ELEM_STR, 8);
    /* The key list only: an accessor's getter runs once, at its own read.
     * Every own string key counts, enumerable or not, as Node converts
     * them; a promise has none. */
    ScrDyn *keys;
    if (headers->kind == SCR_DYN_BYTES)
      keys = headers->v.bytes->properties != NULL
                 ? scr_dyn_obj_own_keys(headers->v.bytes->properties)
                 : scr_dyn_new_arr();
    else if (headers->kind == SCR_DYN_OBJ)
      keys = scr_dyn_obj_own_keys(headers);
    else if (headers->kind == SCR_DYN_HANDLE)
      keys = scr_dyn_get_own_property_names(headers);
    else
      keys = scr_dyn_new_arr();
    if (keys == NULL) {
      scr_arr_release(converted);
      return NULL;
    }
    for (size_t i = 0; i < keys->v.arr.len; i++) {
      ScrDyn *key = keys->v.arr.items[i];
      if (key->kind != SCR_DYN_STR) continue;
      ScrDyn *member = sf_record_member_value(headers, key->v.str);
      if (member == NULL) {
        scr_dyn_release(keys);
        scr_arr_release(converted);
        return NULL;
      }
      ScrStr *name = sf_record_member_text(key);
      ScrStr *value = name ? sf_record_member_text(member) : NULL;
      scr_dyn_release(member);
      if (!name || !value) {
        scr_str_release(name);
        scr_str_release(value);
        scr_dyn_release(keys);
        scr_arr_release(converted);
        return NULL;
      }
      scr_arr_push_ref(converted, name);
      scr_arr_push_ref(converted, value);
    }
    scr_dyn_release(keys);
    return converted;
  }
  /* Functions are WebIDL objects and an ordinary function has no
   * enumerable HeadersInit entries. The checked-dynamic function model's
   * expando properties are non-enumerable by construction. */
  if (headers->kind == SCR_DYN_FUNC) return scr_arr_new(SCR_ELEM_STR, 8);
  sf_headers_constructor_type_error();
  return NULL;
}

/* The conversion runs the initializer's own Symbol.iterator getter and its
 * property getters before falling back to the record arm. Those callbacks can
 * delete the only owning property (RequestInit.headers), so hold the
 * initializer across the walk: the fallback must not re-read a freed value. */
static ScrArr *sf_headers_convert_init(const ScrDyn *headers, bool *canonical_out) {
  if (headers == NULL || headers->rc == SIZE_MAX)
    return sf_headers_convert_init_inner(headers, canonical_out);
  ScrDyn *held = scr_dyn_retain((ScrDyn *)headers);
  ScrArr *converted = sf_headers_convert_init_inner(headers, canonical_out);
  scr_dyn_release(held);
  return converted;
}

static bool sf_add_converted_headers(
    ScrArr *pairs, ScrArr *converted, bool request_guard, bool canonical) {
  size_t n = (size_t)scr_arr_len(converted);
  /* Pushing canonical pairs into an empty list one by one through
   * sf_push_header would reproduce them exactly. */
  if (canonical && !request_guard && scr_arr_len(pairs) == 0) {
    for (size_t i = 0; i < n; i++)
      scr_arr_push_ref(pairs, scr_str_retain(sf_pair_at(converted, i)));
    return true;
  }
  for (size_t i = 0; i + 1 < n; i += 2) {
    if (!sf_push_header(pairs, sf_pair_at(converted, i),
                        sf_pair_at(converted, i + 1), request_guard))
      return false;
  }
  return true;
}

static bool sf_add_headers(
    ScrArr *pairs, const ScrDyn *headers, bool request_guard) {
  bool canonical = false;
  ScrArr *converted = sf_headers_convert_init(headers, &canonical);
  if (!converted) return false;
  bool ok = sf_add_converted_headers(pairs, converted, request_guard, canonical);
  scr_arr_release(converted);
  return ok;
}

static void sf_push_header_text(ScrArr *pairs, const char *name,
                                const char *value, size_t value_len) {
  scr_arr_push_ref(pairs, scr_str_new(name, strlen(name)));
  scr_arr_push_ref(pairs, scr_str_new(value, value_len));
}

static void sf_strip_header(ScrArr **headers, const char *name) {
  ScrArr *old = *headers;
  size_t n = (size_t)scr_arr_len(old);
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, n);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *key = (ScrStr *)scr_arr_get_ref(old, (double)i);
    if (sf_eq_ci(key, name)) {
      scr_str_release(key);
      continue;
    }
    scr_arr_push_ref(out, key);
    scr_arr_push_ref(out, scr_arr_get_ref(old, (double)(i + 1)));
  }
  scr_arr_release(old);
  *headers = out;
}

static bool sf_content_length(ScrArr *headers, bool *present_out,
                              size_t *length_out) {
  bool present = false;
  size_t length = 0;
  size_t n = (size_t)scr_arr_len(headers);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = scr_arr_get_ref(headers, (double)i);
    ScrStr *value = scr_arr_get_ref(headers, (double)(i + 1));
    if (!sf_eq_ci(name, "content-length")) {
      scr_str_release(name);
      scr_str_release(value);
      continue;
    }
    if (present) {
      scr_str_release(name);
      scr_str_release(value);
      sf_type_error("fetch failed");
      return false;
    }
    size_t start = 0;
    size_t end = value->len;
    while (start < end &&
           (value->data[start] == ' ' || value->data[start] == '\t')) {
      start++;
    }
    while (end > start &&
           (value->data[end - 1] == ' ' ||
            value->data[end - 1] == '\t')) {
      end--;
    }
    bool valid = start < end;
    size_t parsed = 0;
    for (size_t j = start; j < end && valid; j++) {
      unsigned char c = (unsigned char)value->data[j];
      if (c < '0' || c > '9') {
        valid = false;
        break;
      }
      size_t digit = (size_t)(c - '0');
      if (parsed > (SIZE_MAX - digit) / 10) {
        valid = false;
        break;
      }
      parsed = parsed * 10 + digit;
    }
    scr_str_release(name);
    scr_str_release(value);
    if (!valid) {
      sf_type_error("fetch failed");
      return false;
    }
    present = true;
    length = parsed;
  }
  *present_out = present;
  *length_out = length;
  return true;
}

/* RequestInit dictionary conversion coerces every member before Request's
 * method validation runs. Keep ToString separate so later members
 * (redirect and signal) are still observed when the resulting method is
 * syntactically invalid or forbidden. */
static ScrStr *sf_method_value(const ScrDyn *init) {
  const ScrDyn *value =
      init && init->kind == SCR_DYN_OBJ
          ? scr_dyn_obj_get(init, "method", 6)
          : NULL;
  if (!value || value->kind == SCR_DYN_UNDEF) return scr_str_new("GET", 3);
  return scr_dyn_string_coerce_js(value);
}

static bool sf_method_validate(ScrStr **method_out) {
  ScrStr *method = *method_out;
  static const char *normalized[] = {
      "DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"};
  for (size_t i = 0; i < sizeof normalized / sizeof normalized[0]; i++) {
    const char *candidate = normalized[i];
    size_t n = strlen(candidate);
    if (method->len != n) continue;
    bool same = true;
    for (size_t j = 0; j < n && same; j++) {
      char c = method->data[j];
      if (c >= 'a' && c <= 'z') c = (char)(c - 'a' + 'A');
      same = c == candidate[j];
    }
    if (same) {
      scr_str_release(method);
      *method_out = scr_str_new(candidate, n);
      return true;
    }
  }
  bool valid = method->len > 0;
  for (size_t i = 0; i < method->len && valid; i++) {
    unsigned char c = (unsigned char)method->data[i];
    valid = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
            (c >= '0' && c <= '9') ||
            strchr("!#$%&'*+-.^_`|~", c) != NULL;
  }
  if (!valid) {
    /* Node's undici: TypeError "<value> is not a valid HTTP method." */
    size_t message_len = method->len + 32;
    char *message = malloc(message_len);
    if (!message) sf_oom();
    int len = snprintf(message, message_len, "'%.*s' is not a valid HTTP method.",
                       (int)method->len, method->data);
    if (len < 0 || (size_t)len >= message_len) sf_oom();
    sf_type_error(message);
    free(message);
    return false;
  }
  if (sf_eq_ci(method, "connect") || sf_eq_ci(method, "trace") ||
      sf_eq_ci(method, "track")) {
    size_t message_len = method->len + 31;
    char *message = malloc(message_len + 1);
    if (!message) sf_oom();
    int len = snprintf(message, message_len + 1, "'%.*s' HTTP method is unsupported.",
                       (int)method->len, method->data);
    if (len < 0 || (size_t)len > message_len) sf_oom();
    sf_type_error(message);
    free(message);
    return false;
  }
  return true;
}

static bool sf_redirect_mode(const ScrDyn *init, int *out) {
  const ScrDyn *value =
      init && init->kind == SCR_DYN_OBJ
          ? scr_dyn_obj_get(init, "redirect", 8)
          : NULL;
  if (!value || value->kind == SCR_DYN_UNDEF) {
    *out = SF_REDIRECT_FOLLOW;
    return true;
  }
  ScrStr *mode = scr_dyn_string_coerce_js(value);
  if (!mode) return false;
  if (mode->len == 6 && memcmp(mode->data, "follow", 6) == 0) {
    *out = SF_REDIRECT_FOLLOW;
    scr_str_release(mode);
    return true;
  }
  if (mode->len == 5 && memcmp(mode->data, "error", 5) == 0) {
    *out = SF_REDIRECT_ERROR;
    scr_str_release(mode);
    return true;
  }
  if (mode->len == 6 && memcmp(mode->data, "manual", 6) == 0) {
    *out = SF_REDIRECT_MANUAL;
    scr_str_release(mode);
    return true;
  }
  static const char prefix[] = "undefined: ";
  static const char suffix[] =
      " is not an accepted type. Expected one of follow, manual, error.";
  size_t message_len =
      sizeof prefix - 1 + mode->len + sizeof suffix - 1;
  char *message = malloc(message_len + 1);
  if (!message) sf_oom();
  memcpy(message, prefix, sizeof prefix - 1);
  memcpy(message + sizeof prefix - 1, mode->data, mode->len);
  memcpy(message + sizeof prefix - 1 + mode->len,
         suffix, sizeof suffix - 1);
  message[message_len] = '\0';
  scr_str_release(mode);
  sf_type_error(message);
  free(message);
  return false;
}

static ScrPromise *sf_reject_now(ScrPromise *promise, const char *message) {
  if (!scr_exc_pending()) sf_type_error(message);
  scr_promise_reject_pending(promise);
  return promise;
}

static void sf_request_length_mismatch(SfTransfer *t) {
  if (t->client) scr_http_client_destroy(t->client);
  sf_reject(t, "fetch failed");
}

static void sf_stream_request_flush(SfStream *s) {
  SfTransfer *t = s->request_owner;
  if (!t || t->done || !t->client) return;
  while (s->head) {
    SfChunk *c = s->head;
    s->head = c->next;
    if (!s->head) s->tail = NULL;
    s->queued--;
    ScrBytes *bytes = sf_chunk_bytes(c->value);
    if (!bytes) {
      sf_chunk_release(c);
      sf_stream_drop_chunks(s);
      ScrCaught *caught = scr_exc_take();
      ScrDyn *reason = scr_caught_to_dyn(caught);
      sf_transfer_stream_error(t, reason);
      scr_dyn_release(reason);
      scr_caught_release(caught);
      return;
    }
    if (t->request_has_content_length &&
        (t->request_body_sent > t->request_content_length ||
         bytes->len >
             t->request_content_length - t->request_body_sent)) {
      scr_bytes_release(bytes);
      sf_chunk_release(c);
      sf_stream_drop_chunks(s);
      sf_request_length_mismatch(t);
      return;
    }
    t->request_body_sent += bytes->len;
    scr_http_client_write_bytes(t->client, bytes);
    scr_bytes_release(bytes);
    sf_chunk_release(c);
  }
  /* A response body reused as an upload may have paused its source socket
   * before fetch attached this consumer. Draining its queue creates demand
   * just as a reader.read() does, so let the source transport deliver more. */
  sf_response_resume_if_ready(s);
  if (s->error) {
    sf_transfer_stream_error(t, s->error);
  } else if (s->close_requested) {
    if (t->request_has_content_length &&
        t->request_body_sent != t->request_content_length) {
      sf_request_length_mismatch(t);
      return;
    }
    sf_stream_finish_close(s);
    scr_http_client_end(t->client);
  }
}

static bool sf_start_hop(SfTransfer *t);
static bool sf_redirect(SfTransfer *t, int status, const ScrStr *location);

static void sf_response_terminate(SfTransfer *t) {
  if (!t || t->done || !t->response_stream) return;
  if (t->client) scr_http_client_destroy(t->client);
  ScrError *e = NULL;
  ScrDyn *reason = sf_type_reason("terminated", &e);
  sf_stream_error(t->response_stream, reason);
  scr_dyn_release(reason);
  scr_error_release(e);
  sf_settle(t);
}

static void sf_inflate_append(
    SfTransfer *t, const unsigned char *data, size_t len) {
  if (len == 0) return;
  size_t prior = t->inflate_pending ? t->inflate_pending->len : 0;
  if (len > SIZE_MAX - prior) sf_oom();
  ScrBytes *combined =
      scr_bytes_new(SCR_BYTES_U8, (double)(prior + len));
  if (prior > 0) {
    memcpy(combined->data, t->inflate_pending->data, prior);
  }
  memcpy(combined->data + prior, data, len);
  scr_bytes_release(t->inflate_pending);
  t->inflate_pending = combined;
}

/*
 * Inflate only while the decoded stream has demand. zlib keeps a small
 * amount of output internally, while the unconsumed compressed suffix lives
 * in inflate_pending so the network callback's borrowed chunk can return.
 */
static void sf_inflate_process(SfTransfer *t) {
  if (!t || t->done || t->inflate_draining || !t->response_stream ||
      t->response_stream->discarded ||
      (!t->inflate_pending && !t->inflate_needs_drain) ||
      t->response_stream->queued >= 1) {
    return;
  }
  t->inflate_draining = true;
  ScrBytes *input = t->inflate_pending;
  t->inflate_pending = NULL;
  t->zs.next_in = input ? (Bytef *)input->data : Z_NULL;
  t->zs.avail_in = input ? (uInt)input->len : 0;
  bool drain_internal = t->inflate_needs_drain;
  t->inflate_needs_drain = false;
  unsigned char out[16384];

  while (!t->done && !t->response_stream->discarded &&
         t->response_stream->queued < 1 &&
         (t->zs.avail_in > 0 || drain_internal)) {
    if (t->inflate_member_end) {
      if (t->zs.avail_in == 0) break;
      if (inflateReset(&t->zs) != Z_OK) {
        sf_response_terminate(t);
        break;
      }
      t->inflate_member_end = false;
    }

    t->zs.next_out = out;
    t->zs.avail_out = sizeof out;
    int result = inflate(&t->zs, Z_NO_FLUSH);
    size_t produced = sizeof out - t->zs.avail_out;
    drain_internal = false;
    if (produced > 0) {
      ScrBytes *decoded = scr_bytes_new(SCR_BYTES_U8, (double)produced);
      memcpy(decoded->data, out, produced);
      sf_stream_enqueue_bytes(t->response_stream, decoded);
      scr_bytes_release(decoded);
    }
    if (result == Z_STREAM_END) {
      /* RFC 1952 permits concatenated gzip members. */
      t->inflate_member_end = true;
      if (t->zs.avail_in == 0) break;
      continue;
    }
    if (result != Z_OK && result != Z_BUF_ERROR) {
      sf_response_terminate(t);
      break;
    }
    if (t->done || t->response_stream->discarded) break;
    if (t->response_stream->queued >= 1) {
      if (result == Z_OK && t->zs.avail_out == 0) {
        t->inflate_needs_drain = true;
      }
      break;
    }
    if (result == Z_BUF_ERROR && produced == 0) break;
    if (t->zs.avail_in == 0) {
      if (result == Z_OK && t->zs.avail_out == 0) {
        drain_internal = true;
        continue;
      }
      break;
    }
  }

  if (!t->done && !t->response_stream->discarded &&
      t->zs.avail_in > 0) {
    sf_inflate_append(t, t->zs.next_in, t->zs.avail_in);
  }
  t->zs.next_in = Z_NULL;
  t->zs.avail_in = 0;
  if (t->response_stream->discarded) {
    scr_bytes_release(t->inflate_pending);
    t->inflate_pending = NULL;
    t->inflate_needs_drain = false;
  }
  scr_bytes_release(input);
  t->inflate_draining = false;
}

static void sf_inflate_finish_if_ended(SfTransfer *t) {
  if (!t || t->done || !t->response_ended || t->inflate_draining ||
      !t->response_stream) {
    return;
  }
  if (t->response_stream->discarded) {
    sf_stream_close(t->response_stream);
    sf_settle(t);
    return;
  }
  if (t->inflate_pending || t->inflate_needs_drain) {
    if (t->response_stream->queued >= 1) return;
    sf_inflate_process(t);
    if (t->done) return;
    if (t->inflate_pending || t->inflate_needs_drain) {
      /*
       * Node fetch accepts a clean HTTP EOF even when the compressed
       * representation ends before zlib reaches Z_STREAM_END, exposing the
       * decoded prefix. Discard the suffix that still needs wire input.
       */
      scr_bytes_release(t->inflate_pending);
      t->inflate_pending = NULL;
      t->inflate_needs_drain = false;
    }
  }
  sf_stream_close(t->response_stream);
  sf_settle(t);
}

static void sf_inflate_resume(SfTransfer *t) {
  if (!t || t->done || t->inflate_draining) return;
  sf_retain(t);
  sf_inflate_process(t);
  sf_inflate_finish_if_ended(t);
  if (!t->done && t->response_paused && t->response_socket &&
      t->response_stream && t->response_stream->queued < 1 &&
      !t->response_stream->close_requested &&
      !t->response_stream->closed && !t->response_stream->error) {
    t->response_paused = false;
    scr_net_sock_release(scr_net_sock_resume(t->response_socket));
  }
  sf_release(t);
}

static void sf_on_data(ScrClosure *cb, ScrBytes *chunk) {
  SfTransfer *t = sf_from(cb);
  if (!t) return;
  if (t->done || !t->response_stream) {
    sf_release(t);
    return;
  }
  /*
   * Fetch exposes no body for HEAD/204/205/304 responses. The shared HTTP
   * parser still drains an invalid payload on 205, so discard those bytes
   * here instead of queueing them into an inaccessible stream that would
   * apply backpressure forever.
   */
  if (t->response_null_body) {
    sf_release(t);
    return;
  }
  if (t->response_stream->discarded) {
    sf_release(t);
    return;
  }
  if (!t->inflating) {
    sf_stream_enqueue_bytes(t->response_stream, chunk);
    sf_release(t);
    return;
  }

  SCR_BYTES_SNAPSHOT(chunk);
  sf_inflate_append(t, chunk->data, chunk->len);
  sf_inflate_process(t);
  sf_release(t);
}

/* After 'end' the keep-alive agent can hand the socket to the next request
 * on the connection, so the transfer leaves it reading and stops pausing
 * and resuming it. */
static void sf_drop_response_socket(SfTransfer *t) {
  if (!t->response_socket) return;
  if (t->response_paused) scr_net_sock_release(scr_net_sock_resume(t->response_socket));
  t->response_paused = false;
  scr_net_sock_release(t->response_socket);
  t->response_socket = NULL;
}

static void sf_on_end(ScrClosure *cb) {
  SfTransfer *t = sf_from(cb);
  if (!t) return;
  sf_drop_response_socket(t);
  if (!t->done) {
    if (t->inflating && t->response_stream &&
        !t->response_stream->discarded) {
      t->response_ended = true;
      sf_inflate_finish_if_ended(t);
    } else {
      if (t->response_stream) sf_stream_close(t->response_stream);
      sf_settle(t);
    }
  }
  sf_release(t);
}

static void sf_on_res_error(ScrClosure *cb, ScrStr *message) {
  (void)message;
  SfTransfer *t = sf_from(cb);
  if (!t) return;
  if (!t->done && t->response_stream) {
    sf_response_terminate(t);
  } else {
    sf_reject(t, "fetch failed");
  }
  sf_release(t);
}

static bool sf_response_has_null_body(const SfTransfer *t, int status) {
  return sf_eq_ci(t->method, "head") || status == 101 ||
         status == 204 || status == 205 || status == 304;
}

static void sf_on_response(ScrClosure *cb, ScrHttpReq *res) {
  SfTransfer *t = sf_from(cb);
  if (!t) {
    scr_http_req_release(res);
    return;
  }
  if (t->done) {
    scr_http_req_release(res);
    sf_release(t);
    return;
  }
  int status = (int)scr_http_req_status(res);
  if (status == 301 || status == 302 || status == 303 ||
      status == 307 || status == 308) {
    ScrStr *name = scr_str_new("location", 8);
    ScrStr *location = scr_http_req_header(res, name);
    scr_str_release(name);
    if (location) {
      if (t->redirect_mode == SF_REDIRECT_MANUAL) {
        scr_str_release(location);
      } else {
        ScrHttpClientReq *old = t->client;
        t->client = NULL;
        if (old) {
          scr_http_client_destroy(old);
          scr_http_client_release(old);
        }
        if (t->redirect_mode == SF_REDIRECT_ERROR) {
          sf_reject(t, "fetch failed");
          scr_str_release(location);
          scr_http_req_release(res);
          sf_release(t);
          return;
        }
        ScrStr *decoded_location = sf_location_to_utf8(location);
        bool follow = sf_redirect(t, status, decoded_location);
        scr_str_release(decoded_location);
        scr_str_release(location);
        if (follow) sf_start_hop(t);
        scr_http_req_release(res);
        sf_release(t);
        return;
      }
    }
  }
  bool null_body = sf_response_has_null_body(t, status);
  t->response_null_body = null_body;
  if (!null_body) {
    ScrStr *name = scr_str_new("content-encoding", 16);
    ScrStr *encoding = scr_http_req_header(res, name);
    scr_str_release(name);
    if (encoding) {
      if (sf_eq_ci(encoding, "gzip") || sf_eq_ci(encoding, "x-gzip") ||
          sf_eq_ci(encoding, "deflate")) {
        memset(&t->zs, 0, sizeof t->zs);
        if (inflateInit2(&t->zs, 15 + 32) != Z_OK) sf_oom();
        t->inflating = true;
      }
      scr_str_release(encoding);
    }
  }
  SfStream *body = sf_stream_new_native();
  body->response_owner = t;
  t->response_stream = sf_stream_retain(body);
  t->response_socket = scr_http_req_socket(res);
  SfResponse *response = scr_cyc_alloc(sizeof *response, &sf_response_cyc_type);
  response->rc = 1;
  response->body = sf_stream_retain(body);
  response->headers =
      sf_headers_new_response(scr_http_req_header_lines(res));
  response->url = sf_url_serialize(t->url);
  ScrStr *raw_status_text = scr_http_req_status_message(res);
  response->status_text =
      raw_status_text ? sf_latin1_to_utf8(raw_status_text)
                      : scr_str_new("", 0);
  scr_str_release(raw_status_text);
  response->status = status;
  response->redirected = t->redirected;
  response->response_type = 1;
  response->null_body = null_body;
  ScrDyn *boxed = scr_dyn_new_handle(response, SCR_DYNH_FETCH_RESPONSE);
  sf_response_release(response);
  sf_stream_release(body);

  scr_http_req_on_data(res, sf_closure(t, (void *)&sf_on_data),
                       &sf_on_data, false);
  scr_http_req_on_end(res, sf_closure(t, (void *)&sf_on_end), false);
  scr_http_req_on_error(res, sf_closure(t, (void *)&sf_on_res_error),
                        &sf_on_res_error, false);
  t->response_sent = true;
  ScrPromise *promise = t->promise;
  t->promise = NULL;
  scr_promise_fulfill_ref(promise, boxed, &scr_dyn_retain_v,
                          &scr_dyn_release_v, NULL);
  scr_promise_release(promise);
  scr_http_req_release(res);
  sf_release(t);
}

typedef struct { int value; const char *name; } SfUvError;
#define SF_UV_ERROR(name, message) { SCR_NODE_UV__##name, #name },
static const SfUvError sf_uv_errors[] = { SCR_NODE_UV_ERRNO_MAP(SF_UV_ERROR) };
#undef SF_UV_ERROR

/* libuv's errno value for a code name; getaddrinfo's ENOTFOUND is
 * EAI_NONAME. 0 when the name is not a libuv code. */
static int sf_uv_errno(const char *name) {
  if (strcmp(name, "ENOTFOUND") == 0) return SCR_NODE_UV__EAI_NONAME;
  for (size_t i = 0; i < sizeof sf_uv_errors / sizeof sf_uv_errors[0]; i++) {
    if (strcmp(sf_uv_errors[i].name, name) == 0) return sf_uv_errors[i].value;
  }
  return 0;
}

static const char sf_tunnel_prefix[] = "Proxy response (";
static const char sf_not_http_prefix[] = "Response does not match the HTTP/1.1 protocol";

/* The cause Node's fetch gives a transport failure, built from the
 * runtime's failure message. "<syscall> <CODE>[ <detail>]" messages
 * become Node's system error with code, errno and syscall (plus address
 * and port for connect, hostname for getaddrinfo). A tunnel the proxy
 * refused becomes undici's DOMException "Request was cancelled." whose
 * cause is the AbortError carrying the proxy status, and a proxy reply
 * that is not HTTP becomes the HTTPParserError. NULL (no cause) for
 * every other message. +1. */
static ScrDyn *sf_failure_cause(const ScrStr *message) {
  if (message->len > sizeof sf_tunnel_prefix - 1 &&
      memcmp(message->data, sf_tunnel_prefix, sizeof sf_tunnel_prefix - 1) == 0) {
    ScrError *aborted = scr_error_new(SCR_ERR_ERROR, (ScrStr *)message);
    scr_str_release(aborted->name);
    aborted->name = scr_str_new("AbortError", 10);
    aborted->name_present = true;
    scr_error_set_code(aborted, "UND_ERR_ABORTED");
    ScrDyn *inner = scr_dyn_from_error(aborted);
    scr_error_release(aborted);
    ScrDyn *options = scr_dyn_new_obj();
    ScrStr *name = scr_str_new("Error", 5);
    scr_dyn_obj_set(options, "name", 4, scr_dyn_new_str(name));
    scr_str_release(name);
    scr_dyn_obj_set(options, "cause", 5, inner);
    ScrStr *text = scr_str_new("Request was cancelled.", 22);
    ScrDyn *m = scr_dyn_new_str(text);
    scr_str_release(text);
    ScrError *dom = scr_domex_new(m, options);
    scr_dyn_release(m);
    scr_dyn_release(options);
    ScrDyn *cause = scr_dyn_from_error(dom);
    scr_error_release(dom);
    return cause;
  }
  if (message->len >= sizeof sf_not_http_prefix - 1 &&
      memcmp(message->data, sf_not_http_prefix, sizeof sf_not_http_prefix - 1) == 0) {
    ScrError *parser = scr_error_new(SCR_ERR_ERROR, (ScrStr *)message);
    scr_str_release(parser->name);
    parser->name = scr_str_new("HTTPParserError", 15);
    parser->name_present = true;
    ScrDyn *cause = scr_dyn_from_error(parser);
    scr_error_release(parser);
    return cause;
  }
  const char *data = message->data;
  const char *space = memchr(data, ' ', message->len);
  if (space == NULL || space == data) return NULL;
  size_t syscall_len = (size_t)(space - data);
  const char *code = space + 1;
  const char *end = data + message->len;
  const char *code_end = code;
  while (code_end < end && *code_end != ' ') code_end++;
  char code_buf[32];
  size_t code_len = (size_t)(code_end - code);
  if (code_len < 2 || code_len >= sizeof code_buf || code[0] != 'E') return NULL;
  for (size_t i = 0; i < code_len; i++) {
    char c = code[i];
    if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_')) return NULL;
  }
  memcpy(code_buf, code, code_len);
  code_buf[code_len] = '\0';
  int uv = sf_uv_errno(code_buf);
  if (uv == 0) return NULL;
  ScrError *e = scr_error_new(SCR_ERR_ERROR, (ScrStr *)message);
  scr_error_set_code(e, code_buf);
  e->system_errno = uv;
  e->system_call = scr_str_new(data, syscall_len);
  ScrDyn *cause = scr_dyn_from_error(e);
  scr_error_release(e);
  const char *detail = code_end < end ? code_end + 1 : end;
  size_t detail_len = (size_t)(end - detail);
  if (syscall_len == 7 && memcmp(data, "connect", 7) == 0 && detail_len > 0) {
    const char *colon = NULL;
    for (const char *q = detail; q < end; q++) {
      if (*q == ':') colon = q;
    }
    if (colon != NULL && colon > detail && colon + 1 < end) {
      ScrStr *address = scr_str_new(detail, (size_t)(colon - detail));
      scr_dyn_obj_set(cause, "address", 7, scr_dyn_new_str(address));
      scr_str_release(address);
      scr_dyn_obj_set(cause, "port", 4, scr_dyn_new_num(strtod(colon + 1, NULL)));
    }
  } else if (syscall_len == 11 && memcmp(data, "getaddrinfo", 11) == 0 && detail_len > 0) {
    ScrStr *hostname = scr_str_new(detail, detail_len);
    scr_dyn_obj_set(cause, "hostname", 8, scr_dyn_new_str(hostname));
    scr_str_release(hostname);
  }
  return cause;
}

/* A plain Error cause. +1. */
static ScrDyn *sf_plain_cause(const char *message) {
  ScrStr *text = scr_str_new(message, strlen(message));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, text);
  scr_str_release(text);
  ScrDyn *cause = scr_dyn_from_error(e);
  scr_error_release(e);
  return cause;
}

/* Rejects with TypeError "fetch failed" whose cause is `cause` (moves;
 * NULL rejects without a cause). */
static void sf_reject_cause(SfTransfer *t, ScrDyn *cause) {
  if (t->done || cause == NULL) {
    scr_dyn_release(cause);
    sf_reject(t, "fetch failed");
    return;
  }
  ScrError *e = NULL;
  ScrDyn *reason = sf_type_reason("fetch failed", &e);
  scr_error_set_cause(e, cause);
  scr_dyn_release(cause);
  scr_error_release(e);
  sf_reject_reason(t, reason);
  scr_dyn_release(reason);
}

/* Rejects with TypeError "fetch failed", with Node's cause when the
 * failure message has one. */
static void sf_reject_failure(SfTransfer *t, const ScrStr *message) {
  sf_reject_cause(t, message != NULL ? sf_failure_cause(message) : NULL);
}

static void sf_on_client_error(ScrClosure *cb, ScrStr *message) {
  SfTransfer *t = sf_from(cb);
  if (!t) return;
  if (!t->done) {
    if (t->response_sent && t->response_stream) {
      sf_response_terminate(t);
    } else {
      sf_reject_failure(t, message);
    }
  }
  sf_release(t);
}

static void sf_on_upgrade(
    ScrClosure *cb, ScrHttpReq *res, ScrNetSocket *socket,
    ScrBytes *head) {
  SfTransfer *t = sf_from(cb);
  scr_http_req_release(res);
  scr_bytes_release(head);
  scr_net_sock_destroy(socket);
  scr_net_sock_release(socket);
  if (!t) return;
  if (!t->done) sf_reject(t, "fetch failed");
  sf_release(t);
}

static bool sf_body_is_stream(const ScrDyn *body) {
  return body &&
         body->kind == SCR_DYN_HANDLE &&
         body->v.handle.tag == SCR_DYNH_WEB_STREAM;
}

static bool sf_redirect(SfTransfer *t, int status,
                        const ScrStr *location) {
  if (t->hops >= 20) {
    sf_reject(t, "fetch failed");
    return false;
  }
  ScrUrl *next = sf_resolve_url(t->url, location);
  if (!next ||
      !(sf_eq_ci(next->scheme, "http") ||
        sf_eq_ci(next->scheme, "https")) ||
      next->userinfo->len > 0) {
    scr_url_release(next);
    sf_reject(t, "fetch failed");
    return false;
  }

  bool is_get = sf_eq_ci(t->method, "get");
  bool is_head = sf_eq_ci(t->method, "head");
  bool rewrite =
      (status == 303 && !is_get && !is_head) ||
      ((status == 301 || status == 302) &&
       sf_eq_ci(t->method, "post"));
  if (sf_body_is_stream(t->body) && status != 303) {
    scr_url_release(next);
    sf_reject(t, "fetch failed");
    return false;
  }
  if (rewrite) {
    scr_str_release(t->method);
    t->method = scr_str_new("GET", 3);
    scr_dyn_release(t->body);
    t->body = NULL;
    sf_strip_header(&t->headers, "content-type");
    sf_strip_header(&t->headers, "content-length");
    sf_strip_header(&t->headers, "content-encoding");
    sf_strip_header(&t->headers, "content-language");
    sf_strip_header(&t->headers, "content-location");
  }

  bool same_origin =
      t->url->host->len == next->host->len &&
      memcmp(t->url->host->data, next->host->data, next->host->len) == 0 &&
      sf_port(t->url, 0) == sf_port(next, 0) &&
      t->url->scheme->len == next->scheme->len &&
      memcmp(t->url->scheme->data, next->scheme->data,
             next->scheme->len) == 0;
  if (!same_origin) {
    sf_strip_header(&t->headers, "authorization");
    sf_strip_header(&t->headers, "proxy-authorization");
    sf_strip_header(&t->headers, "cookie");
  }

  scr_url_release(t->url);
  t->url = next;
  t->hops++;
  t->redirected = true;
  return true;
}

/* A CONNECT tunnel for one request: the head sent to the proxy, and the
 * target's TLS client context when the target is https. */
typedef struct {
  char *head;
  size_t head_len;
  void *tls_ctx;
} SfTunnel;

/* undici's CONNECT head: the target as host:port, its Host value, and
 * the proxy credentials from the proxy URL. Returns malloc'd storage. */
static char *sf_tunnel_head(const ScrUrl *url, int port, const char *authority,
                            size_t authority_len, const ScrUrl *proxy, size_t *len_out) {
  ScrStr *authorization = sf_proxy_has_credentials(proxy->userinfo)
                              ? sf_proxy_authorization(proxy->userinfo)
                              : NULL;
  size_t cap = url->host->len + authority_len + 160 + (authorization ? authorization->len : 0);
  char *head = malloc(cap);
  if (!head) sf_oom();
  int n = snprintf(head, cap, "CONNECT %.*s:%d HTTP/1.1\r\nhost: %.*s\r\nconnection: close\r\n",
                   (int)url->host->len, url->host->data, port, (int)authority_len, authority);
  if (authorization) {
    n += snprintf(head + n, cap - (size_t)n, "proxy-authorization: %.*s\r\n",
                  (int)authorization->len, authorization->data);
    scr_str_release(authorization);
  }
  n += snprintf(head + n, cap - (size_t)n, "proxy-connection: keep-alive\r\n\r\n");
  *len_out = (size_t)n;
  return head;
}

static SfTunnel *sf_tunnel_new(const ScrUrl *url, int port, const char *authority,
                               size_t authority_len, const ScrUrl *proxy, void *tls_ctx) {
  SfTunnel *tunnel = malloc(sizeof *tunnel);
  if (!tunnel) sf_oom();
  tunnel->head = sf_tunnel_head(url, port, authority, authority_len, proxy, &tunnel->head_len);
  tunnel->tls_ctx = tls_ctx;
  return tunnel;
}

/* The client's wrap hook for a tunneled request: the CONNECT exchange
 * runs on the proxy socket, then the target's TLS session (if any) runs
 * inside the tunnel. */
static void sf_tunnel_wrap(ScrNetSocket *sock, void *ctx) {
  SfTunnel *tunnel = ctx;
  scr_net_sock_set_tunnel(sock, tunnel->head, tunnel->head_len);
  if (tunnel->tls_ctx) scr_tls_fetch_client_wrap(sock, tunnel->tls_ctx);
  free(tunnel->head);
  free(tunnel);
}

/* Give up a transport context the request allocated but never wrapped: the
 * fetch unit owns it until the socket takes it in the wrap hook, so a
 * request that stops before dialing has to hand it back. */
static void sf_wrap_ctx_release(void (*wrap)(ScrNetSocket *, void *), void *ctx) {
  if (ctx == NULL) return;
  if (wrap == &sf_tunnel_wrap) {
    SfTunnel *tunnel = ctx;
    if (tunnel->tls_ctx != NULL) scr_tls_fetch_ctx_release(tunnel->tls_ctx);
    free(tunnel->head);
    free(tunnel);
    return;
  }
  if (wrap == &scr_tls_fetch_tunnel_wrap) {
    scr_tls_fetch_tunnel_ctx_release(ctx);
    return;
  }
  scr_tls_fetch_ctx_release(ctx);
}

static bool sf_start_hop(SfTransfer *t) {
  ScrUrl *url = t->url;
  bool https = sf_eq_ci(url->scheme, "https");
  int default_port = https ? 443 : 80;
  int port = sf_port(url, default_port);
  if (sf_bad_port(port)) {
    sf_reject_cause(t, sf_plain_cause("bad port"));
    return false;
  }
  bool invalid_proxy = false;
  ScrUrl *proxy = sf_proxy_for(url, https, port, &invalid_proxy);
  bool proxy_http = proxy && sf_eq_ci(proxy->scheme, "http");
  bool proxy_https = proxy && sf_eq_ci(proxy->scheme, "https");
  if (invalid_proxy || (proxy && !proxy_http && !proxy_https)) {
    scr_url_release(proxy);
    sf_reject(t, "fetch failed");
    return false;
  }
  /* A proxy carries every request through a CONNECT tunnel, as undici's
   * ProxyAgent does; an https:// proxy runs the tunnel inside a TLS
   * session to the proxy. */
  size_t user_len = (size_t)scr_arr_len(t->headers);
  ScrArr *headers = scr_arr_new(SCR_ELEM_STR, user_len + 16);

  char authority[384];
  int authority_len =
      port == default_port
          ? snprintf(authority, sizeof authority, "%.*s",
                     (int)url->host->len, url->host->data)
          : snprintf(authority, sizeof authority, "%.*s:%d",
                     (int)url->host->len, url->host->data, port);
  if (authority_len < 0 ||
      (size_t)authority_len >= sizeof authority) {
    scr_arr_release(headers);
    scr_url_release(proxy);
    sf_reject(t, "fetch failed");
    return false;
  }
  sf_push_header_text(headers, "host", authority,
                      (size_t)authority_len);
  /* The user's connection header only chooses close over keep-alive (a
   * "close" token); the transport writes its own value after host. */
  bool connection_close = false;
  for (size_t i = 0; i + 1 < user_len; i += 2) {
    ScrStr *name = scr_arr_get_ref(t->headers, (double)i);
    if (sf_eq_ci(name, "connection")) {
      ScrStr *value = scr_arr_get_ref(t->headers, (double)(i + 1));
      bool close;
      if (sf_connection_tokens(value, &close) && close) connection_close = true;
      scr_str_release(value);
    }
    scr_str_release(name);
  }
  if (connection_close) sf_push_header_text(headers, "connection", "close", 5);
  else sf_push_header_text(headers, "connection", "keep-alive", 10);
  /* Headers keeps each Set-Cookie value separately, but undici sends its
   * header list's combined value: one line, the values joined by ", ",
   * at the position of the first one. */
  bool set_cookie_sent = false;
  for (size_t i = 0; i + 1 < user_len; i += 2) {
    ScrStr *name = scr_arr_get_ref(t->headers, (double)i);
    ScrStr *value = scr_arr_get_ref(t->headers, (double)(i + 1));
    if (sf_eq_ci(name, "host") || sf_eq_ci(name, "connection") ||
        (set_cookie_sent && sf_eq_ci(name, "set-cookie"))) {
      scr_str_release(name);
      scr_str_release(value);
      continue;
    }
    if (sf_eq_ci(name, "set-cookie")) {
      set_cookie_sent = true;
      for (size_t j = i + 2; j + 1 < user_len; j += 2) {
        ScrStr *later = scr_arr_get_ref(t->headers, (double)j);
        bool match = sf_eq_ci(later, "set-cookie");
        scr_str_release(later);
        if (!match) continue;
        ScrStr *next = scr_arr_get_ref(t->headers, (double)(j + 1));
        size_t joined_len = value->len + 2 + next->len;
        char *joined = malloc(joined_len ? joined_len : 1);
        if (!joined) sf_oom();
        memcpy(joined, value->data, value->len);
        memcpy(joined + value->len, ", ", 2);
        memcpy(joined + value->len + 2, next->data, next->len);
        scr_str_release(next);
        scr_str_release(value);
        value = scr_str_new(joined, joined_len);
        free(joined);
      }
    }
    scr_arr_push_ref(headers, name);
    scr_arr_push_ref(headers, value);
  }
  if (!sf_pairs_have(t->headers, "accept")) {
    sf_push_header_text(headers, "accept", "*/*", 3);
  }
  if (!sf_pairs_have(t->headers, "accept-language")) {
    sf_push_header_text(headers, "accept-language", "*", 1);
  }
  if (!sf_pairs_have(t->headers, "sec-fetch-mode")) {
    sf_push_header_text(headers, "sec-fetch-mode", "cors", 4);
  }
  if (!sf_pairs_have(t->headers, "user-agent")) {
    sf_push_header_text(headers, "user-agent", "node", 4);
  }
  if (!sf_pairs_have(t->headers, "accept-encoding")) {
    sf_push_header_text(headers, "accept-encoding", "gzip, deflate", 13);
  }

  ScrStr *bare =
      sf_bare_host(proxy ? proxy->host : url->host);
  ScrStr *dial = scr_net_blocking_lookup(bare);
  ScrStr *path = sf_path(url);
  int dial_port =
      proxy ? sf_port(proxy, proxy_https ? 443 : 80) : port;
  ScrStr *sni = https ? sf_bare_host(url->host) : NULL;
  void (*wrap)(ScrNetSocket *, void *) = NULL;
  void *wrap_ctx = NULL;
  if (proxy_https) {
    size_t head_len = 0;
    char *head = sf_tunnel_head(url, port, authority, (size_t)authority_len, proxy, &head_len);
    wrap_ctx = scr_tls_fetch_tunnel_ctx(bare, sni, head, head_len);
    wrap = &scr_tls_fetch_tunnel_wrap;
    free(head);
  } else if (proxy_http) {
    void *tls_ctx = sni ? scr_tls_fetch_client_ctx(sni, true) : NULL;
    wrap_ctx = sf_tunnel_new(url, port, authority, (size_t)authority_len, proxy, tls_ctx);
    wrap = &sf_tunnel_wrap;
  } else if (sni) {
    wrap_ctx = scr_tls_fetch_client_ctx(sni, true);
    wrap = &scr_tls_fetch_client_wrap;
  }
  /* A direct connection goes through fetch's keep-alive agent, which hands
   * an idle connection to the next request for the same origin, as
   * undici's dispatcher does; the bare host keys the pool, so origins that
   * share an address keep their own connections. A proxied request dials
   * its own connection. */
  /* Node's dispatcher refuses a value holding a control byte other than
   * HTAB (or DEL) before it opens the request: the fetch fails and nothing
   * is written, though Headers itself stores such a value. */
  for (size_t i = 0; i + 1 < (size_t)scr_arr_len(headers); i += 2) {
    ScrStr *name = scr_arr_get_ref(headers, (double)i);
    ScrStr *value = scr_arr_get_ref(headers, (double)(i + 1));
    bool valid = sf_wire_header_value_ok(value);
    if (!valid) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "invalid ");
      scr_jb_write(&b, name->data, name->len);
      scr_jb_puts(&b, " header");
      ScrStr *text = scr_jb_finish(&b);
      ScrError *cause = scr_error_new(SCR_ERR_ERROR, text);
      scr_str_release(text);
      scr_str_release(cause->name);
      cause->name = scr_str_new("InvalidArgumentError", 20);
      cause->name_present = true;
      scr_error_set_code(cause, "UND_ERR_INVALID_ARG");
      ScrDyn *reason = scr_dyn_from_error(cause);
      scr_error_release(cause);
      sf_reject_cause(t, reason);
      scr_str_release(name);
      scr_str_release(value);
      sf_wrap_ctx_release(wrap, wrap_ctx);
      scr_arr_release(headers);
      scr_str_release(path);
      scr_str_release(dial);
      scr_str_release(bare);
      scr_str_release(sni);
      scr_url_release(proxy);
      return false;
    }
    scr_str_release(name);
    scr_str_release(value);
  }
  ScrHttpClientReq *client =
      proxy ? scr_http_request_ex_direct(dial, dial_port, path, t->method, 0, headers, false, NULL,
                                         NULL, default_port, wrap, wrap_ctx)
            : scr_http_fetch_request(https, dial, dial_port, path, t->method, headers,
                                     default_port, wrap, wrap_ctx, bare);
  scr_arr_release(headers);
  scr_str_release(path);
  scr_str_release(dial);
  scr_str_release(bare);
  scr_str_release(sni);
  scr_url_release(proxy);
  if (!client) {
    sf_wrap_ctx_release(wrap, wrap_ctx);
    sf_reject_now(t->promise, "fetch failed");
    sf_settle(t);
    return false;
  }
  t->client = client;
  scr_http_client_frame_any_method(client);

  scr_http_client_on_response(
      client, sf_closure(t, (void *)&sf_on_response),
      &sf_on_response, true);
  scr_http_client_on_upgrade(
      client, sf_closure(t, (void *)&sf_on_upgrade),
      &sf_on_upgrade, true);
  scr_http_client_on_error(
      client, sf_closure(t, (void *)&sf_on_client_error),
      &sf_on_client_error, false);

  ScrDyn *body = t->body;
  if (body && body->kind == SCR_DYN_STR) {
    scr_http_client_end_str(client, body->v.str);
  } else if (body && body->kind == SCR_DYN_BYTES) {
    scr_http_client_end_bytes(client, body->v.bytes);
  } else if (sf_body_is_stream(body)) {
    SfStream *stream = NULL;
    ScrDyn *seeded = NULL;
    if (body->kind == SCR_DYN_ARR) {
      seeded = scr_fetch_stream_from(body);
      if (!seeded) {
        if (t->client) scr_http_client_destroy(t->client);
        sf_reject_now(t->promise, "fetch failed");
        sf_settle(t);
        return false;
      }
      stream = sf_stream_of(seeded);
    } else {
      stream = sf_stream_of(body);
    }
    if (!stream || stream->reader || stream->internal_lock ||
        stream->disturbed || sf_view_unusable(stream)) {
      scr_dyn_release(seeded);
      if (t->client) scr_http_client_destroy(t->client);
      sf_reject(t,
                "Response body object should not be disturbed or locked");
      return false;
    }
#ifdef SCR_HANDLE_CLASSES
    /* A stream with a web view uploads through it; the transfer holds the
     * stream that reads the view. */
    SfStream *through = NULL;
    if (stream->web_view) {
      through = sf_stream_body_source(stream);
      if (!through) {
        scr_dyn_release(seeded);
        if (t->client) scr_http_client_destroy(t->client);
        sf_reject(t, "Response body object should not be disturbed or locked");
        return false;
      }
      stream = through;
    }
#endif
    stream->disturbed = true;
    stream->internal_lock = true;
    stream->request_owner = t;
    t->request_stream = sf_stream_retain(stream);
    sf_stream_request_flush(stream);
    if (stream->started && !stream->close_requested && !stream->closed &&
        !stream->error && !t->done && t->client) {
      sf_stream_pull(stream);
    }
#ifdef SCR_HANDLE_CLASSES
    sf_stream_release(through);
#endif
    scr_dyn_release(seeded);
  } else {
    scr_http_client_end(client);
  }
  return true;
}

static bool sf_response_init_object_like(const ScrDyn *init) {
  if (!init) return false;
  switch (init->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_BYTES:
  case SCR_DYN_FUNC:
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROMISE:
  case SCR_DYN_TYPED_REF:

    return true;
  default:
    return false;
  }
}

/* Owned property read for the checked-dynamic object kinds that can carry
 * ResponseInit dictionary members. Arrays/bytes/native handles/promises
 * have no such expandos in the static model and therefore answer absent. */
static ScrDyn *sf_response_init_get(
    const ScrDyn *init, const char *key, size_t len) {
  if (!init) return NULL;
  if (init->kind == SCR_DYN_OBJ) {
    ScrDyn *value = scr_dyn_obj_get(init, key, len);
    return value ? scr_dyn_retain(value) : NULL;
  }
  if (init->kind == SCR_DYN_FUNC) {
    return scr_dyn_fn_get(init, key, len);
  }
  if (init->kind == SCR_DYN_HANDLE &&
      init->v.handle.tag == SCR_DYNH_FETCH_RESPONSE) {
    return sf_response_get(init->v.handle.ptr, key, len);
  }
  if (init->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *materialized = scr_dyn_typed_ref_materialize(init);
    ScrDyn *value = sf_response_init_get(materialized, key, len);
    scr_dyn_release(materialized);
    return value;
  }
  return NULL;
}

/* The Response constructor, and Response.json(data, init) when json_data
 * is non-NULL: undici converts ResponseInit, serializes the data (TypeError
 * "Value is not JSON serializable" when JSON.stringify answers undefined),
 * then initializes the response exactly as the constructor does, with
 * "application/json" as the default content type. */
typedef ScrDyn *(*SfJsonSerialize)(const ScrDyn *value);

/* The JSON serializer reaches the constructor only through Response.json's
 * entry point, so programs that never call it link no JSON walker. */
static ScrDyn *sf_response_json_serialize(const ScrDyn *value) {
  ScrStr *gap = scr_str_new("", 0);
  ScrDyn *serialized = scr_json_stringify_replacer(value, scr_dyn_undefined(), gap);
  scr_str_release(gap);
  return serialized;
}

/* The lightweight header form of a constructor's init headers (see
 * SfResponse.light): absent headers are form 1 (Response.json's plain
 * {"content-type": "application/json"} record is form 3), a Headers object
 * or pair list form 2, and a plain record form 3, whose names and values
 * *record receives in order (an array value contributes one entry per
 * element, as writeHead writes it). Response.json with init headers is
 * form 2 whatever their shape: the package's Response.json passes them on
 * as a Headers object, adding the JSON content type when they lack one.
 * 0 for any other init. */
static int8_t sf_light_header_form(const ScrDyn *headers, bool json_body,
                                   ScrArr **record) {
  if (!headers || headers->kind == SCR_DYN_UNDEF) {
    if (!json_body) return 1;
    *record = scr_arr_new(SCR_ELEM_STR, 2);
    sf_push_header_text(*record, "content-type", "application/json", 16);
    return 3;
  }
  if (json_body) return 2;
  if (headers->kind == SCR_DYN_ARR ||
      (headers->kind == SCR_DYN_HANDLE &&
       headers->v.handle.tag == SCR_DYNH_FETCH_HEADERS))
    return 2;
  ScrDyn *materialized = NULL;
  if (headers->kind == SCR_DYN_TYPED_REF) {
    materialized = scr_dyn_typed_ref_materialize(headers);
    if (!materialized) return 0;
    headers = materialized;
  }
  int8_t form = 0;
  if (headers->kind == SCR_DYN_OBJ) {
    ScrArr *out = scr_arr_new(SCR_ELEM_STR, 2 * scr_dyn_obj_count(headers));
    form = 3;
    for (size_t i = 0; i < scr_dyn_obj_count(headers) && form == 3; i++) {
      ScrDynProp e = scr_dyn_obj_prop_at(headers, i);
      const ScrDyn *value = e.value;
      size_t count = value->kind == SCR_DYN_ARR ? value->v.arr.len : 1;
      for (size_t j = 0; j < count; j++) {
        const ScrDyn *item = value->kind == SCR_DYN_ARR ? value->v.arr.items[j] : value;
        if (item->kind != SCR_DYN_STR && item->kind != SCR_DYN_NUM &&
            item->kind != SCR_DYN_BOOL) {
          form = 0;
          break;
        }
        ScrStr *text = scr_dyn_string_coerce_js(item);
        if (!text) {
          form = 0;
          break;
        }
        scr_arr_push_ref(out, scr_str_new(e.key, e.key_len));
        scr_arr_push_ref(out, text);
      }
    }
    if (form == 3) *record = out;
    else scr_arr_release(out);
  }
  scr_dyn_release(materialized);
  return form;
}

static ScrDyn *sf_response_construct(ScrDyn *body, ScrDyn *init,
                                     const ScrDyn *json_data,
                                     SfJsonSerialize serialize) {
  ScrArr *header_pairs = NULL;
  ScrArr *converted_headers = NULL;
  bool converted_canonical = false;
  ScrBytes *body_bytes = NULL;
  ScrStr *status_text = NULL;
  SfStream *stream = NULL;
  bool json_body = json_data != NULL;
  bool null_body = !json_body &&
      (!body || body->kind == SCR_DYN_UNDEF || body->kind == SCR_DYN_NULL);
  bool text_body = false;
  ScrStr *web_type = NULL;
  int status = 200;
  bool status_range_error = false;
  /* The lightweight-response classification (see SfResponse.light): a
   * Response init qualifies only while it is itself still light. */
  bool light_ok = !(init && init->kind == SCR_DYN_HANDLE &&
                    init->v.handle.tag == SCR_DYNH_FETCH_RESPONSE &&
                    ((SfResponse *)init->v.handle.ptr)->light == 0);
  if (!json_body && !null_body) {
    if (body->kind == SCR_DYN_BYTES)
      light_ok = light_ok && body->v.bytes->elem == SCR_BYTES_U8 &&
                 !body->v.bytes->is_data_view;
    else if (!(body->kind == SCR_DYN_STR ||
               (body->kind == SCR_DYN_HANDLE &&
                body->v.handle.tag == SCR_DYNH_WEB_STREAM)))
      light_ok = false;
  }
  int8_t light_form = 0;
  ScrArr *light_record = NULL;
  size_t light_length_bytes = 0;

  /* WebIDL converts constructor arguments from left to right. BodyInit's
   * string arm therefore runs before ResponseInit's dictionary conversion,
   * while a ReadableStream is only brand-converted here — its locked/
   * disturbed state belongs to the later body-extraction phase. */
  if (!null_body && !json_body && !sf_is_stream_body(body)) {
    if (sf_blob_body(body, &body_bytes, &web_type)) {
      /* extractBody: the blob's bytes are the body, its type applies below. */
    } else if (body->kind == SCR_DYN_BYTES) {
      ScrBytes *raw = scr_bytes_raw_view(body->v.bytes);
      body_bytes = scr_bytes_copy(raw);
      scr_bytes_release(raw);
    } else if (scr_array_buffer_is(body)) {
      /* extractBody: an ArrayBuffer body is its bytes. A
       * SharedArrayBuffer is not a BodyInit, so Node stringifies that one
       * and it keeps the string arm below. */
      ScrBytes *view = scr_bytes_buffer_source(body);
      if (!view) goto fail;
      body_bytes = scr_bytes_copy(view);
      scr_bytes_release(view);
    } else {
      ScrStr *text =
          body->kind == SCR_DYN_STR
              ? scr_str_retain(body->v.str)
              : scr_dyn_string_coerce_js(body);
      if (!text) goto fail;
      ScrStr *encoding = scr_str_new("utf8", 4);
      body_bytes = scr_bytes_from_str(text, encoding);
      scr_str_release(encoding);
      scr_str_release(text);
      text_body = true;
    }
  }

  if (init && init->kind != SCR_DYN_UNDEF && init->kind != SCR_DYN_NULL &&
      !sf_response_init_object_like(init)) {
    sf_type_error("Response constructor init must be an object");
    goto fail;
  }

  /* ResponseInit's WebIDL dictionary conversion is lexicographic and the
   * nested HeadersInit conversion is observable: headers' ByteString
   * coercions precede status and statusText. Header syntax validation is a
   * later response-initialization step, after body extraction. */
  ScrDyn *init_headers = sf_response_init_get(init, "headers", 7);
  if (light_ok) light_form = sf_light_header_form(init_headers, json_body, &light_record);
  converted_headers = sf_headers_convert_init(init_headers, &converted_canonical);
  scr_dyn_release(init_headers);
  if (!converted_headers) goto fail;

  if (init && sf_response_init_object_like(init)) {
    ScrDyn *status_value = sf_response_init_get(init, "status", 6);
    if (status_value && status_value->kind != SCR_DYN_UNDEF) {
      double converted;
      if (!scr_dyn_number_coerce_js(status_value, &converted)) {
        scr_dyn_release(status_value);
        goto fail;
      }
      converted = trunc(converted);
      if (!isfinite(converted) || converted < 0.0) {
        status_range_error = true;
      } else {
        if (converted > 65535.0) converted = fmod(converted, 65536.0);
        status = (int)converted;
      }
    }
    scr_dyn_release(status_value);

    ScrDyn *status_text_value =
        sf_response_init_get(init, "statusText", 10);
    if (status_text_value && status_text_value->kind != SCR_DYN_UNDEF) {
      ScrStr *raw = scr_dyn_string_coerce_js(status_text_value);
      ScrStr *bytes = raw ? sf_header_value_bytestring(raw) : NULL;
      scr_str_release(raw);
      status_text = bytes ? sf_latin1_to_utf8(bytes) : NULL;
      scr_str_release(bytes);
      if (!status_text) {
        scr_dyn_release(status_text_value);
        goto fail;
      }
    }
    scr_dyn_release(status_text_value);
  }
  if (!status_text) status_text = scr_str_new("", 0);

  /* Extract BodyInit before validating the response metadata. This makes a
   * locked/disturbed stream win over the later status range, statusText HTTP
   * reason-phrase, and HeadersInit validation exactly as in pinned Node. */
  if (json_body) {
    ScrDyn *serialized = serialize(json_data);
    if (!serialized) goto fail;
    if (serialized->kind != SCR_DYN_STR) {
      static const char unserializable[30] = "Value is not JSON serializable";
      scr_dyn_release(serialized);
      scr_throw_error_msg(SCR_ERR_TYPE, unserializable, sizeof unserializable);
      goto fail;
    }
    ScrStr *encoding = scr_str_new("utf8", 4);
    body_bytes = scr_bytes_from_str(serialized->v.str, encoding);
    scr_str_release(encoding);
    scr_dyn_release(serialized);
    stream = sf_stream_new_native();
    light_length_bytes = body_bytes->len;
    sf_stream_enqueue_bytes(stream, body_bytes);
    sf_stream_close(stream);
    scr_bytes_release(body_bytes);
    body_bytes = NULL;
  } else if (null_body) {
    stream = sf_stream_new_native();
    sf_stream_close(stream);
  } else if (body->kind == SCR_DYN_HANDLE &&
             body->v.handle.tag == SCR_DYNH_WEB_STREAM) {
    stream = (SfStream *)body->v.handle.ptr;
    if (stream->reader || stream->internal_lock || stream->disturbed || sf_view_unusable(stream)) {
      stream = NULL; /* borrowed until the successful retain below */
      sf_type_error("Response body object should not be disturbed or locked");
      goto fail;
    }
#ifdef SCR_HANDLE_CLASSES
    stream = sf_stream_body_source(stream);
    if (!stream) goto fail;
#else
    sf_stream_retain(stream);
#endif
#ifdef SCR_HANDLE_CLASSES
  } else if (sf_is_web_body(body)) {
    ScrDyn *web = sf_web_body(body);
    if (!web) goto fail;
    stream = sf_stream_retain((SfStream *)web->v.handle.ptr);
    scr_dyn_release(web);
#endif
  } else {
    stream = sf_stream_new_native();
    light_length_bytes = body_bytes->len;
    sf_stream_enqueue_bytes(stream, body_bytes);
    sf_stream_close(stream);
    scr_bytes_release(body_bytes);
    body_bytes = NULL;
  }

  if (status_range_error || status < 200 || status > 599) {
    static const char message[] =
        "init[\"status\"] must be in the range of 200 to 599, inclusive.";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    goto fail;
  }
  if (!sf_status_text_ok(status_text)) {
    sf_type_error("Invalid statusText");
    goto fail;
  }

  header_pairs = scr_arr_new(SCR_ELEM_STR, 8);
  if (!sf_add_converted_headers(
          header_pairs, converted_headers, false, converted_canonical)) goto fail;
  scr_arr_release(converted_headers);
  converted_headers = NULL;

  if (web_type) {
    if (web_type->len > 0 && !sf_pairs_have(header_pairs, "content-type")) {
      scr_arr_push_ref(header_pairs, scr_str_new("content-type", 12));
      scr_arr_push_ref(header_pairs, web_type); /* the pair owns the +1 */
      web_type = NULL;
    }
    scr_str_release(web_type);
    web_type = NULL;
  }

  if (!null_body &&
      (status == 204 || status == 205 || status == 304)) {
    char message[80];
    int len = snprintf(message, sizeof message,
                       "Response constructor: Invalid response status code %d",
                       status);
    if (len < 0 || (size_t)len >= sizeof message) sf_oom();
    sf_type_error(message);
    goto fail;
  }
  bool auto_ct = false;
  if (text_body && !sf_pairs_have(header_pairs, "content-type")) {
    sf_push_header_text(header_pairs, "content-type",
                        "text/plain;charset=UTF-8", 24);
    auto_ct = true;
  }
  if (json_body && !sf_pairs_have(header_pairs, "content-type")) {
    static const char json_type[16] = "application/json";
    scr_arr_push_ref(header_pairs, scr_str_new("content-type", 12));
    scr_arr_push_ref(header_pairs, scr_str_new(json_type, sizeof json_type));
  }

  SfResponse *response = scr_cyc_alloc(sizeof *response, &sf_response_cyc_type);
  response->rc = 1;
  response->body = stream;
  bool header_canonical = sf_header_values_trimmed(header_pairs);
  response->headers = sf_headers_new(header_pairs, false);
  response->headers->canonical = header_canonical;
  response->url = scr_str_new("", 0);
  response->status_text = status_text;
  response->status = status;
  response->redirected = false;
  response->response_type = 0;
  response->null_body = null_body;
  response->light = light_form;
  response->auto_ct = auto_ct;
  response->light_record = light_record;
  light_record = NULL;
  response->light_length =
      null_body ? -1.0
      : (!json_body && body->kind == SCR_DYN_HANDLE) ? -2.0
      : (double)light_length_bytes;
  ScrDyn *out =
      scr_dyn_new_handle(response, SCR_DYNH_FETCH_RESPONSE);
  sf_response_release(response);
  return out;

fail:
  sf_stream_release(stream);
  scr_bytes_release(body_bytes);
  scr_str_release(web_type);
  scr_str_release(status_text);
  scr_arr_release(header_pairs);
  scr_arr_release(converted_headers);
  scr_arr_release(light_record);
  return NULL;
}

/* @hono/node-server's built-in implementation reads a Response's
 * lightweight state to write it as the package does: [form, flags,
 * byte length, ...raw record name/value pairs], with form as in
 * SfResponse.light ("0" alone when the response is not light), flags "d"
 * (the package's Headers hold its default content type) and "a" (the
 * constructor added the text content type), and the length -1 for a null
 * body or -2 for a stream. */
ScrArr *scr_fetch_response_light(ScrDyn *response) {
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 4);
  if (!response || response->kind != SCR_DYN_HANDLE ||
      response->v.handle.tag != SCR_DYNH_FETCH_RESPONSE) {
    scr_arr_push_ref(out, scr_str_new("0", 1));
    return out;
  }
  SfResponse *r = response->v.handle.ptr;
  char buf[32];
  int n = snprintf(buf, sizeof buf, "%d", (int)r->light);
  scr_arr_push_ref(out, scr_str_new(buf, (size_t)n));
  if (r->light == 0) return out;
  char flags[3];
  size_t f = 0;
  if (r->light_default_ct) flags[f++] = 'd';
  if (r->auto_ct) flags[f++] = 'a';
  scr_arr_push_ref(out, scr_str_new(flags, f));
  n = snprintf(buf, sizeof buf, "%.0f", r->light_length);
  scr_arr_push_ref(out, scr_str_new(buf, (size_t)n));
  if (r->light == 3 && r->light_record) {
    for (size_t i = 0; i < r->light_record->len; i++)
      scr_arr_push_ref(out, scr_arr_get_ref(r->light_record, (double)i));
  }
  return out;
}

/* ── the typed Response property reads ────────────────────────────── */

/* lowerStaticResponseRead's entries: the same values sf_response_get
 * models for a Response handle, without boxing them, so a typed read is
 * one call at its declared static type. A receiver that is not a Response
 * handle answers Node's "Illegal invocation" TypeError (the body readers
 * behave the same). */
static SfResponse *sf_response_receiver(ScrDyn *response) {
  return response && response->kind == SCR_DYN_HANDLE &&
                 response->v.handle.tag == SCR_DYNH_FETCH_RESPONSE
             ? response->v.handle.ptr
             : NULL;
}

/* A Response-typed value that is not the native fetch handle (a Node
 * island's Response, or a value the type checker was told is one) reads
 * through the ordinary checked-dynamic property path: it routes island
 * handles to their Node implementation and plain objects to their own
 * properties, exactly as the checked-dynamic lowering did. +1. */
static ScrDyn *sf_response_generic_read(ScrDyn *response, const char *key,
                                        size_t len) {
  if (!response) {
    sf_type_error("Illegal invocation");
    return NULL;
  }
  /* A record the program asserted to Response is a typed-ref capsule, not
   * a checked-dynamic object: its own fields answer through the capsule's
   * keyed read, and a read the capsule cannot answer materializes it. */
  if (response->kind == SCR_DYN_TYPED_REF) {
    ScrStr *name = scr_str_new(key, len);
    ScrDyn *value = scr_dyn_typed_ref_key_get(response, name);
    scr_str_release(name);
    if (value != NULL || scr_exc_pending()) return value;
    ScrDyn *materialized = scr_dyn_typed_ref_materialize(response);
    if (materialized == NULL) return NULL;
    value = scr_dyn_obj_read(materialized, key, len);
    scr_dyn_release(materialized);
    return value;
  }
  return scr_dyn_obj_read(response, key, len);
}

static double sf_response_generic_number(ScrDyn *response, const char *key,
                                         size_t len) {
  ScrDyn *value = sf_response_generic_read(response, key, len);
  if (!value) return 0;
  double number = scr_dyn_number_coerce(value);
  scr_dyn_release(value);
  return number;
}

static bool sf_response_generic_bool(ScrDyn *response, const char *key,
                                     size_t len) {
  ScrDyn *value = sf_response_generic_read(response, key, len);
  if (!value) return false;
  bool truthy = scr_dyn_truthy(value);
  scr_dyn_release(value);
  return truthy;
}

static ScrStr *sf_response_generic_string(ScrDyn *response, const char *key,
                                          size_t len) {
  ScrDyn *value = sf_response_generic_read(response, key, len);
  if (!value) return NULL;
  ScrStr *text = scr_dyn_to_string(value, NULL);
  scr_dyn_release(value);
  return text;
}

/* A property the program installed on a native Response (a data property or
 * an accessor's getter, run on the handle), or NULL when the table does not
 * own the key. +1, or NULL with the exception pending. */
static ScrDyn *sf_response_override(SfResponse *r, ScrDyn *response,
                                    const char *key, size_t len) {
  if (!r->props) return NULL;
  size_t index = scr_dyn_obj_index_of(r->props, key, len);
  if (index == SIZE_MAX) return NULL;
  ScrDynProp prop = scr_dyn_obj_prop_at(r->props, index);
  if (!prop.accessor) return scr_dyn_retain(prop.value);
  if (!prop.getter) return scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *getter = scr_dyn_retain(prop.getter);
  scr_dyn_this_push_dyn(response);
  ScrDyn *result = scr_dyn_call(getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  scr_dyn_release(getter);
  return result;
}

static double sf_dyn_number(ScrDyn *value) {
  double number = scr_dyn_number_coerce(value);
  scr_dyn_release(value);
  return number;
}

static bool sf_dyn_bool(ScrDyn *value) {
  bool truthy = scr_dyn_truthy(value);
  scr_dyn_release(value);
  return truthy;
}

static ScrStr *sf_dyn_string(ScrDyn *value) {
  ScrStr *text = scr_dyn_to_string(value, NULL);
  scr_dyn_release(value);
  return text;
}

double scr_fetch_response_status(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_number(response, "status", 6);
  ScrDyn *override = sf_response_override(r, response, "status", 6);
  if (override) return sf_dyn_number(override);
  if (scr_exc_pending()) return 0;
  return (double)r->status;
}

bool scr_fetch_response_ok(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_bool(response, "ok", 2);
  ScrDyn *override = sf_response_override(r, response, "ok", 2);
  if (override) return sf_dyn_bool(override);
  if (scr_exc_pending()) return false;
  return r->status >= 200 && r->status <= 299;
}

ScrStr *scr_fetch_response_status_text(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_string(response, "statusText", 10);
  ScrDyn *override = sf_response_override(r, response, "statusText", 10);
  if (override) return sf_dyn_string(override);
  if (scr_exc_pending()) return NULL;
  sf_response_materialize(r);
  return scr_str_retain(r->status_text);
}

ScrStr *scr_fetch_response_url(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_string(response, "url", 3);
  ScrDyn *override = sf_response_override(r, response, "url", 3);
  if (override) return sf_dyn_string(override);
  if (scr_exc_pending()) return NULL;
  sf_response_materialize(r);
  return scr_str_retain(r->url);
}

bool scr_fetch_response_redirected(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_bool(response, "redirected", 10);
  ScrDyn *override = sf_response_override(r, response, "redirected", 10);
  if (override) return sf_dyn_bool(override);
  if (scr_exc_pending()) return false;
  sf_response_materialize(r);
  return r->redirected;
}

ScrStr *scr_fetch_response_type(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_string(response, "type", 4);
  ScrDyn *override = sf_response_override(r, response, "type", 4);
  if (override) return sf_dyn_string(override);
  if (scr_exc_pending()) return NULL;
  const char *type =
      r->response_type == 2 ? "error" : r->response_type == 1 ? "basic" : "default";
  return scr_str_new(type, strlen(type));
}

bool scr_fetch_response_body_used(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_bool(response, "bodyUsed", 8);
  ScrDyn *override = sf_response_override(r, response, "bodyUsed", 8);
  if (override) return sf_dyn_bool(override);
  if (scr_exc_pending()) return false;
  sf_response_materialize(r);
#ifdef SCR_HANDLE_CLASSES
  /* A read, cancel or pipe started on the web view disturbs it at once,
   * before its pull reaches this stream (sf_response_get). */
  if (!r->null_body && r->body->web_view &&
      scr_web_stream_bridge->disturbed(r->body->web_view))
    return true;
#endif
  return !r->null_body && r->body->disturbed;
}

ScrDyn *scr_fetch_response_member(ScrDyn *response, const char *key, size_t len) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return NULL;
  ScrDyn *override = sf_response_override(r, response, key, len);
  if (override) return override;
  if (scr_exc_pending()) return NULL;
  return sf_response_get(r, key, len);
}

/* Whether a reader holds the response's body (the stream's own, or the web
 * stream in front of it): streaming a Response reads the body, so a locked one
 * rejects with the state error Node raises for a locked ReadableStream. */
bool scr_fetch_response_body_locked(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return false;
  sf_response_materialize(r);
  return !r->null_body && (r->body->reader || r->body->internal_lock || sf_view_locked(r->body));
}

ScrDyn *scr_fetch_response_headers(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_read(response, "headers", 7);
  ScrDyn *override = sf_response_override(r, response, "headers", 7);
  if (override) return override;
  if (scr_exc_pending()) return NULL;
  if (r->light == 1) {
    r->light = 2;
    r->light_default_ct = !r->null_body;
  } else if (r->light == 3) {
    r->light = 2;
  }
  return scr_dyn_new_handle(r->headers, SCR_DYNH_FETCH_HEADERS);
}

ScrDyn *scr_fetch_response_body(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return sf_response_generic_read(response, "body", 4);
  ScrDyn *override = sf_response_override(r, response, "body", 4);
  if (override) return override;
  if (scr_exc_pending()) return NULL;
  sf_response_materialize(r);
  return r->null_body ? scr_dyn_new_null()
                      : scr_dyn_new_handle(r->body, SCR_DYNH_WEB_STREAM);
}

ScrDyn *scr_fetch_response_clone(ScrDyn *response) {
  SfResponse *r = sf_response_receiver(response);
  if (!r) return scr_dyn_invoke(response, "clone", NULL, 0, "Response.clone");
  if (r->props && scr_dyn_obj_index_of(r->props, "clone", 5) != SIZE_MAX)
    return scr_dyn_invoke(response, "clone", NULL, 0, "Response.clone");
  sf_response_materialize(r);
  SfResponse *c = sf_response_clone(
      r, "Response.clone: Body has already been consumed.");
  if (!c) return NULL;
  ScrDyn *out = scr_dyn_new_handle(c, SCR_DYNH_FETCH_RESPONSE);
  sf_response_release(c);
  return out;
}

/* ── the typed Headers methods ────────────────────────────────────── */

static SfHeaders *sf_headers_receiver(ScrDyn *headers) {
  return headers && headers->kind == SCR_DYN_HANDLE &&
                 headers->v.handle.tag == SCR_DYNH_FETCH_HEADERS
             ? headers->v.handle.ptr
             : NULL;
}

/* Whether the program installed the member on this native Headers: its
 * own-property table answers before the class's method, so the typed
 * entry defers to the checked dispatch for it. */
static bool sf_headers_member_overridden(SfHeaders *h, const char *key,
                                         size_t len) {
  return h->props && scr_dyn_obj_index_of(h->props, key, len) != SIZE_MAX;
}

/* lowerStaticHeadersCall's entries: the handle's own get/has/forEach
 * implementations, called at a fixed method name so the typed call stays
 * in the static tier. A Headers-typed value that is not the native fetch
 * handle (a Node island's Headers) takes the ordinary checked-dynamic
 * dispatch, which runs the island's own method; native values keep the
 * direct call. Arguments are borrowed; a result is +1. */
ScrDyn *scr_fetch_headers_get(ScrDyn *headers, ScrDyn *name) {
  ScrDyn *args[1] = {name};
  if (!headers) {
    sf_type_error("Illegal invocation");
    return NULL;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  if (!h || sf_headers_member_overridden(h, "get", 3))
    return scr_dyn_invoke(headers, "get", args, 1, "Headers.get");
  return sf_headers_invoke(h, headers, "get", args, 1, "Headers.get");
}

bool scr_fetch_headers_has(ScrDyn *headers, ScrDyn *name) {
  ScrDyn *args[1] = {name};
  if (!headers) {
    sf_type_error("Illegal invocation");
    return false;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  ScrDyn *result =
      h && !sf_headers_member_overridden(h, "has", 3)
          ? sf_headers_invoke(h, headers, "has", args, 1, "Headers.has")
          : scr_dyn_invoke(headers, "has", args, 1, "Headers.has");
  if (!result) return false;
  bool present = scr_dyn_truthy(result);
  scr_dyn_release(result);
  return present;
}

void scr_fetch_headers_for_each(ScrDyn *headers, ScrDyn *callback,
                                ScrDyn *this_arg) {
  ScrDyn *args[2] = {callback, this_arg};
  if (!headers) {
    sf_type_error("Illegal invocation");
    return;
  }
  SfHeaders *h = sf_headers_receiver(headers);
  ScrDyn *result =
      h && !sf_headers_member_overridden(h, "forEach", 7)
          ? sf_headers_invoke(h, headers, "forEach", args, 2, "Headers.forEach")
          : scr_dyn_invoke(headers, "forEach", args, 2, "Headers.forEach");
  scr_dyn_release(result);
}

/* ── the typed RequestInit and HeadersInit literals ───────────────── */

/* lowerStaticRequestInit's entry: the fields a static RequestInit literal
 * names, passed at their static types. The dictionary is built here and
 * handed to the existing constructor, which performs the same WebIDL
 * conversions the checked-dynamic literal path did. Absent fields are
 * named by their flag and their value is ignored. */
ScrDyn *scr_fetch_request_init(
    bool has_method, ScrStr *method,
    bool has_headers, ScrDyn *headers,
    bool has_body, ScrDyn *body,
    bool has_signal, ScrDyn *signal,
    bool has_redirect, ScrStr *redirect,
    bool has_cache, ScrStr *cache,
    bool has_credentials, ScrStr *credentials,
    bool has_duplex, ScrStr *duplex) {
  ScrDyn *init = scr_dyn_new_obj();
  if (has_method) scr_dyn_obj_set(init, "method", 6, scr_dyn_new_str(method));
  if (has_headers) scr_dyn_obj_set(init, "headers", 7, scr_dyn_retain(headers));
  if (has_body) scr_dyn_obj_set(init, "body", 4, scr_dyn_retain(body));
  if (has_signal) scr_dyn_obj_set(init, "signal", 6, scr_dyn_retain(signal));
  if (has_redirect) scr_dyn_obj_set(init, "redirect", 8, scr_dyn_new_str(redirect));
  if (has_cache) scr_dyn_obj_set(init, "cache", 5, scr_dyn_new_str(cache));
  if (has_credentials) scr_dyn_obj_set(init, "credentials", 11, scr_dyn_new_str(credentials));
  if (has_duplex) scr_dyn_obj_set(init, "duplex", 6, scr_dyn_new_str(duplex));
  return init;
}

/* lowerStaticHeadersInit's builder: an empty mutable Headers handle the
 * compiler appends the literal's pairs to, so a headers object/array
 * literal becomes the same native Headers the constructor would build
 * without a checked-dynamic object. Each pair goes through the handle's
 * own name/value conversion (append), so validation and lowercasing are
 * Node's. */
/* The literal's pairs as a checked array of two-element arrays, without
 * converting them: Node evaluates every property initializer of the
 * RequestInit object before the constructor validates the headers, so the
 * validation must wait for the construction. The constructor's sequence
 * branch converts and checks each pair in order. */
ScrDyn *scr_fetch_headers_builder_new(void) {
  return scr_dyn_new_arr();
}

void scr_fetch_headers_builder_add(ScrDyn *builder, ScrDyn *name, ScrDyn *value) {
  if (!builder || builder->kind != SCR_DYN_ARR) return;
  ScrDyn *pair = scr_dyn_new_arr();
  scr_dyn_arr_push(pair, scr_dyn_retain(name));
  scr_dyn_arr_push(pair, scr_dyn_retain(value));
  scr_dyn_arr_push(builder, pair);
}

ScrDyn *scr_fetch_response_new(ScrDyn *body, ScrDyn *init) {
  return sf_response_construct(body, init, NULL, NULL);
}

ScrDyn *scr_fetch_response_json_static(ScrDyn *data, ScrDyn *init) {
  return sf_response_construct(NULL, init, data ? data : scr_dyn_undefined(),
                               &sf_response_json_serialize);
}

/* The empty, immutable headers table Response.error() carries (Node's
 * guard makes every response-header mutation throw "immutable"). */
static SfHeaders *sf_headers_empty(void) {
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 0);
  if (!pairs) sf_oom();
  return sf_headers_new(pairs, true);
}

ScrDyn *scr_fetch_response_error(void) {
  SfResponse *r = scr_cyc_alloc(sizeof *r, &sf_response_cyc_type);
  if (!r) sf_oom();
  r->rc = 1;
  r->body = sf_stream_new_native();
  sf_stream_close(r->body);
  r->headers = sf_headers_empty();
  r->url = scr_str_new("", 0);
  r->status_text = scr_str_new("", 0);
  r->status = 0;
  r->redirected = false;
  r->null_body = true;
  r->response_type = 2;
  ScrDyn *out = scr_dyn_new_handle(r, SCR_DYNH_FETCH_RESPONSE);
  sf_response_release(r);
  return out;
}

ScrDyn *scr_fetch_response_redirect(ScrDyn *url_value, ScrDyn *status_value) {
  ScrStr *text = url_value != NULL ? scr_dyn_string_coerce_js(url_value)
                                   : scr_str_new("undefined", 9);
  if (!text) return NULL;
  /* WebIDL converts every argument before the implementation runs: the url
   * string first, then the status number, and only then the url parses (a
   * parse failure still leaves the status conversion observed). */
  double converted = 302.0;
  if (status_value != NULL && status_value->kind != SCR_DYN_UNDEF) {
    if (!scr_dyn_number_coerce_js(status_value, &converted)) {
      scr_str_release(text);
      return NULL;
    }
    converted = trunc(converted);
    if (!isfinite(converted)) converted = 0.0;
  }
  ScrUrl *parsed = sf_url_parse_quiet(text);
  if (!parsed) {
    sf_throw_url_parse_failure(text);
    scr_str_release(text);
    return NULL;
  }
  scr_str_release(text);
  /* Node's undici answers only the redirect statuses (301, 302, 303, 307
   * and 308) and throws its RangeError for every other code, 300 and 304
   * included. */
  if (converted != 301.0 && converted != 302.0 && converted != 303.0 && converted != 307.0 &&
      converted != 308.0) {
    char message[48];
    int n = snprintf(message, sizeof message, "Invalid status code %d", (int)converted);
    scr_url_release(parsed);
    scr_throw_error_msg(SCR_ERR_RANGE, message, (size_t)n);
    return NULL;
  }
  ScrStr *href = scr_url_href(parsed);
  scr_url_release(parsed);
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 2);
  if (!pairs) sf_oom();
  scr_arr_push_ref(pairs, scr_str_new("location", 8));
  scr_arr_push_ref(pairs, href);
  SfResponse *r = scr_cyc_alloc(sizeof *r, &sf_response_cyc_type);
  if (!r) sf_oom();
  r->rc = 1;
  r->body = sf_stream_new_native();
  sf_stream_close(r->body);
  bool header_canonical = sf_header_values_trimmed(pairs);
  r->headers = sf_headers_new(pairs, true);
  r->headers->canonical = header_canonical;
  r->url = scr_str_new("", 0);
  r->status_text = scr_str_new("", 0);
  r->status = (int)converted;
  r->redirected = false;
  r->null_body = true;
  r->response_type = 0;
  ScrDyn *out = scr_dyn_new_handle(r, SCR_DYNH_FETCH_RESPONSE);
  sf_response_release(r);
  return out;
}

/* Request uses the same body stream and Headers ownership as Response. */
typedef struct SfRequest {
  size_t rc;
  SfResponse *payload;
  ScrStr *url;
  ScrStr *method;
  ScrStr *redirect;
  ScrStr *cache;
  /* The body was transferred to another Request by `new Request(source)`:
   * Node marks the source's body used at once (bodyUsed true, the readers
   * reject, clone() answers "unusable"). */
  bool body_used;
  ScrStr *credentials;
  SfSignal *signal;
  /* The own-property table (+1), adopted and traced (see SfHeaders.props). */
  ScrDyn *props;
} SfRequest;

static void sf_request_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  SfRequest *r = ptr;
  if (r->payload) visit(r->payload, ctx);
  if (r->props) visit(r->props, ctx);
}

static void sf_request_gcfree(void *ptr) {
  SfRequest *r = ptr;
  sf_notify_released(r);
  scr_weak_dispose_inline(r);
  scr_str_release(r->url); scr_str_release(r->method); scr_str_release(r->redirect);
  scr_str_release(r->cache); scr_str_release(r->credentials);
  sf_signal_release(r->signal);
  scr_cyc_free(r);
}

static void sf_request_destroy(void *ptr) {
  SfRequest *r = ptr;
  scr_dyn_release(r->props);
  r->props = NULL;
  sf_response_release(r->payload);
  r->payload = NULL;
  sf_request_gcfree(r);
}

static ScrCycType sf_request_cyc_type = {
    &sf_request_trace, &sf_request_gcfree, SCR_CYC_KIND_NONE, 0};

static void sf_request_adopt_props(void *h, ScrDyn *props) {
  ((SfRequest *)h)->props = props;
}

static void *sf_request_retain_v(void *ptr) {
  SfRequest *r = ptr; r->rc++; return r;
}
static void sf_request_release_v(void *ptr) {
  SfRequest *r = ptr;
  if (--r->rc == 0) {
    scr_cyc_dead(r);
    scr_rc_destroy(r, sf_request_destroy);
  } else {
    scr_cyc_released(r);
  }
}
static ScrDyn *sf_request_get(void *ptr, const char *key, size_t len) {
  SfRequest *r = ptr;
  if (sf_name(key, len, "url")) return scr_dyn_new_str(r->url);
  if (sf_name(key, len, "method")) return scr_dyn_new_str(r->method);
  if (sf_name(key, len, "redirect")) return scr_dyn_new_str(r->redirect);
  if (sf_name(key, len, "cache")) return scr_dyn_new_str(r->cache);
  if (sf_name(key, len, "credentials")) return scr_dyn_new_str(r->credentials);
  if (sf_name(key, len, "signal")) return scr_dyn_new_handle(r->signal, SCR_DYNH_ABORT_SIGNAL);
  if (sf_name(key, len, "duplex")) { ScrStr *s = scr_str_new("half", 4); ScrDyn *v = scr_dyn_new_str(s); scr_str_release(s); return v; }
  const char *default_value = NULL;
  if (sf_name(key, len, "destination") || sf_name(key, len, "integrity") || sf_name(key, len, "referrerPolicy")) default_value = "";
  /* mode stays a fenced RequestInit member: a Request always answers the
   * value its constructor would have stored from the default. */
  if (sf_name(key, len, "mode")) default_value = "cors";
  if (sf_name(key, len, "referrer")) default_value = "about:client";
  if (default_value) { ScrStr *s = scr_str_new(default_value, strlen(default_value)); ScrDyn *v = scr_dyn_new_str(s); scr_str_release(s); return v; }
  if (sf_name(key, len, "keepalive") || sf_name(key, len, "isReloadNavigation") || sf_name(key, len, "isHistoryNavigation")) return scr_dyn_new_bool(false);
  if (sf_name(key, len, "bodyUsed") && r->body_used) return scr_dyn_new_bool(true);
  if (sf_name(key, len, "body") || sf_name(key, len, "bodyUsed") || sf_name(key, len, "headers")) return sf_response_get(r->payload, key, len);
  return NULL;
}
/* Request.clone: the payload clones as a Response does, and the clone's
 * signal follows the original's (undici: an AbortController aborted with
 * the original signal's reason, at once when it already aborted). */
static ScrDyn *sf_request_clone(SfRequest *r) {
  SfResponse *payload = sf_response_clone(r->payload, "unusable");
  if (!payload) return NULL;
  ScrDyn *sources = scr_dyn_new_arr();
  scr_dyn_arr_push(sources,
                   scr_dyn_new_handle(r->signal, SCR_DYNH_ABORT_SIGNAL));
  ScrDyn *follower = scr_fetch_abort_any(sources);
  scr_dyn_release(sources);
  if (!follower) {
    sf_response_release(payload);
    return NULL;
  }
  SfRequest *c = scr_cyc_alloc(sizeof *c, &sf_request_cyc_type);
  c->rc = 1;
  c->body_used = false;
  c->payload = payload;
  c->url = scr_str_retain(r->url);
  c->method = scr_str_retain(r->method);
  c->redirect = scr_str_retain(r->redirect);
  c->cache = scr_str_retain(r->cache);
  c->credentials = scr_str_retain(r->credentials);
  c->signal = sf_signal_retain((SfSignal *)follower->v.handle.ptr);
  scr_dyn_release(follower);
  ScrDyn *out = scr_dyn_new_handle(c, SCR_DYNH_FETCH_REQUEST);
  sf_request_release_v(c);
  return out;
}
static ScrDyn *sf_request_invoke(void *ptr, ScrDyn *self, const char *method, ScrDyn *const *args, size_t argc, const char *what) {
  SfRequest *r = ptr;
  if (strcmp(method, "clone") == 0) {
    if (r->body_used) { sf_type_error("unusable"); return NULL; }
    return sf_request_clone(r);
  }
  if (r->body_used &&
      (strcmp(method, "text") == 0 || strcmp(method, "json") == 0 ||
       strcmp(method, "bytes") == 0 || strcmp(method, "arrayBuffer") == 0 ||
       strcmp(method, "blob") == 0 || strcmp(method, "formData") == 0)) {
    /* Node's reader answers a rejected promise, never a synchronous throw. */
    ScrPromise *used = scr_promise_new();
    sf_type_error("Body is unusable: Body has already been read");
    scr_promise_reject_pending(used);
    ScrDyn *out = scr_dyn_new_promise(used);
    scr_promise_release(used);
    return out;
  }
  return sf_response_invoke(r->payload, self, method, args, argc, what);
}

ScrDyn *scr_fetch_headers_new(ScrDyn *init) {
  /* `new Headers(nativeHeaders)` copies the handle's current entries; a
   * canonical source needs no per-pair conversion (the old path copied its
   * pairs unchanged), so copy the table directly instead of materializing
   * a pair array and walking it twice. The copy is mutable, as Node's is.
   * A wire-built table goes through the conversion path, which combines
   * duplicates the way a HeadersInit sequence does. */
  if (init && init->kind == SCR_DYN_HANDLE &&
      init->v.handle.tag == SCR_DYNH_FETCH_HEADERS &&
      ((SfHeaders *)init->v.handle.ptr)->canonical) {
    SfHeaders *source = init->v.handle.ptr;
    SfHeaders *headers = sf_headers_copy(source);
    headers->immutable = false;
    ScrDyn *result = scr_dyn_new_handle(headers, SCR_DYNH_FETCH_HEADERS);
    sf_headers_release(headers);
    return result;
  }
  bool canonical = false;
  ScrArr *converted = sf_headers_convert_init(init, &canonical);
  if (!converted) return NULL;
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, 8);
  bool ok = sf_add_converted_headers(pairs, converted, false, canonical);
  scr_arr_release(converted);
  if (!ok) { scr_arr_release(pairs); return NULL; }
  bool headers_canonical = sf_header_values_trimmed(pairs);
  SfHeaders *headers = sf_headers_new(pairs, false);
  headers->canonical = headers_canonical;
  ScrDyn *result = scr_dyn_new_handle(headers, SCR_DYNH_FETCH_HEADERS);
  sf_headers_release(headers);
  return result;
}

/* The RequestInit dictionary members whose value Node's Request keeps as a
 * string (cache, credentials): WebIDL converts the value with String()
 * (so `false` reads "false" and `null` reads "null"), then undici's
 * converter rejects a value the enum does not list with its own message.
 * A member left undefined inherits the input Request's value, else the
 * spec default. Returns +1, or NULL with an exception pending. */
static const char *const sf_cache_values[] = {
    "default", "no-store", "reload", "no-cache", "force-cache", "only-if-cached",
};
static const char *const sf_credentials_values[] = {"omit", "same-origin", "include"};

/* undici's enum-converter TypeError for a value outside its list: the
 * argument name renders as "undefined", then the value and the accepted
 * list, exactly as Node's message reads. */
static void sf_enum_value_rejected(const ScrStr *text, const char *expected) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "undefined: ");
  scr_jb_write(&b, text->data, text->len);
  scr_jb_puts(&b, " is not an accepted type. Expected one of ");
  scr_jb_puts(&b, expected);
  scr_jb_puts(&b, ".");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&b));
}

static ScrStr *sf_request_init_string_enum(const ScrDyn *init, const char *key, size_t key_len,
                                           const char *const *accepted, size_t count,
                                           const char *expected, const ScrStr *inherited,
                                           const char *fallback) {
  ScrDyn *value = sf_response_init_get(init, key, key_len);
  if (value && value->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(value);
    value = NULL;
  }
  if (!value) {
    const ScrStr *base = inherited != NULL ? inherited : NULL;
    return base != NULL ? scr_str_retain((ScrStr *)base) : scr_str_new(fallback, strlen(fallback));
  }
  ScrStr *text = scr_dyn_string_coerce_js(value);
  scr_dyn_release(value);
  if (!text) return NULL;
  for (size_t i = 0; i < count; i++) {
    if (strlen(accepted[i]) == text->len && memcmp(accepted[i], text->data, text->len) == 0)
      return text;
  }
  sf_enum_value_rejected(text, expected);
  scr_str_release(text);
  return NULL;
}

/* `cache: "only-if-cached"` is valid only together with mode "same-origin"
 * (undici's rule); the mode is read from the init a constructor call was
 * given. Throws the TypeError and answers true when the pair is invalid. */
static bool sf_only_if_cached_needs_same_origin(const ScrDyn *init, const ScrStr *cache) {
  if (!sf_name(cache->data, cache->len, "only-if-cached")) return false;
  ScrStr *mode = NULL;
  ScrDyn *mode_value = sf_response_init_get(init, "mode", 4);
  if (mode_value && mode_value->kind != SCR_DYN_UNDEF) mode = scr_dyn_string_coerce_js(mode_value);
  scr_dyn_release(mode_value);
  /* A mode whose conversion threw reports that exception, as Node's
   * dictionary conversion would. */
  if (scr_exc_pending()) return true;
  bool same_origin = mode != NULL && sf_name(mode->data, mode->len, "same-origin");
  scr_str_release(mode);
  if (same_origin) return false;
  sf_type_error("'only-if-cached' can be set only with 'same-origin' mode");
  return true;
}

ScrDyn *scr_fetch_request_new(ScrDyn *input, ScrDyn *init) {
  SfRequest *source = input && input->kind == SCR_DYN_HANDLE && input->v.handle.tag == SCR_DYNH_FETCH_REQUEST ? input->v.handle.ptr : NULL;
  if (init && init->kind != SCR_DYN_UNDEF && init->kind != SCR_DYN_NULL && !sf_response_init_object_like(init)) {
    sf_type_error("Request constructor init must be an object"); return NULL;
  }
  /* WebIDL converts the arguments left to right — the input to a string
   * first — and the RequestInit dictionary before the constructor body
   * parses the input URL: cache, then credentials (the dictionary's
   * alphabetical member order). */
  ScrStr *url_text = source ? scr_str_retain(source->url) : scr_dyn_string_coerce_js(input);
  if (!url_text) return NULL;
  ScrStr *cache_text =
      sf_request_init_string_enum(init, "cache", 5, sf_cache_values, 6,
                                  "default, no-store, reload, no-cache, force-cache, only-if-cached",
                                  source ? source->cache : NULL, "default");
  if (!cache_text) {
    scr_str_release(url_text);
    return NULL;
  }
  ScrStr *credentials_text =
      sf_request_init_string_enum(init, "credentials", 11, sf_credentials_values, 3,
                                  "omit, same-origin, include",
                                  source ? source->credentials : NULL, "same-origin");
  if (!credentials_text) {
    scr_str_release(cache_text);
    scr_str_release(url_text);
    return NULL;
  }
  if (sf_only_if_cached_needs_same_origin(init, cache_text)) {
    scr_str_release(cache_text);
    scr_str_release(credentials_text);
    scr_str_release(url_text);
    return NULL;
  }
  ScrUrl *url = scr_url_new(url_text);
  if (!url) sf_throw_url_parse_failure(url_text);
  scr_str_release(url_text);
  if (!url) { scr_str_release(cache_text); scr_str_release(credentials_text); return NULL; }
  if (url->userinfo->len) { scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); sf_type_error("Request cannot be constructed from a URL that includes credentials"); return NULL; }
  ScrDyn *dictionary = scr_dyn_new_obj();
  ScrDyn *method = sf_response_init_get(init, "method", 6);
  if ((!method || method->kind == SCR_DYN_UNDEF) && source) { scr_dyn_release(method); method = scr_dyn_new_str(source->method); }
  if (method) scr_dyn_obj_set(dictionary, "method", 6, method);
  ScrStr *method_text = sf_method_value(dictionary);
  scr_dyn_release(dictionary);
  if (!method_text || !sf_method_validate(&method_text)) { scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); return NULL; }
  ScrDyn *body = sf_response_init_get(init, "body", 4);
  bool supplied = body && body->kind != SCR_DYN_UNDEF && body->kind != SCR_DYN_NULL;
  bool transferred = false;
  if (!supplied && source && !source->payload->null_body) {
    if (source->body_used || source->payload->body->disturbed || source->payload->body->reader || source->payload->body->internal_lock ||
        sf_view_unusable(source->payload->body)) {
      scr_dyn_release(body); scr_str_release(method_text); scr_url_release(url);
      scr_str_release(cache_text); scr_str_release(credentials_text);
      sf_type_error("Cannot construct a Request with a Request object that has already been used."); return NULL;
    }
    scr_dyn_release(body); body = scr_dyn_new_handle(source->payload->body, SCR_DYNH_WEB_STREAM);
    transferred = true;
  }
  bool has_body = body && body->kind != SCR_DYN_UNDEF && body->kind != SCR_DYN_NULL;
  if (has_body && (sf_name(method_text->data, method_text->len, "GET") || sf_name(method_text->data, method_text->len, "HEAD"))) {
    scr_dyn_release(body); scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); sf_type_error("Request with GET/HEAD method cannot have body."); return NULL;
  }
  if (supplied && sf_is_stream_body(body)) {
    ScrDyn *duplex = sf_response_init_get(init, "duplex", 6);
    ScrStr *text = duplex && duplex->kind != SCR_DYN_UNDEF ? scr_dyn_string_coerce_js(duplex) : NULL;
    scr_dyn_release(duplex);
    bool half = text && sf_name(text->data, text->len, "half"); scr_str_release(text);
    if (!half) { scr_dyn_release(body); scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); sf_type_error("RequestInit: duplex option is required when sending a body."); return NULL; }
  }
#ifdef SCR_WEB_BODIES
  /* The Blob body's type becomes Content-Type only when the init headers
   * do not set one; it is checked below, against the payload's header. */
  ScrStr *body_type = supplied && body != NULL && body->kind == SCR_DYN_HANDLE &&
                              (body->v.handle.tag == SCR_DYNH_BLOB ||
                               body->v.handle.tag == SCR_DYNH_FILE)
                          ? scr_blob_handle_type(body)
                          : NULL;
#endif
  ScrDyn *headers = sf_response_init_get(init, "headers", 7);
  if ((!headers || headers->kind == SCR_DYN_UNDEF) && source) { scr_dyn_release(headers); headers = scr_dyn_new_handle(source->payload->headers, SCR_DYNH_FETCH_HEADERS); }
  ScrDyn *payload_init = scr_dyn_new_obj();
  if (headers) scr_dyn_obj_set(payload_init, "headers", 7, headers);
  ScrDyn *payload = scr_fetch_response_new(body, payload_init);
  scr_dyn_release(payload_init); scr_dyn_release(body);
  if (!payload) {
#ifdef SCR_WEB_BODIES
    scr_str_release(body_type);
#endif
    scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); return NULL;
  }
#ifdef SCR_WEB_BODIES
  if (body_type != NULL) {
    /* An explicit Content-Type header is itself validated by the header
     * conversion, and Node then ignores the blob's type; only the value the
     * body contributed is checked here. */
    ScrStr *name = scr_str_new("content-type", 12);
    ScrStr *stored = sf_headers_get_value(((SfResponse *)payload->v.handle.ptr)->headers, name);
    scr_str_release(name);
    bool auto_inserted =
        stored != NULL && stored->len == body_type->len &&
        memcmp(stored->data, body_type->data, body_type->len) == 0;
    if (stored != NULL) scr_str_release(stored);
    if (auto_inserted) {
      ScrStr *checked = NULL;
      bool ok = sf_auto_content_type(body_type, &checked);
      /* Node's Request appends the automatic type through Headers, which
       * trims its HTTP whitespace; the payload's copy is the Blob's type as
       * given (a Response keeps it that way). */
      if (ok && checked != NULL &&
          (checked->len != body_type->len ||
           memcmp(checked->data, body_type->data, checked->len) != 0))
        sf_headers_replace_content_type(((SfResponse *)payload->v.handle.ptr)->headers, checked);
      if (checked != NULL) scr_str_release(checked);
      if (!ok) {
        scr_str_release(body_type);
        scr_dyn_release(payload);
        scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text);
        return NULL;
      }
    }
    scr_str_release(body_type);
  }
#endif
  ScrDyn *signal = sf_response_init_get(init, "signal", 6);
  if ((!signal || signal->kind == SCR_DYN_UNDEF) && source) { scr_dyn_release(signal); signal = scr_dyn_new_handle(source->signal, SCR_DYNH_ABORT_SIGNAL); }
  SfSignal *following = NULL;
  if (signal && signal->kind != SCR_DYN_UNDEF && signal->kind != SCR_DYN_NULL) {
    ScrDyn *signals = scr_dyn_new_arr(); scr_dyn_arr_push(signals, scr_dyn_retain(signal));
    ScrDyn *dependent = scr_fetch_abort_any(signals); scr_dyn_release(signals);
    if (dependent) { following = sf_signal_retain(dependent->v.handle.ptr); scr_dyn_release(dependent); }
  } else following = sf_signal_new();
  scr_dyn_release(signal);
  if (!following) { scr_dyn_release(payload); scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); return NULL; }
  ScrDyn *redirect = sf_response_init_get(init, "redirect", 8);
  ScrStr *redirect_text = redirect && redirect->kind != SCR_DYN_UNDEF ? scr_dyn_string_coerce_js(redirect) : source ? scr_str_retain(source->redirect) : scr_str_new("follow", 6);
  scr_dyn_release(redirect);
  if (!redirect_text) {
    sf_signal_release(following); scr_dyn_release(payload); scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); return NULL;
  }
  if (!(sf_name(redirect_text->data, redirect_text->len, "follow") || sf_name(redirect_text->data, redirect_text->len, "manual") || sf_name(redirect_text->data, redirect_text->len, "error"))) {
    sf_enum_value_rejected(redirect_text, "follow, manual, error");
    scr_str_release(redirect_text); sf_signal_release(following); scr_dyn_release(payload); scr_str_release(method_text); scr_url_release(url); scr_str_release(cache_text); scr_str_release(credentials_text); return NULL;
  }
  /* `new Request(source)` transfers the source's body once the construction
   * cannot fail any more: Node marks the source used at that point, not
   * before the members that can still throw are converted. */
  if (transferred) source->body_used = true;
  SfRequest *r = scr_cyc_alloc(sizeof *r, &sf_request_cyc_type);
  r->rc = 1; r->body_used = false; r->payload = sf_response_retain(payload->v.handle.ptr); scr_dyn_release(payload);
  r->url = scr_url_href(url); scr_url_release(url); r->method = method_text; r->redirect = redirect_text; r->signal = following;
  r->cache = cache_text; r->credentials = credentials_text;
  ScrDyn *result = scr_dyn_new_handle(r, SCR_DYNH_FETCH_REQUEST); sf_request_release_v(r); return result;
}

ScrPromise *scr_fetch_input(ScrDyn *input, ScrDyn *init) {
  if (init && init->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *view = scr_dyn_typed_ref_materialize(init);
    if (scr_exc_pending()) { scr_dyn_release(view); ScrPromise *p = scr_promise_new(); scr_promise_reject_pending(p); return p; }
    ScrPromise *result = scr_fetch_input(input, view);
    scr_dyn_release(view);
    return result;
  }
  if (input && input->kind == SCR_DYN_HANDLE && input->v.handle.tag == SCR_DYNH_FETCH_REQUEST) {
    ScrDyn *converted = scr_fetch_request_new(input, init);
    if (!converted) { ScrPromise *p = scr_promise_new(); scr_promise_reject_pending(p); return p; }
    SfRequest *r = converted->v.handle.ptr;
    ScrDyn *dictionary = scr_dyn_new_obj();
    scr_dyn_obj_set(dictionary, "method", 6, scr_dyn_new_str(r->method));
    scr_dyn_obj_set(dictionary, "headers", 7, scr_dyn_new_handle(r->payload->headers, SCR_DYNH_FETCH_HEADERS));
    scr_dyn_obj_set(dictionary, "signal", 6, scr_dyn_new_handle(r->signal, SCR_DYNH_ABORT_SIGNAL));
    scr_dyn_obj_set(dictionary, "redirect", 8, scr_dyn_new_str(r->redirect));
    scr_dyn_obj_set(dictionary, "cache", 5, scr_dyn_new_str(r->cache));
    if (!r->payload->null_body) {
      scr_dyn_obj_set(dictionary, "body", 4, scr_dyn_new_handle(r->payload->body, SCR_DYNH_WEB_STREAM));
      ScrStr *half = scr_str_new("half", 4); scr_dyn_obj_set(dictionary, "duplex", 6, scr_dyn_new_str(half)); scr_str_release(half);
    }
    ScrPromise *result = scr_fetch_static(r->url, dictionary);
    scr_dyn_release(dictionary); scr_dyn_release(converted); return result;
  }
  ScrStr *url = scr_dyn_string_coerce_js(input);
  if (!url) { ScrPromise *p = scr_promise_new(); scr_promise_reject_pending(p); return p; }
  ScrPromise *result = scr_fetch_static(url, init); scr_str_release(url); return result;
}

static ScrDyn *sf_fetch_function_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  ScrPromise *p = scr_fetch_input(argc ? args[0] : scr_dyn_undefined(), argc > 1 ? args[1] : scr_dyn_undefined());
  ScrDyn *result = scr_dyn_new_promise(p); scr_promise_release(p); return result;
}
static ScrDyn *sf_fetch_function_value;
static void sf_fetch_function_cleanup(void) {
  ScrDyn *value = sf_fetch_function_value;
  sf_fetch_function_value = NULL;
  scr_dyn_release(value);
}
bool scr_fetch_web_is(const ScrDyn *value, const ScrStr *name) {
  if (value->kind != SCR_DYN_HANDLE) return false;
  if (sf_name(name->data, name->len, "Response")) return value->v.handle.tag == SCR_DYNH_FETCH_RESPONSE;
  if (sf_name(name->data, name->len, "Request")) return value->v.handle.tag == SCR_DYNH_FETCH_REQUEST;
  return sf_name(name->data, name->len, "Headers") && value->v.handle.tag == SCR_DYNH_FETCH_HEADERS;
}

bool scr_fetch_stream_is(const ScrDyn *value) {
  return value && value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_WEB_STREAM;
}
ScrDyn *scr_fetch_function(void) {
  if (!sf_fetch_function_value) {
    sf_fetch_function_value = scr_dyn_new_func(scr_closure_new(NULL, 0), sf_fetch_function_call, 1, "fetch", "fetch");
    scr_atexit(sf_fetch_function_cleanup);
  }
  return scr_dyn_retain(sf_fetch_function_value);
}

static int sf_data_hex(unsigned char ch) {
  if (ch >= '0' && ch <= '9') return ch - '0';
  if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
  if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
  return -1;
}

static ScrDyn *sf_data_response(ScrStr *url) {
  size_t end = url->len;
  for (size_t i = 5; i < end; i++) if (url->data[i] == '#') { end = i; break; }
  size_t comma = 5;
  while (comma < end && url->data[comma] != ',') comma++;
  if (comma == end) { sf_type_error("fetch failed"); return NULL; }
  size_t meta_end = comma;
  bool base64 = meta_end >= 12 && strncasecmp(url->data + meta_end - 7, ";base64", 7) == 0;
  if (base64) meta_end -= 7;
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, (double)(end - comma - 1));
  size_t n = 0;
  for (size_t i = comma + 1; i < end; i++) {
    int a, b;
    if (url->data[i] == '%' && i + 2 < end && (a = sf_data_hex(url->data[i + 1])) >= 0 && (b = sf_data_hex(url->data[i + 2])) >= 0) {
      bytes->data[n++] = (unsigned char)((a << 4) | b); i += 2;
    } else bytes->data[n++] = (unsigned char)url->data[i];
  }
  bytes->len = n;
  if (base64) {
    ScrStr *encoded = scr_bytes_string(bytes, 0, bytes->len);
    ScrStr *encoding = scr_str_new("base64", 6);
    ScrBytes *decoded = scr_bytes_from_str(encoded, encoding);
    scr_str_release(encoded); scr_str_release(encoding); scr_bytes_release(bytes); bytes = decoded;
  }
  ScrDyn *body = scr_dyn_new_bytes(bytes); scr_bytes_release(bytes);
  ScrStr *mime = meta_end == 5 ? scr_str_new("text/plain;charset=US-ASCII", 26) : scr_str_new(url->data + 5, meta_end - 5);
  if (mime->len && mime->data[0] == ';') {
    ScrJsonBuf b; scr_jb_init(&b); scr_jb_puts(&b, "text/plain"); scr_jb_write(&b, mime->data, mime->len);
    scr_str_release(mime); mime = scr_jb_finish(&b);
  }
  ScrDyn *headers = scr_dyn_new_obj(); scr_dyn_obj_set(headers, "content-type", 12, scr_dyn_new_str(mime)); scr_str_release(mime);
  ScrDyn *init = scr_dyn_new_obj(); scr_dyn_obj_set(init, "headers", 7, headers);
  ScrStr *ok = scr_str_new("OK", 2); scr_dyn_obj_set(init, "statusText", 10, scr_dyn_new_str(ok)); scr_str_release(ok);
  ScrDyn *result = scr_fetch_response_new(body, init); scr_dyn_release(body); scr_dyn_release(init);
  if (result) {
    SfResponse *response = result->v.handle.ptr;
    scr_str_release(response->url); response->url = scr_str_new(url->data, end);
    response->headers->immutable = true;
    /* A fetch() result, as over http: type "basic". */
    response->response_type = 1;
  }
  return result;
}

/* fetch() of an object URL (URL.createObjectURL's "blob:nodedata:<uuid>"):
 * the registered Blob or File answers 200 OK with its bytes, its size as
 * Content-Length and its type as Content-Type (an empty value when the
 * Blob carries none), like undici's blob: response. The request URL is
 * already serialized without its fragment; only GET reaches here. */
static ScrDyn *sf_object_url_response(ScrStr *url) {
  ScrDyn *blob = scr_url_lookup_object_url(url);
  if (!blob) { sf_type_error("fetch failed"); return NULL; }
  ScrBytes *bytes = NULL;
  ScrStr *type = NULL;
  bool ok = sf_blob_body(blob, &bytes, &type);
  scr_dyn_release(blob);
  if (!ok) { sf_type_error("fetch failed"); return NULL; }
  size_t size = bytes->len;
  ScrDyn *body = scr_dyn_new_bytes(bytes); scr_bytes_release(bytes);
  ScrDyn *headers = scr_dyn_new_obj();
  char length_text[32];
  int length_len = snprintf(length_text, sizeof length_text, "%zu", size);
  ScrStr *length_value = scr_str_new(length_text, (size_t)length_len);
  scr_dyn_obj_set(headers, "content-length", 14, scr_dyn_new_str(length_value));
  scr_str_release(length_value);
  ScrStr *mime = type ? type : scr_str_new("", 0);
  scr_dyn_obj_set(headers, "content-type", 12, scr_dyn_new_str(mime));
  scr_str_release(mime);
  ScrDyn *init = scr_dyn_new_obj(); scr_dyn_obj_set(init, "headers", 7, headers);
  ScrStr *ok_text = scr_str_new("OK", 2);
  scr_dyn_obj_set(init, "statusText", 10, scr_dyn_new_str(ok_text)); scr_str_release(ok_text);
  ScrDyn *result = scr_fetch_response_new(body, init); scr_dyn_release(body); scr_dyn_release(init);
  if (result) {
    SfResponse *response = result->v.handle.ptr;
    scr_str_release(response->url); response->url = scr_str_new(url->data, url->len);
    response->headers->immutable = true;
    /* A fetch() result, as over http: type "basic". */
    response->response_type = 1;
  }
  return result;
}

ScrPromise *scr_fetch_static(ScrStr *url, ScrDyn *init) {
  if (init && init->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *view = scr_dyn_typed_ref_materialize(init);
    if (scr_exc_pending()) {
      scr_dyn_release(view);
      ScrPromise *promise = scr_promise_new();
      scr_promise_reject_pending(promise);
      return promise;
    }
    ScrPromise *result = scr_fetch_static(url, view);
    scr_dyn_release(view);
    return result;
  }
  ScrPromise *promise = scr_promise_new();
  if (init && init->kind != SCR_DYN_OBJ &&
      init->kind != SCR_DYN_UNDEF && init->kind != SCR_DYN_NULL) {
    return sf_reject_now(promise, "fetch failed");
  }
  /* fetch constructs a Request from its input and init, so cache and
   * credentials convert (and only-if-cached pairs with mode) before the
   * transport starts; a rejected value rejects the returned promise. The
   * cache mode also shapes the request headers below. */
  bool cache_force_revalidate = false;
  bool cache_no_cache = false;
  bool cache_default = false;
  {
    ScrStr *cache_text =
        sf_request_init_string_enum(init, "cache", 5, sf_cache_values, 6,
                                    "default, no-store, reload, no-cache, force-cache, only-if-cached",
                                    NULL, "default");
    if (!cache_text) return sf_reject_now(promise, "fetch failed");
    ScrStr *credentials_text =
        sf_request_init_string_enum(init, "credentials", 11, sf_credentials_values, 3,
                                    "omit, same-origin, include", NULL, "same-origin");
    if (!credentials_text) {
      scr_str_release(cache_text);
      return sf_reject_now(promise, "fetch failed");
    }
    cache_force_revalidate = sf_name(cache_text->data, cache_text->len, "no-store") ||
                             sf_name(cache_text->data, cache_text->len, "reload");
    cache_no_cache = sf_name(cache_text->data, cache_text->len, "no-cache");
    cache_default = sf_name(cache_text->data, cache_text->len, "default");
    bool invalid = sf_only_if_cached_needs_same_origin(init, cache_text);
    scr_str_release(cache_text);
    scr_str_release(credentials_text);
    if (invalid) return sf_reject_now(promise, "fetch failed");
  }
  if (init && init->kind == SCR_DYN_OBJ) {
    for (size_t i = 0; i < scr_dyn_obj_count(init); i++) {
      ScrDynProp entry = scr_dyn_obj_prop_at(init, i);
      bool supported = sf_name(entry.key, entry.key_len, "method") ||
                       sf_name(entry.key, entry.key_len, "headers") ||
                       sf_name(entry.key, entry.key_len, "body") ||
                       sf_name(entry.key, entry.key_len, "duplex") ||
                       sf_name(entry.key, entry.key_len, "redirect") ||
                       sf_name(entry.key, entry.key_len, "signal") ||
                       sf_name(entry.key, entry.key_len, "cache") ||
                       sf_name(entry.key, entry.key_len, "credentials") ||
                       sf_name(entry.key, entry.key_len, "priority");
      bool recognized_unsupported =
          sf_name(entry.key, entry.key_len, "dispatcher") ||
          sf_name(entry.key, entry.key_len, "integrity") ||
          sf_name(entry.key, entry.key_len, "keepalive") ||
          sf_name(entry.key, entry.key_len, "mode") ||
          sf_name(entry.key, entry.key_len, "referrer") ||
          sf_name(entry.key, entry.key_len, "referrerPolicy") ||
          sf_name(entry.key, entry.key_len, "window");
      if (!supported && recognized_unsupported && entry.value &&
          entry.value->kind != SCR_DYN_UNDEF) {
        return sf_reject_now(promise, "fetch failed");
      }
    }
  }
  /* WebIDL converts dictionary members by name, not object insertion
   * order: body, duplex, headers, method, redirect, signal. Every
   * observable conversion completes before Request validates the URL,
   * method/body combination, or an already-aborted signal. */
  const ScrDyn *body =
      init && init->kind == SCR_DYN_OBJ
          ? scr_dyn_obj_get(init, "body", 4)
          : NULL;
  bool body_present =
      body && body->kind != SCR_DYN_UNDEF && body->kind != SCR_DYN_NULL;
  bool body_stream =
      body_present &&
      body->kind == SCR_DYN_HANDLE &&
      body->v.handle.tag == SCR_DYNH_WEB_STREAM;
  /* BodyInit's USVString fallback applies to every ordinary value that
   * is not already bytes or a ReadableStream. This includes scalars,
   * arrays, and plain objects (with the ordinary JS object coercion
   * protocol), while null and undefined continue to mean no body. */
  ScrDyn *coerced_body = NULL;
  ScrStr *web_type = NULL;
  if (body_present) {
    ScrBytes *web_bytes = NULL;
    if (sf_blob_body(body, &web_bytes, &web_type)) {
      coerced_body = scr_dyn_new_bytes(web_bytes);
      scr_bytes_release(web_bytes);
      body = coerced_body;
    }
  }
#ifdef SCR_HANDLE_CLASSES
  if (body_present && sf_is_web_body(body)) {
    coerced_body = sf_web_body(body);
    if (!coerced_body) {
      scr_promise_reject_pending(promise);
      return promise;
    }
    body = coerced_body;
    body_stream = true;
  }
#endif
  /* A URLSearchParams body is its serialization, sent as
   * application/x-www-form-urlencoded;charset=UTF-8 (extract a body). */
  bool form_body = false;
  if (body_present && body->kind == SCR_DYN_HANDLE &&
      body->v.handle.tag == SCR_DYNH_SEARCH_PARAMS) {
    coerced_body = scr_dyn_handle_ops_of(body)->invoke(body->v.handle.ptr, (ScrDyn *)body,
                                                       "toString", NULL, 0, "URLSearchParams");
    if (!coerced_body || coerced_body->kind != SCR_DYN_STR) {
      scr_dyn_release(coerced_body);
      return sf_reject_now(promise, "fetch failed");
    }
    body = coerced_body;
    form_body = true;
  }
  if (body_present && !form_body && !body_stream && body->kind != SCR_DYN_STR &&
      body->kind != SCR_DYN_BYTES && scr_array_buffer_is(body)) {
    /* A sent ArrayBuffer body is its bytes; a SharedArrayBuffer is
     * stringified like any other non-BodyInit value. */
    ScrBytes *view = scr_bytes_buffer_source(body);
    if (!view) return sf_reject_now(promise, "fetch failed");
    /* fetch() copies the body when it is called, as Node does: a mutation
     * of the caller's ArrayBuffer afterwards must not reach the send, nor
     * the body a 307/308 redirect replays. */
    ScrBytes *copy = scr_bytes_copy(view);
    scr_bytes_release(view);
    coerced_body = scr_dyn_new_bytes(copy);
    scr_bytes_release(copy);
    body = coerced_body;
  }
  if (body_present && !form_body && body->kind != SCR_DYN_STR &&
      body->kind != SCR_DYN_BYTES && !body_stream) {
    ScrStr *text = scr_dyn_string_coerce_js(body);
    if (!text) {
      return sf_reject_now(promise, "fetch failed");
    }
    coerced_body = scr_dyn_new_str(text);
    scr_str_release(text);
    body = coerced_body;
  }

  const ScrDyn *duplex =
      init && init->kind == SCR_DYN_OBJ
          ? scr_dyn_obj_get(init, "duplex", 6)
          : NULL;
  bool duplex_present =
      duplex && duplex->kind != SCR_DYN_UNDEF;
  bool duplex_half = false;
  if (duplex_present) {
    ScrStr *duplex_mode = scr_dyn_string_coerce_js(duplex);
    if (!duplex_mode) {
      scr_dyn_release(coerced_body);
      scr_str_release(web_type);
      return sf_reject_now(promise, "fetch failed");
    }
    duplex_half =
        duplex_mode->len == 4 &&
        memcmp(duplex_mode->data, "half", 4) == 0;
    scr_str_release(duplex_mode);
  }
  if (duplex_present && !duplex_half) {
    scr_dyn_release(coerced_body);
    scr_str_release(web_type);
    return sf_reject_now(
        promise, "RequestInit.duplex must be 'half'");
  }

  ScrArr *headers = scr_arr_new(SCR_ELEM_STR, 16);
  const ScrDyn *init_headers =
      init && init->kind == SCR_DYN_OBJ
          ? scr_dyn_obj_get(init, "headers", 7)
          : NULL;
  if (!sf_add_headers(headers, init_headers, true)) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(web_type);
    return sf_reject_now(promise, "fetch failed");
  }
  /* The Fetch standard's HTTP-network-or-cache fetch headers: no-store and
   * reload ask for Pragma: no-cache and Cache-Control: no-cache, no-cache
   * asks for Cache-Control: max-age=0, and a default-mode request carrying
   * a conditional header revalidates like no-store. A header the program
   * set itself is kept. */
  if (cache_default &&
      (sf_pairs_have(headers, "if-modified-since") || sf_pairs_have(headers, "if-none-match") ||
       sf_pairs_have(headers, "if-unmodified-since") || sf_pairs_have(headers, "if-match")))
    cache_force_revalidate = true;
  if (cache_force_revalidate && !sf_pairs_have(headers, "pragma"))
    sf_push_header_text(headers, "pragma", "no-cache", 8);
  if (!sf_pairs_have(headers, "cache-control")) {
    if (cache_force_revalidate) sf_push_header_text(headers, "cache-control", "no-cache", 8);
    else if (cache_no_cache) sf_push_header_text(headers, "cache-control", "max-age=0", 9);
  }
#ifdef SCR_WEB_BODIES
  if (web_type) {
    if (web_type->len > 0 && !sf_pairs_have(headers, "content-type")) {
      ScrStr *checked = NULL;
      bool ok = sf_auto_content_type(web_type, &checked);
      if (!ok) {
        scr_str_release(web_type);
        scr_dyn_release(coerced_body);
        scr_arr_release(headers);
        return sf_reject_now(promise, "fetch failed");
      }
      if (checked->len > 0)
        sf_push_header_text(headers, "content-type", checked->data, checked->len);
      scr_str_release(checked);
    }
    scr_str_release(web_type);
    web_type = NULL;
  }
#endif

  ScrStr *method = sf_method_value(init);
  if (!method) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    return sf_reject_now(promise, "fetch failed");
  }

  int redirect_mode;
  if (!sf_redirect_mode(init, &redirect_mode)) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    return sf_reject_now(promise, "fetch failed");
  }

  const ScrDyn *signal_dyn =
      init && init->kind == SCR_DYN_OBJ
          ? scr_dyn_obj_get(init, "signal", 6)
          : NULL;
  SfSignal *signal = NULL;
  if (signal_dyn && signal_dyn->kind != SCR_DYN_UNDEF &&
      signal_dyn->kind != SCR_DYN_NULL) {
    signal = sf_signal_of(signal_dyn,
                          "Request init.signal must be an AbortSignal");
    if (!signal) {
      scr_dyn_release(coerced_body);
      scr_arr_release(headers);
      scr_str_release(method);
      return sf_reject_now(promise, "fetch failed");
    }
  }

  ScrUrl *u = scr_url_new(url);
  if (!u) {
    sf_throw_url_parse_failure(url);
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_promise_reject_pending(promise);
    return promise;
  }
  if (u->userinfo->len > 0) {
    static const char prefix[] =
        "Request cannot be constructed from a URL that includes credentials: ";
    size_t message_len = sizeof prefix - 1 + url->len;
    char *message = malloc(message_len + 1);
    if (!message) sf_oom();
    memcpy(message, prefix, sizeof prefix - 1);
    memcpy(message + sizeof prefix - 1, url->data, url->len);
    message[message_len] = '\0';
    sf_type_error(message);
    free(message);
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    return sf_reject_now(promise, "fetch failed");
  }
  bool https = sf_eq_ci(u->scheme, "https");
  bool data_url = sf_eq_ci(u->scheme, "data");
  bool object_url = sf_eq_ci(u->scheme, "blob");
  if (!https && !sf_eq_ci(u->scheme, "http") && !data_url && !object_url) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    return sf_reject_now(promise, "fetch failed");
  }
  if (!sf_method_validate(&method)) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    return sf_reject_now(promise, "fetch failed");
  }
  if (body_stream && !duplex_half) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    return sf_reject_now(
        promise,
        "RequestInit: duplex option is required when sending a body.");
  }
  if (body_present &&
      ((method->len == 3 && memcmp(method->data, "GET", 3) == 0) ||
       (method->len == 4 && memcmp(method->data, "HEAD", 4) == 0))) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    return sf_reject_now(
        promise, "Request with GET/HEAD method cannot have body.");
  }

  /* Fetch Metadata is controlled by the fetch implementation. Undici
   * replaces a caller-provided sec-fetch-mode with "cors". */
  sf_strip_header(&headers, "sec-fetch-mode");
  if (form_body && !sf_pairs_have(headers, "content-type")) {
    sf_push_header_text(headers, "content-type",
                        "application/x-www-form-urlencoded;charset=UTF-8", 47);
  } else if (body && body->kind == SCR_DYN_STR &&
      !sf_pairs_have(headers, "content-type")) {
    sf_push_header_text(headers, "content-type",
                        "text/plain;charset=UTF-8", 24);
  }
  bool has_content_length = false;
  size_t content_length = 0;
  if (!sf_content_length(headers, &has_content_length, &content_length)) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    return sf_reject_now(promise, "fetch failed");
  }
  if (has_content_length && !body_stream) {
    size_t body_length =
        !body_present
            ? 0
            : body->kind == SCR_DYN_STR
                ? body->v.str->len
                : body->v.bytes->len;
    if (body_length != content_length) {
      scr_dyn_release(coerced_body);
      scr_arr_release(headers);
      scr_str_release(method);
      scr_url_release(u);
      return sf_reject_now(promise, "fetch failed");
    }
  }
  /*
   * Request construction validates URL/method/body/headers before fetch
   * observes an already-aborted signal. Undici does the same: abort wins
   * over starting I/O, but never masks a RequestInit validation error.
   */
  if (signal && signal->aborted) {
    scr_dyn_release(coerced_body);
    scr_arr_release(headers);
    scr_str_release(method);
    scr_url_release(u);
    ScrDyn *reason = sf_signal_reason_ref(signal);
    sf_reject_promise_reason(promise, reason);
    scr_dyn_release(reason);
    return promise;
  }

  if (data_url) {
    ScrDyn *response = sf_data_response(url);
    scr_dyn_release(coerced_body); scr_arr_release(headers); scr_str_release(method); scr_url_release(u);
    if (response) { scr_promise_resolve_dyn(promise, response); }
    else scr_promise_reject_pending(promise);
    return promise;
  }

  /* An object URL resolves in-process to the registered blob's bytes;
   * like undici's blob: scheme only GET is implemented — any other method
   * is a "fetch failed" rejection. Without a Blob in the program the
   * registry is necessarily empty (createObjectURL accepts only a Blob),
   * so every lookup misses. */
  if (object_url) {
    ScrDyn *response = NULL;
    if (method->len == 3 && memcmp(method->data, "GET", 3) == 0) {
      ScrStr *request_url = sf_url_serialize(u);
      response = sf_object_url_response(request_url);
      scr_str_release(request_url);
    }
    scr_dyn_release(coerced_body); scr_arr_release(headers); scr_str_release(method); scr_url_release(u);
    if (response) { scr_promise_resolve_dyn(promise, response); }
    else return sf_reject_now(promise, "fetch failed");
    return promise;
  }

  SfTransfer *t = calloc(1, sizeof *t);
  if (!t) sf_oom();
  t->rc = 1; /* registry */
  t->promise = scr_promise_retain(promise);
  t->url = u;
  t->method = method;
  t->headers = headers;
  t->body = body_present ? scr_dyn_retain((ScrDyn *)body) : NULL;
  scr_dyn_release(coerced_body);
  t->redirect_mode = redirect_mode;
  t->request_has_content_length = has_content_length;
  t->request_content_length = content_length;
  if (signal) {
    t->signal = sf_signal_retain(signal);
    t->signal_watch =
        sf_signal_watch(signal, t, &sf_transfer_abort_watch);
  }
  t->live = true;
  t->prev = NULL;
  t->next = sf_live;
  if (sf_live) sf_live->prev = t;
  sf_live = t;
  sf_start_hop(t);
  return promise;
}

/* ── handle dispatch tables + teardown ───────────────────────────── */

static bool sf_no_set(void *ptr, const char *key, size_t len,
                      const ScrDyn *value) {
  (void)ptr;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

/* The members invoke answers, as values (ScrDynHandleMethod), with Node's
 * lengths and the brand check each one runs on another receiver. The
 * signal's EventTarget methods are EventTarget's own (sf_signal_get). */
static const ScrDynHandleMethod sf_signal_methods[] = {
    {"throwIfAborted", 0, false}, {NULL, 0, false}};
static const ScrDynHandleMethod sf_stream_methods[] = {
    {"cancel", 0, true}, {"getReader", 0, false}, {NULL, 0, false}};
static const ScrDynHandleMethod sf_reader_methods[] = {
    {"read", 0, true}, {"releaseLock", 0, false}, {"cancel", 0, true},
    {NULL, 0, false}};
static const ScrDynHandleMethod sf_body_methods[] = {
    {"json", 0, true}, {"text", 0, true}, {"bytes", 0, true},
    {"arrayBuffer", 0, true}, {"blob", 0, true}, {"clone", 0, false},
    {NULL, 0, false}};
static const ScrDynHandleMethod sf_headers_methods[] = {
    {"append", 2, false}, {"delete", 1, false}, {"entries", 0, false},
    {"forEach", 1, false}, {"get", 1, false}, {"getSetCookie", 0, false},
    {"has", 1, false}, {"keys", 0, false}, {"set", 2, false},
    {"values", 0, false}, {NULL, 0, false}};

/* The prototype accessors of each class (scr_dyn.h, ops->attributes), as the
 * checkouts' Node declares them: a write never replaces one, because a getter
 * with no setter either refuses the strict write or is ignored by sloppy code.
 * Headers declares none, so a write of any name adds an own property. */
static const ScrDynHandleName sf_request_attributes[] = {
    SCR_DYN_HANDLE_NAME("method"), SCR_DYN_HANDLE_NAME("url"),
    SCR_DYN_HANDLE_NAME("headers"), SCR_DYN_HANDLE_NAME("destination"),
    SCR_DYN_HANDLE_NAME("referrer"), SCR_DYN_HANDLE_NAME("referrerPolicy"),
    SCR_DYN_HANDLE_NAME("mode"), SCR_DYN_HANDLE_NAME("credentials"),
    SCR_DYN_HANDLE_NAME("cache"), SCR_DYN_HANDLE_NAME("redirect"),
    SCR_DYN_HANDLE_NAME("integrity"), SCR_DYN_HANDLE_NAME("keepalive"),
    SCR_DYN_HANDLE_NAME("isReloadNavigation"),
    SCR_DYN_HANDLE_NAME("isHistoryNavigation"), SCR_DYN_HANDLE_NAME("signal"),
    SCR_DYN_HANDLE_NAME("body"), SCR_DYN_HANDLE_NAME("bodyUsed"),
    SCR_DYN_HANDLE_NAME("duplex"), {NULL, 0}};
static const ScrDynHandleName sf_response_attributes[] = {
    SCR_DYN_HANDLE_NAME("type"), SCR_DYN_HANDLE_NAME("url"),
    SCR_DYN_HANDLE_NAME("redirected"), SCR_DYN_HANDLE_NAME("status"),
    SCR_DYN_HANDLE_NAME("ok"), SCR_DYN_HANDLE_NAME("statusText"),
    SCR_DYN_HANDLE_NAME("headers"), SCR_DYN_HANDLE_NAME("body"),
    SCR_DYN_HANDLE_NAME("bodyUsed"), {NULL, 0}};

static const ScrDynHandleMethod sf_writable_methods[] = {
    {"abort", 0, true}, {"close", 0, true}, {"getWriter", 0, false},
    {NULL, 0, false}};
static const ScrDynHandleMethod sf_writer_methods[] = {
    {"abort", 0, true}, {"close", 0, true}, {"releaseLock", 0, false},
    {"write", 0, true}, {NULL, 0, false}};

static ScrDyn *sf_rejected(void) {
  ScrPromise *p = scr_promise_settled_ref(NULL, &scr_dyn_retain_v,
                                          &scr_dyn_release_v, NULL);
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

/* stream.isDestroyed / isErrored / isDisturbed / isReadable / isWritable
 * over the fetch unit's web streams, which Node exposes as ordinary
 * ReadableStream, WritableStream and TransformStream instances: a body
 * answers a ReadableStream's kIs* getters (its state is "readable" until
 * the close drains the queue or an error arrives), the transform's
 * writable side answers a WritableStream's (kIsErrored at ERRORED, never
 * ERRORING; kIsWritable only while WRITABLE), and the pair itself, its
 * readers and writers answer as an object with no booleans. Every web
 * stream is a non-Node stream, so isDestroyed answers null, and the side a
 * class does not have answers null. */
static ScrDyn *sf_stream_predicate(void *h, ScrDynHandleTag tag, double which) {
  int w = (int)which;
  if (tag == SCR_DYNH_WEB_STREAM) {
    SfStream *s = h;
    switch (w) {
      case 0: return scr_dyn_new_null();
      case 1: return scr_dyn_new_bool(s->error != NULL);
      case 2:
#ifdef SCR_HANDLE_CLASSES
        /* A read, cancel or pipe started on the body's web view disturbs
         * it before its pull reaches this stream, as it does for
         * bodyUsed. */
        if (s->web_view && scr_web_stream_bridge && scr_web_stream_bridge->disturbed(s->web_view))
          return scr_dyn_new_bool(true);
#endif
        return scr_dyn_new_bool(s->disturbed);
      case 3: return scr_dyn_new_bool(!s->closed && s->error == NULL);
      default: return scr_dyn_new_null();
    }
  }
  if (tag == SCR_DYNH_WEB_WRITABLE) {
    SfTransform *t = h;
    switch (w) {
      case 0: return scr_dyn_new_null();
      case 1: return scr_dyn_new_bool(t->state == SFW_ERRORED);
      case 2: return scr_dyn_new_bool(false);
      case 3: return scr_dyn_new_null();
      default: return scr_dyn_new_bool(t->state == SFW_WRITABLE);
    }
  }
  switch (w) {
    case 0:
    case 3:
    case 4: return scr_dyn_new_null();
    default: return scr_dyn_new_bool(false);
  }
}

static const ScrDynHandleOps sf_signal_ops = {
    "AbortSignal", &sf_signal_retain_v, &sf_signal_release_v,
    &sf_signal_invoke, &sf_signal_get, &sf_signal_set, NULL,
    .methods = sf_signal_methods,
    .invalid_this = "Value of \"this\" must be of type AbortSignal"};
/* AbortController.prototype's method as a value: `typeof c.abort` is
 * "function" and an extracted call still aborts the controller it was read
 * from. Node's abort takes no declared arguments (reason is optional), so
 * its length is 0. */
static const ScrDynHandleMethod sf_abort_controller_methods[] = {
    {"abort", 0, false}, {NULL, 0, false}};
static const ScrDynHandleOps sf_abort_controller_ops = {
    "AbortController", &sf_signal_retain_v, &sf_signal_release_v,
    &sf_abort_controller_invoke, &sf_abort_controller_get, &sf_no_set, NULL,
    .methods = sf_abort_controller_methods};
/* The fetch streams' accessor names, for the generic member read with an
 * explicit receiver (the handle-class unit may not be linked). */
static const ScrDynHandleName sf_stream_attributes[] = {SCR_DYN_HANDLE_NAME("locked"),
                                                        {NULL, 0}};
/* Accessors that answer a rejected promise for an incompatible receiver. */
static const ScrDynHandleName sf_reader_rejects[] = {SCR_DYN_HANDLE_NAME("closed"), {NULL, 0}};
static const ScrDynHandleName sf_writer_rejects[] = {SCR_DYN_HANDLE_NAME("closed"),
                                                     SCR_DYN_HANDLE_NAME("ready"), {NULL, 0}};
static const ScrDynHandleName sf_reader_attributes[] = {SCR_DYN_HANDLE_NAME("closed"),
                                                        {NULL, 0}};
static const ScrDynHandleName sf_controller_attributes[] = {SCR_DYN_HANDLE_NAME("desiredSize"),
                                                            {NULL, 0}};
static const ScrDynHandleName sf_transform_attributes[] = {SCR_DYN_HANDLE_NAME("readable"),
                                                           SCR_DYN_HANDLE_NAME("writable"),
                                                           {NULL, 0}};
static const ScrDynHandleName sf_writable_attributes[] = {SCR_DYN_HANDLE_NAME("locked"),
                                                          {NULL, 0}};
static const ScrDynHandleName sf_writer_attributes[] = {SCR_DYN_HANDLE_NAME("closed"),
                                                        SCR_DYN_HANDLE_NAME("desiredSize"),
                                                        SCR_DYN_HANDLE_NAME("ready"), {NULL, 0}};

static const ScrDynHandleOps sf_stream_ops = {
    "ReadableStream", &sf_stream_retain_v, &sf_stream_release_v,
    &sf_stream_invoke, &sf_stream_get, &sf_no_set, NULL,
#ifdef SCR_HANDLE_CLASSES
    .symbol_get = &sf_stream_symbol_get,
#endif
    .methods = sf_stream_methods,
    .attributes = sf_stream_attributes,
    .invalid_this = "Value of \"this\" must be of type ReadableStream",
    .rejected = &sf_rejected,
    .stream_predicate = sf_stream_predicate};
static const ScrDynHandleOps sf_reader_ops = {
    "ReadableStreamDefaultReader", &sf_reader_handle_retain_v,
    &sf_reader_handle_release_v, &sf_reader_invoke, &sf_reader_get,
    &sf_no_set, NULL, .methods = sf_reader_methods,
    .attributes = sf_reader_attributes,
    .rejecting_names = sf_reader_rejects,
    .invalid_this =
        "Value of \"this\" must be of type ReadableStreamDefaultReader",
    .rejected = &sf_rejected,
    .stream_predicate = sf_stream_predicate};
static const ScrDynHandleOps sf_controller_ops = {
    "ReadableStreamDefaultController", &sf_stream_retain_v,
    &sf_stream_release_v, &sf_controller_invoke, &sf_controller_get,
    &sf_no_set, NULL, .attributes = sf_controller_attributes,
    .stream_predicate = sf_stream_predicate};
/* undici's constructors are `_Request` and `_Response`, which V8's property
 * TypeErrors print as `#<_Request>`. */
static const ScrDynHandleOps sf_request_ops = {
    "Request", &sf_request_retain_v, &sf_request_release_v,
    &sf_request_invoke, &sf_request_get, &sf_no_set, NULL,
    .methods = sf_body_methods, .attributes = sf_request_attributes,
    .error_cls = "_Request", .rejected = &sf_rejected,
    .adopt_props = &sf_request_adopt_props};
static const ScrDynHandleOps sf_response_ops = {
    "Response", &sf_response_retain_v, &sf_response_release_v,
    &sf_response_invoke, &sf_response_get, &sf_no_set, NULL,
    .methods = sf_body_methods, .attributes = sf_response_attributes,
    .error_cls = "_Response", .rejected = &sf_rejected,
    .adopt_props = &sf_response_adopt_props};
static const ScrDynHandleOps sf_headers_ops = {
    "Headers", &sf_headers_retain_v, &sf_headers_release_v,
    &sf_headers_invoke, &sf_headers_get, &sf_no_set, NULL, NULL,
    &sf_headers_step, .methods = sf_headers_methods,
    .adopt_props = &sf_headers_adopt_props};

static const ScrDynHandleOps sf_transform_ops = {
    "TransformStream", &sf_transform_retain_v, &sf_transform_release_v,
    &sf_transform_invoke, &sf_transform_get, &sf_no_set, NULL,
    .attributes = sf_transform_attributes,
    .stream_predicate = sf_stream_predicate};
static const ScrDynHandleOps sf_writable_ops = {
    "WritableStream", &sf_transform_retain_v, &sf_transform_release_v,
    &sf_writable_invoke, &sf_writable_get, &sf_no_set, NULL,
    .attributes = sf_writable_attributes,
    .methods = sf_writable_methods,
    .invalid_this = "Value of \"this\" must be of type WritableStream",
    .rejected = &sf_rejected,
    .stream_predicate = sf_stream_predicate};
static const ScrDynHandleOps sf_writer_ops = {
    "WritableStreamDefaultWriter", &sf_writer_handle_retain_v,
    &sf_writer_handle_release_v, &sf_writer_invoke, &sf_writer_get,
    &sf_no_set, NULL, .methods = sf_writer_methods,
    .attributes = sf_writer_attributes,
    .rejecting_names = sf_writer_rejects,
    .invalid_this =
        "Value of \"this\" must be of type WritableStreamDefaultWriter",
    .rejected = &sf_rejected,
    .stream_predicate = sf_stream_predicate};

static void sf_teardown(void) {
  while (sf_live) {
    SfTransfer *t = sf_live;
    if (t->client) scr_http_client_destroy(t->client);
    if (t->response_stream) sf_stream_close(t->response_stream);
    sf_settle(t);
  }
  /*
   * Dyn function boxes deliberately do not participate in trial deletion.
   * At process/session teardown no Web object remains observable, so sever
   * every native callback edge before the collector and RC audit run.
   * Releasing a callback may destroy and unlink another tracked owner.
   */
  while (sf_callback_streams) {
    sf_stream_drop_source_callbacks(sf_callback_streams, true);
  }
  while (sf_reason_signals) {
    sf_signal_drop_reason(sf_reason_signals);
  }
  sf_proxy_snapshot_free();
}

void scr_fetch_install(void) {
  static SCR_TL bool installed;
  if (installed) return;
  installed = true;
  scr_tls_ca_install();
  scr_global_fetch_install(scr_fetch_function);
  sf_proxy_snapshot();
  scr_net_install();
  scr_dyn_handle_install(SCR_DYNH_ABORT_SIGNAL, &sf_signal_ops);
  scr_dyn_handle_install(SCR_DYNH_ABORT_CONTROLLER,
                         &sf_abort_controller_ops);
  scr_dyn_handle_install(SCR_DYNH_WEB_STREAM, &sf_stream_ops);
#ifdef SCR_HANDLE_CLASSES
  scr_dyn_handle_class_alias_view(SCR_DYNH_WEB_STREAM, &sf_stream_view_of);
#endif
  scr_dyn_handle_install(SCR_DYNH_WEB_READER, &sf_reader_ops);
  scr_dyn_handle_install(SCR_DYNH_WEB_CONTROLLER, &sf_controller_ops);
  scr_dyn_handle_install(SCR_DYNH_FETCH_REQUEST, &sf_request_ops);
  scr_dyn_handle_install(SCR_DYNH_FETCH_RESPONSE, &sf_response_ops);
  scr_dyn_handle_install(SCR_DYNH_FETCH_HEADERS, &sf_headers_ops);
  scr_dyn_handle_install(SCR_DYNH_WEB_TRANSFORM, &sf_transform_ops);
  scr_dyn_handle_install(SCR_DYNH_WEB_WRITABLE, &sf_writable_ops);
  scr_dyn_handle_install(SCR_DYNH_WEB_WRITER, &sf_writer_ops);
  scr_et_signal_core_fn = sf_signal_core_of;
  scr_atexit(sf_teardown);
}

#else /* SCR_FETCH_SIGNAL_ONLY */

static bool sf_no_set(void *ptr, const char *key, size_t len, const ScrDyn *value) {
  (void)ptr; (void)key; (void)len; (void)value;
  return false;
}
static const ScrDynHandleMethod sf_signal_methods[] = {
    {"throwIfAborted", 0, false}, {NULL, 0, false}};
static const ScrDynHandleOps sf_signal_ops = {
  "AbortSignal", &sf_signal_retain_v, &sf_signal_release_v,
  &sf_signal_invoke, &sf_signal_get, &sf_signal_set, NULL,
  .methods = sf_signal_methods,
  .invalid_this = "Value of \"this\" must be of type AbortSignal" };
static const ScrDynHandleMethod sf_abort_controller_methods[] = {
  {"abort", 0, false}, {NULL, 0, false}};
static const ScrDynHandleOps sf_abort_controller_ops = {
  "AbortController", &sf_signal_retain_v, &sf_signal_release_v,
  &sf_abort_controller_invoke, &sf_abort_controller_get, &sf_no_set, NULL,
  .methods = sf_abort_controller_methods };
static void sf_signal_teardown(void) {
  while (sf_reason_signals) sf_signal_drop_reason(sf_reason_signals);
}
static void sf_signal_install(void) {
  static SCR_TL bool installed;
  if (installed) return;
  installed = true;
  scr_dyn_handle_install(SCR_DYNH_ABORT_SIGNAL, &sf_signal_ops);
  scr_dyn_handle_install(SCR_DYNH_ABORT_CONTROLLER, &sf_abort_controller_ops);
  scr_et_signal_core_fn = sf_signal_core_of;
  scr_atexit(sf_signal_teardown);
}

#endif /* SCR_FETCH_SIGNAL_ONLY */

#undef SCR_FETCH_BAD_PORTS
