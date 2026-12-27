/* ZlibBase's conditional options copy and the zlib stream option guard.
 *
 * Node v24.22's ZlibBase reads `encoding`, `objectMode` and
 * `writableObjectMode`, and when one of them is truthy it copies the bag and
 * clears them before handing `{ autoDestroy: true, ...opts }` to Transform. It
 * never reads `decodeStrings` there and never rewrites it: a zlib stream built
 * with `decodeStrings: false` keeps string chunks as strings, and the first
 * string write reaches the native zlib handle as something other than a
 * Buffer, which aborts the process. The runtime has no lowering for that
 * write, so the zlib stream's option guard refuses the option, and it can
 * only do that while the copy leaves `decodeStrings` in the Transform options.
 *
 * The fixture pins both halves:
 *   - `decodeStrings` is read only as an own enumerable member of the
 *     `{ autoDestroy: true, ...opts }` spread, exactly once, and never as one
 *     of the condition's loads: an own accessor counts its reads, and a
 *     non-enumerable one is not read at all.
 *   - a stream built with an enumerable `decodeStrings: false` is refused
 *     with SC2020, including when a truthy `encoding` takes the copy path,
 *     while a stream without it is built.
 *
 * Later v24 patch releases add `decodeStrings === false` to the condition and
 * force the copy's `decodeStrings` to true, which turns the aborting string
 * write into a plain compression and runs the getter a second time; the
 * pinned release is the oracle for these counts. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

/* One line per case: what the case observed. */
static void check(const char *label, const char *detail, int ok) {
  if (!ok) failures++;
  printf("%s %s %s\n", label, ok ? "ok" : "FAILED", detail);
}

static ScrDyn *function_value(ScrDynThunk thunk, const char *name) {
  ScrClosure *closure = scr_closure_new(NULL, 0);
  return scr_dyn_new_func(closure, thunk, 1, "native:test", name);
}

static ScrDyn *text_value(const char *text) {
  ScrStr *string = scr_str_new(text, strlen(text));
  ScrDyn *value = scr_dyn_new_str(string);
  scr_str_release(string);
  return value;
}

/* ── the decodeStrings accessor ─────────────────────────────────────── */

static int decode_reads;
static int decode_answer;

static ScrDyn *decode_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  decode_reads++;
  return scr_dyn_new_bool(decode_answer != 0);
}

/* A fresh options bag holding an own accessor `decodeStrings`, enumerable
 * unless asked otherwise (Object.defineProperty's default), plus `encoding`
 * when given. */
static ScrDyn *accessor_bag(bool enumerable, const char *encoding) {
  ScrDyn *bag = scr_dyn_new_obj();
  if (enumerable) {
    scr_dyn_obj_set_accessor(bag, "decodeStrings", 13,
                             function_value(decode_getter, "decodeStrings"), NULL);
  } else {
    ScrDyn *descriptor = scr_dyn_new_obj();
    scr_dyn_obj_set(descriptor, "get", 3, function_value(decode_getter, "decodeStrings"));
    scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(false));
    ScrDyn *key = text_value("decodeStrings");
    ScrDyn *defined = scr_dyn_define_property(bag, key, descriptor);
    scr_dyn_release(defined);
    scr_dyn_release(key);
    scr_dyn_release(descriptor);
  }
  if (encoding != NULL) scr_dyn_obj_set(bag, "encoding", 8, text_value(encoding));
  return bag;
}

/* A fresh options bag holding an own data property `decodeStrings`, plus
 * `encoding` when given. */
static ScrDyn *data_bag(bool decode_strings, const char *encoding) {
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_obj_set(bag, "decodeStrings", 13, scr_dyn_new_bool(decode_strings));
  if (encoding != NULL) scr_dyn_obj_set(bag, "encoding", 8, text_value(encoding));
  return bag;
}

/* ── building one stream ───────────────────────────────────────────── */

typedef struct {
  bool built;
  char code[32];
  char message[192];
} Outcome;

/* Reads an own string member of `error` into `out`. */
static void read_member(const ScrDyn *error, const char *key, char *out, size_t size) {
  ScrDyn *value = scr_dyn_obj_read(error, key, strlen(key));
  if (value != NULL && value->kind == SCR_DYN_STR && value->v.str->len < size) {
    memcpy(out, value->v.str->data, value->v.str->len);
    out[value->v.str->len] = 0;
  }
  scr_dyn_release(value);
}

/* Builds a Deflate stream over `opts` and records what happened: a stream
 * that was built and released here, or the pending error's code and message.
 * The bag is borrowed. */
static void build_deflate(ScrDyn *opts, Outcome *out) {
  memset(out, 0, sizeof *out);
  ScrStream *stream = scr_zlib_stream_new(SCR_Z_DEFLATE, opts);
  if (stream != NULL) {
    out->built = true;
    scr_stream_release(stream);
    return;
  }
  if (!scr_exc_pending()) {
    snprintf(out->code, sizeof out->code, "no-exception");
    return;
  }
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  if (error != NULL) {
    read_member(error, "code", out->code, sizeof out->code);
    read_member(error, "message", out->message, sizeof out->message);
    scr_dyn_release(error);
  }
  scr_caught_release(caught);
}

static const char REFUSAL[] =
    "decodeStrings: false is not supported yet (chunks always decode to Buffers)";

/* An own enumerable data property false: the spread copies it into the
 * Transform options and the guard refuses it. */
static void data_false_case(void) {
  decode_reads = 0;
  ScrDyn *bag = data_bag(false, NULL);
  Outcome out;
  build_deflate(bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "built=%d code=%s message=%s", out.built,
           out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("data-false", detail,
        !out.built && strcmp(out.code, "SC2020") == 0 && strcmp(out.message, REFUSAL) == 0);
  scr_dyn_release(bag);
}

/* A truthy `encoding` takes the copy path; the copy leaves decodeStrings
 * alone, so the guard still refuses it. */
static void encoding_copy_case(void) {
  decode_reads = 0;
  ScrDyn *bag = data_bag(false, "utf8");
  Outcome out;
  build_deflate(bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "built=%d code=%s message=%s", out.built,
           out.code[0] ? out.code : "-", out.message[0] ? out.message : "-");
  check("encoding-copy", detail,
        !out.built && strcmp(out.code, "SC2020") == 0 && strcmp(out.message, REFUSAL) == 0);
  scr_dyn_release(bag);
}

/* An enumerable accessor answering false: the spread reads it once (Node's
 * `{ autoDestroy: true, ...opts }`), and the value it answered is refused. */
static void enumerable_accessor_case(void) {
  decode_reads = 0;
  decode_answer = 0;
  ScrDyn *bag = accessor_bag(true, NULL);
  Outcome out;
  build_deflate(bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "reads=%d built=%d code=%s", decode_reads, out.built,
           out.code[0] ? out.code : "-");
  check("enumerable-accessor", detail,
        decode_reads == 1 && !out.built && strcmp(out.code, "SC2020") == 0);
  scr_dyn_release(bag);
}

/* The same accessor answering true: read once, the stream is built. */
static void accessor_true_case(void) {
  decode_reads = 0;
  decode_answer = 1;
  ScrDyn *bag = accessor_bag(true, NULL);
  Outcome out;
  build_deflate(bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "reads=%d built=%d code=%s", decode_reads, out.built,
           out.code[0] ? out.code : "-");
  check("accessor-true", detail, decode_reads == 1 && out.built && out.code[0] == 0);
  scr_dyn_release(bag);
}

/* A non-enumerable accessor is not an own enumerable member of the spread and
 * no condition load reads it: Node runs the getter zero times, and the stream
 * is built in byte mode. */
static void non_enumerable_accessor_case(void) {
  decode_reads = 0;
  decode_answer = 0;
  ScrDyn *bag = accessor_bag(false, NULL);
  Outcome out;
  build_deflate(bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "reads=%d built=%d code=%s", decode_reads, out.built,
           out.code[0] ? out.code : "-");
  check("non-enumerable-accessor", detail, decode_reads == 0 && out.built && out.code[0] == 0);
  scr_dyn_release(bag);
}

/* decodeStrings: true is what the stream does anyway. */
static void data_true_case(void) {
  decode_reads = 0;
  ScrDyn *bag = data_bag(true, NULL);
  Outcome out;
  build_deflate(bag, &out);
  char detail[256];
  snprintf(detail, sizeof detail, "built=%d code=%s", out.built, out.code[0] ? out.code : "-");
  check("data-true", detail, out.built && out.code[0] == 0);
  scr_dyn_release(bag);
}

int main(void) {
  data_false_case();
  encoding_copy_case();
  enumerable_accessor_case();
  accessor_true_case();
  non_enumerable_accessor_case();
  data_true_case();
  if (failures != 0) {
    printf("%d case(s) failed\n", failures);
    return 1;
  }
  printf("zlib decodeStrings option checks passed\n");
  return 0;
}
