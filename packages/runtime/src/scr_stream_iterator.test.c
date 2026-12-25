#undef NDEBUG
#include "scr_runtime.h"
#include "scr_stream.h"
#include "scr_string_methods.h"

#include <assert.h>
#include <stdio.h>
#include <unistd.h>

/* scr_stream.c links the readline unit for its terminal streams; that unit
 * reaches the regex engine's escape stripping, which this fixture never
 * runs. Answer the one symbol here instead of linking a second engine. */
ScrStr *scr_util_strip_vt(const ScrDyn *input) {
  (void)input;
  return NULL;
}

/* The destroyed answer of an early return() over options carrying `value`
 * (or no destroyOnReturn member at all). The graph is leaked deliberately;
 * the fixture exits without the collector teardown below. */
static bool destroyed_by_return(ScrDyn *value, bool present) {
  ScrStream *s = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *options = scr_dyn_new_obj();
  if (present) scr_dyn_obj_set(options, "destroyOnReturn", 15, value);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, &options, 1);
  assert(iterator != NULL);
  assert(!scr_exc_pending());
  ScrDyn *return_fn = scr_dyn_obj_get(iterator, "return", 6);
  assert(return_fn != NULL && return_fn->kind == SCR_DYN_FUNC);
  (void)scr_dyn_call(return_fn, NULL, 0, "return");
  return scr_stream_prop(s, "destroyed") != 0;
}

/* Only the boolean false turns the destroy off, as Node tests
 * `options?.destroyOnReturn !== false`: an explicit undefined, null, zero
 * or any other non-false value keeps the default cleanup. */
static void destroy_on_return_follows_node(void) {
  assert(!destroyed_by_return(scr_dyn_new_bool(false), true));
  assert(destroyed_by_return(scr_dyn_new_bool(true), true));
  assert(destroyed_by_return(scr_dyn_undefined(), true));
  assert(destroyed_by_return(scr_dyn_new_null(), true));
  assert(destroyed_by_return(scr_dyn_new_num(0), true));
  assert(destroyed_by_return(NULL, false));
}

/* JSON can spell a property name with a trailing NUL, which the old 16-byte
 * lookup matched. Its value was released even though obj_get borrows it, so
 * dropping the options object freed the string a second time. The read runs
 * when the iteration completes, so this walks a real return(). */
static void borrowed_value_is_not_released(void) {
  static const char nul_suffixed[] = "destroyOnReturn\0";
  ScrStream *s = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *options = scr_dyn_new_obj();
  ScrDyn *value = scr_dyn_new_str(scr_str_new("yes", 3));
  scr_dyn_obj_set(options, nul_suffixed, sizeof nul_suffixed - 1, value);
  scr_dyn_release(value);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, &options, 1);
  assert(iterator != NULL);
  assert(!scr_exc_pending());
  ScrDyn *return_fn = scr_dyn_obj_get(iterator, "return", 6);
  assert(return_fn != NULL && return_fn->kind == SCR_DYN_FUNC);
  (void)scr_dyn_call(return_fn, NULL, 0, "return");
  assert(!scr_exc_pending());
  assert(scr_stream_prop(s, "destroyed") != 0);
  scr_dyn_release(iterator);
  scr_dyn_release(options);
}

/* ── options validation and reads ───────────────────────────────────── */

/* The pending exception is Node's ERR_INVALID_ARG_TYPE for `options`. */
static void expect_invalid_options(ScrDyn *options, const char *received) {
  ScrDyn *iterator = scr_stream_dyn_iterator(NULL, &options, 1);
  assert(iterator == NULL);
  assert(scr_exc_pending());
  ScrCaught *caught = scr_exc_take();
  assert(caught != NULL && caught->kind == SCR_EXC_OBJ);
  ScrError *error = caught->payload;
  ScrStr *code = error != NULL ? scr_error_code(error) : NULL;
  assert(code != NULL && code->len == 20 && memcmp(code->data, "ERR_INVALID_ARG_TYPE", 20) == 0);
  scr_str_release(code);
  static const char head[] = "The \"options\" argument must be of type object. Received ";
  size_t head_len = sizeof head - 1;
  size_t received_len = strlen(received);
  assert(error->message != NULL && error->message->len == head_len + received_len);
  assert(memcmp(error->message->data, head, head_len) == 0);
  assert(memcmp(error->message->data + head_len, received, received_len) == 0);
  scr_caught_release(caught);
}

/* readable.js's iterator() validates `options !== undefined`: an explicit
 * null is rejected like any other non-object, while the omitted argument
 * keeps the default options. */
static void null_options_are_rejected(void) {
  ScrDyn *null_options = scr_dyn_new_null();
  expect_invalid_options(null_options, "null");
  scr_dyn_release(null_options);
  ScrDyn *number_options = scr_dyn_new_num(5);
  expect_invalid_options(number_options, "type number (5)");
  scr_dyn_release(number_options);
  ScrDyn *no_options = scr_stream_dyn_iterator(NULL, NULL, 0);
  assert(no_options != NULL);
  assert(!scr_exc_pending());
  scr_dyn_release(no_options);
}

/* The settled iteration result a done promise carries (+1). */
static ScrDyn *settled_result(ScrDyn *promise) {
  ScrPromise *p = scr_dyn_promise_of(promise);
  assert(p != NULL);
  assert(scr_promise_settled_now(p));
  ScrDyn *result = scr_promise_payload_ref(p); /* +1 */
  assert(result != NULL && result->kind == SCR_DYN_OBJ);
  return result;
}

static bool member_is_bool(ScrDyn *object, const char *key, bool expected) {
  ScrDyn *value = scr_dyn_obj_get(object, key, strlen(key));
  assert(value != NULL && value->kind == SCR_DYN_BOOL);
  return value->v.b == expected;
}

static bool member_is_str(ScrDyn *object, const char *key, const char *expected) {
  ScrDyn *value = scr_dyn_obj_get(object, key, strlen(key));
  if (value == NULL || value->kind != SCR_DYN_STR) return false;
  size_t len = strlen(expected);
  return value->v.str->len == len && memcmp(value->v.str->data, expected, len) == 0;
}

static ScrDyn *member(ScrDyn *object, const char *key) {
  ScrDyn *value = scr_dyn_obj_get(object, key, strlen(key));
  assert(value != NULL && value->kind == SCR_DYN_FUNC);
  return value;
}

/* Node's return(value) answers { value, done: true } with the value the call
 * carried, not undefined. */
static void return_carries_its_value(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, NULL, 0);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *value = scr_dyn_new_str(scr_str_new("kept", 4));
  ScrDyn *args[1] = {value};
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(promise != NULL && !scr_exc_pending());
  ScrDyn *result = settled_result(promise);
  assert(member_is_bool(result, "done", true));
  assert(member_is_str(result, "value", "kept"));
  scr_dyn_release(result);
  scr_dyn_release(promise);
  scr_dyn_release(value);
  /* The no-argument call answers the same result with undefined. */
  ScrDyn *plain = scr_stream_dyn_iterator(NULL, NULL, 0);
  ScrDyn *plain_promise = scr_dyn_call(member(plain, "return"), NULL, 0, "return");
  ScrDyn *plain_result = settled_result(plain_promise);
  assert(member_is_bool(plain_result, "done", true));
  assert(scr_dyn_obj_get(plain_result, "value", 5)->kind == SCR_DYN_UNDEF);
  scr_dyn_release(plain_result);
  scr_dyn_release(plain_promise);
  scr_dyn_release(plain);
  scr_dyn_release(iterator);
}

/* A readable whose read never answers: a next() on it stays in flight until
 * the fixture pushes. */
static void stalled_read(ScrClosure *closure, ScrStream *s, double size) {
  (void)closure;
  (void)s;
  (void)size;
}

/* A return(value) that queues behind an outstanding next() answers with its
 * own value once that read settles (Node's queued return()). */
static void deferred_return_carries_its_value(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, scr_closure_new(NULL, 0), stalled_read,
                                         NULL, NULL);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, NULL, 0);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *pending = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(pending != NULL && !scr_exc_pending());
  assert(!scr_promise_settled_now(scr_dyn_promise_of(pending)));
  ScrDyn *value = scr_dyn_new_str(scr_str_new("queued", 6));
  ScrDyn *args[1] = {value};
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(promise != NULL && !scr_exc_pending());
  assert(!scr_promise_settled_now(scr_dyn_promise_of(promise)));
  ScrStr *late = scr_str_new("late", 4);
  (void)scr_stream_push_str(s, late);
  scr_str_release(late);
  assert(!scr_loop_run(NULL));
  assert(!scr_exc_pending());
  ScrDyn *result = settled_result(promise);
  assert(member_is_bool(result, "done", true));
  assert(member_is_str(result, "value", "queued"));
  scr_dyn_release(result);
  scr_dyn_release(promise);
  scr_dyn_release(value);
  scr_dyn_release(pending);
  scr_dyn_release(iterator);
}

/* destroyOnReturn is an ordinary property read: a getter runs once with the
 * options object as receiver, when the iteration completes — never from
 * iterator() itself, as Node's finalize reads it. */
static unsigned destroy_option_reads;
static ScrDyn *false_destroy_option(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  destroy_option_reads++;
  return scr_dyn_new_bool(false);
}

/* The getter a completion either rejects with or, when the read happens
 * before it, throws from iterator() itself. */
static ScrDyn *throwing_destroy_option(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  destroy_option_reads++;
  scr_dyn_throw(scr_dyn_new_str(scr_str_new("option read", 11)));
  return NULL;
}

static void define_destroy_option_getter(ScrDyn *object, ScrDynThunk thunk) {
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), thunk, 0, "()", "get"));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *key = scr_dyn_new_str(scr_str_new("destroyOnReturn", 15));
  ScrDyn *defined = scr_dyn_define_property(object, key, descriptor);
  assert(defined != NULL && !scr_exc_pending());
  scr_dyn_release(defined);
  scr_dyn_release(key);
  scr_dyn_release(descriptor);
}

/* Whether an early return() destroyed the stream the iterator reads. */
static bool return_destroys(ScrStream *s, ScrDyn *options) {
  ScrDyn *iterator = scr_stream_dyn_iterator(s, &options, 1);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), NULL, 0, "return");
  assert(promise != NULL && !scr_exc_pending());
  scr_dyn_release(promise);
  scr_dyn_release(iterator);
  return scr_stream_prop(s, "destroyed") != 0;
}

static void destroy_on_return_reads_the_prototype_chain(void) {
  /* An own accessor answers false: iterator() reads nothing, the completing
   * return() runs the getter exactly once. */
  ScrStream *getter_stream = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *getter_options = scr_dyn_new_obj();
  define_destroy_option_getter(getter_options, &false_destroy_option);
  destroy_option_reads = 0;
  assert(!return_destroys(getter_stream, getter_options));
  assert(destroy_option_reads == 1);
  scr_dyn_release(getter_options);

  /* A data member inherited from the prototype answers too. */
  ScrStream *inherited_stream = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *prototype = scr_dyn_new_obj();
  scr_dyn_obj_set(prototype, "destroyOnReturn", 15, scr_dyn_new_bool(false));
  ScrDyn *inherited_options = scr_dyn_new_obj();
  ScrDyn *applied = scr_dyn_set_prototype(inherited_options, prototype);
  assert(applied != NULL && !scr_exc_pending());
  scr_dyn_release(applied);
  assert(!return_destroys(inherited_stream, inherited_options));
  scr_dyn_release(inherited_options);
  scr_dyn_release(prototype);

  /* An own data property still answers, both ways. */
  ScrStream *own_stream = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *own_options = scr_dyn_new_obj();
  scr_dyn_obj_set(own_options, "destroyOnReturn", 15, scr_dyn_new_bool(true));
  assert(return_destroys(own_stream, own_options));
  scr_dyn_release(own_options);
}

/* The reason a settled promise rejected with, compared against `expected`. */
static void expect_rejected_with(ScrDyn *promise, const char *expected) {
  ScrPromise *p = scr_dyn_promise_of(promise);
  assert(p != NULL);
  assert(scr_promise_settled_now(p)); /* observes; a rejection re-throws */
  assert(scr_exc_pending());
  ScrCaught *caught = scr_exc_take();
  assert(caught != NULL && caught->kind == SCR_EXC_STR);
  ScrStr *reason = caught->payload;
  size_t len = strlen(expected);
  assert(reason != NULL && reason->len == len && memcmp(reason->data, expected, len) == 0);
  scr_caught_release(caught);
}

/* A throwing destroyOnReturn getter does not fail iterator(), which only
 * validates the options object: the read happens when the iteration
 * completes, so return() rejects with the getter's exception — Node's
 * finalize throws inside return()'s promise executor — and the source stays
 * alive because nothing destroyed it. */
static void throwing_getter_rejects_return(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *options = scr_dyn_new_obj();
  define_destroy_option_getter(options, &throwing_destroy_option);
  destroy_option_reads = 0;
  ScrDyn *iterator = scr_stream_dyn_iterator(s, &options, 1);
  assert(iterator != NULL && !scr_exc_pending());
  assert(destroy_option_reads == 0);
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), NULL, 0, "return");
  assert(promise != NULL && !scr_exc_pending());
  assert(destroy_option_reads == 1);
  expect_rejected_with(promise, "option read");
  assert(scr_stream_prop(s, "destroyed") == 0);
  /* Node's finalize marks the iteration complete before it reads, so a later
   * next() answers done. */
  ScrDyn *after = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(after != NULL && !scr_exc_pending());
  ScrDyn *after_result = settled_result(after);
  assert(member_is_bool(after_result, "done", true));
  scr_dyn_release(after_result);
  scr_dyn_release(after);
  scr_dyn_release(promise);
  scr_dyn_release(iterator);
  scr_dyn_release(options);
}

/* The queued form: a return() behind an outstanding next() is finalized when
 * that read settles, so a throwing getter rejects the queued return once the
 * read lands. (Node's own queued finalize lets that exception escape the
 * drain job; the rejection keeps it at the return() promise.) */
static ScrDyn *ignore_reason(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* A promise settled with `value` (+1); `value` is +1 and moves in. */
static ScrDyn *settled_promise(ScrDyn *value) {
  ScrPromise *p = scr_promise_new();
  scr_promise_fulfill_ref(p, value, scr_dyn_retain_v, scr_dyn_release_v, NULL);
  ScrDyn *boxed = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return boxed;
}

/* A promise rejected with `reason` (+1); `reason` is +1 and moves in. */
static ScrDyn *rejected_promise(ScrDyn *reason) {
  ScrPromise *p = scr_promise_new();
  scr_dyn_throw(reason);
  scr_promise_reject_pending(p);
  ScrDyn *boxed = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return boxed;
}

/* A caller awaiting the queued return() handles its rejection; this keeps
 * the run loop from reporting it as unhandled before the assertion. */
static ScrDyn *rejection_guard(ScrDyn *promise) {
  ScrDyn *handler = scr_dyn_new_func(scr_closure_new(NULL, 0), &ignore_reason, 1, "(err)",
                                     "onRejected");
  ScrDyn *guard = scr_dyn_promise_then(scr_dyn_promise_of(promise), NULL, handler, NULL);
  scr_dyn_release(handler);
  return guard;
}

/* Node's async generator awaits the value return() carries
 * (AsyncGeneratorAwaitReturn), so a promise there answers with what it
 * fulfilled with instead of the promise itself. */
static void return_awaits_a_promise_value(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, NULL, 0);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *value = settled_promise(scr_dyn_new_str(scr_str_new("settled", 7)));
  ScrDyn *args[1] = {value};
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(promise != NULL && !scr_exc_pending());
  assert(!scr_promise_settled_now(scr_dyn_promise_of(promise)));
  assert(!scr_loop_run(NULL));
  ScrDyn *result = settled_result(promise);
  assert(member_is_bool(result, "done", true));
  assert(member_is_str(result, "value", "settled"));
  scr_dyn_release(result);
  scr_dyn_release(promise);
  scr_dyn_release(value);
  scr_dyn_release(iterator);
}

/* A rejected promise rejects the return() promise with its reason, as the
 * await inside Node's iterator does, while the completion still destroys the
 * source. */
static void return_rejects_with_a_rejected_promise(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, NULL, 0);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *value = rejected_promise(scr_dyn_new_str(scr_str_new("boom", 4)));
  ScrDyn *args[1] = {value};
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(promise != NULL && !scr_exc_pending());
  ScrDyn *guard = rejection_guard(promise);
  assert(!scr_loop_run(NULL));
  expect_rejected_with(promise, "boom");
  assert(scr_stream_prop(s, "destroyed") != 0);
  scr_dyn_release(guard);
  scr_dyn_release(promise);
  scr_dyn_release(value);
  scr_dyn_release(iterator);
}

/* The queued form awaits too: a rejected promise given to a return() behind
 * an outstanding next() rejects that return once the read settles. */
static void deferred_return_rejects_with_a_rejected_promise(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, scr_closure_new(NULL, 0), stalled_read,
                                         NULL, NULL);
  ScrDyn *iterator = scr_stream_dyn_iterator(s, NULL, 0);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *pending = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(pending != NULL && !scr_exc_pending());
  ScrDyn *value = rejected_promise(scr_dyn_new_str(scr_str_new("queued boom", 11)));
  ScrDyn *args[1] = {value};
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(promise != NULL && !scr_exc_pending());
  assert(!scr_promise_settled_now(scr_dyn_promise_of(promise)));
  ScrDyn *guard = rejection_guard(promise);
  ScrStr *late = scr_str_new("late", 4);
  (void)scr_stream_push_str(s, late);
  scr_str_release(late);
  assert(!scr_loop_run(NULL));
  assert(!scr_exc_pending());
  expect_rejected_with(promise, "queued boom");
  assert(scr_stream_prop(s, "destroyed") != 0);
  scr_dyn_release(guard);
  scr_dyn_release(promise);
  scr_dyn_release(value);
  scr_dyn_release(pending);
  scr_dyn_release(iterator);
}

static void throwing_getter_rejects_deferred_return(void) {
  ScrStream *s = scr_stream_new_readable(1, true, true, scr_closure_new(NULL, 0), stalled_read,
                                         NULL, NULL);
  ScrDyn *options = scr_dyn_new_obj();
  define_destroy_option_getter(options, &throwing_destroy_option);
  destroy_option_reads = 0;
  ScrDyn *iterator = scr_stream_dyn_iterator(s, &options, 1);
  assert(iterator != NULL && !scr_exc_pending());
  ScrDyn *pending = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(pending != NULL && !scr_exc_pending());
  ScrDyn *promise = scr_dyn_call(member(iterator, "return"), NULL, 0, "return");
  assert(promise != NULL && !scr_exc_pending());
  /* A caller awaiting the queued return() handles its rejection; this keeps
   * the run loop from reporting it as unhandled before the assertion. */
  ScrDyn *handler = scr_dyn_new_func(scr_closure_new(NULL, 0), &ignore_reason, 1, "(err)",
                                     "onRejected");
  ScrDyn *guard = scr_dyn_promise_then(scr_dyn_promise_of(promise), NULL, handler, NULL);
  scr_dyn_release(handler);
  assert(destroy_option_reads == 0);
  ScrStr *late = scr_str_new("late", 4);
  (void)scr_stream_push_str(s, late);
  scr_str_release(late);
  assert(!scr_loop_run(NULL));
  assert(destroy_option_reads == 1);
  expect_rejected_with(promise, "option read");
  assert(scr_stream_prop(s, "destroyed") == 0);
  scr_dyn_release(guard);
  scr_dyn_release(promise);
  scr_dyn_release(pending);
  scr_dyn_release(iterator);
  scr_dyn_release(options);
}

/* ── the completion a next() that discovers the end performs ─────────── */

/* A readable whose autoDestroy is off, so the completion's own decision is
 * the only one that can destroy it: push a chunk and the end, then iterate.
 * The option read belongs to the next() that reports the end, where Node's
 * finalize runs, and happens once for the iteration. */
static ScrStream *new_kept_readable(void) {
  return scr_stream_new_readable(1, false, false, NULL, NULL, NULL, NULL);
}

static ScrDyn *iterator_over(ScrStream *s, ScrDyn *options) {
  ScrDyn *iterator = scr_stream_dyn_iterator(s, &options, 1);
  assert(iterator != NULL && !scr_exc_pending());
  return iterator;
}

static void finish_pushed(ScrStream *s, const char *chunk) {
  ScrStr *pushed = scr_str_new(chunk, strlen(chunk));
  (void)scr_stream_push_str(s, pushed);
  scr_str_release(pushed);
  (void)scr_stream_push_null(s);
  assert(!scr_loop_run(NULL));
}

static void eof_reads_the_option_once(void) {
  ScrStream *s = new_kept_readable();
  ScrDyn *options = scr_dyn_new_obj();
  define_destroy_option_getter(options, &false_destroy_option);
  destroy_option_reads = 0;
  ScrDyn *iterator = iterator_over(s, options);
  finish_pushed(s, "eof");
  ScrDyn *chunk_promise = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(chunk_promise != NULL && !scr_exc_pending());
  assert(!scr_loop_run(NULL));
  /* A chunk is not the end: nothing is read yet, as Node's finalize waits. */
  assert(destroy_option_reads == 0);
  ScrDyn *chunk_result = settled_result(chunk_promise);
  assert(member_is_bool(chunk_result, "done", false));
  scr_dyn_release(chunk_result);
  scr_dyn_release(chunk_promise);
  ScrDyn *end_promise = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(end_promise != NULL && !scr_exc_pending());
  assert(!scr_loop_run(NULL));
  assert(destroy_option_reads == 1);
  ScrDyn *end_result = settled_result(end_promise);
  assert(member_is_bool(end_result, "done", true));
  scr_dyn_release(end_result);
  scr_dyn_release(end_promise);
  /* The getter answered false, so the completion destroyed nothing. */
  assert(scr_stream_prop(s, "destroyed") == 0);
  /* The iteration is complete: return() answers its value and does not read
   * the option a second time (Node's processReturn skips the finalize). */
  ScrDyn *value = scr_dyn_new_str(scr_str_new("after end", 9));
  ScrDyn *args[1] = {value};
  ScrDyn *ret = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(ret != NULL && !scr_exc_pending());
  assert(!scr_loop_run(NULL));
  assert(destroy_option_reads == 1);
  ScrDyn *ret_result = settled_result(ret);
  assert(member_is_bool(ret_result, "done", true));
  assert(member_is_str(ret_result, "value", "after end"));
  scr_dyn_release(ret_result);
  scr_dyn_release(ret);
  scr_dyn_release(value);
  scr_dyn_release(iterator);
  scr_dyn_release(options);
}

/* The same completion with a throwing getter: the next() that discovers the
 * end rejects with the getter's exception instead of losing it, the source is
 * left as it was, and the iteration stays complete. */
static void eof_throwing_getter_rejects_the_next(void) {
  ScrStream *s = new_kept_readable();
  ScrDyn *options = scr_dyn_new_obj();
  define_destroy_option_getter(options, &throwing_destroy_option);
  destroy_option_reads = 0;
  ScrDyn *iterator = iterator_over(s, options);
  finish_pushed(s, "eof");
  ScrDyn *chunk_promise = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(chunk_promise != NULL && !scr_exc_pending());
  assert(!scr_loop_run(NULL));
  assert(destroy_option_reads == 0);
  scr_dyn_release(chunk_promise);
  ScrDyn *promise = scr_dyn_call(member(iterator, "next"), NULL, 0, "next");
  assert(promise != NULL && !scr_exc_pending());
  ScrDyn *handler = scr_dyn_new_func(scr_closure_new(NULL, 0), &ignore_reason, 1, "(err)",
                                     "onRejected");
  ScrDyn *guard = scr_dyn_promise_then(scr_dyn_promise_of(promise), NULL, handler, NULL);
  scr_dyn_release(handler);
  assert(!scr_loop_run(NULL));
  /* The failing read is the next() over the end, not the chunk. */
  assert(destroy_option_reads == 1);
  expect_rejected_with(promise, "option read");
  assert(scr_stream_prop(s, "destroyed") == 0);
  ScrDyn *value = scr_dyn_new_str(scr_str_new("still done", 10));
  ScrDyn *args[1] = {value};
  ScrDyn *ret = scr_dyn_call(member(iterator, "return"), args, 1, "return");
  assert(ret != NULL && !scr_exc_pending());
  assert(!scr_loop_run(NULL));
  assert(destroy_option_reads == 1);
  ScrDyn *ret_result = settled_result(ret);
  assert(member_is_bool(ret_result, "done", true));
  assert(member_is_str(ret_result, "value", "still done"));
  scr_dyn_release(ret_result);
  scr_dyn_release(ret);
  scr_dyn_release(value);
  scr_dyn_release(guard);
  scr_dyn_release(promise);
  scr_dyn_release(iterator);
  scr_dyn_release(options);
}

int main(void) {
  scr_init();
  scr_lib_init(0, NULL);
  /* The borrowed-value case runs first: with the release bug present it is
   * the sanitizer that reports, before the option cases below. */
  borrowed_value_is_not_released();
  destroy_on_return_follows_node();
  null_options_are_rejected();
  return_carries_its_value();
  deferred_return_carries_its_value();
  destroy_on_return_reads_the_prototype_chain();
  throwing_getter_rejects_return();
  throwing_getter_rejects_deferred_return();
  return_awaits_a_promise_value();
  return_rejects_with_a_rejected_promise();
  deferred_return_rejects_with_a_rejected_promise();
  eof_reads_the_option_once();
  eof_throwing_getter_rejects_the_next();
  puts("stream iterator options and return values follow Node");
  fflush(stdout);
  /* The fixture leaves the process-wide runtime's event loop and collector
   * unrun; the assertions above are the contract, so exit without the
   * teardown the entry point would perform. */
  _exit(0);
}
