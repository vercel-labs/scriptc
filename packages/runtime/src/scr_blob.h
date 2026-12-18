/* scriptc runtime — Blob and File (scr_blob.c), and module namespace
 * objects as checked-dynamic values (scr_module_namespace.c). Included by
 * scr_runtime.h, which says where new declarations go. */
#ifndef SCR_BLOB_H
#define SCR_BLOB_H

#include "scr_dyn.h"

#include <stdatomic.h>

/* ── Blob / File (scr_blob.c) ──────────────────────────────────────────
 * Node 24's lib/internal/blob.js and file.js: immutable bytes copied from
 * the sources at construction, shared by slices and structured clones.
 * The constructors take the argument vector as one dyn array (borrowed)
 * and validate it like Node; +1 handle, or NULL with the exception
 * pending. slice takes its (start, end, contentType) vector the same way.
 * The readers answer +1 promises (string, u8 bytes, and an ArrayBuffer
 * dyn value) that settle on Node's microtask turn for the Blob's part
 * count. scr_blob_is answers `v instanceof Blob` (kind 0) or `File` (1). */
ScrDyn *scr_blob_new(ScrDyn *args);
/* stream/consumers blob(): the collected bytes as a Blob with an empty
 * type (+1, or NULL with the construction's exception pending). Borrows
 * the bytes. In the blob unit so the consumers' settlement carries only a
 * weak reference to it. */
ScrDyn *scr_sc_blob_value(ScrBytes *all);
ScrDyn *scr_file_new(ScrDyn *args);
ScrDyn *scr_blob_slice(ScrDyn *self, ScrDyn *args);
/* buffer.resolveObjectURL(id): ToString(id), then the Blob registered under
 * the object URL's id as a fresh handle (+1), or undefined. */
ScrDyn *scr_buffer_resolve_object_url(const struct ScrDyn *id);
ScrPromise *scr_blob_text(ScrDyn *self);
ScrPromise *scr_blob_bytes(ScrDyn *self);
ScrPromise *scr_blob_array_buffer(ScrDyn *self);
bool scr_blob_is(const ScrDyn *value, double kind);
/* A Blob or File as a fetch body: the blob's bytes (+1) and its type
 * (+1, NULL when the Blob has none), which becomes Content-Type. False,
 * touching neither output, for every other value. */
bool scr_blob_body_info(const ScrDyn *value, ScrBytes **bytes, ScrStr **type);
/* A Blob whose bytes another unit produces on demand rather than copying
 * into an immutable store (fs.openAsBlob's file). read fills dst with the
 * range [off, off + len) of the WHOLE source and answers false when the
 * source changed or cannot be read; every read of the Blob then rejects
 * with Node's NotReadableError DOMException. A NULL dst asks only whether
 * the range can still be read, so a caller validates a window before it
 * allocates that much output. release drops what ctx owns
 * (the Blob frees the source record itself). Slices
 * share the source (rc), so scr_blob_from_source moves the source's
 * reference in, borrows type, and answers +1 (NULL with the exception
 * pending).
 *
 * A resolved object URL's Blob and its clones keep the source too, and a
 * message payload carries it to the receiving thread, so rc is atomic and
 * the read and release hooks run on whichever thread holds a reference:
 * they must not touch per-thread state beyond their own allocation and
 * exception store, and the context must not own a value another thread
 * created (a ScrStr's release, for one, updates the releasing thread's
 * audit count and caches). scr_fs_blob.c keeps the path as plain bytes,
 * reads the held descriptor with pread and stats the file, so concurrent
 * readers share it safely. */
typedef struct ScrBlobSource {
  _Atomic size_t rc; /* every Blob, clone, resolved copy and payload reference */
  void *ctx;
  bool (*read)(void *ctx, size_t off, size_t len, uint8_t *dst);
  void (*release)(void *ctx);
} ScrBlobSource;
ScrDyn *scr_blob_from_source(ScrBlobSource *source, double size, ScrStr *type);
/* The type a file-backed Blob carries: `raw` itself (+1), exactly as the
 * caller gave it — Node's openAsBlob performs no type normalization, so
 * non-ASCII characters, tabs and newlines survive. Case is preserved too. */
ScrStr *scr_blob_type_as_given(ScrStr *raw);
/* The type a Blob or File value carries (+1, possibly empty), or NULL when
 * `value` is not a Blob: the automatic Content-Type a Blob body contributes
 * to fetch, validated where that header is inserted. */
ScrStr *scr_blob_handle_type(const ScrDyn *value);

ScrDyn *scr_intl_segmenter_new(void);
/* A word or sentence Intl.Segmenter whose segment() throws `refusal`
 * (borrowed), the compiler's SC2020 message. */
ScrDyn *scr_intl_segmenter_refusing(ScrStr *refusal);
ScrStr *scr_process_builtin_id(ScrDyn *id, ScrArr *known);
ScrDyn *scr_process_builtin_module(ScrStr *id, ScrDyn *getter);
ScrDyn *scr_process_builtin_object(ScrStr *id, ScrDyn *getter, ScrArr *keys);
ScrDyn *scr_process_builtin_unsupported(ScrStr *id, ScrStr *member);
/* A module namespace object as a checked-dynamic value (scr_module_namespace.c):
 * one handle per module `id`, whose reads call `getter` with the export
 * name when `keys` lists it. Borrows all three; +1 handle. */
ScrDyn *scr_module_namespace_value(ScrStr *id, ScrArr *keys, ScrDyn *getter);
/* A module namespace as checked-dynamic code sees it
 * (scr_module_namespace_dyn.c): one non-extensible null-prototype object per
 * module `id`, Node's sorted export names as enumerable read-only accessors
 * whose getters call `getter` with the name, `Symbol.toStringTag` "Module"
 * (the well-known symbol is `tag_key`), and Node's strict-mode write
 * TypeErrors. A program module's ("file:") id and a builtin's ES module
 * spelling ("esm:") carry Node's util.types brand; a sub-namespace member's
 * bare builtin id does not. Borrows all four; +1 object. */
ScrDyn *scr_module_namespace_dyn_value(ScrStr *id, ScrArr *keys, ScrDyn *getter, ScrDyn *tag_key);
/* A JavaScript source's namespace taken as a value (moduleNamespaceObject):
 * the object built from the module's export values, which the runtime keeps
 * for module `id` and answers to every later request, marked as a module
 * namespace. Borrows both; +1 object. */
ScrDyn *scr_module_namespace_copy_value(ScrStr *id, ScrDyn *object);
ScrDyn *scr_global_native(ScrArr *known);
ScrDyn *scr_global_native_init(ScrArr *known, ScrDyn *(*console_get)(void));
ScrDyn *scr_console_native(void);
/* A Console's counter or timer entry: a label and the counter value or the
 * start reading. The stores are tiny linear tables, as a program holds a
 * handful of labels at a time (scr_console_native.c). */
typedef struct ScrConsoleSlot {
  ScrStr *label;    /* owned */
  double count;     /* counters */
  uint64_t started; /* timers: scr_hrtime_ns at console.time */
} ScrConsoleSlot;

typedef struct ScrConsoleStore {
  ScrConsoleSlot *slots;
  size_t len, cap;
} ScrConsoleStore;

/* One Console's counters, timers and group indentation. Node keeps them
 * per instance; the global console owns the thread's (scr_console_native.c),
 * and every Console instance owns the same structure, so a group opened on
 * one console never indents another's lines. `width` is Node's
 * groupIndentationWidth (groupIndentation, default 2); `indent` is the
 * current indentation in spaces. */
typedef struct ScrConsoleState {
  ScrConsoleStore counts, timers;
  size_t width;
  size_t indent;
} ScrConsoleState;

/* node:console Console instances: a native handle over the stdout/stderr
 * targets — process stdio (fd 1/2) or a writable stream bound by
 * scr_console_bind (scr_stream.c, which also installs the stream writer so
 * console-only programs never link the stream unit) — the ignoreErrors
 * flag and the instance's counters, timers and group indentation. new
 * answers a +1 handle with both targets set to the given fds (0 = a stream
 * is bound next) and group width; bind retains the stream. write prints
 * `text\n` to the selected target: a stream receives ONE write, wrapped in
 * Node's ignoreErrors handling (a noop 'error' listener around the call, a
 * completion handler that swallows the write's own error, synchronous
 * throws discarded); the global console handle writes the process streams
 * like console.log/error. */
#define SCR_CONSOLE_INST_MEMBERS 19

typedef struct ScrConsoleInst {
  size_t rc;
  double fd[2];                /* 1/2 process stdio targets; 0 when stream[i] is bound */
  ScrStream *stream[2];        /* owned */
  ScrClosure *on_written[2];   /* owned: the per-stream completion handlers */
  bool ignore_errors;
  /* Node's Console options: the inspectOptions record the methods format
   * with (owned, NULL when the program gave none) and colorMode (0 false,
   * 1 true, 2 'auto', Node's default). */
  ScrDyn *inspect_options;
  int color_mode;
  ScrConsoleState state;       /* this console's counters, timers and group indentation */
  void (*stream_write)(struct ScrConsoleInst *, int which, ScrStr *line);
  void (*stream_drop)(struct ScrConsoleInst *); /* releases the bound streams */
  /* Node binds each method to its Console: `const { log } = c` answers a
   * function that writes to c's target. The first read of an output member
   * builds its bound function here (identity holds across reads); the
   * function owns a reference back to the instance: both directions are
   * traced (this struct carries a cycle header), so the collector frees the
   * pair, and scr_console_bound_cleanup covers what is still held at exit. */
  struct ScrConsoleInst *bound_next;
  bool bound_linked;           /* on the thread's cleanup list */
  /* One slot per bound member (scr_console_native.c's member table): the
   * output methods format and write, the rest answer the named boundary
   * when called through the value. */
  struct ScrDyn *bound[SCR_CONSOLE_INST_MEMBERS];
} ScrConsoleInst;
ScrDyn *scr_console_new(double out_fd, double err_fd, bool ignore_errors,
                        ScrDyn *group_indentation, ScrDyn *inspect_options, ScrDyn *color_mode);
void scr_console_bind(ScrDyn *console, double which, ScrStream *stream);
void scr_console_inst_write(ScrDyn *console, ScrStr *text, bool to_stderr);
/* A Console built with inspectOptions or colorMode: its methods over a
 * checked-dynamic argument pack, formatted with the instance's options. */
void scr_console_inst_write_args(ScrDyn *console, double member, ScrDyn *pack);
void scr_console_inst_write_args_dirxml(ScrDyn *console, ScrDyn *pack);
ScrStr *scr_console_inst_dir_args(ScrDyn *console, ScrDyn *pack);
void scr_console_inst_trace_args(ScrDyn *console, ScrDyn *pack);
void scr_console_inst_assert_args(ScrDyn *console, ScrDyn *pack);
void scr_console_inst_group_args(ScrDyn *console, ScrDyn *pack, bool collapsed);
ScrDyn *scr_process_stdio(double fd);
/* process.stdout/stderr.write(chunk) with a run-time chunk: Node's Writable
 * validation, then a synchronous write. false with an exception pending when
 * the chunk is invalid. */
bool scr_process_stdio_write_dyn(double fd, ScrDyn *chunk);
bool scr_dyn_process_stdio_is(const ScrDyn *value);
/* scr_tty_colors.c, called by the SCR_TTY_COLORS build of scr_events.c: the
 * stream object's getColorDepth or hasColors function for that member name
 * (+1), NULL for any other name; and the release of both at exit. */
ScrDyn *scr_tty_colors_method(const char *key, size_t length);
/* The emitter's static getColorDepth/hasColors calls (lib-shared.ts): Node's
 * color depth over the environment object, and hasColors over up to two
 * arguments plus their count. */
double scr_tty_color_depth_static(const ScrDyn *env);
bool scr_tty_has_colors_static(const ScrDyn *first, const ScrDyn *second, double argc);
/* Console colorMode 'auto': Node's shouldColorize over the target — the
 * environment's FORCE_COLOR first, then the terminal's color depth. */
bool scr_tty_console_auto_colors(bool is_tty);
void scr_tty_colors_cleanup(void);
double scr_dyn_process_stdio_fd(const ScrDyn *value, const ScrDynPath *path);

void scr_dyn_handle_install(ScrDynHandleTag tag, const ScrDynHandleOps *ops);
void scr_file_handle_dyn_install(void);
/* The tag's class display name ("IncomingMessage") — error texts across
 * units; answers "object" for an uninstalled tag (error paths only). */
const char *scr_dyn_handle_cls(const ScrDyn *d);
/* The installed ops for a HANDLE box (aborts on a missing install — an
 * internal error: emitted programs install a unit's ops whenever they
 * can box its handles). The dispatch unit's entry into the registry. */
const ScrDynHandleOps *scr_dyn_handle_ops_of(const ScrDyn *d);
/* Boxes a handle by reference (+1 box; retains h through the tag's ops).
 * The tag MUST be installed — emitted programs install a unit's ops
 * whenever they can box its handles. */
ScrDyn *scr_dyn_new_handle(void *h, ScrDynHandleTag tag);
/* dynCheck extraction (`u as IncomingMessage`, a boxed listener's typed
 * parameter): tag match answers the RETAINED pointer (+1 — reference
 * identity, no copy); anything else throws the path-annotated catchable
 * TypeError and returns NULL. */
void *scr_dyn_handle_unbox(const ScrDyn *d, ScrDynHandleTag tag, const ScrDynPath *path, const char *want);
/* Own properties JavaScript adds to a runtime handle (scr_dyn_handle_props.c,
 * linked only by programs that add them). `child` is 1 when the program adds
 * properties to children. */
void scr_dyn_handle_props_install(double child);
/* The member names the compiler reroutes through the box,
 * `<Class>:<name>,<name>;<Class>:*`; a member key outside them (and every
 * protocol and implicit-conversion name) keeps the member refusal. */
void scr_dyn_handle_props_grant(ScrStr *grants);
/* Object.defineProperties with a handle target. */
ScrDyn *scr_dyn_define_props_hp(ScrDyn *target, ScrDyn *descs);
/* The graph walkers' refusal: a value whose graph holds a handle with added
 * properties cannot be printed or compared (+1, or NULL pending). */
ScrDyn *scr_dyn_handle_props_guard(ScrDyn *value, ScrStr *consumer);
ScrArr *scr_dyn_handle_props_guard_list(ScrArr *values, ScrStr *consumer);
void scr_dyn_handle_props_check(ScrDyn *value, ScrStr *consumer);
/* Keyed read on a HANDLE box (the emitted sc_dyn_key_get's arm): the
 * tag's modeled properties answer boxed values; everything else answers
 * the undefined singleton (the checked-dynamic tree's own-property stance — SEMANTICS.md)
 * unless the ops throw "not supported yet" for it. +1, or NULL with a pending exception. */
ScrDyn *scr_dyn_handle_key_get(const ScrDyn *d, const ScrStr *k);

#endif /* SCR_BLOB_H */
