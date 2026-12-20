#undef NDEBUG
#include "scr_runtime.h"
#include "scr_blob.h"
#include "scr_stream.h"
#include "scr_string_methods.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* scr_stream.c links the readline unit for its terminal streams; that unit
 * reaches the regex engine's escape stripping, which this fixture never
 * runs. Answer the one symbol here instead of linking a second engine. */
ScrStr *scr_util_strip_vt(const ScrDyn *input) {
  (void)input;
  return NULL;
}

/* Every method a readable view inherits from the shared readable prototype.
 * The list is the dispatcher's own (scr_stream_dyn_methods in scr_stream.c):
 * a member answering NULL with no exception pending is what a caller takes
 * for a result, and the first use of that answer crashes the program. */
static const char *const methods[] = {
  "on", "once", "addListener", "prependListener", "prependOnceListener", "off",
  "removeListener", "removeAllListeners", "listenerCount", "eventNames", "pipe",
  "unpipe", "read", "push", "unshift", "pause", "resume", "isPaused", "setEncoding",
  "write", "end", "destroy", "cork", "uncork", "setDefaultEncoding",
};

static int failures;

/* `fn.call(self, ...)`: the receiver is bound for the call's extent, as a
 * borrowed method called on another value binds it in Node. */
static ScrDyn *call_with(ScrDyn *fn, ScrDyn *self, ScrDyn *const *args, size_t argc) {
  scr_dyn_this_push_dyn(self);
  ScrDyn *result = scr_dyn_call(fn, args, argc, "call");
  scr_dyn_this_pop();
  return result;
}

/* `expected` with its length, counted from the format's answer and clamped to
 * the buffer: a truncated message is compared as the text the buffer holds. */
static size_t format_message(char *buffer, size_t size, const char *format, const char *member) {
  int len = snprintf(buffer, size, format, member);
  if (len < 0) return 0;
  return (size_t)len < size ? (size_t)len : size - 1;
}

/* The pending exception as String(error), "name: message", consumed: the
 * TypeError Node throws, whose message names the member and which carries no
 * error code. */
static void expect_thrown(const char *expected, size_t expected_len, const char *what) {
  if (!scr_exc_pending()) {
    printf("fail %s: no exception\n", what);
    failures++;
    return;
  }
  ScrCaught *caught = scr_exc_take();
  ScrStr *text = scr_caught_to_string(caught);
  if (text->len != expected_len || memcmp(text->data, expected, expected_len) != 0) {
    printf("fail %s: %.*s\n", what, (int)text->len, text->data);
    failures++;
  }
  scr_str_release(text);
  ScrDyn *error = scr_caught_to_dyn(caught);
  if (error != NULL) {
    ScrDyn *code = scr_dyn_obj_read(error, "code", 4);
    if (code != NULL && code->kind != SCR_DYN_UNDEF) {
      printf("fail %s: carries an error code\n", what);
      failures++;
    }
    if (code != NULL) scr_dyn_release(code);
    scr_dyn_release(error);
  }
  scr_caught_release(caught);
}

/* A stream receiver runs the method: the answer is a value, not the
 * incompatible-receiver error. A case that fails is reported and its
 * exception consumed, so the next case starts clean. */
static void expect_stream_receiver(ScrDyn *fn, ScrDyn *receiver, const char *what) {
  ScrDyn *result = call_with(fn, receiver, NULL, 0);
  if (result == NULL || scr_exc_pending()) {
    printf("fail %s: a stream receiver did not run the method\n", what);
    failures++;
    if (scr_exc_pending()) {
      ScrCaught *caught = scr_exc_take();
      ScrStr *text = scr_caught_to_string(caught);
      printf("fail %s: %.*s\n", what, (int)text->len, text->data);
      scr_str_release(text);
      scr_caught_release(caught);
    }
  }
  if (result != NULL) scr_dyn_release(result);
}

/* A fake handle whose class answers the fixture's stream: `scr_stream_of_handle`
 * reaches the stream through the class's writable table, which is the second
 * way a receiver can carry one. */
typedef struct {
  size_t rc;
  ScrStream *stream;
} FakeHandle;

static void *fake_retain(void *ptr) {
  ((FakeHandle *)ptr)->rc++;
  return ptr;
}

static void fake_release(void *ptr) {
  FakeHandle *h = ptr;
  if (--h->rc == 0) free(h);
}

static void *fake_stream(void *ptr) {
  return ((FakeHandle *)ptr)->stream;
}

static void fake_set_stream(void *ptr, void *stream, void (*release)(void *)) {
  (void)ptr;
  (void)stream;
  (void)release;
}

static const ScrDynHandleWritable fake_writable = {
  &fake_stream, &fake_set_stream, NULL, NULL,
};

/* The dgram tag is free in this link (its unit is not built here): the slot
 * exists only to give the fake class an ops table. */
static const ScrDynHandleOps fake_ops = {
  .cls = "FakeStream",
  .retain = &fake_retain,
  .release = &fake_release,
  .writable = &fake_writable,
};

/* A string member of a dyn error, compared with `expected`. */
static bool member_is(const ScrDyn *value, const char *key, const char *expected) {
  ScrDyn *member = scr_dyn_obj_read(value, key, strlen(key));
  if (member == NULL) return false;
  bool same = member->kind == SCR_DYN_STR && member->v.str->len == strlen(expected) &&
              memcmp(member->v.str->data, expected, member->v.str->len) == 0;
  scr_dyn_release(member);
  return same;
}

/* The async disposal Node's Readable.prototype carries reads the receiver's
 * state inside an async function, so a receiver without one answers a promise
 * that rejects with the TypeError instead of throwing at the call. The
 * rejection is settled before the call returns, so the fixture reads the
 * reason without running a microtask. */
static void expect_rejected_disposal(ScrDyn *fn, ScrDyn *receiver) {
  ScrDyn *answer = call_with(fn, receiver, NULL, 0);
  if (answer == NULL || scr_exc_pending()) {
    printf("fail asyncDispose: threw at the call instead of answering a promise\n");
    failures++;
    if (answer != NULL) scr_dyn_release(answer);
    return;
  }
  if (answer->kind != SCR_DYN_PROMISE) {
    printf("fail asyncDispose: answered kind %d, not a promise\n", (int)answer->kind);
    failures++;
    scr_dyn_release(answer);
    return;
  }
  ScrDyn *reason = scr_promise_reason_dyn(answer->v.promise);
  if (reason == NULL) {
    printf("fail asyncDispose: the promise carries no rejection reason\n");
    failures++;
  } else {
    if (!member_is(reason, "name", "TypeError")) {
      printf("fail asyncDispose: the rejection is not a TypeError\n");
      failures++;
    }
    if (!member_is(reason, "message",
                   "Method Readable.prototype.asyncDispose called on incompatible receiver")) {
      printf("fail asyncDispose: the rejection names another member\n");
      failures++;
    }
    scr_dyn_release(reason);
  }
  scr_dyn_release(answer);
}

int main(void) {
  ScrStream *stream = scr_stream_new_readable(1, true, true, NULL, NULL, NULL, NULL);
  ScrDyn *view = scr_stream_dyn_view(stream);
  ScrDyn *prototype = scr_dyn_get_prototype(view);
  assert(prototype != NULL);

  ScrDyn *is_paused = scr_dyn_obj_get(prototype, "isPaused", 8);
  assert(is_paused != NULL && is_paused->kind == SCR_DYN_FUNC);
  expect_stream_receiver(is_paused, view, "isPaused on a stream");

  /* Every method on a value that is no stream is Node's incompatible
   * receiver: a TypeError, caught by the program, naming the member. */
  ScrDyn *receiver = scr_dyn_new_obj();
  for (size_t i = 0; i < sizeof methods / sizeof *methods; i++) {
    const char *name = methods[i];
    ScrDyn *fn = scr_dyn_obj_get(prototype, name, strlen(name));
    assert(fn != NULL && fn->kind == SCR_DYN_FUNC);
    ScrDyn *result = call_with(fn, receiver, NULL, 0);
    if (result != NULL) {
      printf("fail %s: answered %d for a non-stream receiver\n", name, (int)result->kind);
      failures++;
      scr_dyn_release(result);
    }
    char expected[160];
    size_t len = format_message(expected, sizeof expected,
                                "TypeError: Method Readable.prototype.%s called on incompatible receiver",
                                name);
    expect_thrown(expected, len, name);
  }
  scr_dyn_release(receiver);

  /* A nullish receiver answers Node's property read instead: undefined and
   * null have no state to read. */
  ScrDyn *read = scr_dyn_obj_get(prototype, "read", 4);
  assert(read != NULL && read->kind == SCR_DYN_FUNC);
  char expected[160];
  size_t len = format_message(expected, sizeof expected,
                              "TypeError: Cannot read properties of undefined (reading '%s')", "read");
  ScrDyn *missing = scr_dyn_undefined();
  ScrDyn *from_undefined = call_with(read, missing, NULL, 0);
  assert(from_undefined == NULL);
  expect_thrown(expected, len, "undefined");
  len = format_message(expected, sizeof expected,
                       "TypeError: Cannot read properties of null (reading '%s')", "read");
  ScrDyn *nothing = scr_dyn_new_null();
  ScrDyn *from_null = call_with(read, nothing, NULL, 0);
  assert(from_null == NULL);
  expect_thrown(expected, len, "null");
  scr_dyn_release(nothing);

  /* The other shapes a stream receiver takes are still streams: a native
   * stream boxed as an "object:" typed ref, and a handle whose class answers
   * one. Neither may see the incompatible-receiver error. */
  ScrDyn *boxed = scr_dyn_new_typed_ref_traced(stream, scr_stream_retain_v, scr_stream_release_v,
                                               "object:Readable", 15, NULL, NULL);
  expect_stream_receiver(is_paused, boxed, "isPaused on a boxed stream");
  scr_dyn_release(boxed);

  scr_dyn_handle_install(SCR_DYNH_DGRAM_SOCKET, &fake_ops);
  FakeHandle *fake = malloc(sizeof *fake);
  assert(fake != NULL);
  fake->rc = 1;
  fake->stream = stream;
  ScrDyn *handle = scr_dyn_new_handle(fake, SCR_DYNH_DGRAM_SOCKET);
  fake_release(fake); /* the box's reference is the one that owns the handle */
  expect_stream_receiver(is_paused, handle, "isPaused on a stream handle");
  scr_dyn_release(handle);

  ScrDyn *dispose_key = scr_dyn_async_dispose_symbol_value();
  assert(dispose_key != NULL);
  ScrDyn *dispose = scr_dyn_symbol_key_get(prototype, dispose_key, false);
  assert(dispose != NULL && dispose->kind == SCR_DYN_FUNC);
  ScrDyn *borrowed = scr_dyn_new_obj();
  expect_rejected_disposal(dispose, borrowed);
  scr_dyn_release(borrowed);
  scr_dyn_release(dispose);

  scr_dyn_release(prototype);
  scr_dyn_release(view);
  scr_stream_release(stream);

  if (failures != 0) {
    printf("%d failure(s)\n", failures);
    return 1;
  }
  printf("a borrowed stream prototype method on a non-stream receiver answers Node's TypeError\n");
  return 0;
}
