#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void scr_ws_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

static void scr_ws_response_error(const char *text, size_t len) {
  scr_throw_error_msg_code(SCR_ERR_TYPE, text, len, "ERR_WEBASSEMBLY_RESPONSE");
}

/* The MIME type the response carries, in the message Node builds from the
 * value its `headers.get('Content-Type')` answered. */
static bool scr_ws_mime_error(const ScrDyn *value) {
  ScrStr *mime = scr_dyn_string_coerce(value);
  if (!mime) return false;
  ScrJsonBuf text;
  scr_jb_init(&text);
  scr_jb_puts(&text, "WebAssembly response has unsupported MIME type '");
  scr_jb_put_str(&text, mime);
  scr_jb_puts(&text, "'");
  ScrStr *message = scr_jb_finish(&text);
  scr_ws_response_error(message->data, message->len);
  scr_str_release(message);
  scr_str_release(mime);
  return false;
}

/* Whether `response` may be streamed, throwing Node's error for one that may
 * not: not a Response, the wrong MIME type, a status outside 200-299, or a
 * body another reader has already used or locked. Each read keeps the
 * exception its getter throws, as Node's own reads propagate them. */
static bool scr_ws_accept_response(const ScrDyn *response) {
  if (response->kind != SCR_DYN_HANDLE || response->v.handle.tag != SCR_DYNH_FETCH_RESPONSE) {
    scr_dyn_arg_type_fail("source", "an instance of Response or an Promise resolving to Response",
                          response);
    return false;
  }
  ScrDyn *headers = scr_fetch_response_member((ScrDyn *)response, "headers", 7);
  if (!headers || scr_exc_pending()) {
    scr_dyn_release(headers);
    return false;
  }
  ScrStr *name = scr_str_new("Content-Type", 12);
  ScrDyn *value = scr_fetch_headers_get_str(headers, name);
  scr_str_release(name);
  scr_dyn_release(headers);
  if (!value || scr_exc_pending()) {
    scr_dyn_release(value);
    return false;
  }
  bool wasm = value->kind == SCR_DYN_STR && value->v.str->len == 16 &&
              memcmp(value->v.str->data, "application/wasm", 16) == 0;
  if (!wasm) {
    bool reported = scr_ws_mime_error(value);
    scr_dyn_release(value);
    return reported;
  }
  scr_dyn_release(value);
  ScrDyn *ok = scr_fetch_response_member((ScrDyn *)response, "ok", 2);
  if (!ok || scr_exc_pending()) {
    scr_dyn_release(ok);
    return false;
  }
  bool accepted = scr_dyn_truthy(ok);
  scr_dyn_release(ok);
  if (!accepted) {
    ScrDyn *status = scr_fetch_response_member((ScrDyn *)response, "status", 6);
    if (!status || scr_exc_pending()) {
      scr_dyn_release(status);
      return false;
    }
    ScrStr *text = scr_dyn_string_coerce(status);
    scr_dyn_release(status);
    if (!text) return false;
    ScrJsonBuf message;
    scr_jb_init(&message);
    scr_jb_puts(&message, "WebAssembly response has status code ");
    scr_jb_put_str(&message, text);
    ScrStr *whole = scr_jb_finish(&message);
    scr_ws_response_error(whole->data, whole->len);
    scr_str_release(whole);
    scr_str_release(text);
    return false;
  }
  ScrDyn *used = scr_fetch_response_member((ScrDyn *)response, "bodyUsed", 8);
  if (!used || scr_exc_pending()) {
    scr_dyn_release(used);
    return false;
  }
  bool unused = used->kind == SCR_DYN_BOOL && !used->v.b;
  scr_dyn_release(used);
  if (!unused) {
    static const char message[] = "WebAssembly response body has already been used";
    scr_ws_response_error(message, sizeof message - 1);
    return false;
  }
  if (scr_fetch_response_body_locked((ScrDyn *)response)) {
    static const char message[] = "Invalid state: ReadableStream is locked";
    scr_throw_error_msg_code(SCR_ERR_TYPE, message, sizeof message - 1, "ERR_INVALID_STATE");
    return false;
  }
  return true;
}

/* The state one streaming call settles: the promise it answered, the source
 * promise PromiseResolve made, and the import object of the streaming
 * instantiate form. */
typedef struct {
  ScrPromise *result;
  ScrPromise *source;
  ScrDyn *imports;
  bool instantiate;
} ScrWasmStream;

/* The largest module the build translated: the streaming body read bounds
 * itself by it, so a body that cannot match any translated module is
 * abandoned once it passes that size. */
static size_t scr_ws_module_bound(void) {
  size_t bound = 0;
  for (uint64_t i = 0; i < scr_wasm_registry.count; i++) {
    size_t length = (size_t)scr_wasm_registry.modules[i]->byte_length;
    if (length > bound) bound = length;
  }
  return bound;
}

/* The value the call's promise settles with, or NULL with the rejection
 * pending: the response checks, the bytes its body reads to, and the module
 * they were translated as (instantiated when the call asked for that). */
static ScrDyn *scr_ws_result(ScrWasmStream *job, const char *what) {
  ScrDyn *response = scr_await_dyn(job->source);
  if (!response) return NULL;
  if (!scr_ws_accept_response(response)) {
    scr_dyn_release(response);
    return NULL;
  }
  ScrPromise *collecting = scr_fetch_response_stream_bytes(response, scr_ws_module_bound());
  scr_dyn_release(response);
  ScrDyn *bytes = scr_await_dyn(collecting);
  scr_promise_release(collecting);
  if (!bytes) return NULL;
  if (bytes->kind == SCR_DYN_NULL) {
    scr_dyn_release(bytes);
    ScrBytes *none = scr_bytes_new(SCR_BYTES_U8, 0);
    bytes = scr_dyn_new_bytes(none);
    scr_bytes_release(none);
  }
  ScrDyn *module = scr_wasm_module_from_bytes(bytes, what);
  scr_dyn_release(bytes);
  if (!module || !job->instantiate) return module;
  return scr_wasm_instantiate_record(module, job->imports, "WebAssembly.instantiate()");
}

static void scr_ws_entry(ScrFiber *self, void *arg) {
  (void)self;
  ScrWasmStream *job = arg;
  const char *what = job->instantiate ? "WebAssembly.instantiateStreaming()"
                                      : "WebAssembly.compileStreaming()";
  ScrDyn *value = scr_ws_result(job, what);
  if (value) scr_promise_resolve_dyn(job->result, value);
  else scr_promise_reject_pending(job->result);
  scr_promise_release(job->result);
  scr_promise_release(job->source);
  scr_dyn_release(job->imports);
  free(job);
}

static ScrPromise *scr_ws_start(ScrDyn *source, ScrDyn *imports, bool instantiate) {
  ScrPromise *result = scr_promise_new();
  ScrWasmStream *job = malloc(sizeof *job);
  if (!job) scr_ws_oom();
  job->result = scr_promise_retain(result);
  job->source = scr_dyn_promise_resolve(source, NULL);
  job->imports = imports ? scr_dyn_retain(imports) : NULL;
  job->instantiate = instantiate;
  ScrPromise *entry = scr_async_spawn(scr_ws_entry, job);
  scr_promise_mark_handled(entry);
  scr_promise_release(entry);
  return result;
}

ScrPromise *scr_wasm_compile_streaming(ScrDyn *source) {
  return scr_ws_start(source, NULL, false);
}

ScrPromise *scr_wasm_instantiate_streaming(ScrDyn *source, ScrDyn *imports) {
  if (imports && imports->kind != SCR_DYN_UNDEF && !scr_wasm_is_object(imports)) {
    static const char message[] =
        "WebAssembly.instantiateStreaming(): Argument 1 must be an object";
    ScrPromise *rejected = scr_promise_new();
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    scr_promise_reject_pending(rejected);
    return rejected;
  }
  return scr_ws_start(source, imports, true);
}
