/* node:zlib's Brotli codec over the vendored brotli 1.2.0 (the version Node
 * v24.22.1 bundles, so compressed bytes match Node's). Node's
 * BrotliEncoderContext and BrotliDecoderContext (src/node_zlib.cc) plug into
 * scr_zlib.c's engine as a codec, so the one-shot, callback, promise and
 * stream forms run exactly as their zlib counterparts do. The option ladder
 * is lib/zlib.js's Brotli() followed by ZlibBase(). Linked only when the
 * program uses Brotli; scr_brotli_install, which %main calls first,
 * connects it to scr_zlib.c. */
#include "scr_runtime.h"

#include <brotli/decode.h>
#include <brotli/encode.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { SCR_BROTLI_DECODE = 8, SCR_BROTLI_ENCODE = 9 };
/* kMaxBrotliParam + 1: the largest BROTLI_PARAM_* value is
 * BROTLI_PARAM_NDIRECT (8). An unset slot holds 0xFFFFFFFF, as Node's
 * Uint32Array filled with -1 does. */
#define SCR_BROTLI_PARAMS 9
#define SCR_BROTLI_UNSET 0xFFFFFFFFu

typedef struct {
  bool encode;
  BrotliEncoderState *enc;
  BrotliEncoderPreparedDictionary *prepared;
  BrotliDecoderState *dec;
  /* The dictionary stays alive while the encoder's prepared dictionary or
   * the decoder holds it. */
  unsigned char *dict;
  size_t dict_len;
  int flush;
  bool enc_ok;
  BrotliDecoderResult dec_result;
  BrotliDecoderErrorCode dec_error;
  char dec_code[64];
} ScrBrotli;

static void scr_brotli_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

static bool scr_brotli_fail(ScrZlibError *out, const char *message, const char *code, int err) {
  out->message = message;
  out->code = code;
  out->err = err;
  return true;
}

static void scr_brotli_close(ScrBrotli *b) {
  if (b->enc) BrotliEncoderDestroyInstance(b->enc);
  if (b->prepared) BrotliEncoderDestroyPreparedDictionary(b->prepared);
  if (b->dec) BrotliDecoderDestroyInstance(b->dec);
  b->enc = NULL;
  b->prepared = NULL;
  b->dec = NULL;
}

/* Init(dictionary): a fresh instance with the dictionary attached. As in
 * Node, the decoder's last error survives a re-initialization. True with
 * *out filled on failure. */
static bool scr_brotli_init(ScrBrotli *b, ScrZlibError *out) {
  scr_brotli_close(b);
  if (b->encode) {
    b->enc = BrotliEncoderCreateInstance(NULL, NULL, NULL);
    b->enc_ok = false;
    if (!b->enc) return scr_brotli_fail(out, "Could not initialize Brotli instance", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
    if (b->dict_len == 0) return false;
    b->prepared = BrotliEncoderPrepareDictionary(BROTLI_SHARED_DICTIONARY_RAW, b->dict_len, b->dict, BROTLI_MAX_QUALITY,
                                                 NULL, NULL, NULL);
    if (!b->prepared) return scr_brotli_fail(out, "Failed to prepare brotli dictionary", "ERR_ZLIB_DICTIONARY_LOAD_FAILED", -1);
    if (!BrotliEncoderAttachPreparedDictionary(b->enc, b->prepared))
      return scr_brotli_fail(out, "Failed to attach brotli dictionary", "ERR_ZLIB_DICTIONARY_LOAD_FAILED", -1);
    return false;
  }
  b->dec = BrotliDecoderCreateInstance(NULL, NULL, NULL);
  if (!b->dec) return scr_brotli_fail(out, "Could not initialize Brotli instance", "ERR_ZLIB_INITIALIZATION_FAILED", -1);
  if (b->dict_len != 0 && !BrotliDecoderAttachDictionary(b->dec, BROTLI_SHARED_DICTIONARY_RAW, b->dict_len, b->dict))
    return scr_brotli_fail(out, "Failed to attach brotli dictionary", "ERR_ZLIB_DICTIONARY_LOAD_FAILED", -1);
  return false;
}

static void scr_brotli_free(void *state) {
  ScrBrotli *b = state;
  if (!b) return;
  scr_brotli_close(b);
  free(b->dict);
  free(b);
}

/* DoThreadPoolWork: runs on a worker thread and touches only the state. */
static void scr_brotli_work(void *state, int flush, const unsigned char *in, uint32_t in_len, unsigned char *out,
                            uint32_t out_len, uint32_t *avail_in, uint32_t *avail_out) {
  ScrBrotli *b = state;
  size_t in_left = in_len, out_left = out_len;
  const uint8_t *next_in = in;
  uint8_t *next_out = out;
  b->flush = flush;
  if (b->encode) {
    b->enc_ok = BrotliEncoderCompressStream(b->enc, (BrotliEncoderOperation)flush, &in_left, &next_in, &out_left,
                                            &next_out, NULL) != BROTLI_FALSE;
  } else {
    b->dec_result = BrotliDecoderDecompressStream(b->dec, &in_left, &next_in, &out_left, &next_out, NULL);
    if (b->dec_result == BROTLI_DECODER_RESULT_ERROR) {
      b->dec_error = BrotliDecoderGetErrorCode(b->dec);
      snprintf(b->dec_code, sizeof b->dec_code, "ERR_%s", BrotliDecoderErrorString(b->dec_error));
    }
  }
  *avail_in = (uint32_t)in_left;
  *avail_out = (uint32_t)out_left;
}

/* GetErrorInfo. */
static bool scr_brotli_error(const void *state, ScrZlibError *out) {
  const ScrBrotli *b = state;
  if (b->encode) {
    if (!b->enc_ok) return scr_brotli_fail(out, "Compression failed", "ERR_BROTLI_COMPRESSION_FAILED", -1);
    return false;
  }
  if (b->dec_error != BROTLI_DECODER_NO_ERROR)
    return scr_brotli_fail(out, "Decompression failed", b->dec_code, (int)b->dec_error);
  /* zlib's answer for a truncated stream; Brotli has no code of its own. */
  if (b->flush == BROTLI_OPERATION_FINISH && b->dec_result == BROTLI_DECODER_RESULT_NEEDS_MORE_INPUT)
    return scr_brotli_fail(out, "unexpected end of file", "Z_BUF_ERROR", -5);
  return false;
}

/* ResetStream is Init() without a dictionary: as in Node, the reset
 * instance drops the dictionary and the parameters. */
static bool scr_brotli_reset(void *state, ScrZlibError *out) {
  ScrBrotli *b = state;
  free(b->dict);
  b->dict = NULL;
  b->dict_len = 0;
  return scr_brotli_init(b, out);
}

static const ScrZlibCodec scr_brotli_codec = {
    scr_brotli_work,
    scr_brotli_error,
    scr_brotli_reset,
    scr_brotli_free,
};

/* ── lib/zlib.js Brotli() ──────────────────────────────────────────── */

/* `opts.params` and `opts.dictionary` are ordinary property reads: a getter
 * runs with the option object as `this`, a member inherited from the
 * prototype answers, and a missing one reads undefined. *out is +1 (the
 * undefined value when absent); false means a getter threw and its exception
 * is pending. NULL opts reads nothing, as Node's `if (opts)` does. */
static bool scr_brotli_option(const ScrDyn *opts, const char *key, size_t key_len, ScrDyn **out) {
  *out = opts == NULL ? NULL : scr_dyn_option_read(opts, key, key_len);
  return opts == NULL || *out != NULL;
}

/* Uint32Array element assignment: ToUint32 of a number or boolean. */
static uint32_t scr_brotli_uint32(const ScrDyn *v) {
  if (v->kind == SCR_DYN_BOOL) return v->v.b ? 1 : 0;
  double d = v->v.num;
  if (!isfinite(d)) return 0;
  double m = fmod(trunc(d), 4294967296.0);
  if (m < 0) m += 4294967296.0;
  return (uint32_t)m;
}

/* ERR_BROTLI_INVALID_PARAM: the whole key, then Node's text. */
static void scr_brotli_invalid_param(const ScrStr *key) {
  static const char suffix[] = " is not a valid Brotli parameter";
  size_t len = key->len + sizeof suffix - 1;
  char *message = malloc(len);
  if (!message) scr_brotli_oom();
  memcpy(message, key->data, key->len);
  memcpy(message + key->len, suffix, sizeof suffix - 1);
  scr_throw_error_msg_code(SCR_ERR_RANGE, message, len, "ERR_BROTLI_INVALID_PARAM");
  free(message);
}

/* `opts.params[key]`, the element read Node's loop performs at that key: a
 * string answers its UTF-16 code unit when the key is the canonical index
 * (Object.keys of a string names its indices, but a getter may hand back a
 * string after an object whose key was `"00"`, which no string element
 * answers), a typed array its element, and every other value the ordinary
 * member read, so a getter runs and a Proxy's get trap answers. +1, or NULL
 * with the exception pending. */
static ScrDyn *scr_brotli_param_value(const ScrDyn *params, const ScrStr *key, double index) {
  /* The key named a parameter (0..8), so its canonical spelling is one digit. */
  if (params->kind == SCR_DYN_STR && key->len == 1) {
    ScrDyn *unit = scr_dyn_string_index_get(params, index);
    return unit ? unit : scr_dyn_retain(scr_dyn_undefined());
  }
  if (params->kind == SCR_DYN_BYTES) return scr_dyn_bytes_key_get(params, key);
  return scr_dyn_option_read(params, key->data, key->len);
}

/* Node's member read on a nullish base: TypeError "Cannot read properties
 * of null (reading '<key>')". */
static void scr_brotli_nullish_read(const ScrDyn *base, const ScrStr *key) {
  static const char head[] = "Cannot read properties of ";
  static const char mid[] = " (reading '";
  const char *kind = base->kind == SCR_DYN_NULL ? "null" : "undefined";
  size_t kind_len = strlen(kind);
  size_t len = sizeof head - 1 + kind_len + sizeof mid - 1 + key->len + 2;
  char *message = malloc(len);
  if (!message) scr_brotli_oom();
  char *at = message;
  memcpy(at, head, sizeof head - 1);
  at += sizeof head - 1;
  memcpy(at, kind, kind_len);
  at += kind_len;
  memcpy(at, mid, sizeof mid - 1);
  at += sizeof mid - 1;
  memcpy(at, key->data, key->len);
  at += key->len;
  memcpy(at, "')", 2);
  scr_throw_error_msg(SCR_ERR_TYPE, message, len);
  free(message);
}

/* A fresh `opts.params[key]`: `opts.params` is read again and indexed with
 * the original key. The index is not optional, so a nullish `opts.params`
 * throws Node's property-read TypeError instead of reading undefined. +1, or
 * NULL with the exception pending. */
static ScrDyn *scr_brotli_param_reread(const ScrDyn *opts, const ScrStr *key, double index) {
  ScrDyn *params = scr_dyn_option_read(opts, "params", sizeof "params" - 1);
  if (params == NULL) return NULL;
  ScrDyn *value = NULL;
  if (params->kind == SCR_DYN_UNDEF || params->kind == SCR_DYN_NULL)
    scr_brotli_nullish_read(params, key);
  else
    value = scr_brotli_param_value(params, key, index);
  scr_dyn_release(params);
  return value;
}

/* `opts.params`, read at every point lib/zlib.js Brotli() reads it: once for
 * the `if (opts?.params)` truthiness check, once as the Object.keys
 * argument, and once per `opts.params[key]` (and again for the value a type
 * error names). Each read is a fresh ordinary property read, so a getter
 * runs once per observation and its throw lands where Node's does. Every key
 * Object.keys visits must name a parameter (0..8) once, and each value must
 * be a number or boolean. */
static bool scr_brotli_params(const ScrDyn *opts, uint32_t values[SCR_BROTLI_PARAMS]) {
  for (size_t i = 0; i < SCR_BROTLI_PARAMS; i++) values[i] = SCR_BROTLI_UNSET;
  if (opts == NULL) return true;
  ScrDyn *gate = scr_dyn_option_read(opts, "params", sizeof "params" - 1);
  if (gate == NULL) return false;
  bool named = scr_dyn_truthy(gate);
  scr_dyn_release(gate);
  if (!named) return true;
  ScrDyn *params = scr_dyn_option_read(opts, "params", sizeof "params" - 1);
  if (params == NULL) return false;
  ScrDyn *keys = scr_dyn_obj_keys(params);
  scr_dyn_release(params);
  if (keys == NULL) return false;
  bool ok = keys->kind == SCR_DYN_ARR;
  size_t count = ok ? keys->v.arr.len : 0;
  for (size_t i = 0; ok && i < count; i++) {
    const ScrDyn *key = keys->v.arr.items[i];
    if (key->kind != SCR_DYN_STR) continue;
    double index = NAN;
    if (!scr_dyn_number_coerce_js(key, &index) || isnan(index) || index < 0 ||
        index > SCR_BROTLI_PARAMS - 1 || trunc(index) != index ||
        values[(int)index] != SCR_BROTLI_UNSET) {
      scr_brotli_invalid_param(key->v.str);
      ok = false;
      break;
    }
    ScrDyn *value = scr_brotli_param_reread(opts, key->v.str, index);
    if (value == NULL) {
      ok = false;
      break;
    }
    if (value->kind != SCR_DYN_NUM && value->kind != SCR_DYN_BOOL) {
      /* ERR_INVALID_ARG_TYPE names a fresh `opts.params[key]`: when that read
       * throws, its exception replaces the type error, as in Node. */
      ScrDyn *shown = scr_brotli_param_reread(opts, key->v.str, index);
      if (shown != NULL) {
        scr_dyn_prop_type_fail("options.params[key]", "of type number", shown);
        scr_dyn_release(shown);
      }
      scr_dyn_release(value);
      ok = false;
      break;
    }
    values[(int)index] = scr_brotli_uint32(value);
    scr_dyn_release(value);
  }
  scr_dyn_release(keys);
  return ok;
}

/* opts.dictionary: an ArrayBufferView, or an ArrayBuffer read as a Buffer.
 * A copy (or NULL for none) in *dict. */
static bool scr_brotli_dictionary(const ScrDyn *d, unsigned char **dict, size_t *dict_len) {
  *dict = NULL;
  *dict_len = 0;
  if (d == NULL || d->kind == SCR_DYN_UNDEF) return true;
  ScrBytes *bytes = NULL;
  if (d->kind == SCR_DYN_BYTES) {
    bytes = scr_bytes_raw_view(d->v.bytes);
  } else if (scr_buffer_storage_is(d)) {
    bytes = scr_array_buffer_view(SCR_BYTES_U8, (ScrDyn *)d, scr_dyn_undefined(), scr_dyn_undefined());
    if (!bytes) return false;
  } else {
    scr_dyn_prop_type_fail("options.dictionary", "an instance of Buffer, TypedArray, DataView, or ArrayBuffer", d);
    return false;
  }
  if (bytes->len) {
    *dict = malloc(bytes->len);
    if (!*dict) scr_brotli_oom();
    memcpy(*dict, bytes->data, bytes->len);
    *dict_len = bytes->len;
  }
  scr_bytes_release(bytes);
  return true;
}

static void scr_brotli_init_failed(void) {
  static const char message[] = "Initialization failed";
  scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "ERR_ZLIB_INITIALIZATION_FAILED");
}

static bool scr_brotli_options_object(int mode, const ScrDyn *opts, ScrZlibOptions *out) {
  memset(out, 0, sizeof *out);
  out->chunk_size = 16384;
  out->flush = BROTLI_OPERATION_PROCESS;
  out->finish_flush = BROTLI_OPERATION_FINISH;
  out->max_output = 9007199254740991.0;
  uint32_t params[SCR_BROTLI_PARAMS];
  if (!scr_brotli_params(opts, params)) return false;
  unsigned char *dict;
  size_t dict_len;
  ScrDyn *dictionary_value = NULL;
  if (!scr_brotli_option(opts, "dictionary", sizeof "dictionary" - 1, &dictionary_value)) return false;
  bool dict_ok = scr_brotli_dictionary(dictionary_value, &dict, &dict_len);
  scr_dyn_release(dictionary_value);
  if (!dict_ok) return false;
  ScrBrotli *b = calloc(1, sizeof *b);
  if (!b) scr_brotli_oom();
  b->encode = mode == SCR_BROTLI_ENCODE;
  b->dict = dict;
  b->dict_len = dict_len;
  ScrZlibError err;
  bool failed = scr_brotli_init(b, &err);
  for (int i = 0; !failed && i < SCR_BROTLI_PARAMS; i++) {
    if (params[i] == SCR_BROTLI_UNSET) continue;
    failed = b->encode ? !BrotliEncoderSetParameter(b->enc, (BrotliEncoderParameter)i, params[i])
                       : !BrotliDecoderSetParameter(b->dec, (BrotliDecoderParameter)i, params[i]);
  }
  if (failed) {
    scr_brotli_free(b);
    scr_brotli_init_failed();
    return false;
  }
  out->codec_state = b;
  out->codec_state_free = scr_brotli_free;
  /* ZlibBase's `if (opts)`: a falsy value reads no more options. A getter
   * read above can adopt the option bag in place as a typed reference
   * (scr_dyn_decl_become), whose members the base parser's own-member read
   * does not answer; hand it the bag's current representation instead. */
  if (opts == NULL || !scr_dyn_truthy(opts)) return true;
  const ScrDyn *base = opts;
  ScrDyn *view = NULL;
  if (opts->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize(opts);
    if (view == NULL || scr_exc_pending()) {
      scr_dyn_release(view);
      scr_zlib_options_drop(out);
      return false;
    }
    base = view;
  }
  bool ok = scr_zlib_base_options(base, BROTLI_OPERATION_EMIT_METADATA, out);
  scr_dyn_release(view);
  return ok;
}

/* A typed options object is read through its materialized view. */
static bool scr_brotli_options(int mode, const ScrDyn *opts, ScrZlibOptions *out) {
  if (opts == NULL || opts->kind != SCR_DYN_TYPED_REF) return scr_brotli_options_object(mode, opts, out);
  ScrDyn *view = scr_dyn_typed_ref_materialize(opts);
  bool ok = false;
  if (scr_exc_pending()) memset(out, 0, sizeof *out);
  else ok = scr_brotli_options_object(mode, view, out);
  scr_dyn_release(view);
  return ok;
}

/* Moves the prepared instance out of the options. */
static ScrZlibEngine *scr_brotli_engine(int mode, ScrZlibOptions *o) {
  ScrBrotli *b = o->codec_state;
  o->codec_state = NULL;
  return scr_zlib_engine_codec(mode, &scr_brotli_codec, b, o->reject_garbage);
}

static const ScrZlibCodecHooks scr_brotli_hooks = {scr_brotli_options, scr_brotli_engine};

void scr_brotli_install(void) {
  scr_zlib_brotli_hooks = &scr_brotli_hooks;
}

ScrZlibEngine *scr_brotli_web_engine(bool decompressing) {
  scr_brotli_install(); /* the codec hooks the engine path relies on */
  int mode = decompressing ? SCR_BROTLI_DECODE : SCR_BROTLI_ENCODE;
  ScrZlibOptions o;
  if (!scr_brotli_options_object(mode, NULL, &o)) scr_trap("scriptc: brotli setup failed\n");
  return scr_brotli_engine(mode, &o);
}
