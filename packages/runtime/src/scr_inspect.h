/* scriptc runtime — util.inspect (scr_inspect.c). Included by scr_runtime.h,
 * which says where new declarations go. */
#ifndef SCR_INSPECT_H
#define SCR_INSPECT_H

#include "scr_bytes.h"
#include "scr_bigint.h"

/* Installs the assert.ifError inspection table (scr_optional.h): the
 * compiler emits this call from main() and the library initializer only for
 * a program that can render a non-Error value through assert.ifError. */
void scr_inspect_install(void);

/* ── util.inspect (scr_inspect.c — linked ONLY when the program calls
 * util.inspect/format; see native-toolchain.ts) ─────────────────────────────────────
 * The runtime half of the static inspect rendering: the compiler
 * synthesizes one traversal helper per static type; these entries own
 * Node's exact scalar formatting and the layout engine (frames,
 * break-length, grid grouping) for the DEFAULT options. All arguments
 * BORROWED; ScrStr results +1. Nothing here throws.
 *
 * The frame protocol, mirroring Node's formatRaw: a non-empty composite
 * calls begin(recurse+1) (indentation +2, currentDepth), renders each
 * child to a string and entry()s it (is_num drives the grid's
 * padStart/padEnd order), then end(base, brace0, brace1, recurse+1,
 * array_extras, trailing_more) reduces to one string at the parent
 * indentation. Empty composites and depth placeholders never touch the
 * stack (the frontend emits their literals directly). */
ScrStr *scr_insp_f64(double x);   /* JS ToString, except -0 → "-0" */
/* formatBigInt: the decimal digits and the trailing n (+1). */
ScrStr *scr_insp_bigint(ScrBigInt *value);
/* ctx.numericSeparator for the renders that follow; answers the previous
 * value so a wrapper can restore it. */
bool scr_insp_numeric_separator(bool enabled);
/* ctx.maxStringLength for the renders that follow; answers the previous
 * value so a wrapper can restore it. */
double scr_insp_max_string_length(double value);
ScrStr *scr_insp_str(ScrStr *s);  /* the quoting ladder + line splitting */
ScrStr *scr_insp_regex(ScrRegex *re);  /* /source/flags */
/* A Date (its time value): toISOString(), or "Invalid Date" for NaN (+1). */
ScrStr *scr_insp_date(double ms);
ScrStr *scr_insp_buffer(ScrBytes *b);  /* <Buffer aa bb ...>, 50-byte cap */
/* An error in Node's formatError form: its stack (the "Name: message"
 * heading and the frames under it), bracketed as [Name: message] / [Name]
 * when the stack carries no frame line or is empty, then its own
 * properties through its checked-dynamic node — a stamped code slot is the
 * one extra property ({ code: 'X' }) — and [Name] beyond depth when a
 * code makes it composite. */
ScrStr *scr_insp_error(ScrError *e, double recurse, double depth);
/* A runtime error rendered through its checked-dynamic node (the cached
 * one, or one built from its fields), so Node's own properties follow the
 * stack. */
ScrStr *scr_insp_error_node(ScrError *e, double recurse, double depth);
bool scr_insp_error_bag_has_properties(ScrDyn *bag);
bool scr_insp_error_has_cause(ScrError *e);
ScrStr *scr_insp_error_cause(ScrError *e, double recurse, double depth);
/* The checked-dynamic tree: shape lives in the value, so the whole
 * traversal is here. dyn-boxed bytes render in the checked-dynamic tree's documented
 * Uint8Array identity. */
ScrStr *scr_insp_dyn(ScrDyn *d, double recurse, double depth);
ScrStr *scr_insp_promise_pending(ScrPromise *p, double recurse, double depth);
bool scr_insp_promise_blocks(ScrPromise *p, double recurse, double depth);
ScrStr *scr_insp_promise_blocked(ScrPromise *p, double recurse, double depth);
ScrStr *scr_insp_promise_fulfilled(ScrPromise *p, ScrStr *body, double recurse, double depth);
ScrStr *scr_insp_promise_rejected(ScrPromise *p, double recurse, double depth);
/* A numeric typed array that is not a Buffer: `Uint8Array(n) [ ... ]`,
 * `[Uint8Array]` past the depth limit. Borrows b; +1. */
ScrStr *scr_insp_typed_array(ScrBytes *b, double recurse, double depth);
/* A u8 byte view whose static type does not say which one it is (a union
 * arm, an element or field): a DataView, a Buffer (<Buffer ..>) or a
 * Uint8Array, by the view's own flags. */
ScrStr *scr_insp_bytes(ScrBytes *b, double recurse, double depth);
ScrStr *scr_insp_bytes_plain(ScrBytes *b, double recurse, double depth);
/* format's %s / rest-args twin: dyn strings pass verbatim. */
ScrStr *scr_insp_dyn_s(ScrDyn *d, double depth);
/* util.format over checked-dynamic arguments (formatWithOptionsInternal):
 * the options an inspect of each argument takes, and the API name the
 * SC2020 refusals name. These entries call program code, so they answer
 * NULL with the exception pending when it throws. */
typedef struct ScrInspFormatOptions {
  const char *surface;
  double depth; /* Infinity for null, undefined and NaN */
  /* The depth as the options gave it, which custom inspect functions
   * receive when the depth is unbounded: 0 a number (depth_number,
   * Infinity or NaN), 1 null, 2 undefined. */
  int depth_kind;
  double depth_number;
  bool colors;
  bool show_hidden;
  /* Whether the render is util.format's %o, which the refusal of the
   * kinds whose hidden entries the walk does not render names. */
  bool hidden_spec;
  bool custom_inspect;
  double break_length;
  double compact; /* -1 for false */
  bool sorted;
  /* ctx.sorted when it is a comparator function (owned): the sort orders the
   * rendered entries by its answer instead of their text. */
  ScrDyn *sorted_comparator;
  /* The options' stylize callback (owned), installed for the renders that
   * follow: every styled leaf answers its call instead of the palette's
   * codes. Null when the options do not name one. */
  ScrDyn *stylize;
  double max_array_length; /* Infinity for null */
  bool numeric_separator;
  double max_string_length; /* Infinity for null */
  /* Whether an accessor property's getter runs: 0 the labels only,
   * 1 every getter, 2 the getters without a setter, 3 the getters with
   * one. */
  int getters;
  /* The options object, when it holds keys inspect does not read: custom
   * inspect functions receive them (borrowed; NULL otherwise). */
  const ScrDyn *user_options;
  /* The object user_options names when the options own it (a typed
   * record's view, or console.dir's spread of its option layers); released
   * with the options. NULL otherwise. */
  ScrDyn *user_options_owned;
} ScrInspFormatOptions;
void scr_insp_format_defaults(ScrInspFormatOptions *o, const char *surface);
/* Reads inspect's options from an options object into o; false with the
 * SC2020 refusal pending for values that have no lowering. */
bool scr_insp_format_read_options(const ScrDyn *options, ScrInspFormatOptions *o);
/* Releases the function values an options read retained; every caller of
 * scr_insp_format_read_options calls it once its renders are done. */
void scr_insp_format_options_release(ScrInspFormatOptions *o);
ScrStr *scr_insp_format(ScrDyn *const *args, size_t argc, const ScrInspFormatOptions *o);
/* new StringDecoder(encoding) for an encoding of any type: Node's
 * normalizeEncoding, ERR_UNKNOWN_ENCODING formatted with %s (+1 or NULL). */
ScrStr *scr_strdec_encoding_value(const ScrDyn *enc);
/* util.format(...pack) and util.formatWithOptions(options, ...pack) over a
 * dyn array of the arguments (+1). */
ScrStr *scr_insp_format_pack(ScrDyn *pack);
/* The same over a private copy of the pack's elements: a published console
 * argument array can be retained by a subscriber and mutated from a value's
 * toString or inspect hook while the formatter runs, so the formatter must
 * not borrow that array's element vector. */
ScrStr *scr_insp_format_pack_snapshot(ScrDyn *pack);
/* util.format over a native list of checked values, the compiled calls'
 * held arguments (+1). */
struct ScrArr;
ScrStr *scr_insp_format_list(struct ScrArr *list);
/* scr_insp_format_list when every argument is a string, number, boolean,
 * null or undefined, without the checked-dynamic walk (+1). */
ScrStr *scr_insp_format_primitives(struct ScrArr *list);
ScrStr *scr_insp_format_with_options(ScrDyn *options, ScrDyn *pack);
/* util.inspect(value, options, depth, colors) over checked-dynamic
 * arguments with Node's legacy-argument rules; argc is the call's
 * argument count (+1, or NULL with the exception pending). */
ScrStr *scr_insp_inspect(ScrDyn *value, ScrDyn *options, ScrDyn *depth, ScrDyn *colors,
                         double argc);
/* scr_insp_inspect's answer as a checked-dynamic value: a stylize callback
 * that answers a non-string for a top-level primitive answers that value
 * itself, as Node's inspect returns it (+1, or NULL with the exception
 * pending). */
ScrDyn *scr_insp_inspect_value(ScrDyn *value, ScrDyn *options, ScrDyn *depth, ScrDyn *colors,
                               double argc);
/* console.dir(value[, options]) over a checked-dynamic value: inspect with
 * custom inspection off over the program's util.inspect.defaultOptions,
 * then the call's own options; argc is the call's argument count (+1, or
 * NULL with the exception pending). */
ScrStr *scr_insp_inspect_dir(ScrDyn *value, ScrDyn *options, double argc);
/* A Console instance's formatting: util.formatWithOptions over the
 * instance's inspectOptions with `surface`'s defaults, and an explicit
 * colors override (0 keeps the options' answer, 1 forces colors, 2 forces
 * none — the instance's colorMode decides unless inspectOptions.colors is
 * spelled). +1, or NULL with the exception pending. */
ScrStr *scr_insp_console_format(ScrDyn *pack, ScrDyn *inspect_options, const char *surface,
                                int colors_mode);
/* scr_insp_console_format over a call's argument list (a stored method's
 * arguments): util.formatWithOptions with the same options and colors
 * answer. +1, or NULL with the exception pending. */
ScrStr *scr_insp_console_format_argv(ScrDyn *const *args, size_t argc, ScrDyn *inspect_options,
                                     const char *surface, int colors_mode);
/* A Console instance's inspect (dir, dirxml): custom inspection off,
 * inspectOptions first, then the call's own options over it, with the same
 * colors override. +1, or NULL with the exception pending. */
ScrStr *scr_insp_console_inspect(ScrDyn *value, ScrDyn *inspect_options, ScrDyn *call_options,
                                 double argc, int colors_mode);
/* Whether a format string has a '%' before its last character, the only
 * strings whose substitutions can change the output. */
bool scr_insp_format_specifies(ScrStr *first);
bool scr_insp_format_specifies_dyn(ScrDyn *first);
/* Reads a styleType's SGR pair from inspect.colors and inspect.styles as
 * the program left them (scr_inspect.c's insp_style_pair). The inspect
 * value's creation stores it, so only a program that read util.inspect as
 * a value — the one that can have replaced either table — loads the live
 * tables; every other rendering uses the built-in codes. The slot has
 * external linkage so a static rendering's call stays indirect and its
 * object keeps no reference to the reader. NULL until then. */
extern SCR_TL bool (*scr_insp_style_pair_hook)(const char *type, size_t len, ScrStr **open,
                                               ScrStr **close);
/* Copies the values a program put on util.inspect.defaultOptions over the
 * built-in defaults (scr_inspect.c's insp_apply_default_options). The
 * defaults object's creation stores it, so only a program that read
 * defaultOptions — which is the only way its values can be there — loads
 * the object reader; every other rendering keeps the constants. As above,
 * the slot's external linkage keeps the call indirect. NULL until then. */
extern SCR_TL void (*scr_insp_apply_defaults_hook)(ScrInspFormatOptions *o);
/* format's %s over a dyn value: strings verbatim, numbers and bigints by
 * their formatNumber/formatBigInt spellings, an object whose toString the
 * program owns as String(value), and everything else inspected at depth 0
 * with compact 3 and no colors — the caller's depth is not used. */
ScrStr *scr_insp_dyn_format_s(ScrDyn *d, double depth);
ScrStr *scr_insp_dyn_hidden(ScrDyn *d, double depth); /* %o: showHidden */
/* A showHidden render for `surface`; custom < 0 keeps the caller's custom
 * inspection setting, 0 disables it (console.dir). */
ScrStr *scr_insp_dyn_hidden_as(ScrDyn *d, double depth, const char *surface, bool spec, int custom);
void scr_insp_begin(double recurse);
/* util.inspect's breakLength, compact (-1 for false), sorted and
 * maxArrayLength (Infinity for null) for the renders that follow; the
 * call site restores the defaults (80, 3, false, 100) afterwards. */
void scr_insp_layout(double break_length, double compact, bool sorted, double max_array_length);
/* The maxArrayLength the render in progress uses, read by the compiler's
 * array, Map and Set renderings. */
double scr_insp_max_array_length(void);
/* One already-rendered entry of the frame being built. A NULL entry is a
 * child render that failed (the exception is pending): it is not stored,
 * and the frame answers NULL from its own end, the failure walking up the
 * frame stack the same way. */
void scr_insp_entry(ScrStr *s, bool is_num);
/* Circular references, Node-exact (<ref *N> / [Circular *N]): the
 * compiler-emitted helpers over CYCLE-CAPABLE composites call circ_check
 * FIRST (a value already on the traversal stack answers its circular id,
 * assigned in discovery order — the caller renders scr_insp_circular and
 * descends no further), seen_push after begin, and ref_wrap around end's
 * result (pops the stack; scr_insp_end gives values in the circular map
 * the "<ref *N> " prefix). State resets at each top-level value's first frame
 * (scr_insp_begin(1)). ref_wrap BORROWS s and returns +1; a NULL s is a
 * frame whose render failed, which it answers as NULL. */
double scr_insp_circ_check(const void *v);
void scr_insp_seen_push(const void *v);
ScrStr *scr_insp_circular(double id);
ScrStr *scr_insp_ref_wrap(const void *v, ScrStr *s);
ScrStr *scr_insp_more_items(double remaining); /* "... N more items" */
/* bare-or-quoted property-name ladder; +1, or NULL for a NULL k (a key
 * whose own render failed; the exception is pending). */
ScrStr *scr_insp_key(ScrStr *k);
/* The property entry `key: value` (Node's formatProperty), with an object
 * property's width/newline rule under compact: true. Borrows both; +1, or
 * NULL when either is NULL (a failed child render). */
ScrStr *scr_insp_property(ScrStr *key, ScrStr *value, bool object_type);
/* Marks the next composite rendered as an object property's value, whose
 * frame indents one extra level under compact: true. */
void scr_insp_prop_child(bool object_type);
/* Closes the frame with its layout. NULL with the exception pending when the
 * frame holds a failed entry or a sorted comparator threw while it sorted;
 * the caller composes nothing and unwinds, and the render's boundary
 * (scr_insp_dyn, util.inspect) answers NULL for the same failure. */
ScrStr *scr_insp_end(ScrStr *base, ScrStr *b0, ScrStr *b1, double recurse,
                     bool array_extras, bool trailing_more);
/* A nested util.inspect inside a custom rendering (PerformanceEntry's):
 * begin sets a fresh inspect context aside the caller's; end restores it
 * and answers `prefix inner` with inner's newlines re-indented at the
 * caller's level (+1; borrows both, and a NULL inner answers NULL because
 * the nested render failed with the exception pending). */
void scr_insp_nested_begin(void);
ScrStr *scr_insp_nested_end(ScrStr *prefix, ScrStr *inner);
/* nested_end's restore without its text: the caller's context returns. */
void scr_insp_nested_restore(void);
/* ctx.customInspect for the renders that follow; answers the previous
 * value for the caller to restore. */
bool scr_insp_custom_inspect(bool enabled);
/* ctx.getters for the renders that follow (0 the labels only, 1 every
 * getter, 2 the getters without a setter, 3 the getters with one), the
 * value the interned per-type helpers read, and an invoked accessor's
 * result rendered by kind: `[Label: <primitive>]`, `[Label] <object>`.
 * +1 values; the setter answers the previous value for the caller to
 * restore, the result NULL with an exception pending. */
double scr_insp_getters(double value);
double scr_insp_getters_mode(void);
ScrStr *scr_insp_accessor_result(ScrDyn *value, ScrStr *label, double recurse, double depth);
/* Around a custom inspect function's call: begin gives the calls it makes
 * a fresh inspect context with the default options and answers a token;
 * end(token) restores the caller's, also after calls that threw. */
double scr_insp_custom_call_begin(void);
void scr_insp_custom_call_end(double token);
/* How the unbounded depth of the renders that follow was given, for custom
 * inspect functions: 0 Infinity, 1 null, 2 undefined. Answers the
 * previous kind for the caller to restore. */
double scr_insp_depth_kind(double kind);
/* A custom inspect function's string result re-indented at the current
 * level (+1; borrows text). */
ScrStr *scr_insp_custom_text(ScrStr *text);
/* The compiled [util.inspect.custom] calls: ctx.customInspect, the depth
 * argument at recursion `recurse` of `depth` and the options object (+1
 * dyn values; options NULL with an exception pending), util.inspect as a
 * function value (+1), whether a dyn result is the instance itself, and a
 * dyn result's rendering at the instance's level (+1). */
bool scr_insp_custom_enabled(void);
/* Registers a class's compiled custom inspect function under the type key
 * of its instances' typed refs: fn(self, depth, options, inspect) answers
 * the method's result (borrows both). */
void scr_insp_register_custom(ScrStr *type_key, ScrDyn *fn);
ScrDyn *scr_insp_custom_depth(double recurse, double depth);
ScrDyn *scr_insp_custom_options(double depth);
ScrDyn *scr_insp_inspect_function(void);
bool scr_insp_custom_is_self(ScrDyn *result, ScrDyn *self);
ScrStr *scr_insp_custom_result(ScrDyn *result, double recurse, double depth);
/* Mark the inspector's state before a top-level render, and return to the
 * mark when the render ends, normally or by an inspection refusal. */
void scr_insp_mark(void);
void scr_insp_unwind(void);

/* The buf.read* / buf.write* numeric families on u8 bytes, Node-exact:
 * boundsError's ladder (non-integer offset → 'It must be an integer', a
 * buffer shorter than the width → 'Attempt to access memory outside
 * buffer bounds', otherwise the '>= 0 and <= max' render — big Received
 * values carry Node's underscore separators) and checkInt's value gate
 * for the integer writes (range first, widths past 4 bytes in the
 * '2 ** N' form; NaN passes and writes zeros). All catchable. Fixed
 * widths take a kind + littleEndian flag; the variable-width family
 * (read/writeUIntLE-style) validates byteLength (1-6) first, then value
 * (writes), then offset. Writes return offset + width; float kinds skip
 * the value gate entirely (any double stores, f32 rounds to nearest). */
typedef enum {
  SCR_BN_U8,
  SCR_BN_I8,
  SCR_BN_U16,
  SCR_BN_I16,
  SCR_BN_U32,
  SCR_BN_I32,
  SCR_BN_F32,
  SCR_BN_F64,
} ScrBytesNumKind;
double scr_bytes_read_num(const ScrBytes *b, double offset, ScrBytesNumKind kind, bool le);
double scr_bytes_write_num(ScrBytes *b, double value, double offset, ScrBytesNumKind kind, bool le);
double scr_bytes_read_var(const ScrBytes *b, double offset, double byte_length, bool sign, bool le);
double scr_bytes_write_var(ScrBytes *b, double value, double offset, double byte_length, bool sign, bool le);
bool scr_bytes_read_u64_raw(const ScrBytes *b, double offset, bool le, uint64_t *out);
bool scr_bytes_write_u64_raw(ScrBytes *b, double offset, bool le, uint64_t value);
bool scr_dataview_read_u64_raw(const ScrBytes *b, double offset, bool le, uint64_t *out);
bool scr_dataview_write_u64_raw(ScrBytes *b, double offset, bool le, uint64_t value);

/* fs.readFileSync(path) [no encoding] / writeFileSync(path, buf) — the
 * Buffer forms of scr_lib.c's utf8 pair, byte-exact and NUL-safe.
 * Failures THROW catchably (scr_fs_throw, Node-shaped messages). */
ScrBytes *scr_fs_read_file_bytes(ScrStr *path); /* +1 */
/* readFileSync(path, options)'s full ladder (scr_bytes_io.c's note) in its
 * three answer types: a decoded string, the raw Buffer bytes, or the
 * unchecked dyn value that picks between them at run time. The options
 * argument is the raw second argument (a string, a bag, or the defaults);
 * failures THROW catchably. */
ScrStr *scr_fs_read_file_str_opts(ScrStr *path, const ScrDyn *options);   /* +1 string */
ScrBytes *scr_fs_read_file_bytes_opts(ScrStr *path, const ScrDyn *options); /* +1 Buffer */
ScrDyn *scr_fs_read_file_sync_dyn(ScrStr *path, const ScrDyn *options);   /* +1 dyn */
/* fs.readFile's record: the same read with Node's async size check first. */
ScrDyn *scr_fs_read_file_async_dyn(ScrStr *path, const ScrDyn *options);  /* +1 dyn */
/* The same answer over a descriptor held at run time, which stays open: Node
 * validates the options, then the descriptor. Borrows all three. */
ScrDyn *scr_fs_read_fd_dyn(const ScrDyn *value, const ScrDyn *options, const ScrStr *name);
/* statSync / lstatSync / fstatSync with the options held at run time: the
 * bigint member picks Stats or BigIntStats, throwIfNoEntry (stat and lstat)
 * the missing-entry answer. A +1 dynamic Stats object, or NULL with the
 * exception pending. */
ScrDyn *scr_fs_stat_sync_dyn(ScrStr *path, const ScrDyn *options);        /* +1 dyn */
ScrDyn *scr_fs_lstat_sync_dyn(ScrStr *path, const ScrDyn *options);       /* +1 dyn */
ScrDyn *scr_fs_fstat_sync_dyn(const ScrDyn *fd, const ScrDyn *options); /* +1 dyn */
ScrStr *scr_fs_read_file_encoded(ScrStr *path, ScrStr *encoding);
/* fs.promises.readFile's path read: the same with Node's async size check. */
ScrStr *scr_fs_read_file_encoded_checked(ScrStr *path, ScrStr *encoding);
/* readFileSync's encoding check (ERR_INVALID_ARG_VALUE), on its own: the
 * check Node runs before it converts a URL path. */
void scr_fs_check_read_encoding(ScrStr *encoding);
ScrStr *scr_fs_read_fd_encoded(double fd, ScrStr *encoding);
/* fs.promises.readFile(fd)'s read: the same with Node's async size check. */
ScrStr *scr_fs_read_fd_encoded_checked(double fd, ScrStr *encoding);
ScrDyn *scr_fs_callback_value(ScrStr *member, double length);
ScrDyn *scr_fs_callback_call(ScrStr *member, const ScrDyn *args);
/* The error-first callback queue (scr_bytes_io.c): a pending exception
 * becomes [err], otherwise [null, result(, buffer)]; the callback runs on
 * a later loop turn. result moves in. */
void scr_fs_cb_schedule(const ScrDyn *callback, ScrDyn *result, const ScrDyn *buffer);
/* getValidatedPath(value, name): a string, Buffer or file: URL path
 * without NUL bytes (+1), or NULL with Node's TypeError pending. */
ScrStr *scr_fs_validated_path(const ScrDyn *value, const char *name);
/* options[name] for an options object (+1; undefined when options is
 * nullish), or NULL with an exception pending. */
ScrDyn *scr_fs_option_get(const ScrDyn *options, const char *name);
ScrBytes *scr_fs_read_fd_bytes(double fd);      /* +1; the fd form (scr_lib.c) */
ScrBytes *scr_fs_read_fd_bytes_unchecked(double fd);
void scr_fs_write_file_bytes(ScrStr *path, const ScrBytes *data);
void scr_fs_write_file_flags_bytes(ScrStr *path, const ScrBytes *data, double mode,
                                   double exclusive);
void scr_fs_append_file_bytes(ScrStr *path, const ScrBytes *data);
/* The two-argument writes and the { mode, flag } write over a checked data
 * argument (string or Buffer/TypedArray/DataView): the string arm keeps the
 * plain write of its own shape, the view arm writes the bytes it covers. */
void scr_fs_write_file_data(ScrStr *path, const ScrDyn *data);
void scr_fs_append_file_data(ScrStr *path, const ScrDyn *data);
void scr_fs_write_file_flags_data(ScrStr *path, const ScrDyn *data, double mode,
                                  double exclusive);

/* fs/promises readFile(path) [no encoding]: the same read behind an
 * already-settled promise — failure REJECTS (catchable at the await). */
ScrPromise *scr_fsp_read_file_bytes(ScrStr *path); /* +1 */

/* crypto.randomBytes(n) → a real u8 Buffer. Out-of-range n THROWS Node's
 * RangeError catchably (same check as scr_crypto_random_string). */
ScrBytes *scr_crypto_random_bytes(double n); /* +1 */

/* process.stdout/stderr.write(buf[, encoding]): the raw byte writes' Buffer
 * overloads (same streams and buffering as the string forms). The encoding
 * is evaluated by the caller and ignored here, as Node does for bytes.
 * Constantly true. */
bool scr_process_stdout_write_bytes(const ScrBytes *b, const ScrStr *encoding);
bool scr_process_stderr_write_bytes(const ScrBytes *b, const ScrStr *encoding);

/* The Node-shaped fs error thrower (scr_lib.c): formats "ENOENT: no such
 * file or directory, open 'x'" and throws it catchably. Shared with
 * scr_bytes.c's fs forms. */
void scr_fs_throw(int e, const char *op, const ScrStr *path);
/* The same error, returned +1 instead of thrown (async completions). */
ScrError *scr_fs_error(int e, const char *op, const ScrStr *path);

#endif /* SCR_INSPECT_H */
