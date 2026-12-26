/* util.inspect — the runtime half of the static rendering. The compiler
 * synthesizes one traversal helper per static type (lower-inspect.ts, the
 * deepStrictEqual precedent); THIS file owns everything the static type
 * cannot know: Node's exact scalar formatting (number -0, the
 * single→double→backtick quoting ladder with C0/C1/DEL/lone-surrogate
 * escapes, the 10000-char string cap and the per-line ` +` continuation
 * form), Buffer's <Buffer aa bb> hex form, and the LAYOUT engine — a
 * frame stack reproducing reduceToSingleString, isBelowBreakLength, and
 * groupArrayElements from Node v24's lib/internal/util/inspect.js for a
 * non-negative integer or null maxArrayLength (default 100) and
 * maxStringLength: 10000, a numeric or false compact (default 3), any
 * breakLength (default 80) and a boolean sorted; other non-default
 * options fence in the frontend.
 *
 * Lengths follow Node exactly: the break-length math counts UTF-16 code
 * units (JS .length); the grid-grouping math counts DISPLAY WIDTH. Node
 * with ICU measures width via icu::getStringWidth over NFC-normalized
 * text; this file ports the non-ICU fallback tables (full-width/
 * zero-width code points, no NFC) — pure-ASCII entries agree exactly,
 * exotic grouped entries may not (SEMANTICS.md divergence).
 *
 * The frame stack is process-global (single-threaded runtime). The
 * checked-dynamic walk can call program code mid-frame — a custom inspect
 * method, or an accessor property's getter under the getters option — so
 * those calls run in a fresh nested context (scr_insp_nested_begin) and
 * the frames a throw leaves behind are dropped when the call returns.
 *
 * Ownership: ScrStr/ScrBytes/ScrDyn/ScrError arguments are BORROWED;
 * ScrStr results return +1. Nothing here throws; OOM aborts. */
#include "scr_runtime.h"
#include "scr_optional.h"
#include "scr_util_style.h"

#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h> /* getcwd: formatError's colored frames compare the cwd */

static void insp_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* A typed reference's checked view for the inspector: +1, or NULL with the
 * exception pending. scr_dyn_typed_ref_materialize answers a retained
 * undefined when the view's build throws, which no caller here may take for
 * a view (nor compose text around, nor read options from). */
static ScrDyn *insp_materialize(const ScrDyn *d) {
  ScrDyn *view = scr_dyn_typed_ref_materialize(d);
  if (scr_exc_pending()) {
    scr_dyn_release(view);
    return NULL;
  }
  return view;
}

/* ── a tiny append-only byte buffer ──────────────────────────────────── */

typedef struct {
  char *data;
  size_t len;
  size_t cap;
} InspBuf;

static void ib_grow(InspBuf *b, size_t need) {
  if (b->len + need <= b->cap) return;
  size_t cap = b->cap ? b->cap * 2 : 64;
  while (cap < b->len + need) cap *= 2;
  char *data = realloc(b->data, cap);
  if (!data) insp_oom();
  b->data = data;
  b->cap = cap;
}

static void ib_bytes(InspBuf *b, const char *s, size_t len) {
  /* An empty append touches nothing: the buffer has no storage yet, so the
   * copy would name a null destination (undefined behavior UBSan reports,
   * and the fuzz lane has to switch the check off for). */
  if (len == 0) return;
  ib_grow(b, len);
  memcpy(b->data + b->len, s, len);
  b->len += len;
}

static void ib_cstr(InspBuf *b, const char *s) { ib_bytes(b, s, strlen(s)); }
static void ib_char(InspBuf *b, char c) { ib_bytes(b, &c, 1); }
static void ib_str(InspBuf *b, const ScrStr *s) { ib_bytes(b, s->data, s->len); }

static void ib_spaces(InspBuf *b, size_t n) {
  ib_grow(b, n);
  memset(b->data + b->len, ' ', n);
  b->len += n;
}

static ScrStr *ib_take(InspBuf *b) {
  ScrStr *out = scr_str_new(b->data ? b->data : "", b->len);
  free(b->data);
  return out;
}

/* Releases a buffer whose text nobody takes: an entry a failed render
 * never finished composing. */
static void ib_reset(InspBuf *b) {
  free(b->data);
  b->data = NULL;
  b->len = 0;
  b->cap = 0;
}

/* ── WTF-8 iteration + JS length/width measures ──────────────────────── */

/* Decode the code point at data[i] (WTF-8: lone surrogates ride 3-byte
 * ED A0..BF xx sequences). Malformed bytes decode as themselves — the
 * runtime never produces them, this is belt-and-braces. Advances *i. */
static uint32_t insp_cp_at(const char *data, size_t len, size_t *i) {
  const unsigned char *p = (const unsigned char *)data;
  unsigned char c = p[*i];
  if (c < 0x80) {
    *i += 1;
    return c;
  }
  if ((c & 0xe0) == 0xc0 && *i + 1 < len) {
    uint32_t cp = ((uint32_t)(c & 0x1f) << 6) | (p[*i + 1] & 0x3f);
    *i += 2;
    return cp;
  }
  if ((c & 0xf0) == 0xe0 && *i + 2 < len) {
    uint32_t cp = ((uint32_t)(c & 0x0f) << 12) | ((uint32_t)(p[*i + 1] & 0x3f) << 6) |
                  (p[*i + 2] & 0x3f);
    *i += 3;
    return cp;
  }
  if ((c & 0xf8) == 0xf0 && *i + 3 < len) {
    uint32_t cp = ((uint32_t)(c & 0x07) << 18) | ((uint32_t)(p[*i + 1] & 0x3f) << 12) |
                  ((uint32_t)(p[*i + 2] & 0x3f) << 6) | (p[*i + 3] & 0x3f);
    *i += 4;
    return cp;
  }
  *i += 1;
  return c;
}

/* JS .length: UTF-16 code units (astral code points count 2). */
static size_t insp_utf16_len(const char *data, size_t len) {
  size_t units = 0;
  for (size_t i = 0; i < len;) {
    uint32_t cp = insp_cp_at(data, len, &i);
    units += cp >= 0x10000 ? 2 : 1;
  }
  return units;
}

/* Node's non-ICU isFullWidthCodePoint table (inspect.js). */
static bool insp_full_width(uint32_t code) {
  return code >= 0x1100 &&
         (code <= 0x115f || code == 0x2329 || code == 0x232a ||
          (code >= 0x2e80 && code <= 0x3247 && code != 0x303f) ||
          (code >= 0x3250 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0xa4c6) ||
          (code >= 0xa960 && code <= 0xa97c) || (code >= 0xac00 && code <= 0xd7a3) ||
          (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe10 && code <= 0xfe19) ||
          (code >= 0xfe30 && code <= 0xfe6b) || (code >= 0xff01 && code <= 0xff60) ||
          (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1b000 && code <= 0x1b001) ||
          (code >= 0x1f200 && code <= 0x1f251) || (code >= 0x1f300 && code <= 0x1f64f) ||
          (code >= 0x20000 && code <= 0x3fffd));
}

/* Node's non-ICU isZeroWidthCodePoint table (inspect.js). */
static bool insp_zero_width(uint32_t code) {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ||
         (code >= 0x300 && code <= 0x36f) || (code >= 0x200b && code <= 0x200f) ||
         (code >= 0x20d0 && code <= 0x20ff) || (code >= 0xfe00 && code <= 0xfe0f) ||
         (code >= 0xfe20 && code <= 0xfe2f) || (code >= 0xe0100 && code <= 0xe01ef);
}

/* Display width of inspector text that may carry the color codes: the
 * escape sequences occupy no cells, the rest measures as insp_width. */
static size_t insp_styled_width(const char *data, size_t len) {
  size_t width = 0;
  for (size_t i = 0; i < len;) {
    if ((unsigned char)data[i] == 0x1b && i + 1 < len) {
      if (data[i + 1] == '[') {
        i += 2;
        while (i < len && !(data[i] >= 0x40 && data[i] <= 0x7e)) i++;
        if (i < len) i++;
        continue;
      }
      if (data[i + 1] == ']') {
        i += 2;
        while (i < len && data[i] != 0x07 && !(data[i] == 0x1b && i + 1 < len && data[i + 1] == '\\'))
          i++;
        if (i < len) i += data[i] == 0x07 ? 1 : 2;
        continue;
      }
    }
    uint32_t cp = insp_cp_at(data, len, &i);
    if (insp_full_width(cp)) width += 2;
    else if (!insp_zero_width(cp)) width += 1;
  }
  return width;
}

/* Display width (grouping math only): Node's non-ICU getStringWidth,
 * without the NFC normalization ICU builds apply (SEMANTICS.md). */
static size_t insp_width(const char *data, size_t len) {
  size_t width = 0;
  for (size_t i = 0; i < len;) {
    uint32_t cp = insp_cp_at(data, len, &i);
    if (insp_full_width(cp)) width += 2;
    else if (!insp_zero_width(cp)) width += 1;
  }
  return width;
}

/* ── colors (stylizeWithColor) ───────────────────────────────────────── */

/* ctx.colors for the render in progress: the checked-dynamic walk wraps
 * each styled leaf in inspect.colors' SGR codes for its inspect.styles
 * style, and the layout measures entries without the codes. Static
 * renderings never run with it set. */
static SCR_TL bool g_colors;

/* ctx.stylize when the options name their own callback (borrowed from the
 * options): each styled leaf answers its call instead of the palette's
 * codes, and colors wins when the options set both, as Node's does. */
static SCR_TL const ScrDyn *g_stylize;

static ScrStr *insp_dyn_walk(ScrDyn *d, double recurse, double depth);
/* The scope every call from a render into program code runs in (below). */
static double insp_user_scope_begin(void);
static void insp_user_scope_end(double token);
static void insp_fail_frame(void);
static void insp_prop_child_undo(void);
static bool insp_failed(void);
static ScrStr *insp_boundary(ScrStr *out);
static ScrStr *insp_buf_take(InspBuf *b);

/* Where a render hands back the last answer the stylize callback gave that
 * was not a string (owned by the slot's owner): scr_insp_inspect_value
 * answers it for a top-level primitive, whose whole rendering is that one
 * call. NULL for every render whose answer is a string. */
static SCR_TL ScrDyn **g_verbatim_out;

/* util.inspect as a function value (the custom functions' third
 * argument): a fresh inspect context over the call's arguments, the
 * caller's restored afterwards. One function per thread, so the argument
 * compares equal to util.inspect. +1. It is also the object whose colors
 * and styles members the colored render reads per leaf, so a program that
 * never read it as a value cannot have replaced them. */
static SCR_TL ScrDyn *g_inspect_function;

/* scr_insp_style_pair_hook (scr_inspect.h): insp_inspect_value stores
 * insp_style_pair in it together with g_inspect_function. A rendering that
 * colors reads it per leaf; with no util.inspect value the built-in codes
 * alone answer, and a static rendering links no live-table reader. */
SCR_TL bool (*scr_insp_style_pair_hook)(const char *type, size_t len, ScrStr **open,
                                        ScrStr **close) = NULL;

typedef enum {
  INSP_SPECIAL,
  INSP_NUMBER,
  INSP_BIGINT,
  INSP_BOOLEAN,
  INSP_UNDEFINED,
  INSP_NULL,
  INSP_STRING,
  INSP_SYMBOL,
  INSP_DATE,
  INSP_REGEXP,
  INSP_MODULE,
  INSP_NAME,
} InspStyle;

/* inspect.styles mapped through inspect.colors: [open, close]. These are
 * the tables' defaults; a program that read util.inspect's function value
 * can have replaced either table, and the render reads them live then
 * (insp_style_pair_any). */
static const unsigned char insp_style_codes[][2] = {
    {36, 39}, /* special: cyan */
    {33, 39}, /* number: yellow */
    {33, 39}, /* bigint: yellow */
    {33, 39}, /* boolean: yellow */
    {90, 39}, /* undefined: grey */
    {1, 22},  /* null: bold */
    {32, 39}, /* string: green */
    {32, 39}, /* symbol: green */
    {35, 39}, /* date: magenta */
    {31, 39}, /* regexp: red */
    {4, 24},  /* module: underline */
    {0, 0},
};

/* The styleType name Node's inspect.styles keys each InspStyle by. */
static const char *insp_style_name(InspStyle style) {
  switch (style) {
    case INSP_SPECIAL:
      return "special";
    case INSP_NUMBER:
      return "number";
    case INSP_BIGINT:
      return "bigint";
    case INSP_BOOLEAN:
      return "boolean";
    case INSP_UNDEFINED:
      return "undefined";
    case INSP_NULL:
      return "null";
    case INSP_STRING:
      return "string";
    case INSP_SYMBOL:
      return "symbol";
    case INSP_DATE:
      return "date";
    case INSP_REGEXP:
      return "regexp";
    case INSP_MODULE:
      return "module";
    case INSP_NAME:
      return "name";
  }
  return "special";
}

/* insp_style_pair_any below, which answers the SGR codes as text. */
static bool insp_style_pair_any(const char *type, size_t len, ScrStr **open, ScrStr **close);

/* One SGR code: `\x1b[<code>m`. */
static void insp_style_emit(InspBuf *b, const ScrStr *code) {
  ib_cstr(b, "\x1b[");
  ib_str(b, code);
  ib_char(b, 'm');
}

/* Whether the render styles at all: the palette's codes, or the options'
 * stylize callback. */
static bool insp_styling(void) { return g_colors || g_stylize != NULL; }

/* One open span of a render whose styles run through the options' stylize
 * callback: the buffer its text goes to and the offset it starts at, so
 * the close call can hand the span's text to the callback. */
typedef struct {
  InspBuf *buf;
  size_t start;
  InspStyle style;
} InspStyleMark;

static SCR_TL InspStyleMark *g_style_marks;
static SCR_TL size_t g_style_marks_len;
static SCR_TL size_t g_style_marks_cap;

/* ctx.stylize(text, styleType) for the callback in force: +1, or NULL with
 * the exception pending. `what` is the call site Node's TypeError names. */
static ScrStr *insp_stylize_answer(ScrStr *text, InspStyle style, const char *what) {
  /* The callback is user code: a render that already failed dispatches no
   * more of it, and a second failure cannot follow the first. */
  if (insp_failed()) return NULL;
  const char *type = insp_style_name(style);
  ScrStr *type_text = scr_str_new(type, strlen(type));
  ScrDyn *argv[2] = {scr_dyn_new_str(text), scr_dyn_new_str(type_text)};
  scr_str_release(type_text);
  /* The callback can inspect another value, which starts its own render and
   * resets the circular bookkeeping and indentation the outer walk is using:
   * run it in a context of its own and restore the outer one, as the palette
   * hook does. */
  /* The answer's string coercion is user code too (a toString or
   * Symbol.toPrimitive on an object the callback returned): it runs inside
   * the same nested context as the call. The verbatim slot is the outer
   * render's, which the nested context hides, so it is read before. */
  ScrDyn **verbatim_out = g_verbatim_out;
  ScrDyn *callback = (ScrDyn *)g_stylize; /* the scope below resets it */
  double user_scope = insp_user_scope_begin();
  ScrDyn *result = scr_dyn_call(callback, argv, 2, what);
  ScrStr *out = result ? scr_dyn_string_coerce_js(result) : NULL;
  insp_user_scope_end(user_scope);
  scr_dyn_release(argv[0]);
  scr_dyn_release(argv[1]);
  if (!out || scr_exc_pending()) {
    scr_str_release(out);
    scr_dyn_release(result);
    return NULL;
  }
  if (result->kind != SCR_DYN_STR && verbatim_out != NULL) {
    scr_dyn_release(*verbatim_out);
    *verbatim_out = scr_dyn_retain(result);
  }
  scr_dyn_release(result);
  return out;
}

static void insp_style_mark_push(InspBuf *b, InspStyle style) {
  if (g_style_marks_len == g_style_marks_cap) {
    size_t cap = g_style_marks_cap ? g_style_marks_cap * 2 : 8;
    InspStyleMark *marks = realloc(g_style_marks, cap * sizeof *marks);
    if (!marks) insp_oom();
    g_style_marks = marks;
    g_style_marks_cap = cap;
  }
  g_style_marks[g_style_marks_len].buf = b;
  g_style_marks[g_style_marks_len].start = b->len;
  g_style_marks[g_style_marks_len].style = style;
  g_style_marks_len++;
}

/* The span helpers answer a status the caller must act on: false means the
 * render failed (the exception is pending) and the caller drops the text it
 * was composing and answers NULL itself. */
#if defined(__GNUC__) || defined(__clang__)
#define INSP_MUST_CHECK __attribute__((warn_unused_result))
#else
#define INSP_MUST_CHECK
#endif

/* Opens a span. Answers false when the palette lookup threw (the exception is
 * pending and the frame is marked) or the render had already failed, in which
 * case no span opened and the caller must not close one; a render without
 * styling and a palette with no entry for the style both answer true, the
 * second leaving the text plain. */
static INSP_MUST_CHECK bool insp_style_open(InspBuf *b, InspStyle style) {
  if (insp_failed()) return false;
  if (g_stylize) {
    insp_style_mark_push(b, style);
    return true;
  }
  if (!scr_insp_style_pair_hook) {
    if (style == INSP_NAME) return true;
    char code[8];
    int n = snprintf(code, sizeof code, "\x1b[%um", insp_style_codes[style][0]);
    ib_bytes(b, code, (size_t)n);
    return true;
  }
  ScrStr *open = NULL, *close = NULL;
  const char *type = insp_style_name(style);
  if (!insp_style_pair_any(type, strlen(type), &open, &close)) {
    scr_str_release(open);
    scr_str_release(close);
    if (scr_exc_pending()) {
      insp_fail_frame();
      return false;
    }
    return true;
  }
  insp_style_emit(b, open);
  scr_str_release(open);
  scr_str_release(close);
  return true;
}

/* Closes a span. Answers false when the callback or the palette lookup threw
 * (the exception is pending and the frame is marked), or when the render
 * failed inside the span: the exception is pending either way. */
static INSP_MUST_CHECK bool insp_style_close(InspBuf *b, InspStyle style) {
  if (g_stylize) {
    if (g_style_marks_len == 0) return !insp_failed();
    InspStyleMark mark = g_style_marks[--g_style_marks_len];
    /* The mark is popped either way (the stack must stay balanced), and a
     * render that failed inside the span dispatches no callback for it. */
    if (insp_failed()) return false;
    /* An empty buffer has no storage yet: no pointer arithmetic on NULL. */
    ScrStr *text = b->data ? scr_str_new(b->data + mark.start, b->len - mark.start)
                           : scr_str_new("", 0);
    ScrStr *out = insp_stylize_answer(text, mark.style, "fn");
    scr_str_release(text);
    b->len = mark.start;
    if (out) {
      ib_str(b, out);
      scr_str_release(out);
      return true;
    }
    /* The callback threw: the frame being styled must not lay out what it
     * has, and no further dispatch runs for it. */
    insp_fail_frame();
    return false;
  }
  if (insp_failed()) return false;
  if (!scr_insp_style_pair_hook) {
    if (style == INSP_NAME) return true;
    char code[8];
    int n = snprintf(code, sizeof code, "\x1b[%um", insp_style_codes[style][1]);
    ib_bytes(b, code, (size_t)n);
    return true;
  }
  ScrStr *open = NULL, *close = NULL;
  const char *type = insp_style_name(style);
  if (!insp_style_pair_any(type, strlen(type), &open, &close)) {
    scr_str_release(open);
    scr_str_release(close);
    if (scr_exc_pending()) {
      insp_fail_frame();
      return false;
    }
    return true;
  }
  insp_style_emit(b, close);
  scr_str_release(open);
  scr_str_release(close);
  return true;
}

/* Appends `text` as one span of `style` (plain when the render does not
 * style). false when the span's open or close failed: the exception is
 * pending, and the caller drops what it was composing and answers NULL. */
static INSP_MUST_CHECK bool insp_span(InspBuf *b, InspStyle style, const char *text, size_t len) {
  if (!insp_styling()) {
    ib_bytes(b, text, len);
    return true;
  }
  if (!insp_style_open(b, style)) return false;
  ib_bytes(b, text, len);
  return insp_style_close(b, style);
}

static INSP_MUST_CHECK bool insp_span_cstr(InspBuf *b, InspStyle style, const char *text) {
  return insp_span(b, style, text, strlen(text));
}

/* ctx.stylize(text, style): +1; moves `text` in. A NULL text is an entry
 * whose own render failed (the exception is pending) and stays NULL. */
static ScrStr *insp_styled(ScrStr *text, InspStyle style) {
  if (!text) return NULL;
  /* A render that already failed dispatches no style callback: the text is
   * dropped and the failure stands. */
  if (insp_failed()) {
    scr_str_release(text);
    return NULL;
  }
  if (!insp_styling()) return text;
  if (g_stylize) {
    ScrStr *out = insp_stylize_answer(text, style, "fn");
    scr_str_release(text);
    if (out == NULL) {
      /* The callback threw: the frame being styled must not lay out what it
       * has, and no further style dispatch runs for it. */
      insp_fail_frame();
      return NULL; /* the failure answers nothing */
    }
    return out;
  }
  InspBuf b = {0};
  if (!scr_insp_style_pair_hook) {
    if (!insp_style_open(&b, style) || (ib_str(&b, text), !insp_style_close(&b, style))) {
      scr_str_release(text);
      ib_reset(&b);
      return NULL;
    }
  } else {
    ScrStr *open = NULL, *close = NULL;
    const char *type = insp_style_name(style);
    if (insp_style_pair_any(type, strlen(type), &open, &close)) {
      insp_style_emit(&b, open);
      ib_str(&b, text);
      insp_style_emit(&b, close);
    } else {
      ib_str(&b, text);
    }
    scr_str_release(open);
    scr_str_release(close);
  }
  scr_str_release(text);
  /* A palette lookup that threw inside the spans leaves the partial text to
   * drop: the render's failure is the answer, not unstyled output. */
  ScrStr *out = ib_take(&b);
  if (scr_exc_pending()) {
    scr_str_release(out);
    /* The frame being styled fails with it, as at the span helpers. */
    insp_fail_frame();
    return NULL;
  }
  return out;
}

static ScrStr *insp_styled_lit(const char *text, size_t len, InspStyle style) {
  return insp_styled(scr_str_new(text, len), style);
}

/* Node's addPrototypeProperties marks every inherited entry faint with the
 * literal codes, outside the customizable palette: `\u001b[2m…\u001b[22m`
 * around the entry's own colored rendering. */
static ScrStr *insp_faint(ScrStr *text) {
  if (!text) return NULL; /* the entry's own render failed */
  if (!g_colors) return text;
  InspBuf b = {0};
  ib_cstr(&b, "\x1b[2m");
  ib_str(&b, text);
  ib_cstr(&b, "\x1b[22m");
  scr_str_release(text);
  return insp_buf_take(&b);
}

/* The SC2020 refusal for colored renderings of values whose styles this
 * runtime does not produce; answers an empty string. */
static ScrStr *insp_colors_fence(const char *what) {
  InspBuf b = {0};
  ib_cstr(&b, "colored inspect output of ");
  ib_cstr(&b, what);
  ib_cstr(&b, " has no lowering");
  ScrStr *message = ib_take(&b);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message->data, message->len, "SC2020");
  scr_str_release(message);
  return NULL; /* the fence threw; the render answers nothing */
}

static ScrStr *insp_colors_fence_values(const char *cls) {
  InspBuf b = {0};
  ib_cstr(&b, cls);
  ib_cstr(&b, " values");
  ScrStr *what = ib_take(&b);
  ScrStr *out = insp_colors_fence(what->data);
  scr_str_release(what);
  return out;
}

/* The SGR sequence Node's removeColors strips (\x1b[<1 or 2 digits>m) at
 * data[i]: its length, or 0. */
static size_t insp_sgr_at(const char *data, size_t len, size_t i) {
  if (data[i] != '\x1b' || i + 3 >= len || data[i + 1] != '[') return 0;
  size_t j = i + 2, digits = 0;
  while (j < len && digits < 2 && data[j] >= '0' && data[j] <= '9') j++, digits++;
  return digits > 0 && j < len && data[j] == 'm' ? j + 1 - i : 0;
}

/* A control sequence stripVTControlCharacters removes at data[i] (CSI
 * sequences after ESC [ or C1 CSI, and OSC sequences ended by BEL): its
 * length, or 0. */
static size_t insp_vt_at(const char *data, size_t len, size_t i) {
  const unsigned char *p = (const unsigned char *)data;
  size_t j;
  if (p[i] == 0x1b && i + 1 < len && p[i + 1] == '[') j = i + 2;
  else if (p[i] == 0xc2 && i + 1 < len && p[i + 1] == 0x9b) j = i + 2;
  else if (p[i] == 0x1b && i + 1 < len && p[i + 1] == ']') {
    for (j = i + 2; j < len; j++)
      if (p[j] == 0x07) return j + 1 - i;
    return 0;
  } else return 0;
  while (j < len && ((p[j] >= '0' && p[j] <= '9') || p[j] == ';' || p[j] == '?')) j++;
  if (j >= len) return 0;
  unsigned char c = p[j];
  bool final = (c >= '0' && c <= '9') || (c >= 'A' && c <= 'P') || (c >= 'R' && c <= 'T') ||
               c == 'Z' || c == 'c' || (c >= 'f' && c <= 'n') || c == 'q' || c == 'r' ||
               c == 't' || c == 'y' || c == '=' || c == '>' || c == '<' || c == '~';
  return final ? j + 1 - i : 0;
}

/* An entry's display width for the grid (getStringWidth(entry,
 * ctx.colors)) and its UTF-16 length for the break-length test (Node's
 * removeColors under ctx.colors). */
static size_t insp_entry_width(const ScrStr *s) {
  if (!g_colors) return insp_width(s->data, s->len);
  size_t width = 0;
  for (size_t i = 0; i < s->len;) {
    size_t skip = insp_vt_at(s->data, s->len, i);
    if (skip) {
      i += skip;
      continue;
    }
    uint32_t cp = insp_cp_at(s->data, s->len, &i);
    if (insp_full_width(cp)) width += 2;
    else if (!insp_zero_width(cp)) width += 1;
  }
  return width;
}

static size_t insp_entry_len(const ScrStr *s) {
  if (!g_colors) return insp_utf16_len(s->data, s->len);
  size_t units = 0;
  for (size_t i = 0; i < s->len;) {
    size_t skip = insp_sgr_at(s->data, s->len, i);
    if (skip) {
      i += skip;
      continue;
    }
    uint32_t cp = insp_cp_at(s->data, s->len, &i);
    units += cp >= 0x10000 ? 2 : 1;
  }
  return units;
}

/* ── number rendering ────────────────────────────────────────────────── */

/* ctx.numericSeparator: digits group in threes (formatNumber). Set for the
 * length of an inspect render, by the static layout wrapper the lowered
 * calls run in or by the runtime reader; the setters answer the previous
 * value so a wrapper can restore it. */
static SCR_TL bool g_numeric_separator;
static SCR_TL bool g_custom_inspect = true; /* ctx.customInspect */

bool scr_insp_numeric_separator(bool enabled) {
  bool previous = g_numeric_separator;
  g_numeric_separator = enabled;
  return previous;
}

/* addNumericSeparator: three-digit groups from the right, the leading
 * minus outside them; fewer than four digits stay as they are. */
static void insp_group_int_into(InspBuf *b, const char *digits, size_t len) {
  size_t lead = len % 3 ? len % 3 : 3;
  for (size_t i = 0; i < len; i++) {
    if (i >= lead && (i - lead) % 3 == 0) ib_char(b, '_');
    ib_char(b, digits[i]);
  }
}

/* addNumericSeparatorEnd: three-digit groups from the left; the last
 * group may be shorter. */
static void insp_group_frac_into(InspBuf *b, const char *digits, size_t len) {
  for (size_t i = 0; i < len; i++) {
    if (i > 0 && i % 3 == 0) ib_char(b, '_');
    ib_char(b, digits[i]);
  }
}

/* A built-in numeric property (`[length]: 12_345`): the digits group in
 * threes under the render's numericSeparator, as formatNumber gives them
 * for values the walk prints; a value with fewer than four digits is the
 * same either way. Writes `key: value` into buf and answers its length.
 * The numbers that are not property values -- a class name's `(N)`, the
 * `<N empty items>`, `<ref *N>` and `... N more ...` counts -- stay
 * ungrouped, as Node's template strings render them. */
static int insp_fmt_num_prop(char *buf, size_t size, const char *key, double value) {
  if (!g_numeric_separator) return snprintf(buf, size, "%s: %.0f", key, value);
  char digits[32];
  int dn = snprintf(digits, sizeof digits, "%.0f", value);
  if (dn < 4) return snprintf(buf, size, "%s: %s", key, digits);
  InspBuf out = {0};
  insp_group_int_into(&out, digits, (size_t)dn);
  ScrStr *grouped = ib_take(&out);
  int n = snprintf(buf, size, "%s: %.*s", key, (int)grouped->len, grouped->data);
  scr_str_release(grouped);
  return n;
}

/* insp_fmt_num_prop's text with the colors formatExtraProperties gives it:
 * the bracketed key takes the 'string' style and the count the 'number'
 * style. The layout measures the entry with the codes stripped, so the
 * plain form is exactly the same text. +1. */
static ScrStr *insp_num_prop(const char *key, double value, bool style_key) {
  char plain[64];
  int n = insp_fmt_num_prop(plain, sizeof plain, key, value);
  if (!insp_styling()) return scr_str_new(plain, (size_t)n);
  const char *digits = plain + strlen(key) + 2;
  InspBuf out = {0};
  if (style_key && !insp_style_open(&out, INSP_STRING)) {
    ib_reset(&out);
    return NULL;
  }
  ib_cstr(&out, key);
  if ((style_key && !insp_style_close(&out, INSP_STRING)) ||
      (ib_cstr(&out, ": "), !insp_style_open(&out, INSP_NUMBER))) {
    ib_reset(&out);
    return NULL;
  }
  ib_cstr(&out, digits);
  if (!insp_style_close(&out, INSP_NUMBER)) {
    ib_reset(&out);
    return NULL;
  }
  ScrStr *styled = ib_take(&out);
  if (scr_exc_pending()) {
    scr_str_release(styled);
    return NULL;
  }
  return styled;
}

static ScrStr *insp_styled_num_prop(const char *key, double value) {
  return insp_num_prop(key, value, true);
}

/* formatNumber: JS ToString EXCEPT -0 renders as '-0'. Under the render's
 * numericSeparator, finite numbers whose text has no exponent group their
 * digits: the integer part from the right and the fractional part from
 * the left (Infinity, NaN and the exponent forms stay as ToString gives
 * them). */
ScrStr *scr_insp_f64(double x) {
  if (x == 0.0 && signbit(x)) return scr_str_new("-0", 2);
  char buf[40];
  size_t n = scr_f64_to_str(x, buf);
  if (!g_numeric_separator || !isfinite(x) || memchr(buf, 'e', n) != NULL)
    return scr_str_new(buf, n);
  size_t start = buf[0] == '-' ? 1 : 0;
  size_t dot = n;
  if (trunc(x) != x) {
    for (size_t i = start; i < n; i++) {
      if (buf[i] == '.') {
        dot = i;
        break;
      }
    }
  }
  InspBuf out = {0};
  ib_bytes(&out, buf, start);
  insp_group_int_into(&out, buf + start, dot - start);
  if (dot < n) {
    ib_char(&out, '.');
    insp_group_frac_into(&out, buf + dot + 1, n - dot - 1);
  }
  return insp_buf_take(&out);
}

/* formatBigInt: the decimal digits group like formatNumber's integers.
 * The renders that are not inspect's (assert messages) keep the plain
 * scr_bigint_inspect. */
ScrStr *scr_insp_bigint(ScrBigInt *v) {
  ScrStr *text = scr_bigint_inspect(v);
  size_t digits = text->len ? text->len - 1 : 0; /* the trailing 'n' */
  if (!g_numeric_separator || digits == 0) return text;
  size_t start = text->data[0] == '-' ? 1 : 0;
  InspBuf out = {0};
  ib_bytes(&out, text->data, start);
  insp_group_int_into(&out, text->data + start, digits - start);
  ib_char(&out, 'n');
  scr_str_release(text);
  return insp_buf_take(&out);
}

/* ── string quoting (strEscape) ──────────────────────────────────────── */

/* The C0 escape table (inspect.js `meta`, entries 0x00-0x1f). */
static const char *const INSP_C0[32] = {
    "\\x00", "\\x01", "\\x02", "\\x03", "\\x04", "\\x05", "\\x06", "\\x07",
    "\\b",   "\\t",   "\\n",   "\\x0B", "\\f",   "\\r",   "\\x0E", "\\x0F",
    "\\x10", "\\x11", "\\x12", "\\x13", "\\x14", "\\x15", "\\x16", "\\x17",
    "\\x18", "\\x19", "\\x1A", "\\x1B", "\\x1C", "\\x1D", "\\x1E", "\\x1F",
};

static bool insp_contains_byte(const char *data, size_t len, char c) {
  return memchr(data, c, len) != NULL;
}

static bool insp_contains_dollar_brace(const char *data, size_t len) {
  for (size_t i = 0; i + 1 < len; i++) {
    if (data[i] == '$' && data[i + 1] == '{') return true;
  }
  return false;
}

/* Quote selection: single quotes; double when the text has ' but no ";
 * backtick when it has both but no ` and no ${. -1 = ", -2 = `, 39 = '. */
static int insp_pick_quote(const char *data, size_t len) {
  if (!insp_contains_byte(data, len, '\'')) return 39;
  if (!insp_contains_byte(data, len, '"')) return -1;
  if (!insp_contains_byte(data, len, '`') && !insp_contains_dollar_brace(data, len)) return -2;
  return 39;
}

static char insp_quote_char(int quote) { return quote == -1 ? '"' : quote == -2 ? '`' : '\''; }

/* strEscape's body between the quotes: escape backslash, C0 (the meta
 * table), DEL + C1 as \xNN (uppercase), lone surrogates as \udNNN
 * (lowercase — Number.prototype.toString(16)), and the single quote only
 * when quoting with '. */
static void insp_escape_into(InspBuf *b, const char *data, size_t len, int quote) {
  for (size_t i = 0; i < len;) {
    size_t start = i;
    uint32_t cp = insp_cp_at(data, len, &i);
    if (cp < 0x20) {
      ib_cstr(b, INSP_C0[cp]);
    } else if (cp == '\'' && quote == 39) {
      ib_cstr(b, "\\'");
    } else if (cp == '\\') {
      ib_cstr(b, "\\\\");
    } else if (cp >= 0x7f && cp <= 0x9f) {
      char esc[8];
      snprintf(esc, sizeof esc, "\\x%02X", cp);
      ib_cstr(b, esc);
    } else if (cp >= 0xd800 && cp <= 0xdfff) {
      char esc[8];
      snprintf(esc, sizeof esc, "\\u%x", cp);
      ib_cstr(b, esc);
    } else {
      ib_bytes(b, data + start, i - start);
    }
  }
}

static void insp_quote_into(InspBuf *b, const char *data, size_t len) {
  int quote = insp_pick_quote(data, len);
  ib_char(b, insp_quote_char(quote));
  insp_escape_into(b, data, len, quote);
  ib_char(b, insp_quote_char(quote));
}

/* ── the frame stack ─────────────────────────────────────────────────── */

typedef struct {
  ScrStr **items;
  size_t len;
  size_t cap;
  bool all_num; /* every entry so far flagged numeric (grouping order) */
  /* A child render failed (its sorted comparator threw) after this frame
   * opened: the frame holds no usable entries and the failure must reach the
   * render's caller instead of being laid out around a missing entry. */
  bool failed;
  const void *seen; /* the value this frame pushed on the seen stack, or NULL */
  size_t indent; /* the indentation this frame added (2, or 3 as an object property under compact true) */
} InspFrame;

static SCR_TL InspFrame *g_frames;
static SCR_TL size_t g_nframes;
static SCR_TL size_t g_frames_cap;
static SCR_TL size_t g_indent;       /* ctx.indentationLvl */
static SCR_TL bool g_no_break;       /* breakLength: Infinity (console.table cells) */
static SCR_TL double g_break_length = 80; /* ctx.breakLength */
static SCR_TL double g_compact = 3; /* ctx.compact: a number, -1 for false, -2 for true */

static SCR_TL bool g_sorted;         /* ctx.sorted === true */
/* ctx.sorted as a comparator function (borrowed): the sort orders each
 * composite's rendered entries by its answer, as Node sorts the output
 * array, instead of by their text. A comparator that throws aborts the
 * whole render: no further frame sorts, and the render's boundary reports
 * the failure with that exception pending (insp_end_tail). */
static SCR_TL const ScrDyn *g_sort_comparator;
static SCR_TL double g_max_array_length = 100; /* ctx.maxArrayLength */
static SCR_TL double g_max_string_length = 10000; /* ctx.maxStringLength */
/* ctx.getters: 0 the labels only, 1 true (every getter runs), 2 'get'
 * (the getters without a setter) and 3 'set' (the getters with one). */
static SCR_TL int g_getters;
static SCR_TL double g_cur_depth;    /* ctx.currentDepth (last-entered composite) */

/* util.inspect's breakLength, compact, sorted and maxArrayLength for the
 * renders that follow (compact false is -1, null and Infinity arrive as
 * Infinity); the call site restores 80, 3, false and 100 after its
 * render. */
void scr_insp_layout(double break_length, double compact, bool sorted, double max_array_length) {
  g_break_length = break_length;
  g_compact = compact;
  g_sorted = sorted;
  g_max_array_length = max_array_length;
}

double scr_insp_max_array_length(void) { return g_max_array_length; }

/* ctx.maxStringLength: the string values formatPrimitive truncates. Set
 * for the length of an inspect render, by the static layout wrapper the
 * lowered calls run in or by the runtime reader; answers the previous
 * value so a wrapper can restore it. */
double scr_insp_max_string_length(double value) {
  double previous = g_max_string_length;
  g_max_string_length = value;
  return previous;
}

/* ctx.getters for the renders that follow, which decides whether an
 * accessor property's getter runs (see insp_getter_runs). Set for the
 * length of an inspect render, by the static layout wrapper the lowered
 * calls run in or by the runtime reader; answers the previous value so a
 * wrapper can restore it. */
double scr_insp_getters(double value) {
  double previous = (double)g_getters;
  g_getters = value >= 3 ? 3 : value >= 2 ? 2 : value >= 1 ? 1 : 0;
  return previous;
}

/* The current ctx.getters, which the lowered per-type helpers read: they
 * are interned per type and shared by every call site, so the option is
 * run-time state. */
double scr_insp_getters_mode(void) { return (double)g_getters; }

static InspFrame *insp_top(void) { return &g_frames[g_nframes - 1]; }

static void insp_circ_reset(void); /* circular-reference state, below */

/* Begin a non-empty composite: formatRaw's `recurseTimes += 1;
 * ctx.currentDepth = recurseTimes` plus the uniform +2 the children
 * format under. `recurse` is the CHILDREN's recursion depth. */
/* A value whose frame the next scr_insp_begin opens: that frame pushes it
 * on the seen stack (the runtime inspector's class instances). */
static SCR_TL const void *g_pending_seen;

/* An inherited value renders at the object's own recursion depth, so its
 * frame begins at 1 like a top-level value's. The per-render reset must
 * not run for it: a cycle that passes only through inherited properties
 * would restart the seen stack on every step and never reach the circular
 * check. Counted, since several inherited values can nest. */
static SCR_TL int g_insp_hold_seen;

void scr_insp_begin(double recurse) {
  /* a fresh top-level value: Node's per-inspect ctx */
  if (recurse == 1 && g_insp_hold_seen == 0) insp_circ_reset();
  if (g_nframes == g_frames_cap) {
    g_frames_cap = g_frames_cap ? g_frames_cap * 2 : 8;
    g_frames = realloc(g_frames, g_frames_cap * sizeof(InspFrame));
    if (!g_frames) insp_oom();
  }
  InspFrame *f = &g_frames[g_nframes++];
  f->items = NULL;
  f->len = 0;
  f->cap = 0;
  f->all_num = true;
  f->failed = false;
  f->seen = NULL;
  g_cur_depth = recurse;
  f->indent = 2;
  g_indent += f->indent;
  if (g_pending_seen) {
    const void *v = g_pending_seen;
    g_pending_seen = NULL;
    scr_insp_seen_push(v);
  }
}

/* Node's indentation bookkeeping has no finally: a throw that leaves a
 * formatter (formatMap's `indentationLvl += 2`, formatProperty's `+= diff`)
 * skips its decrement, and when a getter's try contains that throw the rest
 * of the inspect call prints at the leaked level. The first frame that
 * unwinds for a failure records the level Node's formatters still held at
 * the throw; a contained failure (insp_accessor_text) carries it forward. */
static SCR_TL bool g_fail_indent_set;
static SCR_TL size_t g_fail_indent;

static void insp_note_fail_indent(size_t indent) {
  if (g_fail_indent_set) return;
  g_fail_indent_set = true;
  g_fail_indent = indent;
}

/* Drop the top frame without emitting it, for a render that failed after
 * its frame opened: the exception is pending and the caller unwinds. */
static void insp_frame_pop(void) {
  if (g_nframes == 0) return;
  /* The frame's own formatter was running when its child failed. */
  if (scr_exc_pending()) insp_note_fail_indent(g_indent);
  InspFrame *f = &g_frames[--g_nframes];
  for (size_t i = 0; i < f->len; i++) scr_str_release(f->items[i]);
  free(f->items);
  g_indent -= f->indent;
}

/* A child render failed inside the frame that is open: the frame must not
 * lay out or style the text it already holds, and its end answers NULL so
 * the failure walks up to the render's boundary. */
static SCR_TL size_t g_fail_floor; /* frames the current render owns start here */

static void insp_fail_frame(void) {
  /* Only the frames the current render opened are marked: a failure inside
   * reentrant user code (a stylize callback that inspects a value, say) ends
   * that inner render, and a program that handles its exception keeps the
   * render that called it alive. */
  if (g_nframes > g_fail_floor) insp_top()->failed = true;
}

/* Undo scr_insp_prop_child for a property whose value never composed: the
 * frame's own entries restore it in scr_insp_property, and a value that
 * failed composes nothing to restore it. */
static void insp_prop_child_undo(void) {
  if (g_compact == -2) g_indent -= 1;
}

/* The text a composing helper answers, with the rule applied at the helper:
 * a style callback that threw inside it leaves the partial text to drop, and
 * the failure propagates as NULL instead of unstyled output. */
static ScrStr *insp_buf_take(InspBuf *b) {
  ScrStr *out = ib_take(b);
  if (scr_exc_pending()) {
    scr_str_release(out);
    return NULL;
  }
  return out;
}

/* A public render boundary's answer: no text while an exception is pending,
 * even when a frame composed some before it failed, so a caller composing a
 * message cannot swallow the exception into text of its own. */
static ScrStr *insp_boundary(ScrStr *out) {
  /* Every failing render path answers NULL and never text with an exception
   * pending. This assertion makes the test suite catch a path that still
   * composes text before it fails; the release below keeps it safe in a
   * build without assertions. */
  assert(out == NULL || !scr_exc_pending());
  if (out != NULL && scr_exc_pending()) {
    scr_str_release(out);
    return NULL;
  }
  return out;
}

/* Whether the render in progress has failed: a sorted comparator or a
 * stylize callback threw (insp_end_tail, insp_styled), or a child render
 * answered NULL with the exception pending. Nothing past this point runs
 * program code, so no getter, custom inspector or comparator runs on a
 * value whose inspection already owes the caller an exception, and none
 * of them can swallow that exception into the text being built. */
static bool insp_failed(void) { return scr_exc_pending(); }

/* Append one already-rendered entry (borrowed; retained here). is_num
 * mirrors `typeof value[i] === 'number'` — it decides grid grouping's
 * padStart/padEnd order. */
void scr_insp_entry(ScrStr *s, bool is_num) {
  InspFrame *f = insp_top();
  /* A child render answers NULL with the exception pending. The entry is not
   * stored: the frame is marked failed so its own end drops it and answers
   * NULL, and the failure walks up the frame stack the same way. */
  if (s == NULL) {
    f->failed = true;
    return;
  }
  if (f->len == f->cap) {
    f->cap = f->cap ? f->cap * 2 : 8;
    f->items = realloc(f->items, f->cap * sizeof(ScrStr *));
    if (!f->items) insp_oom();
  }
  f->items[f->len++] = scr_str_retain(s);
  if (!is_num) f->all_num = false;
}

/* ── circular references (Node's <ref *N> / [Circular *N]) ────────────
 * Recursive record/class types permit runtime reference cycles, and Node
 * renders them with formatValue's seen/circular machinery: a value
 * already ON the current traversal stack renders as `[Circular *N]` (N
 * assigned at first detection, in discovery order), and every rendering
 * of a so-numbered value gets the `<ref *N> ` prefix at its close. The
 * compiler-emitted helpers over CYCLE-CAPABLE composites drive exactly
 * that protocol: circ_check first (before the empty-literal and depth
 * answers — Node's order: a circular value beyond the depth budget still
 * says Circular), seen_push after begin, ref_wrap around end's result.
 * The circular MAP persists for one whole top-level inspect — begin(1)
 * is the per-value reset (a root composite's first frame). */
typedef struct {
  const void *ptr;
  int id; /* circular id (0 while only on the stack) */
} InspSeenEnt;

static SCR_TL InspSeenEnt *g_seen;
static SCR_TL size_t g_nseen;
/* util.format's %o (scr_insp_dyn_hidden): this render shows hidden own
 * properties, like util.inspect's showHidden. */
static SCR_TL bool g_show_hidden;
/* The call a showHidden render answers for (its API name, and whether it is
 * util.format's %o), named in the refusal of the kinds whose hidden entries
 * the walk does not render. */
static SCR_TL const char *g_hidden_surface;
static SCR_TL bool g_hidden_spec;
static SCR_TL size_t g_seen_cap;
/* Detection-numbered circular targets (persist across the call). */
static SCR_TL const void *g_circ[64];
static SCR_TL int g_ncirc;

static void insp_circ_reset(void) {
  g_nseen = 0;
  g_ncirc = 0;
}

static int insp_circ_id(const void *v) {
  for (int i = 0; i < g_ncirc; i++) {
    if (g_circ[i] == v) return i + 1;
  }
  return 0;
}

double scr_insp_circ_check(const void *v) {
  for (size_t i = 0; i < g_nseen; i++) {
    if (g_seen[i].ptr != v) continue;
    int id = insp_circ_id(v);
    if (id == 0 && g_ncirc < (int)(sizeof g_circ / sizeof *g_circ)) {
      g_circ[g_ncirc++] = v;
      id = g_ncirc;
    }
    return (double)id;
  }
  return 0;
}

void scr_insp_seen_push(const void *v) {
  if (g_nseen == g_seen_cap) {
    g_seen_cap = g_seen_cap ? g_seen_cap * 2 : 8;
    g_seen = realloc(g_seen, g_seen_cap * sizeof(InspSeenEnt));
    if (!g_seen) insp_oom();
  }
  g_seen[g_nseen].ptr = v;
  g_seen[g_nseen].id = 0;
  g_nseen++;
  if (g_nframes > 0) insp_top()->seen = v;
}

ScrStr *scr_insp_circular(double id) {
  char buf[32];
  int n = snprintf(buf, sizeof buf, "[Circular *%.0f]", id);
  return insp_styled_lit(buf, (size_t)n, INSP_SPECIAL);
}

/* The native value behind a checked view the walk is about to render (a
 * typed array or record held by reference): the key its container entry
 * uses, which is the key the compiled inspect helpers push for the same
 * value. Consumed by the next container. */
static SCR_TL const void *g_seen_alias;

/* The seen-stack key of an untyped array or object: itself, or the native
 * value it is a view of. */
static const void *insp_container_key(const ScrDyn *d) {
  const void *key = g_seen_alias ? g_seen_alias : d;
  g_seen_alias = NULL;
  return key;
}

/* Pops the value's seen entry after its frame closed. scr_insp_end already
 * wrote the `<ref *N>` prefix of a circular target. A NULL body is that
 * frame's failed render (the exception is pending): the entry still leaves
 * the seen stack, and the caller unwinds. */
ScrStr *scr_insp_ref_wrap(const void *v, ScrStr *s) {
  (void)v;
  if (g_nseen > 0) g_nseen--;
  if (!s) return NULL;
  return scr_str_retain(s);
}

/* formatRaw's Date base: toISOString(), or toString()'s "Invalid Date"
 * when the time value is NaN (the only time value outside the ISO range). */
/* util.inspect's placeholder past the depth limit for an instance whose
 * inspector returns `this` there: `[cls]`, in the special style. */
static ScrStr *insp_bracketed_class(const char *cls) {
  InspBuf out = {0};
  ib_char(&out, '[');
  ib_cstr(&out, cls);
  ib_char(&out, ']');
  return insp_styled(ib_take(&out), INSP_SPECIAL);
}

/* The length of a rendered body's circular-target prefix, `<ref *N> `
 * style-wrapped included (Node writes it BEFORE a custom inspector's class
 * name: `<ref *1> DatabaseSync { ... }`). 0 when the body has none. */
static size_t insp_ref_prefix_len(const ScrStr *body) {
  if (body->len < 8) return 0;
  size_t probe = body->len < 64 ? body->len : 64;
  const char *at = NULL;
  for (size_t i = 0; i + 6 <= probe; i++) {
    if (body->data[i] == '<' && memcmp(body->data + i, "<ref *", 6) == 0) {
      at = body->data + i;
      break;
    }
  }
  if (at == NULL) return 0;
  size_t start = (size_t)(at - body->data);
  /* Only style escapes may precede the marker. */
  if (start > 0 && (unsigned char)body->data[0] != 0x1b) return 0;
  const char *gt = memchr(at + 6, '>', probe - start - 6);
  if (gt == NULL) return 0;
  size_t end = (size_t)(gt - body->data) + 1;
  /* An optional style close, then the separating space. */
  while (end < body->len && (unsigned char)body->data[end] == 0x1b) {
    end++;
    if (end < body->len && body->data[end] == '[') {
      end++;
      while (end < body->len &&
             ((body->data[end] >= '0' && body->data[end] <= '9') || body->data[end] == ';'))
        end++;
      if (end < body->len) end++; /* the final letter */
    }
  }
  if (end < body->len && body->data[end] == ' ') end++;
  return end;
}

ScrStr *scr_insp_date(double ms) {
  if (isnan(ms)) return scr_str_new("Invalid Date", 12);
  return scr_date_to_iso(ms);
}

/* remainingText: the "... N more items" tail entry. */
ScrStr *scr_insp_more_items(double remaining) {
  char buf[64];
  int n = snprintf(buf, sizeof buf, "... %.0f more item%s", remaining, remaining > 1 ? "s" : "");
  return scr_str_new(buf, (size_t)n);
}

/* groupArrayElements: the grid layout for arrays with more than six
 * entries. Rewrites the frame's items in place when grouping applies. */
static void insp_group(InspFrame *f, bool trailing_more) {
  size_t output_len = f->len - (trailing_more ? 1 : 0);
  double total_length = 0;
  double max_length = 0;
  size_t *data_len = malloc((output_len ? output_len : 1) * sizeof(size_t));
  if (!data_len) insp_oom();
  for (size_t i = 0; i < output_len; i++) {
    size_t w = insp_entry_width(f->items[i]);
    data_len[i] = w;
    total_length += (double)w + 2;
    if ((double)w > max_length) max_length = (double)w;
  }
  double actual_max = max_length + 2;
  if (actual_max * 3 + (double)g_indent < g_break_length &&
      (total_length / actual_max > 5 || max_length <= 6)) {
    double approx_char_heights = 2.5;
    double average_bias = sqrt(actual_max - total_length / (double)f->len);
    double biased_max = fmax(actual_max - 3 - average_bias, 1);
    double columns_d = fmin(
        fmin(round(sqrt(approx_char_heights * biased_max * (double)output_len) / biased_max),
             floor((g_break_length - (double)g_indent) / actual_max)),
        fmin(g_compact * 4, 15));
    if (columns_d <= 1) {
      free(data_len);
      return;
    }
    size_t columns = (size_t)columns_d;
    size_t *max_line_length = malloc(columns * sizeof(size_t));
    if (!max_line_length) insp_oom();
    for (size_t i = 0; i < columns; i++) {
      size_t line_max = 0;
      for (size_t j = i; j < output_len; j += columns) {
        if (data_len[j] > line_max) line_max = data_len[j];
      }
      max_line_length[i] = line_max + 2;
    }
    bool pad_start = f->all_num;
    ScrStr **tmp = NULL;
    size_t tmp_len = 0, tmp_cap = 0;
    for (size_t i = 0; i < output_len; i += columns) {
      size_t max = i + columns < output_len ? i + columns : output_len;
      InspBuf line = {0};
      size_t j = i;
      for (; j + 1 < max; j++) {
        size_t width = data_len[j];
        size_t target = max_line_length[j - i];
        if (pad_start) {
          if (target > width + 2) ib_spaces(&line, target - width - 2);
          ib_str(&line, f->items[j]);
          ib_cstr(&line, ", ");
        } else {
          ib_str(&line, f->items[j]);
          ib_cstr(&line, ", ");
          if (target > width + 2) ib_spaces(&line, target - width - 2);
        }
      }
      if (pad_start) {
        size_t width = data_len[j];
        size_t target = max_line_length[j - i] - 2;
        if (target > width) ib_spaces(&line, target - width);
        ib_str(&line, f->items[j]);
      } else {
        ib_str(&line, f->items[j]);
      }
      if (tmp_len == tmp_cap) {
        tmp_cap = tmp_cap ? tmp_cap * 2 : 8;
        tmp = realloc(tmp, tmp_cap * sizeof(ScrStr *));
        if (!tmp) insp_oom();
      }
      tmp[tmp_len++] = ib_take(&line);
    }
    if (trailing_more) {
      if (tmp_len == tmp_cap) {
        tmp_cap += 1;
        tmp = realloc(tmp, tmp_cap * sizeof(ScrStr *));
        if (!tmp) insp_oom();
      }
      tmp[tmp_len++] = scr_str_retain(f->items[f->len - 1]);
    }
    for (size_t i = 0; i < f->len; i++) scr_str_release(f->items[i]);
    free(f->items);
    f->items = tmp;
    f->len = tmp_len;
    f->cap = tmp_cap;
    free(max_line_length);
  }
  free(data_len);
}

static int insp_item_cmp(const void *a, const void *b) {
  return scr_str_cmp_u16(*(ScrStr *const *)a, *(ScrStr *const *)b);
}

/* The sorted comparator's answer for two entries: comparefn(x, y) < 0, the
 * slots holding the two rendered strings. */
static bool insp_item_less(void *ctx, uint64_t x, uint64_t y, bool *failed) {
  const ScrDyn *comparator = ctx;
  ScrDyn *argv[2] = {scr_dyn_new_str((ScrStr *)(uintptr_t)x),
                     scr_dyn_new_str((ScrStr *)(uintptr_t)y)};
  double user_scope = insp_user_scope_begin();
  ScrDyn *result = scr_dyn_call((ScrDyn *)comparator, argv, 2, "comparefn");
  /* The answer's numeric coercion (valueOf) is user code: it runs in the
   * comparator's nested context. */
  double value = 0;
  bool ok = result != NULL && scr_dyn_number_coerce_js(result, &value);
  insp_user_scope_end(user_scope);
  scr_dyn_release(argv[0]);
  scr_dyn_release(argv[1]);
  scr_dyn_release(result);
  if (!ok || scr_exc_pending()) {
    *failed = true;
    return false;
  }
  return value < 0;
}

/* Orders entries [from, f->len) with ctx.sorted's comparator, V8's sort as
 * Array.prototype.sort runs it; false when the comparator threw, which
 * leaves `f` unsorted and the exception pending. The comparator runs
 * program code, whose own rendering can move the frame storage, so the
 * frame is read again before the order is written back. */
static bool insp_sort_items(InspFrame *f, size_t from) {
  size_t frame_idx = (size_t)(f - g_frames);
  size_t count = f->len - from;
  uint64_t *slots = malloc(count * sizeof *slots);
  if (!slots) insp_oom();
  for (size_t i = 0; i < count; i++) slots[i] = (uint64_t)(uintptr_t)f->items[from + i];
  if (!scr_sort_slots_with(slots, count, insp_item_less, (void *)g_sort_comparator)) {
    free(slots);
    return false;
  }
  f = &g_frames[frame_idx];
  for (size_t i = 0; i < count; i++) f->items[from + i] = (ScrStr *)(uintptr_t)slots[i];
  free(slots);
  return true;
}

/* Releases the top frame's entries and pops it: a rendering that must abort
 * before its layout (a sorted comparator that threw) leaves the walk's
 * frame stack as the aborted render found it. */
static void insp_frame_drop(void) {
  InspFrame *f = insp_top();
  for (size_t i = 0; i < f->len; i++) scr_str_release(f->items[i]);
  free(f->items);
  g_nframes--;
}

/* isBelowBreakLength: UTF-16 lengths against ctx.breakLength. */
static bool insp_below_break_length(InspFrame *f, size_t start, const ScrStr *base) {
  size_t total = f->len + start;
  if ((double)(total + f->len) > g_break_length) return false;
  for (size_t i = 0; i < f->len; i++) {
    total += insp_entry_len(f->items[i]);
    if ((double)total > g_break_length) return false;
  }
  return base->len == 0 || !insp_contains_byte(base->data, base->len, '\n');
}

/* sorted: true orders entries by their rendered text, in UTF-16 code-unit
 * order. Node sorts an object-type composite's whole output, and an array's
 * or typed array's trailing own-property entries only — its `keys`, after
 * the elements, the hidden extras, and any "... N more items" tail — and
 * only when there are at least two of them. */
#define INSP_SORT_ALL ((size_t)-1)

/* reduceToSingleString for a numeric or false compact (only a compact of
 * at least 1 groups arrays and tries the single line). Pops the
 * frame. base/b0/b1 are borrowed; +1 result. `recurse` is the frame's
 * recurseTimes (the children's depth); array_extras marks kArrayExtrasType
 * (grid grouping applies); trailing_more marks a "... N more items" tail
 * entry (excluded from the grid); sort_tail is the number of trailing
 * entries sorted, or INSP_SORT_ALL for the whole frame. */
static ScrStr *insp_promise_rejected_entry(ScrStr *text) {
  /* Always consumes `text`, the failure path included. */
  ScrStr *tag = insp_styled_lit("<rejected>", 10, INSP_SPECIAL);
  if (!tag) {
    scr_str_release(text);
    return NULL; /* the tag's styling failed; exception pending */
  }
  InspBuf eb = {0};
  ib_str(&eb, tag);
  scr_str_release(tag);
  ib_char(&eb, ' ');
  ib_bytes(&eb, text->data, text->len);
  scr_str_release(text);
  return insp_buf_take(&eb);
}

static ScrStr *insp_promise_braced(ScrStr *entry, double recurse) {
  scr_insp_entry(entry, false);
  ScrStr *base = scr_str_new("", 0);
  ScrStr *b0 = scr_str_new("Promise {", 9);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  return out;
}

static ScrStr *insp_promise_finish(ScrPromise *p, ScrStr *entry, double recurse) {
  ScrStr *out = insp_promise_braced(entry, recurse);
  if (p == NULL) return out;
  ScrStr *wrapped = scr_insp_ref_wrap(p, out);
  scr_str_release(out);
  return wrapped;
}

static void insp_promise_abandon(ScrPromise *p) {
  insp_frame_pop();
  if (p != NULL && g_nseen > 0 && g_seen[g_nseen - 1].ptr == p) g_nseen--;
}

static ScrStr *insp_promise_pending_body(double recurse) {
  scr_insp_begin(recurse + 1);
  ScrStr *entry = insp_styled_lit("<pending>", 9, INSP_SPECIAL);
  ScrStr *out = insp_promise_finish(NULL, entry, recurse);
  scr_str_release(entry);
  return out;
}

bool scr_insp_promise_blocks(ScrPromise *p, double recurse, double depth) {
  if (recurse == 0 && g_insp_hold_seen == 0) insp_circ_reset();
  if (scr_insp_circ_check(p) > 0) return true;
  if (recurse > depth) return true;
  scr_insp_begin(recurse + 1);
  scr_insp_seen_push(p);
  return false;
}

ScrStr *scr_insp_promise_blocked(ScrPromise *p, double recurse, double depth) {
  double circular = scr_insp_circ_check(p);
  if (circular > 0) return scr_insp_circular(circular);
  (void)recurse;
  (void)depth;
  return insp_styled_lit("[Promise]", 9, INSP_SPECIAL);
}

ScrStr *scr_insp_promise_fulfilled(ScrPromise *p, ScrStr *body, double recurse, double depth) {
  (void)depth;
  if (body == NULL || scr_exc_pending()) {
    insp_promise_abandon(p);
    return NULL;
  }
  return insp_promise_finish(p, body, recurse);
}

ScrStr *scr_insp_promise_rejected(ScrPromise *p, double recurse, double depth) {
  if (scr_insp_promise_blocks(p, recurse, depth))
    return scr_insp_promise_blocked(p, recurse, depth);
  ScrDyn *reason = scr_promise_reason_dyn(p);
  ScrStr *text = scr_insp_dyn(reason, recurse + 1, depth);
  scr_dyn_release(reason);
  if (!text || scr_exc_pending()) {
    if (text) scr_str_release(text);
    insp_promise_abandon(p);
    return NULL;
  }
  ScrStr *entry = insp_promise_rejected_entry(text);
  ScrStr *out = insp_promise_finish(p, entry, recurse);
  scr_str_release(entry);
  return out;
}

ScrStr *scr_insp_promise_pending(ScrPromise *p, double recurse, double depth) {
  if (recurse == 0 && g_insp_hold_seen == 0) insp_circ_reset();
  if (scr_insp_circ_check(p) > 0 || recurse > depth)
    return scr_insp_promise_blocked(p, recurse, depth);
  return insp_promise_pending_body(recurse);
}

static ScrStr *insp_end_tail(ScrStr *base, ScrStr *b0, ScrStr *b1, double recurse, bool array_extras,
                             bool trailing_more, size_t sort_tail) {
  size_t frame_idx = g_nframes - 1;
  InspFrame *f = &g_frames[frame_idx];
  /* A child failed while this frame's formatter ran: Node's level then
   * still holds the frame's own increment. */
  if (f->failed || scr_exc_pending()) insp_note_fail_indent(g_indent);
  /* The frame's indentation is given back before either exit below: a
   * failed frame answers NULL, and its drop does not restore it. */
  g_indent -= f->indent;
  /* A frame closes with text only when nothing failed while it was open: a
   * child that left an exception pending (even one no loop marked) ends the
   * inspection here, before any layout or style dispatch. */
  if (f->failed || scr_exc_pending()) {
    insp_frame_drop();
    return NULL;
  }
  if (g_sorted && f->len > 1 && !scr_exc_pending()) {
    size_t from = 0;
    if (sort_tail != INSP_SORT_ALL) {
      from = sort_tail > 1 && sort_tail <= f->len ? f->len - sort_tail : f->len;
    }
    if (from < f->len) {
      if (g_sort_comparator) {
        if (!insp_sort_items(f, from)) {
          /* Node sorts after the frame's formatter returned: its own
           * increment is already given back. */
          insp_note_fail_indent(g_indent);
          insp_frame_drop();
          return NULL;
        }
        f = &g_frames[frame_idx];
      } else {
        qsort(f->items + from, f->len - from, sizeof *f->items, insp_item_cmp);
      }
    }
  }
  /* Node adds a circular target's `<ref *N>` to the base before it chooses
   * the layout, so the reference counts toward the line width. */
  ScrStr *ref_base = NULL;
  ScrStr *ref_open = NULL;
  int ref_id = f->seen ? insp_circ_id(f->seen) : 0;
  if (ref_id) {
    char buf[32];
    int n = snprintf(buf, sizeof buf, "<ref *%d>", ref_id);
    InspBuf rb = {0};
    if (!insp_span(&rb, INSP_SPECIAL, buf, (size_t)n)) {
      /* The prefix's span failed: the frame ends here, before any layout. */
      ib_reset(&rb);
      insp_frame_drop();
      return NULL;
    }
    if (g_compact == -2) {
      /* Node's compact: true keeps the reference on the opening brace. */
      ib_char(&rb, ' ');
      ib_str(&rb, b0);
      ref_open = ib_take(&rb);
      b0 = ref_open;
    } else {
      if (base->len) {
        ib_char(&rb, ' ');
        ib_str(&rb, base);
      }
      ref_base = ib_take(&rb);
      base = ref_base;
    }
    /* The prefix's spans take style callbacks: a failure there ends the
     * frame here, before any layout or further dispatch. */
    if (insp_failed()) {
      if (ref_base) scr_str_release(ref_base);
      if (ref_open) scr_str_release(ref_open);
      insp_frame_drop();
      return NULL;
    }
  }
  /* Styling the prefix runs `inspect.styles.special`'s getter, and a getter
   * that inspects another value pushes frame storage that can reallocate
   * it: read the frame again rather than through the pointer cached before
   * the style call. */
  f = insp_top();
  size_t entries = f->len;
  bool compact = g_compact >= 1;
  if (compact && array_extras && entries > 6) insp_group(f, trailing_more);
  InspBuf out = {0};
  if (g_compact == -2) {
    /* Node's compact: true: one line when it fits, otherwise every entry on
     * its own line with the opening brace in front of the first one (the
     * closing brace behind the last). */
    if (insp_below_break_length(f, 0, base)) {
      ib_str(&out, b0);
      if (base->len) {
        ib_char(&out, ' ');
        ib_str(&out, base);
      }
      ib_char(&out, ' ');
      for (size_t i = 0; i < f->len; i++) {
        if (i) ib_cstr(&out, ", ");
        ib_str(&out, f->items[i]);
      }
      ib_char(&out, ' ');
      ib_str(&out, b1);
      goto done;
    }
    ib_str(&out, b0);
    if (base->len == 0 && insp_utf16_len(b0->data, b0->len) == 1) {
      ib_char(&out, ' ');
    } else {
      if (base->len) {
        ib_char(&out, ' ');
        ib_str(&out, base);
      }
      ib_char(&out, '\n');
      ib_spaces(&out, g_indent + 2);
    }
    for (size_t i = 0; i < f->len; i++) {
      if (i) ib_cstr(&out, ",\n");
      if (i) ib_spaces(&out, g_indent + 2);
      ib_str(&out, f->items[i]);
    }
    ib_char(&out, ' ');
    ib_str(&out, b1);
    goto done;
  }
  if (compact && g_cur_depth - recurse < g_compact && entries == f->len) {
    size_t start = f->len + g_indent + insp_utf16_len(b0->data, b0->len) +
                   insp_utf16_len(base->data, base->len) + 10;
    if (insp_below_break_length(f, start, base)) {
      bool multiline = false;
      for (size_t i = 0; i < f->len && !multiline; i++) {
        multiline = insp_contains_byte(f->items[i]->data, f->items[i]->len, '\n');
      }
      if (!multiline) {
        if (base->len) {
          ib_str(&out, base);
          ib_char(&out, ' ');
        }
        ib_str(&out, b0);
        ib_char(&out, ' ');
        for (size_t i = 0; i < f->len; i++) {
          if (i) ib_cstr(&out, ", ");
          ib_str(&out, f->items[i]);
        }
        ib_char(&out, ' ');
        ib_str(&out, b1);
        goto done;
      }
    }
  }
  if (base->len) {
    ib_str(&out, base);
    ib_char(&out, ' ');
  }
  ib_str(&out, b0);
  for (size_t i = 0; i < f->len; i++) {
    ib_cstr(&out, i ? ",\n" : "\n");
    ib_spaces(&out, g_indent + 2);
    ib_str(&out, f->items[i]);
  }
  ib_char(&out, '\n');
  ib_spaces(&out, g_indent);
  ib_str(&out, b1);
done:;
  for (size_t i = 0; i < f->len; i++) scr_str_release(f->items[i]);
  free(f->items);
  g_nframes--;
  if (ref_base) scr_str_release(ref_base);
  if (ref_open) scr_str_release(ref_open);
  return insp_buf_take(&out);
}

/* The generated container walks: an object-type composite sorts its whole
 * frame, and an array walk, whose entries are elements only, sorts none of
 * them. */
ScrStr *scr_insp_end(ScrStr *base, ScrStr *b0, ScrStr *b1, double recurse, bool array_extras,
                     bool trailing_more) {
  return insp_end_tail(base, b0, b1, recurse, array_extras, trailing_more,
                       array_extras ? 0 : INSP_SORT_ALL);
}

/* ── nested inspections ──────────────────────────────────────────────
 * A custom inspect that renders another value with util.inspect
 * (PerformanceEntry's `${constructor.name} ${inspect(this.toJSON(),
 * opts)}`): Node runs that inspect in a fresh context — indentation,
 * depth tracking and the circular bookkeeping start over — and the
 * caller re-indents the result's lines at its own level. nested_begin
 * sets the fresh context aside the caller's; nested_end restores the
 * caller's and answers `prefix inner` with every newline re-indented
 * (+1; both borrowed). */
typedef struct {
  size_t indent;
  double cur_depth;
  InspSeenEnt *seen;
  size_t nseen;
  size_t seen_cap;
  const void *circ[64];
  int ncirc;
  size_t nframes;
  size_t fail_floor;
  /* The walk's one-shot hand-offs to the next frame or container (a seen
   * entry the next scr_insp_begin pushes, the seen key of the next
   * container) and the inherited-value hold: they belong to the outer walk,
   * and a reentrant render that consumed them would steal the outer frame's
   * circular bookkeeping. The verbatim slot is the outer top-level render's
   * too. */
  const void *pending_seen;
  const void *seen_alias;
  int hold_seen;
  ScrDyn **verbatim_out;
  /* The walk's record of Node's leaked indentation (g_fail_indent): a
   * failure inside the nested render is that render's own. */
  bool fail_indent_set;
  size_t fail_indent;
} InspSaved;

static SCR_TL InspSaved *g_saved;
static SCR_TL size_t g_nsaved;
static SCR_TL size_t g_saved_cap;

void scr_insp_nested_begin(void) {
  if (g_nsaved == g_saved_cap) {
    g_saved_cap = g_saved_cap ? g_saved_cap * 2 : 4;
    g_saved = realloc(g_saved, g_saved_cap * sizeof(InspSaved));
    if (!g_saved) insp_oom();
  }
  InspSaved *sv = &g_saved[g_nsaved++];
  sv->indent = g_indent;
  sv->cur_depth = g_cur_depth;
  sv->seen = g_seen;
  sv->nseen = g_nseen;
  sv->seen_cap = g_seen_cap;
  memcpy(sv->circ, g_circ, sizeof g_circ);
  sv->ncirc = g_ncirc;
  sv->nframes = g_nframes;
  sv->fail_floor = g_fail_floor;
  sv->pending_seen = g_pending_seen;
  sv->seen_alias = g_seen_alias;
  sv->hold_seen = g_insp_hold_seen;
  sv->verbatim_out = g_verbatim_out;
  sv->fail_indent_set = g_fail_indent_set;
  sv->fail_indent = g_fail_indent;
  g_indent = 0;
  g_cur_depth = 0;
  g_seen = NULL;
  g_nseen = g_seen_cap = 0;
  g_ncirc = 0;
  /* The nested render owns only the frames it opens: a failure inside it
   * marks none of the caller's. */
  g_fail_floor = g_nframes;
  g_pending_seen = NULL;
  g_seen_alias = NULL;
  g_insp_hold_seen = 0;
  g_verbatim_out = NULL;
  g_fail_indent_set = false;
}

/* Program code the walk calls outside any frame of its own (a stack, tag or
 * option getter, a toJSON): it can inspect or log another value, which
 * starts a render of its own. That render runs in a nested context, so it
 * neither consumes the hand-offs meant for the walk's next frame nor resets
 * the walk's seen stack and circular numbering. */

/* Gives the caller's state back from a saved nested context, after the
 * nested render's frames were dropped. The seen storage is the nested
 * render's own and is freed. */
static void insp_saved_restore(const InspSaved *sv) {
  free(g_seen);
  g_seen = sv->seen;
  g_nseen = sv->nseen;
  g_seen_cap = sv->seen_cap;
  memcpy(g_circ, sv->circ, sizeof g_circ);
  g_ncirc = sv->ncirc;
  g_fail_floor = sv->fail_floor;
  g_pending_seen = sv->pending_seen;
  g_seen_alias = sv->seen_alias;
  g_insp_hold_seen = sv->hold_seen;
  g_verbatim_out = sv->verbatim_out;
  g_fail_indent_set = sv->fail_indent_set;
  g_fail_indent = sv->fail_indent;
}

/* Drops the frames above `nframes`: a nested render that failed with its
 * frames still open. */
static void insp_frames_drop_to(size_t nframes) {
  while (g_nframes > nframes) {
    InspFrame *f = &g_frames[--g_nframes];
    for (size_t i = 0; i < f->len; i++) scr_str_release(f->items[i]);
    free(f->items);
  }
}

/* nested_end's restore alone: the caller's context returns. */
void scr_insp_nested_restore(void) {
  InspSaved *sv = &g_saved[--g_nsaved];
  /* The nested render may have failed with its frames still open: drop them
   * here, as the unwind does, so the caller's walk keeps its own. */
  insp_frames_drop_to(sv->nframes);
  g_indent = sv->indent;
  g_cur_depth = sv->cur_depth;
  insp_saved_restore(sv);
}

ScrStr *scr_insp_nested_end(ScrStr *prefix, ScrStr *inner) {
  InspSaved *sv = &g_saved[--g_nsaved];
  insp_frames_drop_to(sv->nframes);
  g_indent = sv->indent;
  g_cur_depth = sv->cur_depth;
  insp_saved_restore(sv);
  if (!inner) return NULL; /* the nested render failed; exception pending */
  /* An inner render that composed text and still left an exception pending
   * answers nothing, as at the outer boundaries. */
  if (scr_exc_pending()) return NULL; /* both inputs are borrowed */
  InspBuf out = {0};
  ib_str(&out, prefix);
  ib_char(&out, ' ');
  for (size_t i = 0; i < inner->len; i++) {
    char c = inner->data[i];
    ib_char(&out, c);
    if (c == '\n') ib_spaces(&out, g_indent);
  }
  return insp_buf_take(&out);
}

/* The inspector's state at the start of a top-level render. A render that
 * an inspection refusal ends leaves its compiled frames open: the Error
 * propagates out of the emitted helpers before their scr_insp_end and
 * scr_insp_nested_end calls. The emitted render takes a mark first and
 * unwinds to it on every exit (lower-inspect.ts), so later renders start
 * from the state the refused one found. */
typedef struct {
  size_t nframes;
  size_t nsaved;
  size_t nseen;
  size_t ncall;
  size_t indent;
  double cur_depth;
  /* The seen entry handed to the next frame when the mark was taken: a
   * render that a getter or callback runs between that hand-off and the
   * frame it is meant for gives it back as it found it. */
  const void *pending_seen;
  /* The open frame's failure mark when the mark was taken: a render the
   * caller's try contains (a compiled getter's) can mark that frame as it
   * fails, and the caught failure must not end the frame's own render. */
  bool top_failed;
} InspMark;

static size_t insp_call_depth(void);         /* custom calls open, below */
static void insp_call_unwind(size_t ncall); /* their options, below */

static SCR_TL InspMark *g_marks;
static SCR_TL size_t g_nmarks;
static SCR_TL size_t g_marks_cap;

void scr_insp_mark(void) {
  if (g_nmarks == g_marks_cap) {
    g_marks_cap = g_marks_cap ? g_marks_cap * 2 : 4;
    g_marks = realloc(g_marks, g_marks_cap * sizeof(InspMark));
    if (!g_marks) insp_oom();
  }
  g_marks[g_nmarks++] = (InspMark){g_nframes,       g_nsaved,  g_nseen,       insp_call_depth(),
                                   g_indent,        g_cur_depth, g_pending_seen,
                                   g_nframes > 0 && insp_top()->failed};
}

void scr_insp_unwind(void) {
  InspMark m = g_marks[--g_nmarks];
  insp_call_unwind(m.ncall);
  insp_frames_drop_to(m.nframes);
  /* Innermost first, so the last context restored is the outermost one the
   * refused render opened: its fail floor, leaked-indentation record and
   * hand-offs are the caller's. */
  while (g_nsaved > m.nsaved) insp_saved_restore(&g_saved[--g_nsaved]);
  if (g_nseen > m.nseen) g_nseen = m.nseen;
  g_indent = m.indent;
  g_cur_depth = m.cur_depth;
  g_pending_seen = m.pending_seen;
  if (g_nframes > 0 && g_nframes == m.nframes) insp_top()->failed = m.top_failed;
}

/* ── string values (formatPrimitive's string half) ───────────────────── */

/* Byte offset of UTF-16 unit `units` — when the boundary splits an astral
 * code point (JS slice splitting a surrogate pair), the left half keeps
 * the HIGH surrogate: *lone_high is set and the offset excludes the
 * 4-byte sequence. */
static size_t insp_utf16_offset(const char *data, size_t len, size_t units, bool *lone_high,
                                uint32_t *high_cp) {
  size_t count = 0;
  *lone_high = false;
  for (size_t i = 0; i < len;) {
    if (count == units) return i;
    size_t start = i;
    uint32_t cp = insp_cp_at(data, len, &i);
    size_t w = cp >= 0x10000 ? 2 : 1;
    if (count + w > units) {
      /* boundary splits this astral pair: keep its high surrogate */
      *lone_high = true;
      *high_cp = 0xd800 + ((cp - 0x10000) >> 10);
      return start;
    }
    count += w;
  }
  return len;
}

/* formatPrimitive over a string value under the current maxStringLength
 * (10000 by default, Infinity for null), then the per-line ` +`
 * continuation when the (truncated) text is longer than 16 chars AND
 * breakLength - indentationLvl - 4, split after each newline; the
 * trailer counts the cut characters. Uses the CURRENT indentation. */
ScrStr *scr_insp_str(ScrStr *s) {
  InspBuf out = {0};
  const char *data = s->data;
  size_t byte_len = s->len;
  size_t units = insp_utf16_len(data, byte_len);
  char trailer[64] = "";
  char surrogate_tail[4];
  size_t surrogate_tail_len = 0;
  if ((double)units > g_max_string_length) {
    size_t max = (size_t)g_max_string_length;
    size_t remaining = units - max;
    bool lone_high;
    uint32_t high_cp = 0;
    byte_len = insp_utf16_offset(data, byte_len, max, &lone_high, &high_cp);
    if (lone_high) {
      /* re-encode the kept high surrogate as WTF-8 */
      surrogate_tail[0] = (char)(0xe0 | (high_cp >> 12));
      surrogate_tail[1] = (char)(0x80 | ((high_cp >> 6) & 0x3f));
      surrogate_tail[2] = (char)(0x80 | (high_cp & 0x3f));
      surrogate_tail_len = 3;
    }
    snprintf(trailer, sizeof trailer, "... %zu more character%s", remaining,
             remaining > 1 ? "s" : "");
    units = max;
  }
  /* the (possibly truncated) value as one buffer */
  InspBuf val = {0};
  ib_bytes(&val, data, byte_len);
  if (surrogate_tail_len) ib_bytes(&val, surrogate_tail, surrogate_tail_len);
  size_t vlen = val.len;
  const char *v = val.data ? val.data : "";
  if (g_compact != -2 && !g_no_break && units > 16 &&
      (double)units > g_break_length - (double)g_indent - 4 &&
      memchr(v, '\n', vlen) != NULL) {
    /* split after each newline; quote each chunk; join with ` +\n<indent+2>` */
    size_t chunk_start = 0;
    bool first = true;
    for (size_t i = 0; i <= vlen; i++) {
      bool at_end = i == vlen;
      if (at_end ? i > chunk_start : v[i] == '\n') {
        size_t end = at_end ? i : i + 1;
        if (!first) {
          ib_cstr(&out, " +\n");
          ib_spaces(&out, g_indent + 2);
        }
        if (insp_styling()) {
          if (!insp_style_open(&out, INSP_STRING)) goto styled_failed;
          insp_quote_into(&out, v + chunk_start, end - chunk_start);
          if (!insp_style_close(&out, INSP_STRING)) goto styled_failed;
        } else {
          insp_quote_into(&out, v + chunk_start, end - chunk_start);
        }
        chunk_start = end;
        first = false;
      }
    }
  } else if (insp_styling()) {
    if (!insp_style_open(&out, INSP_STRING)) goto styled_failed;
    insp_quote_into(&out, v, vlen);
    if (!insp_style_close(&out, INSP_STRING)) goto styled_failed;
  } else {
    insp_quote_into(&out, v, vlen);
  }
  if (trailer[0]) ib_cstr(&out, trailer);
  free(val.data);
  return insp_buf_take(&out);
styled_failed:
  /* The style callback threw: the partial text is dropped and the failure
   * propagates. */
  free(val.data);
  ib_reset(&out);
  return NULL;
}

/* ── regex / Buffer / Error leaves ───────────────────────────────────── */

/* RegExp: `/source/flags` (RegExp.prototype.toString — regexes render
 * fully at any depth; our regexes never carry extra own properties). */
ScrStr *scr_insp_regex(ScrRegex *re) {
  InspBuf out = {0};
  ib_char(&out, '/');
  ib_bytes(&out, re->source->data, re->source->len);
  ib_char(&out, '/');
  ib_bytes(&out, re->flags->data, re->flags->len);
  return insp_buf_take(&out);
}

/* Named properties of a typed array, Buffer or DataView (its
 * ScrBytes.properties table): slot k is the k-th string-keyed entry, then
 * the k-th symbol key. */
static size_t insp_view_property_slots(const ScrDyn *props) {
  if (!props) return 0;
  return scr_dyn_obj_count(props) + (props->symbol_keys ? props->symbol_keys->v.arr.len : 0);
}

static ScrStr *insp_accessor_tag(const ScrDynProp *ent);
static ScrStr *insp_accessor_value(const ScrDynProp *ent, ScrDyn *owner, double recurse,
                                   double depth);
static bool insp_obj_shows(const ScrDynProp *ent);
static bool scr_insp_symbol_entry(ScrDyn *d, size_t i, ScrDynProp *out);
static ScrStr *insp_table_entry(ScrDyn *table, ScrDyn *owner, const ScrDynProp *ent,
                                double recurse, double depth);
static ScrStr *insp_held_entry(ScrDyn *owner, const ScrDynProp *held, const ScrStr *key,
                               double recurse, double depth);
static void insp_table_symbols(ScrDyn *table, ScrDyn *owner, double recurse, double depth);
static bool insp_fmt_object(const ScrDyn *value);
static INSP_MUST_CHECK bool insp_key_into(InspBuf *b, const char *key, size_t len);
static ScrStr *insp_key_text(const char *key, size_t len, bool brackets);

/* An entry's borrowed fields held for a render that runs user code: the key
 * copied into an owned string, and the data value (or both accessor
 * functions) retained. The getter a render invokes, and a custom inspect on
 * the value it renders, may delete the property, which frees the key and the
 * value the table lent the entry. Fills `*key` and answers the owned
 * descriptor (insp_prop_drop releases it). */
static ScrDynProp insp_prop_hold(const ScrDynProp *ent, ScrStr **key) {
  ScrDynProp held = *ent;
  if (ent->accessor) {
    held.getter = ent->getter ? scr_dyn_retain(ent->getter) : NULL;
    held.setter = ent->setter ? scr_dyn_retain(ent->setter) : NULL;
  } else {
    held.value = scr_dyn_retain(ent->value);
  }
  *key = scr_str_new(ent->key ? ent->key : "", ent->key_len);
  return held;
}

static void insp_prop_drop(const ScrDynProp *held, ScrStr *key) {
  if (held->accessor) {
    scr_dyn_release(held->getter);
    scr_dyn_release(held->setter);
  } else {
    scr_dyn_release(held->value);
  }
  scr_str_release(key);
}

/* The value a view's accessor receives as `this`: the checked-dynamic
 * handle the walk holds for it, or a box of the view when the render has
 * only the native one. `*owned` tells the caller to release it. */
static ScrDyn *insp_view_this(const ScrBytes *b, ScrDyn *box, bool *owned) {
  if (box) {
    *owned = false;
    return box;
  }
  *owned = true;
  return scr_dyn_new_bytes(b);
}

/* Slot k's `key: value` entry when it shows (an enumerable one, or any
 * under showHidden; a hidden string key renders in brackets, or bare when
 * the Render copies the properties onto a plain object first, as Buffer's
 * custom inspect does), else NULL. A NULL with an exception pending is an
 * entry whose rendering threw, which ends the inspection with it. `b` is
 * the value the properties belong to and `box` its checked-dynamic handle
 * when the walk holds one: a getter runs with that value as `this`, not
 * with the property table. */
static ScrStr *insp_view_property(ScrDyn *props, const ScrBytes *b, ScrDyn *box, size_t k,
                                  double recurse, double depth, bool bracket_hidden) {
  ScrDynProp found;
  const ScrDynProp *ent = NULL;
  ScrDyn *symbol = NULL;
  if (k < scr_dyn_obj_count(props)) {
    found = scr_dyn_obj_prop_at(props, k);
    ent = &found;
  } else {
    symbol = scr_dyn_retain(props->symbol_keys->v.arr.items[k - scr_dyn_obj_count(props)]);
    if (scr_dyn_own_symbol_prop(props, symbol, &found)) ent = &found;
  }
  if (!ent || !(ent->enumerable || g_show_hidden)) {
    if (symbol) scr_dyn_release(symbol);
    return NULL;
  }
  /* The entry is held (its value, or both accessor functions, and its key
   * bytes) before the symbol key renders: the palette getter that styling
   * the key runs can delete the property, which frees what the table lent
   * the entry and the symbol key itself. */
  ScrStr *own_key = NULL;
  ScrDynProp held = insp_prop_hold(ent, &own_key);
  ScrStr *key = symbol ? insp_dyn_walk(symbol, recurse, depth) : NULL;
  ScrStr *val;
  if (!held.accessor) {
    /* An object property's value indents 3 levels under compact: true. */
    scr_insp_prop_child(true);
    val = insp_dyn_walk(held.value, recurse, depth);
  } else {
    bool owned = false;
    ScrDyn *self = insp_view_this(b, box, &owned);
    val = insp_accessor_value(&held, self, recurse, depth);
    if (owned) scr_dyn_release(self);
  }
  if (!val) {
    if (!held.accessor) insp_prop_child_undo();
    scr_str_release(key);
    insp_prop_drop(&held, own_key);
    if (symbol) scr_dyn_release(symbol);
    return NULL;
  }
  bool brackets = !held.enumerable && bracket_hidden;
  ScrStr *keyStr;
  if (key) {
    InspBuf kb = {0};
    if (brackets) ib_char(&kb, '[');
    ib_bytes(&kb, key->data, key->len);
    if (brackets) ib_char(&kb, ']');
    keyStr = ib_take(&kb);
  } else {
    keyStr = insp_key_text(own_key->data, own_key->len, brackets);
  }
  if (!keyStr) {
    /* The key's span failed after the value composed: both are dropped. */
    if (!held.accessor) insp_prop_child_undo();
    scr_str_release(val);
    scr_str_release(key);
    insp_prop_drop(&held, own_key);
    if (symbol) scr_dyn_release(symbol);
    return NULL;
  }
  ScrStr *entry = scr_insp_property(keyStr, val, !held.accessor);
  scr_str_release(keyStr);
  scr_str_release(key);
  scr_str_release(val);
  insp_prop_drop(&held, own_key);
  if (symbol) scr_dyn_release(symbol);
  return entry;
}

/* The next composite rendered is an object property's value: under
 * compact: true its frame indents one extra level (Node's formatProperty
 * diff of 3). */
void scr_insp_prop_child(bool object_type) {
  /* Node's formatProperty adds 3 levels before an object property's value
   * under compact: true (every other composite adds 2), and the property
   * entry restores the extra level after composing. */
  if (g_compact == -2 && object_type) g_indent += 1;
}

/* A property entry from its rendered key and value, Node's formatProperty:
 * `key: value`, except that under compact: true an object property's value
 * wider than breakLength starts on the next line at the value's own
 * indentation. */
ScrStr *scr_insp_property(ScrStr *key, ScrStr *value, bool object_type) {
  /* A key or a value whose rendering failed (the exception is pending):
   * the entry is left out, and the extra indent an object property's value
   * added under compact: true is given back all the same. */
  if (!key || !value) {
    if (g_compact == -2 && object_type) g_indent -= 1;
    return NULL;
  }
  InspBuf out = {0};
  ib_bytes(&out, key->data, key->len);
  ib_char(&out, ':');
  if (g_compact == -2 && object_type &&
      (double)insp_styled_width((const char *)value->data, value->len) > g_break_length) {
    ib_char(&out, '\n');
    ib_spaces(&out, g_indent);
  } else {
    ib_char(&out, ' ');
  }
  ib_bytes(&out, value->data, value->len);
  if (g_compact == -2 && object_type) g_indent -= 1;
  return insp_buf_take(&out);
}

static size_t insp_view_property_count(ScrDyn *props) {
  size_t count = 0;
  for (size_t k = 0; k < insp_view_property_slots(props); k++) {
    if (k < scr_dyn_obj_count(props)) count += scr_dyn_obj_prop_at(props, k).enumerable || g_show_hidden;
    else {
      ScrDynProp ent;
      count += scr_dyn_own_symbol_prop(props, props->symbol_keys->v.arr.items[k - scr_dyn_obj_count(props)], &ent) &&
               (ent.enumerable || g_show_hidden);
    }
  }
  return count;
}

/* Buffer: the custom-inspect hex form `<Buffer aa bb ...>`, capped at
 * INSPECT_MAX_BYTES (50); renders fully at any depth (custom inspection
 * runs before the depth check in Node). u8 element kind only (the
 * frontend fences the rest). */
static ScrStr *insp_buffer_body(ScrBytes *b, ScrDyn *box) {
  SCR_BYTES_SNAPSHOT(b);
  InspBuf out = {0};
  ib_cstr(&out, "<Buffer ");
  size_t max = b->len < 50 ? b->len : 50;
  for (size_t i = 0; i < max; i++) {
    char hex[4];
    snprintf(hex, sizeof hex, "%02x", ((const unsigned char *)b->data)[i]);
    if (i) ib_char(&out, ' ');
    ib_bytes(&out, hex, 2);
  }
  if (b->len > 50) {
    char more[48];
    size_t remaining = b->len - 50;
    int n = snprintf(more, sizeof more, " ... %zu more byte%s", remaining,
                     remaining > 1 ? "s" : "");
    ib_bytes(&out, more, (size_t)n);
  }
  /* Named properties follow as `, key: value`, rendered as the members of
   * an object at depth 0 (Buffer's custom inspect). */
  bool first = true;
  for (size_t k = 0; k < insp_view_property_slots(b->properties); k++) {
    ScrStr *entry = insp_view_property(b->properties, b, box, k, 1, 2, false);
    /* An entry that threw ends the inspection with its exception, whether or
     * not it composed text before it failed; a NULL without one is a slot
     * that does not show, which the walk steps over. */
    if (!entry) {
      if (scr_exc_pending()) {
        ib_reset(&out);
        return NULL;
      }
      continue;
    }
    if (scr_exc_pending()) {
      scr_str_release(entry);
      ib_reset(&out);
      return NULL;
    }
    if (!first || b->len) ib_cstr(&out, ", ");
    first = false;
    ib_bytes(&out, entry->data, entry->len);
    scr_str_release(entry);
  }
  ib_char(&out, '>');
  return insp_buf_take(&out);
}

ScrStr *scr_insp_buffer(ScrBytes *b) { return insp_buffer_body(b, NULL); }

/* Node's showHidden render of `kind` lists hidden entries this inspector
 * does not render; the call throws an SC2020 Error naming the surface
 * instead of printing without them. */
static void insp_hidden_throw(const char *kind) {
  InspBuf out = {0};
  ib_cstr(&out, g_hidden_surface ? g_hidden_surface : "util.inspect");
  ib_cstr(&out, g_hidden_spec ? " %o of " : " with showHidden of ");
  ib_cstr(&out, kind);
  ib_cstr(&out, " values is not supported yet");
  ScrStr *message = ib_take(&out);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message->data, message->len, "SC2020");
  scr_str_release(message);
}

/* A view over a SharedArrayBuffer under showHidden: Node lists that
 * buffer's own byte accessors (byteLength, maxByteLength, growable) and
 * its toStringTag symbol, which this inspector does not model. Past the
 * depth limit the placeholder holds either way, so the caller checks
 * there first. */
static bool insp_hidden_shared_view(const ScrBytes *b) {
  const ScrBytes *owner = b->backing ? b->backing : b;
  if (!g_show_hidden || !owner->shared) return false;
  insp_hidden_throw("SharedArrayBuffer");
  return true;
}

/* ArrayBuffer/SharedArrayBuffer: formatArrayBuffer's
 * `[Uint8Contents]: <hex pairs>` (the first maxArrayLength bytes, then
 * ` ... N more byte(s)`) followed by the byteLength key, inside the class
 * braces. `[ArrayBuffer]` beyond depth. */
static ScrStr *scr_insp_array_buffer(const ScrBytes *h, const char *cls, double recurse,
                                     double depth) {
  if (recurse > depth) {
    InspBuf out = {0};
    ib_char(&out, '[');
    ib_cstr(&out, cls);
    ib_char(&out, ']');
    return insp_buf_take(&out);
  }
  size_t len = (size_t)scr_bytes_byte_len(h);
  size_t shown = (double)len < g_max_array_length ? len : (size_t)g_max_array_length;
  uint8_t *head = shown ? malloc(shown) : NULL;
  if (!head && shown) insp_oom();
  if (shown) scr_bytes_read(h, 0, head, shown);
  static const char hex[] = "0123456789abcdef";
  InspBuf contents = {0};
  if (!insp_span_cstr(&contents, INSP_SPECIAL, "[Uint8Contents]")) {
    /* The label's span failed: no frame opened yet, nothing renders. */
    free(head);
    ib_reset(&contents);
    return NULL;
  }
  ib_cstr(&contents, ": <");
  for (size_t i = 0; i < shown; i++) {
    if (i) ib_char(&contents, ' ');
    ib_char(&contents, hex[head[i] >> 4]);
    ib_char(&contents, hex[head[i] & 15]);
  }
  free(head);
  if (len > shown) {
    char more[64];
    size_t remaining = len - shown;
    int n = snprintf(more, sizeof more, " ... %zu more byte%s", remaining, remaining > 1 ? "s" : "");
    ib_bytes(&contents, more, (size_t)n);
  }
  ib_char(&contents, '>');
  scr_insp_begin(recurse + 1);
  ScrStr *entry = ib_take(&contents);
  scr_insp_entry(entry, false);
  scr_str_release(entry);
  entry = insp_styled_num_prop("[byteLength]", (double)len);
  if (!entry || insp_failed()) {
    /* The count's spans failed: the frame is dropped and nothing renders. */
    scr_str_release(entry);
    insp_frame_pop();
    return NULL;
  }
  scr_insp_entry(entry, false);
  scr_str_release(entry);
  InspBuf open = {0};
  ib_cstr(&open, cls);
  ib_cstr(&open, " {");
  ScrStr *base = scr_str_new("", 0);
  ScrStr *b0 = ib_take(&open);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  return out;
}

/* DataView: formatValue's `DataView { [byteLength], [byteOffset],
 * [buffer] }`, the buffer rendered one level deeper. `[DataView]` beyond
 * depth. */
static ScrStr *insp_data_view_body(const ScrBytes *b, double recurse, double depth,
                                   ScrDyn *box) {
  if (recurse > depth) return scr_str_new("[DataView]", 10);
  /* The refusal of a shared backing view throws: nothing renders for it. */
  if (insp_hidden_shared_view(b)) return NULL;
  const ScrBytes *owner = b->backing ? b->backing : b;
  scr_insp_begin(recurse + 1);
  ScrStr *entry = insp_styled_num_prop("[byteLength]", scr_bytes_byte_len(b));
  scr_insp_entry(entry, false);
  scr_str_release(entry);
  if (insp_failed()) {
    insp_frame_pop();
    return NULL;
  }
  entry = insp_styled_num_prop("[byteOffset]", scr_bytes_byte_offset(b));
  scr_insp_entry(entry, false);
  scr_str_release(entry);
  if (insp_failed()) {
    insp_frame_pop();
    return NULL;
  }
  ScrStr *buffer = scr_insp_array_buffer(owner, owner->shared ? "SharedArrayBuffer" : "ArrayBuffer",
                                         recurse + 1, depth);
  if (!buffer || insp_failed()) {
    scr_str_release(buffer);
    /* The buffer's own rendering failed: this frame is dropped and the
     * exception ends the inspection, as any failed child render does. */
    insp_frame_pop();
    return NULL;
  }
  InspBuf eb = {0};
  if (!insp_span_cstr(&eb, INSP_STRING, "[buffer]")) {
    /* The label's span failed: the entry and the frame are dropped. */
    ib_reset(&eb);
    scr_str_release(buffer);
    insp_frame_pop();
    return NULL;
  }
  ib_cstr(&eb, ": ");
  ib_bytes(&eb, buffer->data, buffer->len);
  scr_str_release(buffer);
  entry = ib_take(&eb);
  scr_insp_entry(entry, false);
  scr_str_release(entry);
  for (size_t k = 0; k < insp_view_property_slots(b->properties); k++) {
    if (insp_failed()) {
      insp_frame_pop();
      return NULL;
    }
    entry = insp_view_property(b->properties, b, box, k, recurse + 1, depth, true);
    if (!entry) {
      /* A NULL without an exception is a slot that does not show. */
      if (!scr_exc_pending()) continue;
      insp_frame_pop();
      return NULL;
    }
    if (scr_exc_pending()) {
      /* An entry that threw ends the inspection with its exception, and the
       * frame this render opened is dropped with it. */
      scr_str_release(entry);
      insp_frame_pop();
      return NULL;
    }
    scr_insp_entry(entry, false);
    scr_str_release(entry);
  }
  ScrStr *base = scr_str_new("", 0);
  ScrStr *b0 = scr_str_new("DataView {", 10);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  return out;
}

static ScrStr *scr_insp_data_view(const ScrBytes *b, double recurse, double depth) {
  return insp_data_view_body(b, recurse, depth, NULL);
}

static ScrStr *scr_insp_dyn_error(ScrDyn *d, double recurse, double depth);
/* The stack-aware renderer behind scr_insp_dyn_error: a caller that holds
 * the error natively passes its formatted stack (`given`), which stands in
 * only when the view's shared `stack` accessor cannot resolve the error on
 * its own (a field-built view or a materialized snapshot), and the
 * constructor name (`display_name`) the view no longer carries. */
static ScrStr *insp_dyn_error(ScrDyn *d, double recurse, double depth, ScrError *owner,
                              const ScrStr *stack, bool given, const char *display_name);

/* Whether a formatted stack carries at least one frame line — Node's
 * formatError wraps a stack without one in brackets, `[custom stack]`. */
static bool insp_stack_has_frames(const ScrStr *stack) {
  return scr_str_find_bytes(stack->data, stack->len, "\n    at", 7) != NULL;
}

/* Appends rendered error text with every newline carrying the enclosing
 * property's indentation (formatError's final replaceAll over the stack and
 * the message, at ctx.indentationLvl). */
static void insp_indented_into(InspBuf *b, const ScrStr *s) {
  size_t start = 0;
  for (size_t i = 0; i < s->len; i++) {
    if (s->data[i] != '\n') continue;
    ib_bytes(b, s->data + start, i - start + 1);
    ib_spaces(b, g_indent);
    start = i + 1;
  }
  ib_bytes(b, s->data + start, s->len - start);
}

/* A stack or message getter that throws is ignored (Node's getStackString
 * and formatError catch it) — but only an exception this render raised:
 * one already pending belongs to the caller. */
static void insp_swallow_new_exc(bool had_pending) {
  if (had_pending || !scr_exc_pending()) return;
  ScrCaught *caught = scr_exc_take();
  scr_caught_release(caught);
}

/* ── formatError's colored frames ─────────────────────────────────────── */

/* The ids Node's BuiltinModule.exists answers true for: the keys of Node
 * 24.22's `process.binding('natives')`, sorted and NUL-separated (the
 * trailing NUL closes the list). formatError colors a frame line dim when
 * the frame names one of them — `at f (node:fs:1:1)` is a core frame — and
 * leaves a name the builtin map does not hold plain. Regenerate the list
 * with the pinned Node when the pin moves:
 *   node -e "console.log(Object.keys(process.binding('natives')).sort())"
 */
static const char insp_builtin_ids[] =
    "_http_agent\0_http_client\0_http_common\0_http_incoming\0_http_outgoing\0_http_server\0_stream_duplex\0"
    "_stream_passthrough\0_stream_readable\0_stream_transform\0_stream_wrap\0_stream_writable\0"
    "_tls_common\0_tls_wrap\0assert\0assert/strict\0async_hooks\0buffer\0child_process\0cluster\0"
    "configs\0console\0constants\0crypto\0dgram\0diagnostics_channel\0dns\0dns/promises\0domain\0"
    "events\0fs\0fs/promises\0http\0http2\0https\0inspector\0inspector/promises\0internal/abort_controller\0"
    "internal/assert\0internal/assert/assertion_error\0internal/assert/calltracker\0internal/assert/myers_diff\0"
    "internal/assert/utils\0internal/async_context_frame\0internal/async_hooks\0internal/async_local_storage/async_context_frame\0"
    "internal/async_local_storage/async_hooks\0internal/async_local_storage/run_scope\0internal/blob\0"
    "internal/blocklist\0internal/bootstrap/node\0internal/bootstrap/realm\0internal/bootstrap/shadow_realm\0"
    "internal/bootstrap/switches/does_not_own_process_state\0internal/bootstrap/switches/does_own_process_state\0"
    "internal/bootstrap/switches/is_main_thread\0internal/bootstrap/switches/is_not_main_thread\0"
    "internal/bootstrap/web/exposed-wildcard\0internal/bootstrap/web/exposed-window-or-worker\0"
    "internal/buffer\0internal/child_process\0internal/child_process/serialization\0internal/cli_table\0"
    "internal/cluster/child\0internal/cluster/primary\0internal/cluster/round_robin_handle\0internal/cluster/shared_handle\0"
    "internal/cluster/utils\0internal/cluster/worker\0internal/console/constructor\0internal/console/global\0"
    "internal/constants\0internal/crypto/aes\0internal/crypto/argon2\0internal/crypto/certificate\0"
    "internal/crypto/cfrg\0internal/crypto/chacha20_poly1305\0internal/crypto/cipher\0internal/crypto/diffiehellman\0"
    "internal/crypto/ec\0internal/crypto/hash\0internal/crypto/hashnames\0internal/crypto/hkdf\0"
    "internal/crypto/kem\0internal/crypto/kem_hybrids\0internal/crypto/keygen\0internal/crypto/keys\0"
    "internal/crypto/mac\0internal/crypto/ml_dsa\0internal/crypto/ml_kem\0internal/crypto/pbkdf2\0"
    "internal/crypto/provider_mac\0internal/crypto/random\0internal/crypto/rsa\0internal/crypto/scrypt\0"
    "internal/crypto/sig\0internal/crypto/util\0internal/crypto/webcrypto\0internal/crypto/webcrypto_util\0"
    "internal/crypto/webidl\0internal/crypto/x509\0internal/data_url\0internal/debugger/inspect\0"
    "internal/debugger/inspect_client\0internal/debugger/inspect_helpers\0internal/debugger/inspect_probe\0"
    "internal/debugger/inspect_repl\0internal/deps/acorn/acorn-walk/dist/walk\0internal/deps/acorn/acorn/dist/acorn\0"
    "internal/deps/amaro/dist/index\0internal/deps/minimatch/index\0internal/deps/undici/undici\0"
    "internal/deps/v8/tools/arguments\0internal/deps/v8/tools/codemap\0internal/deps/v8/tools/consarray\0"
    "internal/deps/v8/tools/csvparser\0internal/deps/v8/tools/logreader\0internal/deps/v8/tools/profile\0"
    "internal/deps/v8/tools/profile_view\0internal/deps/v8/tools/sourcemap\0internal/deps/v8/tools/splaytree\0"
    "internal/deps/v8/tools/tickprocessor\0internal/deps/v8/tools/tickprocessor-driver\0internal/dgram\0"
    "internal/dns/callback_resolver\0internal/dns/promises\0internal/dns/utils\0internal/encoding\0"
    "internal/encoding/single-byte\0internal/encoding/util\0internal/error_serdes\0internal/errors\0"
    "internal/errors/error_source\0internal/event_target\0internal/events/abort_listener\0internal/events/symbols\0"
    "internal/file\0internal/fixed_queue\0internal/freelist\0internal/freeze_intrinsics\0internal/fs/cp/cp\0"
    "internal/fs/cp/cp-sync\0internal/fs/dir\0internal/fs/glob\0internal/fs/promises\0internal/fs/read/context\0"
    "internal/fs/recursive_watch\0internal/fs/rimraf\0internal/fs/streams\0internal/fs/sync_write_stream\0"
    "internal/fs/utils\0internal/fs/watchers\0internal/heap_utils\0internal/histogram\0internal/http\0"
    "internal/http2/compat\0internal/http2/core\0internal/http2/util\0internal/inspector/network\0"
    "internal/inspector/network_http\0internal/inspector/network_http2\0internal/inspector/network_resources\0"
    "internal/inspector/network_undici\0internal/inspector/webstorage\0internal/inspector_async_hook\0"
    "internal/inspector_network_tracking\0internal/js_stream_socket\0internal/legacy/processbinding\0"
    "internal/linkedlist\0internal/locks\0internal/main/check_syntax\0internal/main/embedding\0"
    "internal/main/eval_stdin\0internal/main/eval_string\0internal/main/inspect\0internal/main/mksnapshot\0"
    "internal/main/print_help\0internal/main/prof_process\0internal/main/repl\0internal/main/run_main_module\0"
    "internal/main/test_runner\0internal/main/watch_mode\0internal/main/worker_thread\0internal/mime\0"
    "internal/modules/cjs/loader\0internal/modules/customization_hooks\0internal/modules/esm/assert\0"
    "internal/modules/esm/create_dynamic_module\0internal/modules/esm/get_format\0internal/modules/esm/hooks\0"
    "internal/modules/esm/initialize_import_meta\0internal/modules/esm/load\0internal/modules/esm/loader\0"
    "internal/modules/esm/module_job\0internal/modules/esm/module_map\0internal/modules/esm/resolve\0"
    "internal/modules/esm/shared_constants\0internal/modules/esm/translators\0internal/modules/esm/utils\0"
    "internal/modules/esm/worker\0internal/modules/helpers\0internal/modules/package_json_reader\0"
    "internal/modules/package_map\0internal/modules/run_main\0internal/modules/typescript\0internal/navigator\0"
    "internal/net\0internal/options\0internal/per_context/domexception\0internal/per_context/messageport\0"
    "internal/per_context/primordials\0internal/perf/event_loop_delay\0internal/perf/event_loop_utilization\0"
    "internal/perf/nodetiming\0internal/perf/observe\0internal/perf/performance\0internal/perf/performance_entry\0"
    "internal/perf/resource_timing\0internal/perf/timerify\0internal/perf/usertiming\0internal/perf/utils\0"
    "internal/priority_queue\0internal/process/execution\0internal/process/finalization\0internal/process/per_thread\0"
    "internal/process/permission\0internal/process/pre_execution\0internal/process/promises\0internal/process/report\0"
    "internal/process/signal\0internal/process/task_queues\0internal/process/warning\0internal/process/worker_thread_only\0"
    "internal/promise_hooks\0internal/querystring\0internal/quic/diagnostics\0internal/quic/quic\0"
    "internal/quic/state\0internal/quic/stats\0internal/quic/symbols\0internal/readline/callbacks\0"
    "internal/readline/emitKeypressEvents\0internal/readline/interface\0internal/readline/promises\0"
    "internal/readline/utils\0internal/repl\0internal/repl/await\0internal/repl/completion\0internal/repl/history\0"
    "internal/repl/utils\0internal/socket_list\0internal/socketaddress\0internal/source_map/prepare_stack_trace\0"
    "internal/source_map/source_map\0internal/source_map/source_map_cache\0internal/source_map/source_map_cache_map\0"
    "internal/stream_base_commons\0internal/streams/add-abort-signal\0internal/streams/compose\0"
    "internal/streams/destroy\0internal/streams/duplex\0internal/streams/duplexify\0internal/streams/duplexpair\0"
    "internal/streams/end-of-stream\0internal/streams/fast-utf8-stream\0internal/streams/from\0"
    "internal/streams/iter/broadcast\0internal/streams/iter/classic\0internal/streams/iter/consumers\0"
    "internal/streams/iter/duplex\0internal/streams/iter/from\0internal/streams/iter/pull\0internal/streams/iter/push\0"
    "internal/streams/iter/ringbuffer\0internal/streams/iter/share\0internal/streams/iter/transform\0"
    "internal/streams/iter/types\0internal/streams/iter/utils\0internal/streams/lazy_transform\0"
    "internal/streams/legacy\0internal/streams/operators\0internal/streams/passthrough\0internal/streams/pipeline\0"
    "internal/streams/readable\0internal/streams/state\0internal/streams/transform\0internal/streams/utils\0"
    "internal/streams/writable\0internal/test/binding\0internal/test/transfer\0internal/test_runner/assert\0"
    "internal/test_runner/coverage\0internal/test_runner/harness\0internal/test_runner/mock/loader\0"
    "internal/test_runner/mock/mock\0internal/test_runner/mock/mock_timers\0internal/test_runner/reporter/dot\0"
    "internal/test_runner/reporter/junit\0internal/test_runner/reporter/lcov\0internal/test_runner/reporter/rerun\0"
    "internal/test_runner/reporter/spec\0internal/test_runner/reporter/tap\0internal/test_runner/reporter/utils\0"
    "internal/test_runner/reporter/v8-serializer\0internal/test_runner/runner\0internal/test_runner/snapshot\0"
    "internal/test_runner/tag_filter\0internal/test_runner/test\0internal/test_runner/tests_stream\0"
    "internal/test_runner/utils\0internal/timers\0internal/tls/common\0internal/tls/secure-context\0"
    "internal/tls/wrap\0internal/trace_events_async_hooks\0internal/tty\0internal/url\0internal/util\0"
    "internal/util/colors\0internal/util/comparisons\0internal/util/debounce\0internal/util/debuglog\0"
    "internal/util/diff\0internal/util/inspect\0internal/util/inspector\0internal/util/parse_args/parse_args\0"
    "internal/util/parse_args/utils\0internal/util/throttle\0internal/util/trace_sigint\0internal/util/types\0"
    "internal/v8/startup_snapshot\0internal/v8_prof_polyfill\0internal/validators\0internal/vm\0"
    "internal/vm/module\0internal/wasm_web_api\0internal/watch_mode/files_watcher\0internal/watchdog\0"
    "internal/webidl\0internal/webstorage\0internal/webstreams/adapters\0internal/webstreams/compression\0"
    "internal/webstreams/encoding\0internal/webstreams/queuingstrategies\0internal/webstreams/readablestream\0"
    "internal/webstreams/transfer\0internal/webstreams/transformstream\0internal/webstreams/util\0"
    "internal/webstreams/writablestream\0internal/worker\0internal/worker/clone_dom_exception\0"
    "internal/worker/io\0internal/worker/js_transferable\0internal/worker/messaging\0module\0net\0"
    "os\0path\0path/posix\0path/win32\0perf_hooks\0process\0punycode\0querystring\0quic\0readline\0"
    "readline/promises\0repl\0sea\0sqlite\0stream\0stream/consumers\0stream/iter\0stream/promises\0"
    "stream/web\0string_decoder\0sys\0test\0test/reporters\0timers\0timers/promises\0tls\0trace_events\0"
    "tty\0url\0util\0util/types\0v8\0vm\0wasi\0worker_threads\0zlib\0zlib/iter\0";

/* BuiltinModule.exists for the module id a `node:` frame names. */
static bool insp_builtin_module(const char *id, size_t len) {
  if (len == 0) return false;
  for (const char *p = insp_builtin_ids; *p; p += strlen(p) + 1) {
    size_t n = strlen(p);
    if (n == len && memcmp(p, id, len) == 0) return true;
  }
  return false;
}

/* Whether `lit` occurs at `at` in a line of length `len`. */
static bool insp_at(const char *s, size_t len, size_t at, const char *lit) {
  size_t n = strlen(lit);
  return at <= len && at + n <= len && memcmp(s + at, lit, n) == 0;
}

/* Node's coreModuleRegExp, /^ {4}at (?:[^/\\(]+ \\(|)node:(.+):\d+:\d+\)?$/,
 * over one frame line: true when the line names an existing builtin
 * module, the case formatError dims whole. The capture is greedy, so the
 * module id runs to the last two colon-number groups. */
static bool insp_core_frame(const char *line, size_t len) {
  if (!insp_at(line, len, 0, "    at ")) return false;
  size_t i = 7;
  if (!insp_at(line, len, i, "node:")) {
    /* the optional `fn (` part: one or more bytes that are neither '/' nor
     * '(' and then a space and '(' */
    size_t j = i;
    while (j < len && line[j] != '/' && line[j] != '(') j++;
    if (j == i || j >= len || line[j] != '(' || line[j - 1] != ' ' || j - 1 == i) return false;
    i = j + 1;
    if (!insp_at(line, len, i, "node:")) return false;
  }
  size_t end = len;
  if (end > i && line[end - 1] == ')') end--;
  size_t id_start = i + 5;
  size_t q = end;
  while (q > id_start && line[q - 1] >= '0' && line[q - 1] <= '9') q--;
  if (q == end || q <= id_start || line[q - 1] != ':') return false;
  size_t q2 = q - 1;
  while (q2 > id_start && line[q2 - 1] >= '0' && line[q2 - 1] <= '9') q2--;
  if (q2 == q - 1 || q2 <= id_start || line[q2 - 1] != ':') return false;
  return q2 - 1 > id_start && insp_builtin_module(line + id_start, q2 - 1 - id_start);
}

/* Appends one styled span: `text` in the given style when the rendering is
 * colored, plain otherwise. false when the span failed (exception pending). */
static INSP_MUST_CHECK bool insp_spanned_into(InspBuf *b, const char *text, size_t len,
                                              InspStyle style) {
  return insp_span(b, style, text, len);
}

/* Node's markNodeModules: the package name of each `/node_modules/<name>/`
 * segment of a frame line takes the 'module' style, `@scope/name` included;
 * a "node_modules" that is not a whole path segment stays plain. false when a
 * span failed (exception pending; `b` holds partial text to drop). */
static INSP_MUST_CHECK bool insp_mark_node_modules_into(InspBuf *b, const char *line, size_t len) {
  size_t last = 0, from = 0;
  bool marked = false;
  for (;;) {
    size_t pos = SIZE_MAX;
    for (size_t k = from; k + 12 <= len; k++)
      if (memcmp(line + k, "node_modules", 12) == 0) {
        pos = k;
        break;
      }
    if (pos == SIZE_MAX) break;
    char before = pos > 0 ? line[pos - 1] : '\0';
    char after = pos + 12 < len ? line[pos + 12] : '\0';
    if ((after != '/' && after != '\\') || (before != '/' && before != '\\')) {
      from = pos + 1;
      continue;
    }
    size_t name_start = pos + 13;
    ib_bytes(b, line + last, name_start - last);
    size_t name_end = name_start;
    while (name_end < len && line[name_end] != before) name_end++;
    if (name_start < len && line[name_start] == '@') {
      size_t next = name_end < len ? name_end + 1 : len;
      while (next < len && line[next] != before) next++;
      name_end = next;
    }
    if (!insp_spanned_into(b, line + name_start, name_end - name_start, INSP_MODULE)) return false;
    last = name_end;
    from = name_end;
    marked = true;
  }
  if (!marked) ib_bytes(b, line, len);
  else ib_bytes(b, line + last, len - last);
  return true;
}

/* Node's markCwd over one line: `dir` (`cwd`, or its file:// href when the
 * raw directory is not in the line) styles the path from the opening
 * parenthesis before it, when there is one, through the separator after the
 * directory, and a closing parenthesis that ends such a line on its own.
 * Appends the marked line and answers true; false, with nothing appended,
 * when the line does not carry the directory — which is what makes
 * formatError retry with the href. A span that fails sets *failed (the
 * exception is pending and `b` holds partial text to drop) and answers true,
 * so no retry runs. */
static bool insp_mark_cwd_into(InspBuf *b, const char *line, size_t len, const char *dir,
                               size_t dir_len, bool *failed) {
  size_t pos = SIZE_MAX;
  for (size_t k = 0; dir_len && k + dir_len <= len; k++)
    if (memcmp(line + k, dir, dir_len) == 0) {
      pos = k;
      break;
    }
  if (pos == SIZE_MAX) return false;
  size_t length = dir_len;
  if (pos >= 7 && memcmp(line + pos - 7, "file://", 7) == 0) {
    length += 7;
    pos -= 7;
  }
  size_t start = pos > 0 && line[pos - 1] == '(' ? pos - 1 : pos;
  bool trailing_paren = start != pos && len > 0 && line[len - 1] == ')';
  size_t end = trailing_paren ? len - 1 : len;
  size_t dir_end = pos + length + 1;
  if (dir_end > len) dir_end = len;
  if (end < dir_end) end = dir_end;
  ib_bytes(b, line, start);
  if (!insp_spanned_into(b, line + start, dir_end - start, INSP_UNDEFINED)) {
    *failed = true;
    return true;
  }
  ib_bytes(b, line + dir_end, end - dir_end);
  if (trailing_paren && !insp_spanned_into(b, ")", 1, INSP_UNDEFINED)) *failed = true;
  return true;
}

/* The working directory's pathToFileURL(cwd).href, encoded here so the
 * inspect unit does not link scr_url.c and scr_path.c for it. The bytes
 * are scr_url_encode_file_path's: WHATWG's path percent-encode set (C0,
 * DEL, non-ASCII, '"', '#', '<', '>', '?', '`', '{', '}', and the space)
 * plus the file-path arm's pre-encoded '%', '[', ']', '^', '|', '~' and a
 * path byte '\', in uppercase hex. An absolute cwd has no dot segments
 * for path.resolve to rewrite. A trailing run of C0 controls (except TAB,
 * LF and CR) is dropped, as the URL parser drops it. win32 flips
 * separators, keeps the drive colon, and routes a UNC prefix's server
 * into the host. +1. */
static ScrStr *insp_cwd_to_file_url(const char *cwd, size_t len) {
  while (len > 0) {
    unsigned char c = (unsigned char)cwd[len - 1];
    if (c >= 0x01 && c <= 0x1F && c != '\t' && c != '\n' && c != '\r') {
      len--;
    } else {
      break;
    }
  }
  InspBuf out = {0};
  ib_bytes(&out, "file://", 7);
  size_t start = 0;
#if defined(_WIN32)
  if (len >= 2 && cwd[0] == '\\' && cwd[1] == '\\') {
    /* UNC path: \\server\share\resource, with an extended \\?\UNC\
     * prefix ignored. The servername goes through the host parser's rules:
     * TAB/LF/CR dropped, a URL delimiter ends it, an empty name is
     * unrepresentable, ASCII letters lowercase, and a non-ASCII name is
     * refused because this runtime has no IDNA unit (scr_url.c's
     * parse_host). An unrepresentable name leaves the caller its raw-path
     * coloring, as the URL path did. */
    size_t prefix = len >= 8 && memcmp(cwd, "\\\\?\\UNC\\", 8) == 0 ? 8 : 2;
    size_t host_end = prefix;
    while (host_end < len && cwd[host_end] != '\\') host_end++;
    if (host_end == prefix) {
      free(out.data);
      return NULL;
    }
    /* The host parser normalizes the name "localhost" to the empty host:
     * \\localhost\C$ spells file:///C$/..., so the name it stands for must
     * not appear in the URL. */
    char host[9];
    size_t host_len = 0;
    bool host_usable = true;
    for (size_t i = prefix; i < host_end; i++) {
      unsigned char c = (unsigned char)cwd[i];
      if (c == '/' || c == '?' || c == '#') break;
      if (c == '\t' || c == '\n' || c == '\r') continue;
      if (c >= 0x80) {
        host_usable = false;
        break;
      }
      if (host_len < sizeof host)
        host[host_len] = (char)(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c);
      host_len++;
    }
    if (!host_usable) {
      free(out.data);
      return NULL;
    }
    if (!(host_len == 9 && memcmp(host, "localhost", 9) == 0)) {
      for (size_t i = prefix; i < host_end; i++) {
        unsigned char c = (unsigned char)cwd[i];
        if (c == '/' || c == '?' || c == '#') break;
        if (c == '\t' || c == '\n' || c == '\r') continue;
        ib_char(&out, (char)(c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c));
      }
    }
    start = host_end; /* its separator becomes the path's leading '/' */
  } else if (len == 0 || cwd[0] != '\\') {
    ib_char(&out, '/'); /* file:///C:/...: the rooted path's leading '/' */
  }
#endif
  for (size_t i = start; i < len; i++) {
    unsigned char c = (unsigned char)cwd[i];
#if defined(_WIN32)
    if (c == '\\') {
      ib_char(&out, '/');
      continue;
    }
#endif
    if (c < 0x20 || c == 0x7f || c >= 0x80 || c == ' ' || c == '"' || c == '#' ||
        c == '<' || c == '>' || c == '?' || c == '^' || c == '`' || c == '{' ||
        c == '}' || c == '%' || c == '[' || c == ']' || c == '|' || c == '~' ||
        c == '\\') {
      static const char hex[] = "0123456789ABCDEF";
      char esc[3] = {'%', hex[c >> 4], hex[c & 0x0F]};
      ib_bytes(&out, esc, 3);
    } else {
      ib_char(&out, (char)c);
    }
  }
  return insp_buf_take(&out);
}

/* formatError's colored stack: the "Name: message" header stays plain, and
 * each frame line is dim when it names a builtin module, else marked by
 * markNodeModules and markCwd (retried with the working directory's
 * file:// href, percent-encoded as pathToFileURL spells it). The caller
 * adds the indentation, as Node's final replaceAll does. +1, or NULL with the
 * exception pending when a frame's span failed (the palette threw). */
static ScrStr *insp_colored_stack(const ScrStr *stack) {
  size_t start = SIZE_MAX;
  for (size_t i = 0; i + 7 <= stack->len; i++)
    if (stack->data[i] == '\n' && memcmp(stack->data + i, "\n    at", 7) == 0) {
      start = i;
      break;
    }
  InspBuf out = {0};
  if (start == SIZE_MAX) {
    ib_bytes(&out, stack->data, stack->len);
    return insp_buf_take(&out);
  }
  ib_bytes(&out, stack->data, start);
  char cwd_buf[4096];
  const char *cwd = getcwd(cwd_buf, sizeof cwd_buf);
  size_t cwd_len = cwd ? strlen(cwd) : 0;
  /* Node retries with pathToFileURL(cwd).href, which percent-encodes the
   * directory (a space, '#', '%' and the rest of the path set). */
  ScrStr *href = cwd ? insp_cwd_to_file_url(cwd, cwd_len) : NULL;
  size_t pos = start + 1;
  for (;;) {
    size_t line_end = pos;
    while (line_end < stack->len && stack->data[line_end] != '\n') line_end++;
    const char *line = stack->data + pos;
    size_t len = line_end - pos;
    ib_char(&out, '\n');
    bool failed = false;
    if (insp_core_frame(line, len)) {
      failed = !insp_spanned_into(&out, line, len, INSP_UNDEFINED);
    } else {
      InspBuf marked = {0};
      if (!insp_mark_node_modules_into(&marked, line, len)) {
        ib_reset(&marked);
        failed = true;
      } else {
        ScrStr *modules = ib_take(&marked);
        if (!insp_mark_cwd_into(&out, modules->data, modules->len, cwd, cwd_len, &failed) &&
            !insp_mark_cwd_into(&out, modules->data, modules->len, href ? href->data : NULL,
                                href ? href->len : 0, &failed))
          ib_bytes(&out, modules->data, modules->len);
        scr_str_release(modules);
      }
    }
    if (failed) {
      /* A frame's span failed: the stack composes nothing. */
      scr_str_release(href);
      ib_reset(&out);
      return NULL;
    }
    if (line_end >= stack->len) break;
    pos = line_end + 1;
  }
  scr_str_release(href);
  return insp_buf_take(&out);
}

/* Appends the base an error's stack renders as: the stack text itself, or
 * Node's bracket form when it carries no frame line. false when the colored
 * stack failed (the exception is pending; `b` may hold partial text the
 * caller drops). */
static INSP_MUST_CHECK bool insp_stack_base_into(InspBuf *b, const ScrStr *stack) {
  bool frames = insp_stack_has_frames(stack);
  if (!frames) ib_char(b, '[');
  if (frames && g_colors) {
    ScrStr *colored = insp_colored_stack(stack);
    if (!colored) return false;
    insp_indented_into(b, colored);
    scr_str_release(colored);
  } else {
    insp_indented_into(b, stack);
  }
  if (!frames) ib_char(b, ']');
  return true;
}

/* Node's constructor name of a runtime error class, which improveStack
 * compares the error's `name` against and prints in the header. This is the
 * CLASS name, not `scr_error_names`' default name: DOMException's default
 * name is "Error" (WebIDL), while its constructor is DOMException. NULL for
 * an instance of a program-declared subclass (its class supplies the name). */
static const char *insp_error_class_name(const ScrError *e) {
  static const char *const names[SCR_ERR_COUNT] = {
      [SCR_ERR_ERROR] = "Error",
      [SCR_ERR_TYPE] = "TypeError",
      [SCR_ERR_RANGE] = "RangeError",
      [SCR_ERR_SYNTAX] = "SyntaxError",
      [SCR_ERR_DOMEX] = "DOMException",
      [SCR_ERR_REFERENCE] = "ReferenceError",
      [SCR_ERR_EVAL] = "EvalError",
      [SCR_ERR_URI] = "URIError",
      [SCR_ERR_AGGREGATE] = "AggregateError",
      [SCR_ERR_ASSERTION] = "AssertionError",
      [SCR_ERR_SUPPRESSED] = "SuppressedError",
  };
  for (int i = 0; i < SCR_ERR_COUNT; i++)
    if (e->vt == &scr_error_vts[i]) return names[i];
  return NULL;
}

/* The class name a typed-ref capsule's identity tag carries
 * (`object:<Name>`), for a view whose snapshot kept no prototype chain: a
 * compiled error subclass crossing into an untyped slot keeps its name
 * there, where Node reads `err.constructor.name`. NULL for anything but an
 * object tag, and for the runtime's own classes (a leading `%`), whose
 * error class already supplies the name. */
static const char *insp_tag_class_name(const ScrDyn *d) {
  if (d->kind != SCR_DYN_TYPED_REF) return NULL;
  const char *key = d->v.typed_ref.type_key;
  if (key == NULL || strncmp(key, "object:", 7) != 0) return NULL;
  const char *name = key + 7;
  return name[0] == '\0' || name[0] == '%' ? NULL : name;
}

/* Node's improveStack over a rendered error text (`Name: message[frames]`):
 * when the constructor name differs from the error's `name` and that name
 * ends in "Error", the header names both — "Plain [Error]: m", or
 * "FetchError: m" when the constructor name already contains the name. */
static ScrStr *insp_improve_stack(const ScrStr *text, const char *name, size_t name_len,
                                  const char *display, size_t display_len) {
  if (display == NULL || name_len == 0 || name_len < 5 ||
      memcmp(name + name_len - 5, "Error", 5) != 0 ||
      text->len < name_len || memcmp(text->data, name, name_len) != 0)
    return scr_str_retain((ScrStr *)text);
  bool boundary = text->len == name_len ||
                  text->data[name_len] == ':' || text->data[name_len] == '\n';
  if (!boundary) return scr_str_retain((ScrStr *)text);
  if (display_len == name_len && memcmp(display, name, display_len) == 0)
    return scr_str_retain((ScrStr *)text);
  InspBuf out = {0};
  ib_bytes(&out, display, display_len);
  if (scr_str_find_bytes(display, display_len, name, name_len) == NULL) {
    ib_cstr(&out, " [");
    ib_bytes(&out, name, name_len);
    ib_char(&out, ']');
  }
  ib_bytes(&out, text->data + name_len, text->len - name_len);
  return insp_buf_take(&out);
}

/* An error's own `cause` property, read where `e.cause` reads it: the
 * error's checked-dynamic node when it has one, else its slot. Answers
 * whether there is one; *prop is the entry (borrowed: a data value, or an
 * accessor, which has no value and renders as one), *owner the node that
 * holds it (borrowed, NULL for the slot), and *view a materialized node the
 * caller releases. False with the exception pending when the view's build
 * threw. */
static bool insp_error_cause(ScrError *e, ScrDynProp *prop, ScrDyn **owner, ScrDyn **view) {
  *view = NULL;
  *owner = NULL;
  memset(prop, 0, sizeof *prop);
  ScrDyn *node = scr_errdyn_view_of(e);
  if (node != NULL && node->kind == SCR_DYN_TYPED_REF) {
    node = *view = insp_materialize(node);
    if (node == NULL) return false; /* the view's build threw; exception pending */
  }
  if (node != NULL && node->kind == SCR_DYN_OBJ) {
    size_t i = scr_dyn_obj_index_of(node, "cause", 5);
    if (i == SIZE_MAX) return false;
    *prop = scr_dyn_obj_prop_at(node, i);
    *owner = node;
    return true;
  }
  if (e->error_cause == NULL) return false;
  prop->key = "cause";
  prop->key_len = 5;
  prop->value = e->error_cause;
  prop->enumerable = e->cause_enumerable;
  return true;
}

/* Whether an error subclass instance's property bag (its properties
 * created through untyped references) holds an enumerable property other
 * than `cause`, which the error renderers print. Node's inspector shows no
 * other non-enumerable property of an error. */
bool scr_insp_error_bag_has_properties(ScrDyn *bag) {
  if (bag == NULL || bag->kind != SCR_DYN_OBJ) return false;
  for (size_t i = 0; i < scr_dyn_obj_count(bag); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(bag, i);
    if (ent.enumerable && !(ent.key_len == 5 && memcmp(ent.key, "cause", 5) == 0)) return true;
  }
  return false;
}

/* Whether a program-declared error subclass instance has an own `cause`. */
bool scr_insp_error_has_cause(ScrError *e) {
  ScrDynProp prop;
  ScrDyn *owner, *view;
  bool has = insp_error_cause(e, &prop, &owner, &view);
  scr_dyn_release(view);
  /* A view whose build threw answers no with that exception pending: the
   * compiled caller checks for it after the call (insp.errorHasCause may
   * throw) and the render fails, without asking for the cause. */
  return has && !scr_exc_pending();
}

/* The entry formatError prints for an error's own `cause`: `cause: value`
 * when the property is enumerable (an assignment), `[cause]: value` when it
 * is not (the constructor's options). The caller checked that it has one
 * (scr_insp_error_has_cause). +1 */
ScrStr *scr_insp_error_cause(ScrError *e, double recurse, double depth) {
  if (scr_exc_pending()) return NULL; /* a failure the caller has not checked yet */
  ScrDynProp prop;
  ScrDyn *owner, *view;
  /* The cause is borrowed from the error's view, and its render runs program
   * code (getters, custom inspectors) that can replace the view's `cause`:
   * it is held for the length of the render. */
  bool has = insp_error_cause(e, &prop, &owner, &view);
  if (scr_exc_pending()) {
    scr_dyn_release(view);
    return NULL; /* the error's view failed to build */
  }
  bool enumerable = prop.enumerable;
  ScrStr *value;
  if (!has || (!prop.accessor && prop.value == NULL)) {
    value = scr_str_new("undefined", 9);
  } else {
    /* An accessor renders as Node's formatProperty renders one: the label,
     * or the getter's answer under ctx.getters. */
    ScrStr *key = NULL;
    ScrDynProp held = insp_prop_hold(&prop, &key);
    value = held.accessor ? insp_accessor_value(&held, owner, recurse, depth)
                          : insp_dyn_walk(held.value, recurse, depth);
    insp_prop_drop(&held, key);
  }
  scr_dyn_release(view);
  if (!value) return NULL; /* the cause's own render failed, exception pending */
  InspBuf out = {0};
  ib_cstr(&out, enumerable ? "cause: " : "[cause]: ");
  ib_bytes(&out, value->data, value->len);
  scr_str_release(value);
  return insp_buf_take(&out);
}

/* A runtime error through its node: the cached one, or one built from its
 * fields. The stack comes from the error itself — a field-built node's
 * shared `stack` accessor has no error behind it to resolve. */
static ScrStr *insp_error_node_body(ScrError *e, double recurse, double depth) {
  /* Reading the stack runs the error's accessors: with an exception already
   * pending, none of it runs for this value, and the exception stands. */
  if (scr_exc_pending()) return NULL;
  bool pending = scr_exc_pending();
  double user_scope = insp_user_scope_begin();
  ScrStr *stack = scr_error_stack(e);
  insp_user_scope_end(user_scope);
  insp_swallow_new_exc(pending);
  ScrDyn *view = scr_errdyn_view_of(e);
  if (view != NULL && view->kind == SCR_DYN_OBJ) {
    ScrStr *out = insp_dyn_error(view, recurse, depth, e, stack, true, NULL);
    scr_str_release(stack);
    return insp_boundary(out);
  }
  ScrDyn *fields = scr_error_dyn_fields(e);
  ScrStr *out = insp_dyn_error(fields, recurse, depth, e, stack, true, NULL);
  scr_dyn_release(fields);
  scr_str_release(stack);
  return insp_boundary(out);
}

/* Errors: formatError over the error's stack — the captured frames under
 * the "Name: message" heading, bracketed when the stack carries no frame
 * line (an assigned custom stack, or one cleared to "") and `[Name: m]`
 * from the slots when it has no stack at all. A runtime error renders
 * through its checked-dynamic node, so the own properties Node shows follow
 * in key order: the system-error fields, code, and the extra properties a
 * throw site attached (`Error: m\n    at f (file) {\n  errno: -2, code:
 * 'ENOENT', ... }`). Other errors render a stamped `code` slot as their one
 * extra property, and `[Error]` beyond depth. Stack and message newlines
 * indent like Node's formatError tail. */
static ScrStr *insp_error_body(ScrError *e, double recurse, double depth) {
  /* The same entry guard as scr_insp_error_node. */
  if (scr_exc_pending()) return NULL;
  if (e->vt >= &scr_error_vts[0] && e->vt < &scr_error_vts[SCR_ERR_COUNT])
    return insp_boundary(scr_insp_error_node(e, recurse, depth));
  bool has_code = e->code != NULL; /* the stamped slot, read directly (borrowed) */
  if (has_code && recurse > depth) {
    /* `[${getCtxStyle(...)}]` with the trailing space sliced: [Name] */
    InspBuf out = {0};
    ib_char(&out, '[');
    ib_str(&out, e->name);
    ib_char(&out, ']');
    return insp_boundary(ib_take(&out));
  }
  bool pending = scr_exc_pending();
  double user_scope = insp_user_scope_begin();
  ScrStr *stack = scr_error_stack(e);
  insp_user_scope_end(user_scope);
  insp_swallow_new_exc(pending);
  InspBuf base = {0};
  if (stack != NULL && stack->len) {
    if (!insp_stack_base_into(&base, stack)) {
      /* The colored stack failed: every value this render holds is released
       * and the failure answers NULL. */
      ib_reset(&base);
      scr_str_release(stack);
      return insp_boundary(NULL);
    }
  } else {
    ib_char(&base, '[');
    ib_str(&base, e->name);
    if (e->message->len) {
      ib_cstr(&base, ": ");
      insp_indented_into(&base, e->message);
    }
    ib_char(&base, ']');
  }
  scr_str_release(stack);
  ScrStr *base_str = ib_take(&base);
  if (!has_code) return insp_boundary(base_str);
  scr_insp_begin(recurse + 1);
  {
    InspBuf entry = {0};
    ib_cstr(&entry, "code: ");
    ScrStr *code = scr_str_new(e->code->data, e->code->len);
    ScrStr *quoted = scr_insp_str(code);
    scr_str_release(code);
    if (!quoted) {
      /* A style callback threw inside the quoted code: the entry composes
       * nothing, and the error's text is dropped with the frame. */
      ib_reset(&entry);
      insp_frame_pop();
      scr_str_release(base_str);
      return NULL;
    }
    ib_str(&entry, quoted);
    scr_str_release(quoted);
    ScrStr *entry_str = ib_take(&entry);
    scr_insp_entry(entry_str, false);
    scr_str_release(entry_str);
  }
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base_str, b0, b1, recurse + 1, false, false);
  scr_str_release(b0);
  scr_str_release(b1);
  scr_str_release(base_str);
  return insp_boundary(out);
}

/* The render entry boundary scr_insp_dyn draws, for the compiled error
 * renders: the render owns the frames it opens (its fail floor), and a
 * top-level render is a fresh ctx, so an indentation a contained failure
 * leaked ends with it. Inside a walk the leak is the walk's, as Node's. */
static ScrStr *insp_error_entry(ScrStr *(*body)(ScrError *, double, double), ScrError *e,
                                double recurse, double depth) {
  if (scr_exc_pending()) return NULL;
  size_t outer_floor = g_fail_floor;
  bool top_level = g_nframes == 0;
  size_t outer_indent = g_indent;
  g_fail_floor = g_nframes;
  ScrStr *out = body(e, recurse, depth);
  g_fail_floor = outer_floor;
  if (top_level) g_indent = outer_indent;
  return insp_boundary(out);
}

ScrStr *scr_insp_error_node(ScrError *e, double recurse, double depth) {
  return insp_error_entry(insp_error_node_body, e, recurse, depth);
}

ScrStr *scr_insp_error(ScrError *e, double recurse, double depth) {
  return insp_error_entry(insp_error_body, e, recurse, depth);
}

/* ── dyn values (the checked-dynamic JSON dyn) ───────────────────────── */

/* Property-name rendering: bare when the key matches Node's keyStrRegExp
 * (/^[a-zA-Z_][a-zA-Z_0-9]*$/, '__proto__' excepted), quoted otherwise. */
/* util.inspect's text for an accessor property: [Getter], [Setter] or
 * [Getter/Setter], by which of the two are functions. +1. */
static ScrStr *insp_accessor_tag(const ScrDynProp *ent) {
  bool get = ent->getter && ent->getter->kind == SCR_DYN_FUNC;
  bool set = ent->setter && ent->setter->kind == SCR_DYN_FUNC;
  const char *text = get && set ? "[Getter/Setter]" : get ? "[Getter]" : set ? "[Setter]" : "undefined";
  /* Node styles the label as 'special', never the property's key. */
  return insp_styled(scr_str_new(text, strlen(text)), INSP_SPECIAL);
}

/* Whether the getter of an accessor property runs under the current
 * ctx.getters (Node's formatProperty): true runs every getter, 'get' the
 * ones without a setter, 'set' the ones with one. */
static bool insp_getter_runs(bool has_set) {
  return g_getters == 1 || (g_getters == 2 && !has_set) || (g_getters == 3 && has_set);
}

/* `[Label: <Inspection threw (err)>]`: the text of an accessor whose
 * getter or whose result's rendering raised (Node's formatProperty
 * catches both in one try and inspects the thrown value at this level).
 * +1, or NULL with the exception pending (the thrown value's own
 * rendering threw). */
static ScrStr *insp_accessor_threw(ScrDyn *err, const char *label, double recurse, double depth) {
  scr_insp_mark();
  ScrStr *text = insp_dyn_walk(err, recurse, depth);
  scr_insp_unwind();
  if (!text || scr_exc_pending()) {
    scr_str_release(text);
    return NULL;
  }
  InspBuf b = {0};
  /* Node's formatProperty styles the label alone; the space, the
   * `<Inspection threw (...)>` wrapper and its `]` are not part of the
   * label's span. */
  InspBuf lb = {0};
  ib_char(&lb, '[');
  ib_cstr(&lb, label);
  ib_char(&lb, ':');
  bool ok = insp_span(&b, INSP_SPECIAL, lb.data, lb.len);
  ib_reset(&lb);
  if (ok) {
    ib_cstr(&b, " <Inspection threw (");
    ib_bytes(&b, text->data, text->len);
    ib_cstr(&b, ")>");
    ok = insp_span(&b, INSP_SPECIAL, "]", 1);
  }
  scr_str_release(text);
  if (!ok) {
    /* A label span failed: the text is dropped and the failure answers. */
    ib_reset(&b);
    return NULL;
  }
  return insp_buf_take(&b);
}

/* The `[Label...]` text an INVOKED accessor property renders as: a null
 * and the primitives read `[Label: <value>]`, an object or a function
 * `[Label] <value>` (Node's formatProperty). Rendering the result counts
 * as part of the getter: when it throws, the accessor answers the threw
 * label instead of letting the exception end the inspection, and the walk
 * goes on with the next property. +1, or NULL with an exception pending
 * (the thrown value's own rendering threw). */
static ScrStr *insp_accessor_text(ScrDyn *value, const char *label, double recurse,
                                  double depth) {
  /* The result's render is inside Node's try: a render that fails here, a
   * sorted comparator that threw included, is the threw answer, and the
   * failure it marked stays contained instead of ending the inspection. */
  /* A primitive result opens no frame, so a style failure on it marks the
   * frame the accessor itself renders into: that mark is the contained
   * failure's, not the frame's, and is scoped to the render. */
  bool outer_frame_failed = g_nframes > 0 ? insp_top()->failed : false;
  bool outer_fail_indent_set = g_fail_indent_set;
  size_t outer_fail_indent = g_fail_indent;
  g_fail_indent_set = false;
  size_t start_indent = g_indent;
  scr_insp_mark();
  ScrStr *text = insp_dyn_walk(value, recurse, depth);
  scr_insp_unwind();
  bool failed = !text || scr_exc_pending();
  if (g_nframes > 0) insp_top()->failed = outer_frame_failed;
  /* The contained failure keeps Node's leaked indentation (see
   * g_fail_indent) for the rest of this inspect call. */
  if (failed && g_fail_indent_set && g_fail_indent > start_indent)
    g_indent += g_fail_indent - start_indent;
  g_fail_indent_set = outer_fail_indent_set;
  g_fail_indent = outer_fail_indent;
  if (failed) {
    scr_str_release(text);
    ScrCaught *caught = scr_exc_take();
    if (!caught) return NULL;
    ScrDyn *err = scr_caught_to_dyn(caught);
    scr_caught_release(caught);
    if (!err) return NULL;
    ScrStr *threw = insp_accessor_threw(err, label, recurse, depth);
    scr_dyn_release(err);
    return threw;
  }
  bool object = insp_fmt_object(value);
  InspBuf b = {0};
  /* The label's span covers `[Getter]` / `[Getter:` only: the space after
   * it and the closing `]` of the primitive form are plain text, as in
   * Node's formatProperty. */
  InspBuf lb = {0};
  ib_char(&lb, '[');
  ib_cstr(&lb, label);
  ib_char(&lb, object ? ']' : ':');
  bool ok = insp_span(&b, INSP_SPECIAL, lb.data, lb.len);
  ib_reset(&lb);
  if (ok) {
    ib_char(&b, ' ');
    ib_bytes(&b, text->data, text->len);
    if (!object) ok = insp_span(&b, INSP_SPECIAL, "]", 1);
  }
  scr_str_release(text);
  if (!ok) {
    /* A label span failed: the text is dropped and the failure answers. */
    ib_reset(&b);
    return NULL;
  }
  return insp_buf_take(&b);
}

/* An INVOKED accessor property's value for the lowered renders, which
 * call the getter themselves: `label` is 'Getter' or 'Getter/Setter', and
 * the result renders by kind exactly as the walk renders it. +1, or NULL
 * with an exception pending. */
ScrStr *scr_insp_accessor_result(ScrDyn *value, ScrStr *label, double recurse, double depth) {
  char buf[16];
  size_t n = label->len < sizeof buf - 1 ? label->len : sizeof buf - 1;
  memcpy(buf, label->data, n);
  buf[n] = '\0';
  return insp_accessor_text(value, buf, recurse, depth);
}

/* An accessor property's value, invoking the getter under ctx.getters:
 * the getter runs with the object as `this`, what it answers renders by
 * kind, and a throw renders as `[Label: <Inspection threw (err)>]`, the
 * thrown value inspected at this level. A getter that is not invoked
 * keeps the label. +1, or NULL with the exception pending (the thrown
 * value's own rendering threw). */
static ScrStr *insp_accessor_value(const ScrDynProp *ent, ScrDyn *owner, double recurse,
                                   double depth) {
  /* No getter runs once the render has failed: its result's rendering could
   * take the pending exception for its own and swallow it. */
  if (insp_failed()) return NULL;
  ScrDynProp held = *ent;
  bool get = held.getter && held.getter->kind == SCR_DYN_FUNC;
  bool set = held.setter && held.setter->kind == SCR_DYN_FUNC;
  if (!get || !insp_getter_runs(set)) return insp_accessor_tag(&held);
  const char *label = set ? "Getter/Setter" : "Getter";
  /* Held across the call: the getter may delete the property that owns it,
   * which drops the table's reference to the function being called. */
  held.getter = scr_dyn_retain(ent->getter);
  held.setter = ent->setter ? scr_dyn_retain(ent->setter) : NULL;
  /* The getter is user code called from the inspection: the util.inspect
   * calls inside it start from Node's fresh defaults, and the options,
   * frames and nested contexts it leaves, a throw included, are not the
   * walk's. */
  double token = scr_insp_custom_call_begin();
  g_indent += 2;
  scr_dyn_this_push_dyn(owner);
  ScrDyn *tmp = scr_dyn_call(held.getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  g_indent -= 2;
  scr_insp_custom_call_end(token);
  if (tmp) {
    ScrStr *out = insp_accessor_text(tmp, label, recurse, depth);
    scr_dyn_release(tmp);
    scr_dyn_release(held.getter);
    scr_dyn_release(held.setter);
    return out;
  }
  ScrCaught *caught = scr_exc_take();
  if (!caught) {
    ScrStr *out = insp_accessor_tag(&held);
    scr_dyn_release(held.getter);
    scr_dyn_release(held.setter);
    return out;
  }
  ScrDyn *err = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  if (!err) {
    scr_dyn_release(held.getter);
    scr_dyn_release(held.setter);
    return NULL;
  }
  ScrStr *out = insp_accessor_threw(err, label, recurse, depth);
  scr_dyn_release(err);
  scr_dyn_release(held.getter);
  scr_dyn_release(held.setter);
  return out;
}

/* Appends formatProperty's key text. false when its span failed (the
 * exception is pending; `b` holds partial text the caller drops). */
static INSP_MUST_CHECK bool insp_key_into(InspBuf *b, const char *key, size_t len) {
  if (len == 9 && memcmp(key, "__proto__", 9) == 0) {
    ib_cstr(b, "['__proto__']");
    return true;
  }
  bool bare = len > 0;
  for (size_t i = 0; bare && i < len; i++) {
    char c = key[i];
    bool head_ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '_';
    bool tail_ok = head_ok || (c >= '0' && c <= '9');
    bare = i == 0 ? head_ok : tail_ok;
  }
  if (bare) return insp_span(b, INSP_NAME, key, len);
  if (!insp_styling()) {
    insp_quote_into(b, key, len);
    return true;
  }
  if (!insp_style_open(b, INSP_STRING)) return false;
  insp_quote_into(b, key, len);
  return insp_style_close(b, INSP_STRING);
}

/* formatProperty's key as its own text, bracketed for a hidden key: +1, or
 * NULL with the exception pending when its span failed. */
static ScrStr *insp_key_text(const char *key, size_t len, bool brackets) {
  InspBuf b = {0};
  if (brackets) ib_char(&b, '[');
  if (!insp_key_into(&b, key, len)) {
    ib_reset(&b);
    return NULL;
  }
  if (brackets) ib_char(&b, ']');
  return insp_buf_take(&b);
}

/* Property-name rendering for the synthesized index-signature record
 * helpers (their keys are runtime strings, so the bare-or-quoted ladder
 * must run here): insp_key_into over a ScrStr. Borrows; result +1. */
ScrStr *scr_insp_key(ScrStr *k) {
  if (!k) return NULL; /* the key's own render failed; exception pending */
  return insp_key_text(k->data, k->len, false);
}

/* The full inspect over a dyn tree — the one runtime type whose SHAPE
 * lives in the value, so the traversal lives here instead of a
 * synthesized helper. Same engine, same defaults. dyn-boxed bytes render
 * in the checked-dynamic tree's documented Uint8Array identity (SEMANTICS.md). */
/* An encoded Error's string slot: own first, then its prototype (an
 * inherited name/message lives there), else NULL. Borrowed. */
static const ScrDyn *insp_error_slot(const ScrDyn *d, const char *key, size_t len) {
  const ScrDyn *v = scr_dyn_obj_get(d, key, len);
  if (v == NULL && d->prototype != NULL && d->prototype->kind == SCR_DYN_OBJ)
    v = scr_dyn_obj_get(d->prototype, key, len);
  return v != NULL && v->kind == SCR_DYN_STR ? v : NULL;
}

/* AssertionError's custom inspect (lib/internal/assert/assertion_error.js)
 * renders the error at depth 0 and shortens string actual/expected values
 * with addEllipsis: past 10 lines, the first 10 and "\n..."; otherwise past
 * 512 characters, the text from offset 512 on and "...". +1. */
static ScrDyn *insp_assertion_ellipsis(ScrDyn *value) {
  if (value->kind != SCR_DYN_STR) return scr_dyn_retain(value);
  ScrStr *text = value->v.str;
  size_t lines = 1, cut = 0;
  for (size_t i = 0; i < text->len; i++) {
    if (text->data[i] != '\n') continue;
    if (++lines == 11) {
      cut = i;
      break;
    }
  }
  InspBuf b = {0};
  if (lines > 10) {
    ib_bytes(&b, text->data, cut);
    ib_cstr(&b, "\n...");
  } else if (scr_str_utf16_len(text) > 512) {
    ScrStr *tail = scr_str_slice(text, 512, scr_str_utf16_len(text));
    ib_str(&b, tail);
    ib_cstr(&b, "...");
    scr_str_release(tail);
  } else {
    return scr_dyn_retain(value);
  }
  ScrStr *shortened = ib_take(&b);
  ScrDyn *out = scr_dyn_new_str(shortened);
  scr_str_release(shortened);
  return out;
}

/* The checked-dynamic Error encoding (scr_error_dyn_fields) rendered like
 * scr_insp_error: formatError over the error's `stack` member — the frames
 * under the "Name: message" heading, bracket-wrapped when it has none, and
 * the slots' `[Name: message]` when it has no stack — then the remaining
 * enumerable own properties (code, errno, syscall, ...) in Node's
 * `{ ... }` tail. */
/* An own non-enumerable entry of the error encoding, NULL when absent or
 * enumerable (an enumerable one prints with the other own keys). */
static const ScrDynProp *insp_error_hidden_entry(const ScrDyn *d, const char *key, size_t len,
                                                 ScrDynProp *out) {
  size_t i = scr_dyn_obj_index_of(d, key, len);
  if (i == SIZE_MAX) return NULL;
  *out = scr_dyn_obj_prop_at(d, i);
  return out->enumerable ? NULL : out;
}

/* How many properties formatError prints after the stack: the enumerable
 * own properties other than name, message and stack, plus a non-enumerable
 * `cause` and an `errors` array (AggregateError's). */
static size_t insp_error_extra(const ScrDyn *d, bool *errors_accessor) {
  size_t extra = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    if (!ent.enumerable) continue;
    if ((ent.key_len == 4 && memcmp(ent.key, "name", 4) == 0) ||
        (ent.key_len == 7 && memcmp(ent.key, "message", 7) == 0) ||
        (ent.key_len == 5 && memcmp(ent.key, "stack", 5) == 0))
      continue;
    extra++;
  }
  /* Node's getKeys appends the own enumerable symbols after the string
   * keys, before formatError appends `cause` and `errors`. */
  size_t nsymbols = d->symbol_keys ? d->symbol_keys->v.arr.len : 0;
  for (size_t i = 0; i < nsymbols; i++) {
    ScrDynProp ent;
    if (scr_insp_symbol_entry((ScrDyn *)d, i, &ent) && ent.enumerable) extra++;
  }
  ScrDynProp cause_prop, errors_prop;
  const ScrDynProp *cause = insp_error_hidden_entry(d, "cause", 5, &cause_prop);
  const ScrDynProp *errors = insp_error_hidden_entry(d, "errors", 6, &errors_prop);
  /* An accessor `errors` is listed only when its getter answers an array
   * (insp_error_errors_probe, which the caller runs once): not counted here. */
  *errors_accessor = errors != NULL && errors->accessor;
  if (errors && (errors->accessor || errors->value->kind != SCR_DYN_ARR)) errors = NULL;
  return extra + (cause != NULL) + (errors != NULL);
}

/* formatError's `err.errors` read, for an own accessor `errors`: Node gets
 * it once (the getter runs, in the user scope), lists the key only when
 * the answer is an array and the property is still the error's own, and
 * swallows a throw. Answers whether to list it;
 * false, running nothing, for a data property or none. */
static bool insp_error_errors_probe(ScrDyn *d) {
  size_t i = scr_dyn_obj_index_of(d, "errors", 6);
  if (i == SIZE_MAX) return false;
  ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
  if (!ent.accessor || ent.getter == NULL || ent.getter->kind != SCR_DYN_FUNC) return false;
  if (scr_exc_pending()) return false;
  /* Held across the call: the getter may delete the property. */
  ScrDyn *getter = scr_dyn_retain(ent.getter);
  double scope = insp_user_scope_begin();
  scr_dyn_this_push_dyn(d);
  ScrDyn *answer = scr_dyn_call(getter, NULL, 0, "getter");
  scr_dyn_this_pop();
  insp_user_scope_end(scope);
  scr_dyn_release(getter);
  bool array = answer != NULL && answer->kind == SCR_DYN_ARR;
  scr_dyn_release(answer);
  insp_swallow_new_exc(false);
  /* Node lists the key when `ArrayIsArray(errors) && hasOwnProperty(err,
   * 'errors')`, the own check after the get: a getter that deletes its
   * own property leaves nothing to list. */
  return array && !scr_exc_pending() && scr_dyn_obj_index_of(d, "errors", 6) != SIZE_MAX;
}

static bool insp_error_has_accessor_errors(const ScrDyn *d) {
  size_t i = scr_dyn_obj_index_of(d, "errors", 6);
  return i != SIZE_MAX && scr_dyn_obj_prop_at(d, i).accessor;
}

/* The own entries a showHidden error prints: every own string key and
 * symbol key (Node's getKeys under showHidden), the encoding's `%` markers
 * excepted. */
static size_t insp_error_shown(const ScrDyn *d) {
  size_t shown = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    shown += insp_obj_shows(&ent);
  }
  size_t nsymbols = d->symbol_keys ? d->symbol_keys->v.arr.len : 0;
  for (size_t i = 0; i < nsymbols; i++) {
    ScrDynProp ent;
    shown += scr_insp_symbol_entry((ScrDyn *)d, i, &ent);
  }
  return shown;
}

static ScrStr *scr_insp_dyn_error(ScrDyn *d, double recurse, double depth) {
  return insp_dyn_error(d, recurse, depth, NULL, NULL, false, NULL);
}

static ScrStr *insp_dyn_error(ScrDyn *d, double recurse, double depth, ScrError *owner,
                              const ScrStr *stack, bool given, const char *display_name) {
  /* An error already on the traversal stack (a spawnSync error's own
   * `error`): Node's [Circular *N], and <ref *N> on the outer rendering. */
  double circular = scr_insp_circ_check(d);
  if (circular != 0) return scr_insp_circular(circular);
  /* Node snapshots the error's keys, then formatError runs in full -- the
   * stack getter, the name and message reads, the `errors` get -- and only
   * then does the depth answer its [Name] form, when keys remain (none
   * left prints the stack form at any depth). That form is getCtxStyle's
   * constructor name (`[TypeError]` whatever `name` says); with no class
   * known, the `name` the error had before those getters ran, held (+1)
   * across them: a getter can replace or delete the property that lends
   * it. */
  const ScrDyn *depth_slot = insp_error_slot(d, "name", 4);
  ScrStr *depth_name = depth_slot != NULL ? scr_str_retain(depth_slot->v.str) : NULL;
  bool hidden_errors_accessor = false;
  size_t extra = g_show_hidden ? insp_error_shown(d) : insp_error_extra(d, &hidden_errors_accessor);
  int errors_listed = -1;
  /* The constructor name Node's improveStack compares the error's `name`
   * against: the capsule's class when the caller names it, else the view's
   * class, else the runtime error class behind it. */
  ScrError *resolved = NULL;
  if (owner == NULL) {
    resolved = scr_errdyn_err_of(d);
    owner = resolved;
  }
  const char *class_name = display_name != NULL ? display_name : scr_dyn_class_name(d);
  if (class_name == NULL) class_name = insp_tag_class_name(d);
  const char *native_class =
      class_name == NULL && owner != NULL ? insp_error_class_name(owner) : NULL;
  /* Node's formatError reads the error's stack first, and a `stack` getter
   * runs ordinary program code: every property read below happens after
   * it, so a getter that replaces `name`, `message`, `cause` or `errors`
   * leaves no borrowed entry behind. */
  ScrStr *owned_stack = NULL;
  {
    bool pending = scr_exc_pending();
    double user_scope = insp_user_scope_begin();
    owned_stack = scr_error_dyn_stack_text(d);
    insp_user_scope_end(user_scope);
    bool threw = !pending && scr_exc_pending();
    insp_swallow_new_exc(pending);
    /* The shared accessor resolves its error through the identity cache,
     * which names a cached error view but not a field-built view or a
     * materialized snapshot: there the error's own formatted stack stands
     * in. A replaced member (a data property, a program getter, a deleted
     * one) is what the program reads, so nothing stands in for it. */
    if (owned_stack == NULL && !threw && given && stack != NULL &&
        scr_error_dyn_stack_shared(d))
      owned_stack = scr_str_retain((ScrStr *)stack);
  }
  /* Node reads the error's `name` and `message` after its stack, and a
   * compiled write updates the error's native slots rather than the view
   * that mirrors them: a view with an error behind it reads the slots for
   * the properties the error owns, and the view for the inherited ones. */
  ScrStr *name_text = NULL;
  ScrStr *message_text = NULL;
  if (owner != NULL && owner->name_present && owner->name != NULL) {
    name_text = scr_str_retain(owner->name);
  } else {
    const ScrDyn *slot = insp_error_slot(d, "name", 4);
    if (slot != NULL) name_text = scr_str_retain(slot->v.str);
  }
  if (owner != NULL && owner->message_present && owner->message != NULL) {
    message_text = scr_str_retain(owner->message);
  } else {
    const ScrDyn *slot = insp_error_slot(d, "message", 7);
    if (slot != NULL) message_text = scr_str_retain(slot->v.str);
  }
  /* AssertionError's own [util.inspect.custom] (depth 0, actual and
   * expected shortened) runs only under customInspect, and only for a real
   * AssertionError: the class when the error is known, else the name. */
  bool assertion = g_custom_inspect &&
                   (owner != NULL ? owner->vt == &scr_error_vts[SCR_ERR_ASSERTION]
                                  : name_text != NULL && name_text->len == 14 &&
                                        memcmp(name_text->data, "AssertionError", 14) == 0);
  double value_depth = assertion ? recurse : depth;
  /* Node snapshots the error's keys before formatError reads the stack, so
   * a key a `stack` getter adds does not print: the count decided above,
   * before the getter ran, is what the tail renders. */
  /* formatError's `err.errors` get, after the stack, name and message: an
   * accessor's answer decides whether the key lists. */
  if (insp_error_has_accessor_errors(d)) {
    errors_listed = insp_error_errors_probe(d);
    if (hidden_errors_accessor && errors_listed) extra++;
  }
  if (extra > 0 && recurse > depth) {
    /* `[${getCtxStyle(...)}]` with the trailing space sliced: [Name] */
    InspBuf out = {0};
    ib_char(&out, '[');
    const char *constructor = class_name != NULL ? class_name : native_class;
    if (constructor != NULL) ib_cstr(&out, constructor);
    else if (depth_name != NULL) ib_str(&out, depth_name);
    else ib_cstr(&out, "Error");
    ib_char(&out, ']');
    scr_str_release(depth_name);
    scr_str_release(name_text);
    scr_str_release(message_text);
    scr_str_release(owned_stack);
    scr_error_release(resolved);
    return insp_buf_take(&out);
  }
  scr_str_release(depth_name);
  size_t shown = extra;
  const ScrStr *text = owned_stack;
  /* getStackString's fallback: Error.prototype.toString from the slots. */
  ScrStr *slots = NULL;
  if (text == NULL || text->len == 0) {
    InspBuf flat = {0};
    if (name_text != NULL) ib_str(&flat, name_text);
    else ib_cstr(&flat, "Error");
    if (message_text != NULL && message_text->len) {
      ib_cstr(&flat, ": ");
      ib_str(&flat, message_text);
    }
    slots = ib_take(&flat);
    text = slots;
  }
  const char *display = class_name != NULL ? class_name : native_class;
  /* err.name, with formatError's `name ??= 'Error'`. */
  const char *name_data = name_text != NULL ? name_text->data : "Error";
  size_t name_len = name_text != NULL ? name_text->len : 5;
  ScrStr *improved = display != NULL
      ? insp_improve_stack(text, name_data, name_len, display, strlen(display))
      : scr_str_retain((ScrStr *)text);
  InspBuf base = {0};
  bool base_ok = true;
  if (improved->len) {
    base_ok = insp_stack_base_into(&base, improved);
  } else {
    ib_char(&base, '[');
    ib_char(&base, ']');
  }
  scr_str_release(improved);
  scr_str_release(slots);
  scr_str_release(name_text);
  scr_str_release(message_text);
  scr_str_release(owned_stack);
  scr_error_release(resolved);
  if (!base_ok) {
    /* The colored stack failed: the values above are released, no frame has
     * opened yet, and the failure answers NULL. */
    ib_reset(&base);
    return NULL;
  }
  ScrStr *base_str = ib_take(&base);
  if (shown == 0) return base_str;
  /* The hidden entries are read after the stack getter, and their values
   * are kept alive across the enumerable properties' rendering, which can
   * run getters of its own. */
  ScrDynProp cause_prop, errors_prop;
  const ScrDynProp *cause = insp_error_hidden_entry(d, "cause", 5, &cause_prop);
  const ScrDynProp *errors = insp_error_hidden_entry(d, "errors", 6, &errors_prop);
  /* An accessor `errors` lists when its getter answered an array (the
   * probe above), and renders as an accessor; a data one when it is one. */
  if (errors && (errors->accessor ? errors_listed != 1 : errors->value->kind != SCR_DYN_ARR))
    errors = NULL;
  /* Held as properties: either can be an accessor (no value), which
   * renders as Node's formatProperty renders one. */
  const ScrDynProp *hidden[2] = {cause, errors};
  ScrDynProp hidden_held[2];
  ScrStr *hidden_key[2] = {NULL, NULL};
  for (size_t i = 0; i < 2; i++)
    if (hidden[i]) hidden_held[i] = insp_prop_hold(hidden[i], &hidden_key[i]);
  scr_insp_begin(recurse + 1);
  scr_insp_seen_push(d);
  if (g_show_hidden) {
    /* Node's showHidden dump lists every own key in own-key order —
     * `[stack]` (an accessor), `[message]`, `[cause]`, the program's
     * properties — with hidden keys bracketed, then the symbol keys. */
    for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
      if (insp_failed()) break;
      ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
      if (!insp_obj_shows(&ent)) continue;
      bool shortened = assertion && ((ent.key_len == 6 && memcmp(ent.key, "actual", 6) == 0) ||
                                     (ent.key_len == 8 && memcmp(ent.key, "expected", 8) == 0));
      if (!shortened) {
        ScrStr *entry = insp_table_entry(d, d, &ent, recurse + 1, value_depth);
        if (!entry) {
          insp_fail_frame();
          break;
        }
        scr_insp_entry(entry, false);
        scr_str_release(entry);
        if (scr_exc_pending()) break;
        continue;
      }
      ScrStr *held_key = NULL;
      ScrDynProp held = insp_prop_hold(&ent, &held_key);
      /* An accessor has no value to shorten: it renders as an accessor. */
      ScrDyn *value = held.accessor ? NULL : insp_assertion_ellipsis(held.value);
      /* The key renders before the value, whose own getters can change this
       * error's entries; the key and the value are held for both. */
      InspBuf eb = {0};
      if (!ent.enumerable) ib_char(&eb, '[');
      if (!insp_key_into(&eb, held_key->data, held_key->len)) {
        /* The key's span failed: no value renders, and the dump ends. */
        ib_reset(&eb);
        scr_dyn_release(value);
        insp_prop_drop(&held, held_key);
        insp_fail_frame();
        break;
      }
      if (!ent.enumerable) ib_char(&eb, ']');
      ib_cstr(&eb, ": ");
      ScrStr *val = held.accessor ? insp_accessor_value(&held, d, recurse + 1, value_depth)
                                  : insp_dyn_walk(value, recurse + 1, value_depth);
      scr_dyn_release(value);
      if (!val) {
        /* The value's own render failed; its exception ends the dump, the
         * entry's unfinished text is dropped with it, and the frame answers
         * NULL instead of laying out what it has. */
        ib_reset(&eb);
        insp_prop_drop(&held, held_key);
        insp_fail_frame();
        break;
      }
      ib_bytes(&eb, val->data, val->len);
      scr_str_release(val);
      insp_prop_drop(&held, held_key);
      ScrStr *entry = ib_take(&eb);
      scr_insp_entry(entry, false);
      scr_str_release(entry);
      if (scr_exc_pending()) break;
    }
    if (!scr_exc_pending()) insp_table_symbols(d, d, recurse + 1, depth);
  } else {
    /* The default view: the enumerable own properties other than name,
     * message and stack, then a hidden cause and errors. */
    for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
      if (insp_failed()) break;
      ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
      if (!ent.enumerable) continue;
      if ((ent.key_len == 4 && memcmp(ent.key, "name", 4) == 0) ||
          (ent.key_len == 7 && memcmp(ent.key, "message", 7) == 0) ||
          (ent.key_len == 5 && memcmp(ent.key, "stack", 5) == 0))
        continue;
      bool shortened = assertion && ((ent.key_len == 6 && memcmp(ent.key, "actual", 6) == 0) ||
                                     (ent.key_len == 8 && memcmp(ent.key, "expected", 8) == 0));
      ScrStr *held_key = NULL;
      ScrDynProp held = insp_prop_hold(&ent, &held_key);
      /* An accessor has no value (to shorten or walk): it renders as an
       * accessor, as Node's formatProperty renders one. */
      ScrDyn *value = held.accessor ? NULL
                      : shortened   ? insp_assertion_ellipsis(held.value)
                                    : scr_dyn_retain(held.value);
      /* The key renders before the value, whose own getters can change this
       * error's entries; the key and the value are held for both. */
      InspBuf eb = {0};
      if (!insp_key_into(&eb, held_key->data, held_key->len)) {
        /* The key's span failed: no value renders, and the dump ends. */
        ib_reset(&eb);
        scr_dyn_release(value);
        insp_prop_drop(&held, held_key);
        insp_fail_frame();
        break;
      }
      ib_cstr(&eb, ": ");
      ScrStr *val = held.accessor ? insp_accessor_value(&held, d, recurse + 1, value_depth)
                                  : insp_dyn_walk(value, recurse + 1, value_depth);
      scr_dyn_release(value);
      if (!val) {
        /* The value's own render failed; its exception ends the dump, the
         * entry's unfinished text is dropped with it, and the frame answers
         * NULL instead of laying out what it has. */
        ib_reset(&eb);
        insp_prop_drop(&held, held_key);
        insp_fail_frame();
        break;
      }
      ib_bytes(&eb, val->data, val->len);
      scr_str_release(val);
      insp_prop_drop(&held, held_key);
      ScrStr *entry = ib_take(&eb);
      scr_insp_entry(entry, false);
      scr_str_release(entry);
    }
    /* The own enumerable symbols getKeys appends after the string keys. */
    size_t nsymbols = d->symbol_keys ? d->symbol_keys->v.arr.len : 0;
    for (size_t i = 0; i < nsymbols && i < (d->symbol_keys ? d->symbol_keys->v.arr.len : 0); i++) {
      /* A failed entry above ends the walk: the entries that follow render
       * nothing, so no getter runs after that failure. */
      if (insp_failed()) break;
      ScrDynProp ent;
      if (!scr_insp_symbol_entry(d, i, &ent) || !ent.enumerable) continue;
      ScrStr *own_key = NULL;
      ScrDynProp held = insp_prop_hold(&ent, &own_key);
      ScrDyn *symbol = scr_dyn_retain(d->symbol_keys->v.arr.items[i]);
      ScrStr *key = insp_dyn_walk(symbol, recurse + 1, depth);
      scr_dyn_release(symbol);
      if (!held.accessor) scr_insp_prop_child(true);
      ScrStr *val = held.accessor ? insp_accessor_value(&held, d, recurse + 1, value_depth)
                                  : insp_dyn_walk(held.value, recurse + 1, value_depth);
      if (!val) {
        if (!held.accessor) insp_prop_child_undo();
        scr_str_release(key);
        insp_prop_drop(&held, own_key);
        insp_fail_frame();
        break;
      }
      if (!key) {
        /* The symbol key's own render failed; its exception ends the walk. */
        if (!held.accessor) insp_prop_child_undo();
        scr_str_release(val);
        insp_prop_drop(&held, own_key);
        insp_fail_frame();
        break;
      }
      ScrStr *entry = scr_insp_property(key, val, !held.accessor);
      scr_str_release(key);
      scr_str_release(val);
      insp_prop_drop(&held, own_key);
      scr_insp_entry(entry, false);
      scr_str_release(entry);
      if (scr_exc_pending()) break;
    }
    for (size_t i = 0; i < 2; i++) {
      if (!hidden[i]) continue;
      ScrStr *val = hidden_held[i].accessor
          ? insp_accessor_value(&hidden_held[i], d, recurse + 1, value_depth)
          : insp_dyn_walk(hidden_held[i].value, recurse + 1, value_depth);
      if (!val) {
        /* The value's own render failed; exception pending. */
        insp_fail_frame();
        break;
      }
      InspBuf eb = {0};
      ib_char(&eb, '[');
      ib_str(&eb, hidden_key[i]);
      ib_cstr(&eb, "]: ");
      ib_bytes(&eb, val->data, val->len);
      scr_str_release(val);
      ScrStr *entry = ib_take(&eb);
      scr_insp_entry(entry, false);
      scr_str_release(entry);
    }
  }
  for (size_t i = 0; i < 2; i++)
    if (hidden[i]) insp_prop_drop(&hidden_held[i], hidden_key[i]);
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *body = scr_insp_end(base_str, b0, b1, recurse + 1, false, false);
  scr_str_release(b0);
  scr_str_release(b1);
  scr_str_release(base_str);
  ScrStr *out = scr_insp_ref_wrap(d, body);
  scr_str_release(body);
  return out;
}

/* A class instance's name forms: "Name {}" for an empty instance, "[Name]"
 * past the depth limit (tail NULL). */
static ScrStr *scr_insp_class_tag(const char *cls, const char *tail) {
  InspBuf out = {0};
  if (tail) {
    ib_cstr(&out, cls);
    ib_cstr(&out, tail);
  } else {
    ib_char(&out, '[');
    ib_cstr(&out, cls);
    ib_char(&out, ']');
  }
  return insp_buf_take(&out);
}

/* Node prints a @@toStringTag that ends with "." and the constructor name
 * (WebAssembly.Module for Module) in place of the name, without the
 * bracketed tag. */
static bool insp_tag_names_class(const char *tag, const char *cls) {
  if (!tag) return false;
  size_t tag_len = strlen(tag), cls_len = strlen(cls);
  /* A tag that IS the class name (a web stream's, the spec's
   * Symbol.toStringTag) is not repeated in brackets. */
  if (tag_len == cls_len && memcmp(tag, cls, cls_len) == 0) return true;
  return tag_len > cls_len + 1 && tag[tag_len - cls_len - 1] == '.' &&
         memcmp(tag + tag_len - cls_len, cls, cls_len) == 0;
}

/* The Symbol.toStringTag a class instance inherits from its class's
 * getter (+1), which Node brackets after the class name when it is a
 * nonempty string other than the name. An own tag field is listed with
 * the fields instead. A getter that throws shows no tag, as in Node. */
static ScrStr *insp_inherited_tag(const ScrDyn *instance, const ScrStr *name) {
  double user_scope = insp_user_scope_begin();
  ScrStr *tag = scr_dyn_typed_ref_class_tag(instance);
  insp_user_scope_end(user_scope);
  if (!tag && scr_exc_pending()) scr_exc_clear();
  if (tag && (tag->len == 0 || (tag->len == name->len && memcmp(tag->data, name->data, name->len) == 0))) {
    scr_str_release(tag);
    return NULL;
  }
  return tag;
}

/* A native Set or Map held as a checked-dynamic value: `Set(n) { a, b }`,
 * `Map(n) { k => v }`, at most maxArrayLength entries like Node. */
/* Node's formatWeakCollection: the entries of a WeakMap or WeakSet are not
 * listed without showHidden, so the body is the one "<items unknown>"
 * entry, and past the depth limit the value prints as [WeakMap]. */
static ScrStr *scr_insp_weak_collection(const char *label, double recurse, double depth) {
  InspBuf out = {0};
  if (recurse > depth) {
    ib_char(&out, '[');
    ib_cstr(&out, label);
    ib_char(&out, ']');
    return insp_buf_take(&out);
  }
  ib_cstr(&out, label);
  ib_cstr(&out, " { ");
  if (!insp_span_cstr(&out, INSP_SPECIAL, "<items unknown>")) {
    ib_reset(&out);
    return NULL;
  }
  ib_cstr(&out, " }");
  return insp_buf_take(&out);
}

/* A native iterator: the array and string iterators print Node's empty
 * `Object [Array Iterator] {}`; the Map and Set iterators print the
 * entries their next steps would produce, under Node's labels
 * (`[Set Iterator] { 1, 2 }`, `[Map Entries] { [ 'a', 1 ] }`), without
 * advancing. NULL for a handle's iterator (kind 4), which keeps the
 * unsupported answer. */
static ScrStr *scr_insp_native_iterator(ScrDyn *d, double recurse, double depth) {
  unsigned kind, selection;
  ScrMap *map;
  double index;
  scr_dyn_native_iterator_state(d, &kind, &selection, &map, &index);
  if (kind == 0) return scr_str_new("Object [Array Iterator] {}", 26);
  if (kind == 1) return scr_str_new("Object [String Iterator] {}", 27);
  if (kind != 2 && kind != 3) return NULL;
  bool pairs = selection == 2;
  const char *label = kind == 3 ? (pairs ? "[Set Entries]" : "[Set Iterator]")
                                : (pairs ? "[Map Entries]" : "[Map Iterator]");
  /* The entries render through program code (a custom inspect, the style
   * tables), and that code can consume this iterator: a consumed step drops
   * the iterator's own reference to the collection. Hold the collection for
   * the whole render, so the walk cannot read what the iterator gave back. */
  ScrDyn *collection = scr_dyn_native_iterator_source(d); /* +1 or NULL */
  if (recurse > depth) {
    InspBuf out = {0};
    ib_cstr(&out, "[Object ");
    ib_cstr(&out, label);
    ib_char(&out, ']');
    if (collection) scr_dyn_release(collection);
    return insp_buf_take(&out);
  }
  size_t remaining = 0;
  if (map) {
    for (double i = scr_map_iter_skip(map, index); i < scr_map_iter_count(map); i++)
      if (scr_map_iter_live(map, i)) remaining++;
  }
  if (remaining == 0) {
    InspBuf out = {0};
    ib_cstr(&out, label);
    ib_cstr(&out, " {  }");
    if (collection) scr_dyn_release(collection);
    return insp_buf_take(&out);
  }
  /* Node's formatIterator takes previewEntries' snapshot before anything
   * renders: the entries it lists are fixed then, and a render callback
   * that deletes an entry or clears the collection changes neither the
   * pairs shown nor the "... more items" count. The shown entries are read
   * (and held) here, under the iteration guard, and rendered after. */
  size_t shown = remaining;
  if ((double)shown > g_max_array_length) shown = g_max_array_length > 0 ? (size_t)g_max_array_length : 0;
  ScrDyn **firsts = shown ? calloc(shown, sizeof *firsts) : NULL;
  ScrDyn **seconds = shown && pairs ? calloc(shown, sizeof *seconds) : NULL;
  if (shown && (!firsts || (pairs && !seconds))) scr_trap("scriptc: out of memory\n");
  size_t taken = 0;
  scr_map_iter_enter(map);
  for (double i = scr_map_iter_skip(map, index); i < scr_map_iter_count(map) && taken < shown; i++) {
    if (!scr_map_iter_live(map, i)) continue;
    if (pairs) {
      firsts[taken] = scr_map_dyn_key(map, i);
      seconds[taken] = kind == 3 ? scr_dyn_retain(firsts[taken]) : scr_map_dyn_value(map, i);
    } else {
      firsts[taken] = kind == 2 && selection == 0 ? scr_map_dyn_value(map, i) : scr_map_dyn_key(map, i);
    }
    taken++;
  }
  scr_map_iter_exit(map);
  ScrStr *base = scr_str_new(label, strlen(label));
  scr_insp_begin(recurse + 1);
  for (size_t at = 0; at < taken && !insp_failed(); at++) {
    ScrStr *text;
    if (pairs) {
      /* formatMapIterInner lays each entry out as the pair `[ key, value ]`
       * through reduceToSingleString, so maxArrayLength bounds the number
       * of entries the iterator lists and never trims the pair itself: a
       * Map Entries iterator at maxArrayLength 1 shows `[ 'a', 1 ]` before
       * its "... 1 more item" tail. A key or value keeps its own limit
       * inside the pair. */
      scr_insp_begin(recurse + 1);
      ScrStr *slot = insp_dyn_walk(firsts[at], recurse + 1, depth);
      scr_insp_entry(slot, false);
      scr_str_release(slot);
      /* A key whose render failed ends the pair: no program code runs for
       * the value. */
      if (!insp_failed()) {
        slot = insp_dyn_walk(seconds[at], recurse + 1, depth);
        scr_insp_entry(slot, false);
        scr_str_release(slot);
      }
      ScrStr *empty = scr_str_new("", 0);
      ScrStr *pb0 = scr_str_new("[", 1);
      ScrStr *pb1 = scr_str_new("]", 1);
      text = scr_insp_end(empty, pb0, pb1, recurse + 1, true, false);
      scr_str_release(empty);
      scr_str_release(pb0);
      scr_str_release(pb1);
    } else {
      text = insp_dyn_walk(firsts[at], recurse + 1, depth);
    }
    scr_insp_entry(text, false);
    scr_str_release(text);
  }
  for (size_t at = 0; at < taken; at++) {
    scr_dyn_release(firsts[at]);
    if (seconds) scr_dyn_release(seconds[at]);
  }
  free(firsts);
  free(seconds);
  if (remaining > shown) {
    ScrStr *more = scr_insp_more_items((double)(remaining - shown));
    scr_insp_entry(more, false);
    scr_str_release(more);
  }
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  if (collection) scr_dyn_release(collection);
  return out;
}

/* A compiled generator object: Node's empty `Object [<tag>] {}`, with the
 * tag the compiler set (scr_gen_set_tag). A generator standing in for an
 * object of another class (a tag starting with '!') throws the
 * "not supported yet" Error instead. */
static bool scr_insp_is_generator(const ScrDyn *d) {
  const char *key = d->v.typed_ref.type_key;
  return !strncmp(key, "generator<", 10) || !strncmp(key, "async-generator<", 16);
}

static ScrStr *scr_insp_generator(const ScrDyn *d) {
  const char *tag = __atomic_load_n(&scr_gen_tag_reader, __ATOMIC_RELAXED)(d->v.typed_ref.ptr);
  if (tag[0] == '!') {
    static const char message[] = "util.inspect of this iterator object is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    return NULL; /* the refusal threw; the render answers nothing */
  }
  InspBuf out = {0};
  ib_cstr(&out, "Object [");
  ib_cstr(&out, tag);
  ib_cstr(&out, "] {}");
  return insp_buf_take(&out);
}

static ScrStr *scr_insp_dyn_collection(ScrDyn *d, double recurse, double depth, bool is_map) {
  ScrMap *map = d->v.handle.ptr;
  const char *label = is_map ? "Map" : "Set";
  size_t size = 0;
  for (double i = 0; i < scr_map_iter_count(map); i++)
    if (scr_map_iter_live(map, i)) size++;
  InspBuf head = {0};
  ib_cstr(&head, label);
  char count[32];
  snprintf(count, sizeof count, "(%zu)", size);
  ib_cstr(&head, count);
  if (size == 0) {
    ib_cstr(&head, " {}");
    return insp_buf_take(&head);
  }
  if (recurse > depth) {
    scr_str_release(ib_take(&head));
    InspBuf out = {0};
    ib_char(&out, '[');
    ib_cstr(&out, label);
    ib_char(&out, ']');
    return insp_styled(ib_take(&out), INSP_SPECIAL);
  }
  /* Snapshot the entries that render before any of them does. Rendering a
   * key (or a Set member) runs program code — a custom inspector, the style
   * tables — and that code can delete entries or clear the collection; a
   * value fetched afterwards at a tombstoned slot would trap. Node's
   * formatMap reads the entries into a list first, and this answers the
   * entries that were there when the render began. */
  const double limit = g_max_array_length;
  const size_t want = limit >= (double)size ? size : (size_t)limit;
  ScrDyn **keys = want ? malloc(want * sizeof *keys) : NULL;
  ScrDyn **values = is_map && want ? malloc(want * sizeof *values) : NULL;
  if (want && (keys == NULL || (is_map && values == NULL))) scr_trap("scriptc: out of memory\n");
  size_t taken = 0;
  scr_map_iter_enter(map);
  for (double i = 0; i < scr_map_iter_count(map) && taken < want; i++) {
    if (!scr_map_iter_live(map, i)) continue;
    keys[taken] = scr_map_dyn_key(map, i);
    if (is_map) values[taken] = scr_map_dyn_value(map, i);
    taken++;
  }
  scr_map_iter_exit(map);
  ScrStr *base = ib_take(&head);
  scr_insp_begin(recurse + 1);
  ScrStr *out = NULL;
  for (size_t e = 0; e < taken; e++) {
    /* Stop at the first failed key or value: the entries after it are not
     * rendered, so no getter runs on a frame that already owes the
     * comparator's exception, and this frame is dropped so the walk
     * unwinds from the depth the collection rendered at. */
    if (insp_failed()) goto failed;
    ScrStr *k = insp_dyn_walk(keys[e], recurse + 1, depth);
    if (!k || insp_failed()) {
      scr_str_release(k);
      goto failed;
    }
    if (!is_map) {
      scr_insp_entry(k, false);
      scr_str_release(k);
      continue;
    }
    ScrStr *v = insp_dyn_walk(values[e], recurse + 1, depth);
    if (!v || insp_failed()) {
      scr_str_release(k);
      scr_str_release(v);
      goto failed;
    }
    InspBuf eb = {0};
    ib_bytes(&eb, k->data, k->len);
    ib_cstr(&eb, " => ");
    ib_bytes(&eb, v->data, v->len);
    scr_str_release(k);
    scr_str_release(v);
    ScrStr *entry = ib_take(&eb);
    scr_insp_entry(entry, false);
    scr_str_release(entry);
  }
  if (size > taken) {
    ScrStr *more = scr_insp_more_items((double)(size - taken));
    scr_insp_entry(more, false);
    scr_str_release(more);
  }
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(b0);
  scr_str_release(b1);
  goto released;
failed:
  insp_frame_pop();
released:
  for (size_t e = 0; e < taken; e++) {
    scr_dyn_release(keys[e]);
    if (is_map) scr_dyn_release(values[e]);
  }
  free(keys);
  free(values);
  scr_str_release(base);
  return out;
}

/* An own symbol-keyed property of `d` (borrowed) this render shows, or
 * NULL: enumerable ones, and under showHidden the non-enumerable ones too. */
static bool scr_insp_symbol_entry(ScrDyn *d, size_t i, ScrDynProp *out) {
  return scr_dyn_own_symbol_prop(d, d->symbol_keys->v.arr.items[i], out) &&
         (out->enumerable || g_show_hidden);
}

/* An ordinary object: `Name { key: value }` with its constructor name
 * `cls` (NULL for a plain object). Node's default view lists the own
 * enumerable string keys, then the own enumerable symbol keys. */
/* An own entry this render shows: enumerable ones, and under showHidden
 * the non-enumerable ones too (never the encoding's `%` markers). */
static bool insp_obj_shows(const ScrDynProp *ent) {
  return ent->enumerable || (g_show_hidden && !(ent->key_len && ent->key[0] == '%'));
}

/* Whether a property key is an array index (V8's own-key order lists those
 * before every string key added later, which is where a RegExp's
 * `lastIndex` falls). */
static bool insp_index_key(const char *key, size_t len) {
  if (len == 0 || len > 10 || (len > 1 && key[0] == '0')) return false;
  unsigned long long value = 0;
  for (size_t i = 0; i < len; i++) {
    if (key[i] < '0' || key[i] > '9') return false;
    value = value * 10 + (unsigned long long)(key[i] - '0');
  }
  return value < 4294967295ULL;
}

/* One own-property entry of a property table, as Node's formatProperty
 * renders it: `key: value` with the key bracketed when the entry is hidden,
 * and an accessor's getter invoked under ctx.getters with the inspected
 * value (`owner`, the function or RegExp whose table this is) as `this`.
 * Borrows the entry, the table and the owner; +1, or NULL with an
 * exception pending. The entry is held first: its getter, or a custom
 * inspect on its value, can delete the property and free the key and value
 * the table lent it. */
static ScrStr *insp_table_entry(ScrDyn *table, ScrDyn *owner, const ScrDynProp *ent,
                                double recurse, double depth) {
  (void)table; /* the entry is the table's; its owner runs the getter */
  ScrStr *key = NULL;
  ScrDynProp held = insp_prop_hold(ent, &key);
  ScrStr *out = insp_held_entry(owner, &held, key, recurse, depth);
  insp_prop_drop(&held, key);
  return out;
}

/* A rendered entry whose key and value its caller already holds (see
 * insp_prop_hold): the caller keeps them alive across the render. Borrows
 * `held` and `key`; +1, or NULL with an exception pending. */
static ScrStr *insp_held_entry(ScrDyn *owner, const ScrDynProp *held, const ScrStr *key,
                               double recurse, double depth) {
  if (!held->accessor) scr_insp_prop_child(true);
  ScrStr *val = held->accessor ? insp_accessor_value(held, owner, recurse, depth)
                               : insp_dyn_walk(held->value, recurse, depth);
  if (!val) {
    if (!held->accessor) insp_prop_child_undo();
    return NULL;
  }
  /* formatProperty's hidden key: the key's rendering in brackets. */
  ScrStr *key_text = insp_key_text(key->data, key->len, !held->enumerable);
  if (!key_text) {
    /* The key's span failed after the value composed: both are dropped. */
    if (!held->accessor) insp_prop_child_undo();
    scr_str_release(val);
    return NULL;
  }
  ScrStr *entry = scr_insp_property(key_text, val, !held->accessor);
  scr_str_release(key_text);
  scr_str_release(val);
  return entry;
}

/* Appends a property table's symbol-keyed entries to the current frame, in
 * insertion order: Node lists them after every string key. A rendered
 * entry's getter can delete a symbol property, which shortens the table's
 * key list, so each pass re-reads its length. */
static void insp_table_symbols(ScrDyn *table, ScrDyn *owner, double recurse, double depth) {
  size_t nsymbols = table->symbol_keys ? table->symbol_keys->v.arr.len : 0;
  for (size_t i = 0; i < nsymbols && i < (table->symbol_keys ? table->symbol_keys->v.arr.len : 0);
       i++) {
    if (insp_failed()) break;
    ScrDynProp found;
    if (!scr_insp_symbol_entry(table, i, &found)) continue;
    ScrDyn *symbol = scr_dyn_retain(table->symbol_keys->v.arr.items[i]);
    ScrStr *own_key = NULL;
    ScrDynProp held = insp_prop_hold(&found, &own_key);
    ScrStr *key = insp_dyn_walk(symbol, recurse, depth);
    if (!held.accessor) scr_insp_prop_child(true);
    ScrStr *val = held.accessor ? insp_accessor_value(&held, owner, recurse, depth)
                                : insp_dyn_walk(held.value, recurse, depth);
    if (!val) {
      if (!held.accessor) insp_prop_child_undo();
      scr_str_release(key);
      insp_prop_drop(&held, own_key);
      scr_dyn_release(symbol);
      insp_fail_frame();
      break;
    }
    if (!key) {
      /* The symbol key's own render failed; its exception ends the walk. */
      if (!held.accessor) insp_prop_child_undo();
      scr_str_release(val);
      insp_prop_drop(&held, own_key);
      scr_dyn_release(symbol);
      insp_fail_frame();
      break;
    }
    InspBuf eb = {0};
    if (!held.enumerable) ib_char(&eb, '[');
    ib_bytes(&eb, key->data, key->len);
    if (!held.enumerable) ib_char(&eb, ']');
    ScrStr *key_text = ib_take(&eb);
    ScrStr *entry = scr_insp_property(key_text, val, !held.accessor);
    scr_str_release(key_text);
    scr_str_release(key);
    scr_str_release(val);
    insp_prop_drop(&held, own_key);
    scr_dyn_release(symbol);
    scr_insp_entry(entry, false);
    scr_str_release(entry);
    if (scr_exc_pending()) break;
  }
}

/* The @@toStringTag Node brackets after a plain object's prefix
 * (`Object [Math] {}`), +1: a nonempty string read through the object and
 * its prototypes, unless the object's own tag is listed with its keys
 * (an enumerable one, or any under showHidden). NULL otherwise, and when
 * the tag's getter throws, as in Node. */
static ScrStr *insp_plain_object_tag(ScrDyn *d) {
  const ScrDyn *key = scr_dyn_to_string_tag_symbol();
  if (!key) return NULL;
  ScrDynProp own;
  if (scr_dyn_own_symbol_prop(d, key, &own) && (own.enumerable || g_show_hidden)) return NULL;
  double user_scope = insp_user_scope_begin();
  ScrDyn *tag = scr_dyn_symbol_key_get(d, key, true);
  insp_user_scope_end(user_scope);
  if (!tag) {
    if (scr_exc_pending()) scr_exc_clear();
    return NULL;
  }
  ScrStr *out = tag->kind == SCR_DYN_STR && tag->v.str->len ? scr_str_retain(tag->v.str) : NULL;
  scr_dyn_release(tag);
  return out;
}

/* Node's getPrefix for a plain object, without the trailing space: "",
 * "Object [tag]" ("Object" for the tag "Object"), or the null-prototype
 * marker followed by " [tag]". +1. */
static ScrStr *insp_plain_object_prefix(const ScrDyn *d, const ScrStr *tag) {
  InspBuf out = {0};
  if (d->null_proto) ib_cstr(&out, "[Object: null prototype]");
  else if (tag) ib_cstr(&out, "Object");
  if (tag && !(tag->len == 6 && memcmp(tag->data, "Object", 6) == 0)) {
    ib_cstr(&out, " [");
    ib_bytes(&out, tag->data, tag->len);
    ib_char(&out, ']');
  }
  return insp_buf_take(&out);
}

/* The object Node's constructor walk visits after `node`: its stored
 * prototype, or the checked view of a typed reference. A record, array or
 * class instance used as a prototype stays a live capsule on the chain,
 * and its view carries the properties that are read. */
static const ScrDyn *insp_proto_link(const ScrDyn *node) {
  const ScrDyn *next = node->prototype;
  if (next && next->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *view = insp_materialize(next);
    bool cached = view == next->v.typed_ref.materialized;
    scr_dyn_release(view);
    return cached ? view : NULL;
  }
  return next;
}

/* Whether Node's constructor walk ends at an explicit null prototype
 * before naming any constructor: then it takes the `Object <...>` form
 * and lists no inherited properties, however many keys the null
 * prototype or its descendants carry. */
static bool insp_proto_chain_ends_null(const ScrDyn *layer) {
  for (const ScrDyn *cur = layer; cur != NULL; cur = insp_proto_link(cur)) {
    if (cur->kind != SCR_DYN_OBJ && cur->kind != SCR_DYN_ARR) return false;
    if (cur->null_proto) return cur->prototype == NULL;
    if (cur->prototype == NULL) return false;
  }
  return false;
}

/* Whether a showHidden render lists the own properties of prototype
 * `layer`. Node's walk stops at a builtin prototype, whose own keys are
 * the builtin's, and an error view's keys are the encoding's. */
static bool insp_proto_layer_lists(const ScrDyn *layer) {
  if (layer->kind != SCR_DYN_OBJ && layer->kind != SCR_DYN_ARR) return false;
  if (scr_dyn_is_object_prototype(layer) || scr_dyn_is_array_prototype(layer)) return false;
  if (layer->kind == SCR_DYN_OBJ) {
    if (scr_dyn_is_error_prototype(layer)) return false;
    if (scr_dyn_obj_get(layer, "%error", 6) != NULL) return false;
  }
  return true;
}

/* Appends `key` to the list of keys Node's walk has already seen on a
 * shallower layer (strings and symbols alike). */
static void insp_proto_seen_push(ScrDyn ***seen, size_t *len, size_t *cap, ScrDyn *key) {
  if (*len == *cap) {
    *cap = *cap ? *cap * 2 : 8;
    ScrDyn **grown = realloc(*seen, *cap * sizeof **seen);
    if (!grown) scr_trap("scriptc: out of memory\n");
    *seen = grown;
  }
  (*seen)[(*len)++] = scr_dyn_retain(key);
}

static bool insp_proto_seen_has(ScrDyn *const *seen, size_t len, const ScrDyn *key) {
  for (size_t i = 0; i < len; i++) if (scr_dyn_same_value(seen[i], key)) return true;
  return false;
}

/* A descriptor field Node reads as "not undefined": the `value`, `get` or
 * `set` field, or NULL when the field is absent or spells the undefined
 * value. */
static const ScrDyn *insp_desc_field(const ScrDyn *desc, const char *key, size_t len) {
  const ScrDyn *field = scr_dyn_obj_get(desc, key, len);
  return field && field->kind != SCR_DYN_UNDEF ? field : NULL;
}

static bool insp_desc_enumerable(const ScrDyn *desc) {
  const ScrDyn *flag = scr_dyn_obj_get(desc, "enumerable", 10);
  return flag && scr_dyn_truthy(flag);
}

/* The `key: value` entry of the prototype property `name` (an own string
 * key), or of the own symbol key `symbol` when `name` is NULL, rendered
 * from its `desc` as Node's formatProperty does. +1. */
static ScrStr *insp_proto_entry(const ScrDyn *name, const ScrDyn *symbol,
                                const ScrDyn *desc, double recurse, double depth) {
  const ScrDyn *data = insp_desc_field(desc, "value", 5);
  const ScrDyn *get = insp_desc_field(desc, "get", 3);
  const ScrDyn *set = insp_desc_field(desc, "set", 3);
  bool enumerable = insp_desc_enumerable(desc);
  ScrStr *val;
  if (data) {
    /* Node renders an inherited value at the depth the object itself
     * renders at: the walk did not advance for it. A value that is
     * already being rendered is Node's [Circular *N]. The same-depth
     * frame must keep the seen stack, or a cycle through inherited
     * properties would reset it at every step. */
    double circular = scr_insp_circ_check(data);
    if (circular > 0) {
      val = scr_insp_circular(circular);
    } else {
      g_insp_hold_seen++;
      val = insp_dyn_walk((ScrDyn *)data, recurse, depth);
      g_insp_hold_seen--;
    }
  } else {
    const char *text = get && set ? "[Getter/Setter]" : get ? "[Getter]"
                     : set ? "[Setter]" : "undefined";
    val = scr_str_new(text, strlen(text));
  }
  if (!val) return NULL; /* the value's own render failed, exception pending */
  /* The symbol key renders before the entry's text is allocated: a key that
   * fails answers NULL with nothing to release. */
  ScrStr *key = symbol ? insp_dyn_walk((ScrDyn *)symbol, recurse + 1, depth) : NULL;
  if (symbol && !key) {
    scr_str_release(val);
    return NULL;
  }
  InspBuf eb = {0};
  if (!enumerable) ib_char(&eb, '[');
  if (symbol) {
    ib_bytes(&eb, key->data, key->len);
    scr_str_release(key);
  } else if (!insp_key_into(&eb, name->v.str->data, name->v.str->len)) {
    /* The key's span failed after the value composed: both are dropped. */
    ib_reset(&eb);
    scr_str_release(val);
    return NULL;
  }
  if (!enumerable) ib_char(&eb, ']');
  ib_cstr(&eb, ": ");
  ib_bytes(&eb, val->data, val->len);
  scr_str_release(val);
  return insp_buf_take(&eb);
}

/* Node's addPrototypeProperties: the inherited properties a showHidden
 * render lists after the object's own string and symbol keys — up to three
 * prototype layers, each one's own keys that nothing above it carries.
 * Returns the number of entries; with `render`, also appends them to the
 * open frame. */
static size_t insp_proto_props(ScrDyn *d, double recurse, double depth, bool render) {
  if (!g_show_hidden || d->prototype == NULL || recurse > depth) return 0;
  const ScrDyn *layer = insp_proto_link(d);
  if (insp_proto_chain_ends_null(layer)) return 0;
  size_t count = 0;
  /* Node renders a layer's properties with the object itself on its seen
   * stack, so a property that points back to it is [Circular *N]. */
  const void *outer_seen = NULL;
  if (render) {
    if (g_nframes > 0) outer_seen = insp_top()->seen;
    scr_insp_seen_push(d);
  }
  ScrDyn **seen = NULL;
  size_t nseen = 0, seen_cap = 0;
  /* Each layer is held for its whole pass: the entries' getters and custom
   * inspectors are program code, which can unlink the layer from the chain
   * (Object.setPrototypeOf) and drop the last reference to it. The next link
   * is read from the held layer before it is released. */
  ScrDyn *held_layer = layer ? scr_dyn_retain((ScrDyn *)layer) : NULL;
  for (size_t level = 0; held_layer != NULL && level < 3; level++) {
    layer = held_layer;
    /* A failed entry above ends the walk: the inherited entries that follow
     * render nothing, so no getter runs after that failure. */
    if (insp_failed()) break;
    if (!insp_proto_layer_lists(layer)) break;
    ScrDyn *names = scr_dyn_get_own_property_names(layer);
    if (!names) break;
    ScrDyn *symbols = scr_dyn_get_own_property_symbols(layer);
    if (!symbols) {
      scr_dyn_release(names);
      break;
    }
    for (size_t i = 0; i < names->v.arr.len; i++) {
      if (insp_failed()) break;
      ScrDyn *name = names->v.arr.items[i];
      if (name->kind != SCR_DYN_STR) continue;
      const ScrStr *key = name->v.str;
      bool constructor = key->len == 11 && memcmp(key->data, "constructor", 11) == 0;
      /* The encoding's `%` markers are not program keys. */
      bool shown = !constructor && !(key->len && key->data[0] == '%') &&
                   !insp_proto_seen_has(seen, nseen, name) && !scr_dyn_has_own(d, key);
      ScrDyn *owned = shown ? scr_dyn_own_descriptor(layer, key) : NULL;
      const ScrDyn *desc = owned && owned->kind != SCR_DYN_UNDEF ? owned : NULL;
      if (desc) {
        const ScrDyn *value = insp_desc_field(desc, "value", 5);
        if (!(value && value->kind == SCR_DYN_FUNC)) {
          count++;
          if (render) {
            ScrStr *entry = insp_faint(insp_proto_entry(name, NULL, desc, recurse, depth));
            scr_insp_entry(entry, false);
            scr_str_release(entry);
          }
        }
      }
      scr_dyn_release(owned);
      insp_proto_seen_push(&seen, &nseen, &seen_cap, name);
    }
    if (!(render && scr_exc_pending())) {
      for (size_t i = 0; i < symbols->v.arr.len; i++) {
        if (insp_failed()) break;
        ScrDyn *symbol = symbols->v.arr.items[i];
        bool shown = !insp_proto_seen_has(seen, nseen, symbol) &&
                     scr_dyn_own_symbol_entry(d, symbol) == NULL;
        ScrDyn *owned = shown
            ? scr_dyn_get_own_property_descriptor((ScrDyn *)layer, symbol) : NULL;
        const ScrDyn *desc = owned && owned->kind != SCR_DYN_UNDEF ? owned : NULL;
        if (desc) {
          const ScrDyn *value = insp_desc_field(desc, "value", 5);
          if (!(value && value->kind == SCR_DYN_FUNC)) {
            count++;
            if (render) {
              ScrStr *entry = insp_faint(insp_proto_entry(NULL, symbol, desc, recurse, depth));
              scr_insp_entry(entry, false);
              scr_str_release(entry);
            }
          }
        }
        scr_dyn_release(owned);
        insp_proto_seen_push(&seen, &nseen, &seen_cap, symbol);
      }
    }
    scr_dyn_release(names);
    scr_dyn_release(symbols);
    if (render && scr_exc_pending()) break;
    const ScrDyn *next = insp_proto_link(held_layer);
    ScrDyn *held_next = next ? scr_dyn_retain((ScrDyn *)next) : NULL;
    scr_dyn_release(held_layer);
    held_layer = held_next;
  }
  scr_dyn_release(held_layer);
  if (render) {
    if (g_nseen > 0) g_nseen--;
    /* A circular target keeps its place in the frame so that its close
     * writes the `<ref *N>` prefix, as Node does. */
    if (g_nframes > 0 && (outer_seen || insp_circ_id(d) == 0))
      insp_top()->seen = outer_seen;
  }
  for (size_t i = 0; i < nseen; i++) scr_dyn_release(seen[i]);
  free(seen);
  return count;
}

/* The object form of a rendered frame. `owner` is the value a getter runs
 * with as `this` (Node's formatProperty calls it on the inspected value):
 * `d` itself, except for a function's property table, whose owner is the
 * function. Borrows both. `skip_key`, when set, leaves one own key out of
 * the key count and the printed fields: PerformanceNodeTiming's inspect is
 * its toJSON (Node shows the eleven fields and never uvMetricsInfo,
 * showHidden included). +1. */
static ScrStr *scr_insp_obj(ScrDyn *d, ScrDyn *owner, double recurse, double depth,
                            const char *cls, const char *skip_key) {
  const size_t skip_len = skip_key ? strlen(skip_key) : 0;
  /* Node decides the prefix before it formats any property, so a getter or
   * custom inspector that replaces the prototype while the entries render
   * does not change it. */
  const bool null_proto = d->null_proto;
  /* A plain object with a tag takes Node's tagged prefix in all three
   * forms: `Object [Math] {}`, `[Object [Math]]` past the depth limit,
   * and `Object [Math] { key: value }`. */
  ScrStr *tag = cls ? NULL : insp_plain_object_tag(d);
  ScrStr *tagged = tag ? insp_plain_object_prefix(d, tag) : NULL;
  if (tag) scr_str_release(tag);
  size_t shown = 0;
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    if (skip_key && ent.key_len == skip_len && memcmp(ent.key, skip_key, skip_len) == 0) continue;
    shown += insp_obj_shows(&ent);
  }
  size_t nsymbols = d->symbol_keys ? d->symbol_keys->v.arr.len : 0;
  for (size_t i = 0; i < nsymbols; i++) {
    ScrDynProp ent;
    shown += scr_insp_symbol_entry(d, i, &ent);
  }
  shown += insp_proto_props(d, recurse, depth, false);
  /* A typed prototype whose view failed to build ends the render. */
  if (scr_exc_pending()) {
    scr_str_release(tagged);
    return NULL;
  }
  if (tagged && (shown == 0 || recurse > depth)) {
    InspBuf out = {0};
    bool bracket = shown != 0 && !null_proto;
    if (bracket) ib_char(&out, '[');
    ib_bytes(&out, tagged->data, tagged->len);
    ib_cstr(&out, bracket ? "]" : shown == 0 ? " {}" : "");
    scr_str_release(tagged);
    return shown == 0 ? ib_take(&out) : insp_styled(ib_take(&out), INSP_SPECIAL);
  }
  if (shown == 0) {
    if (cls) return scr_insp_class_tag(cls, " {}");
    return null_proto ? scr_str_new("[Object: null prototype] {}", 27)
                         : scr_str_new("{}", 2);
  }
  if (recurse > depth) {
    if (cls) return insp_styled(scr_insp_class_tag(cls, NULL), INSP_SPECIAL);
    return null_proto ? insp_styled_lit("[Object: null prototype]", 24, INSP_SPECIAL)
                         : insp_styled_lit("[Object]", 8, INSP_SPECIAL);
  }
  scr_insp_begin(recurse + 1);
  for (size_t i = 0; i < scr_dyn_obj_count(d); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(d, i);
    if (skip_key && ent.key_len == skip_len && memcmp(ent.key, skip_key, skip_len) == 0) continue;
    if (!insp_obj_shows(&ent)) continue;
    ScrStr *own_key = NULL;
    ScrDynProp held = insp_prop_hold(&ent, &own_key);
    if (!held.accessor) scr_insp_prop_child(true);
    ScrStr *val = held.accessor ? insp_accessor_value(&held, owner, recurse + 1, depth)
                                : insp_dyn_walk(held.value, recurse + 1, depth);
    if (!val) {
      if (!held.accessor) insp_prop_child_undo();
      insp_prop_drop(&held, own_key);
      insp_fail_frame();
      break;
    }
    /* formatProperty's hidden key: the key's rendering in brackets. */
    ScrStr *key_text = insp_key_text(own_key->data, own_key->len, !held.enumerable);
    if (!key_text) {
      /* The key's span failed after the value composed: both are dropped and
       * the frame fails. */
      if (!held.accessor) insp_prop_child_undo();
      scr_str_release(val);
      insp_prop_drop(&held, own_key);
      insp_fail_frame();
      break;
    }
    ScrStr *entry = scr_insp_property(key_text, val, !held.accessor);
    scr_str_release(key_text);
    scr_str_release(val);
    insp_prop_drop(&held, own_key);
    scr_insp_entry(entry, false);
    scr_str_release(entry);
    if (scr_exc_pending()) break;
  }
  for (size_t i = 0; i < nsymbols && i < (d->symbol_keys ? d->symbol_keys->v.arr.len : 0); i++) {
    /* A failed string key ended the walk above: the symbol-keyed entries
     * that follow render nothing, so no getter runs after that failure. */
    if (insp_failed()) break;
    ScrDynProp found;
    if (!scr_insp_symbol_entry(d, i, &found)) continue;
    ScrStr *own_key = NULL;
    ScrDynProp held = insp_prop_hold(&found, &own_key);
    /* The symbol is held across its render, whose style callback is program
     * code that can delete the property and drop the table's reference. */
    ScrDyn *symbol = scr_dyn_retain(d->symbol_keys->v.arr.items[i]);
    ScrStr *key = insp_dyn_walk(symbol, recurse + 1, depth);
    scr_dyn_release(symbol);
    if (!held.accessor) scr_insp_prop_child(true);
    ScrStr *val = held.accessor ? insp_accessor_value(&held, owner, recurse + 1, depth)
                                : insp_dyn_walk(held.value, recurse + 1, depth);
    if (!val) {
      if (!held.accessor) insp_prop_child_undo();
      scr_str_release(key);
      insp_prop_drop(&held, own_key);
      insp_fail_frame();
      break;
    }
    if (!key) {
      /* The symbol key's own render failed; its exception ends the walk. */
      if (!held.accessor) insp_prop_child_undo();
      scr_str_release(val);
      insp_prop_drop(&held, own_key);
      insp_fail_frame();
      break;
    }
    InspBuf eb = {0};
    /* A hidden symbol key is bracketed like a hidden string key. */
    if (!held.enumerable) ib_char(&eb, '[');
    ib_bytes(&eb, key->data, key->len);
    if (!held.enumerable) ib_char(&eb, ']');
    ScrStr *key_text = ib_take(&eb);
    ScrStr *entry = scr_insp_property(key_text, val, !held.accessor);
    scr_str_release(key_text);
    scr_str_release(key);
    scr_str_release(val);
    insp_prop_drop(&held, own_key);
    scr_insp_entry(entry, false);
    scr_str_release(entry);
    if (scr_exc_pending()) break;
  }
  /* Node appends the inherited properties of a user-defined prototype
   * after every own key, string and symbol alike. */
  if (!scr_exc_pending()) insp_proto_props(d, recurse, depth, true);
  ScrStr *base = cls             ? scr_str_new(cls, strlen(cls))
                 : tagged        ? tagged
                 : null_proto ? scr_str_new("[Object: null prototype]", 24)
                                 : scr_str_new("", 0);
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  return out;
}

#ifdef SCR_JS_OBJECT_MODEL
/* One element of a BigInt view as inspector text: the decimal value with its
 * n suffix (no color; the caller styles it). */
static ScrStr *insp_bytes_bigint(const ScrBytes *b, size_t i) {
  ScrDyn *element = scr_bytes_get_bigint(b, (double)i);
  ScrStr *text = scr_insp_bigint(element->v.bigint);
  scr_dyn_release(element);
  return text;
}
#endif

/* The backing ArrayBuffer of a typed array, rendered as Node's typed-array
 * `buffer` extra: formatValue's typedArray-marked fast path, which prints
 * `ArrayBuffer { [byteLength]: N }` and never the [Uint8Contents] form.
 * The buffer carries no properties either way — a view's properties belong
 * to the view, and the runtime refuses properties on an ArrayBuffer — and
 * the fast path runs before the depth check, so the form holds at every
 * depth. Borrows b; +1, or NULL with the exception pending when the count's
 * span failed. */
static ScrStr *insp_backing_buffer(const ScrBytes *b) {
  const ScrBytes *owner = b->backing ? b->backing : b;
  const char *cls = owner->shared ? "SharedArrayBuffer" : "ArrayBuffer";
  /* formatRaw's fast path for a buffer with no own keys: the class, then
   * `[byteLength]` with the count styled as a number (never grouped). */
  char count[32];
  int n = snprintf(count, sizeof count, "%zu", (size_t)scr_bytes_byte_len(owner));
  InspBuf out = {0};
  ib_cstr(&out, cls);
  ib_cstr(&out, " { [byteLength]: ");
  if (!insp_span(&out, INSP_NUMBER, count, (size_t)n)) {
    ib_reset(&out);
    return NULL;
  }
  ib_cstr(&out, " }");
  return insp_buf_take(&out);
}

/* Node's extraKeys for a typed array under showHidden, appended to the open
 * frame after the elements: the four counts and the backing buffer. false
 * when one of their renders failed (the exception is pending); the caller
 * drops the frame. */
static bool insp_typed_array_extras(const ScrBytes *b) {
  size_t elem = scr_bytes_elem_size(b->elem);
  const struct {
    const char *key;
    double value;
  } counts[] = {
      {"[BYTES_PER_ELEMENT]", (double)elem},
      {"[length]", (double)b->len},
      {"[byteLength]", (double)(b->len * elem)},
      {"[byteOffset]", scr_bytes_byte_offset(b)},
  };
  for (size_t i = 0; i < sizeof counts / sizeof *counts; i++) {
    ScrStr *s = insp_styled_num_prop(counts[i].key, counts[i].value);
    if (!s || insp_failed()) {
      scr_str_release(s);
      return false;
    }
    scr_insp_entry(s, false);
    scr_str_release(s);
  }
  ScrStr *owner = insp_backing_buffer(b);
  if (!owner) return false;
  InspBuf eb = {0};
  if (!insp_span_cstr(&eb, INSP_STRING, "[buffer]")) {
    ib_reset(&eb);
    scr_str_release(owner);
    return false;
  }
  ib_cstr(&eb, ": ");
  ib_bytes(&eb, owner->data, owner->len);
  scr_str_release(owner);
  ScrStr *s = insp_buf_take(&eb);
  if (!s) return false;
  scr_insp_entry(s, false);
  scr_str_release(s);
  return true;
}

/* A numeric typed array (not a Buffer): `Uint8Array(n) [ ... ]` with
 * Node's maxArrayLength and array grid, `[Uint8Array]` past the depth
 * limit. Borrows b; +1. */
static ScrStr *insp_typed_array_body(ScrBytes *b, double recurse, double depth,
                                     ScrDyn *box) {
  char prefix[64];
  bool buffer = b->is_buffer || (box != NULL && box->buffer);
  int pn = buffer
               ? snprintf(prefix, sizeof prefix, "Buffer(%zu) [Uint8Array] [", b->len)
               : snprintf(prefix, sizeof prefix, "%s(%zu) [", scr_bytes_elem_name(b->elem), b->len);
  /* Named properties follow the elements as `key: value` entries. */
  ScrDyn *props = b->properties;
  size_t nprops = insp_view_property_count(props);
  if (b->len == 0 && nprops == 0 && !g_show_hidden) {
    InspBuf out = {0};
    ib_bytes(&out, prefix, (size_t)pn);
    ib_char(&out, ']');
    return insp_buf_take(&out);
  }
  if (recurse > depth) {
    char tag[64];
    int n = buffer ? snprintf(tag, sizeof tag, "[Buffer [Uint8Array]]")
                   : snprintf(tag, sizeof tag, "[%s]", scr_bytes_elem_name(b->elem));
    return insp_styled_lit(tag, (size_t)n, INSP_SPECIAL);
  }
  /* The refusal of a shared backing view throws: nothing renders for it. */
  if (insp_hidden_shared_view(b)) return NULL;
  scr_insp_begin(recurse + 1);
  size_t shown = (double)b->len < g_max_array_length ? b->len : (size_t)g_max_array_length;
  for (size_t i = 0; i < shown && !insp_failed(); i++) {
    /* A BigInt element has no double form: read it as a BigInt. */
#ifdef SCR_JS_OBJECT_MODEL
    bool bigint = scr_bytes_elem_is_bigint(b->elem);
    ScrStr *s = insp_styled(bigint ? insp_bytes_bigint(b, i) : scr_insp_f64(scr_bytes_get(b, (double)i)),
                            bigint ? INSP_BIGINT : INSP_NUMBER);
#else
    ScrStr *s = insp_styled(scr_insp_f64(scr_bytes_get(b, (double)i)), INSP_NUMBER);
#endif
    scr_insp_entry(s, true);
    scr_str_release(s);
  }
  bool more = shown < b->len;
  if (more) {
    ScrStr *m = scr_insp_more_items((double)(b->len - shown));
    scr_insp_entry(m, true);
    scr_str_release(m);
  }
  size_t entries = shown + (more ? 1 : 0);
  if (g_show_hidden && !insp_failed()) {
    /* Node's extraKeys for a typed array, after the elements (an empty
     * array's included). A failed extra drops the frame this render opened
     * and answers NULL with its exception. */
    if (!insp_typed_array_extras(b)) {
      insp_frame_pop();
      return NULL;
    }
    entries += 5;
  }
  for (size_t k = 0; nprops && k < insp_view_property_slots(props); k++) {
    if (insp_failed()) {
      insp_frame_pop();
      return NULL;
    }
    ScrStr *entry = insp_view_property(props, b, box, k, recurse + 1, depth, true);
    if (!entry) {
      /* A NULL without an exception is a slot that does not show. */
      if (!scr_exc_pending()) continue;
      insp_frame_pop();
      return NULL;
    }
    if (scr_exc_pending()) {
      /* An entry that threw ends the inspection with its exception, and the
       * frame this render opened is dropped with it. */
      scr_str_release(entry);
      insp_frame_pop();
      return NULL;
    }
    /* Node's grouping pads by the element at the entry's output position. */
    scr_insp_entry(entry, entries < b->len);
    scr_str_release(entry);
    entries++;
  }
  ScrStr *base = scr_str_new("", 0);
  ScrStr *b0 = scr_str_new(prefix, (size_t)pn);
  ScrStr *b1 = scr_str_new("]", 1);
  /* Node's grouping leaves out the last entry when there are more entries
   * than maxArrayLength: the `... more items` entry, one of the hidden
   * extras, or the last property. */
  bool last_out = (double)entries > g_max_array_length;
  /* sorted orders the trailing own properties, after the elements and the
   * five hidden extras. */
  ScrStr *out = insp_end_tail(base, b0, b1, recurse + 1, true, last_out, nprops);
  scr_str_release(base);
  scr_str_release(b0);
  scr_str_release(b1);
  return out;
}

ScrStr *scr_insp_typed_array(ScrBytes *b, double recurse, double depth) {
  return insp_typed_array_body(b, recurse, depth, NULL);
}

/* ── custom inspect functions (util.inspect.custom) ──────────────────────
 * formatValue's hook: an object whose [util.inspect.custom] member is a
 * function (other than util.inspect itself, on an object that is not its
 * constructor's prototype) renders as that function's result. It runs
 * before the circular and depth checks, with the remaining depth
 * (ctx.depth - recurseTimes), the options object getUserOptions builds and
 * util.inspect. A string result is re-indented at the current level; the
 * object itself renders normally; any other value renders in its place.
 * Class instances held as checked-dynamic values have compiled methods
 * only, so one whose class defines the method throws SC2020. */
/* ctx.depth as the options gave it, for the custom functions' depth
 * argument and options when the render's depth is unbounded: 0 the number
 * g_depth_number (Infinity or NaN), 1 null, 2 undefined. */
static SCR_TL int g_depth_kind = 1;
static SCR_TL double g_depth_number;
/* The options object that held keys inspect does not read: getUserOptions
 * spreads it into the options the custom functions receive (borrowed for
 * the render). */
static SCR_TL const ScrDyn *g_user_options;

double scr_insp_depth_kind(double kind) {
  double previous = g_depth_kind;
  g_depth_kind = (int)kind;
  g_depth_number = INFINITY;
  return previous;
}

bool scr_insp_custom_inspect(bool enabled) {
  bool previous = g_custom_inspect;
  g_custom_inspect = enabled;
  return previous;
}

/* The walk's options while a custom inspect function runs. */
typedef struct {
  bool colors;
  bool show_hidden;
  bool custom_inspect;
  bool sorted;
  bool no_break;
  bool numeric_separator;
  int getters;
  int depth_kind;
  double depth_number;
  double break_length;
  double compact;
  double max_array_length;
  double max_string_length;
  const ScrDyn *user_options;
  const ScrDyn *sorted_comparator;
  const ScrDyn *stylize;
  const char *hidden_surface;
  bool hidden_spec;
  size_t style_marks_len; /* the open stylize spans of the walk that called */
  size_t nsaved;  /* the nested-context stack's depth before the call */
  size_t nframes; /* the frame stack's depth before the call */
} InspCallSaved;

static SCR_TL InspCallSaved *g_call_saved;
static SCR_TL size_t g_ncall_saved;
static SCR_TL size_t g_call_saved_cap;

static void insp_call_saved_cleanup(void) {
  free(g_call_saved);
  g_call_saved = NULL;
  g_ncall_saved = g_call_saved_cap = 0;
}

/* A custom inspect function's call: Node gives each util.inspect and
 * util.format call its own ctx, so the calls the function makes start
 * with no indentation, no seen objects, no colors and the default layout
 * and options. begin answers a token; end(token) restores the walk's
 * context as it was at that begin. A call that threw skips its end, and
 * an enclosing custom function's end (or the walk's, when the function
 * caught the error) discards what the throw left: the contexts of calls
 * that never ended and the frames of renders that never finished. */
double scr_insp_custom_call_begin(void) {
  size_t nsaved = g_nsaved;
  scr_insp_nested_begin();
  if (g_ncall_saved == g_call_saved_cap) {
    if (g_call_saved_cap == 0) scr_atexit(insp_call_saved_cleanup);
    g_call_saved_cap = g_call_saved_cap ? g_call_saved_cap * 2 : 4;
    g_call_saved = realloc(g_call_saved, g_call_saved_cap * sizeof(InspCallSaved));
    if (!g_call_saved) insp_oom();
  }
  double token = (double)g_ncall_saved;
  InspCallSaved *sv = &g_call_saved[g_ncall_saved++];
  sv->nsaved = nsaved;
  sv->nframes = g_nframes;
  sv->colors = g_colors;
  sv->show_hidden = g_show_hidden;
  sv->custom_inspect = g_custom_inspect;
  sv->sorted = g_sorted;
  sv->no_break = g_no_break;
  sv->numeric_separator = g_numeric_separator;
  sv->getters = g_getters;
  sv->depth_kind = g_depth_kind;
  sv->depth_number = g_depth_number;
  sv->break_length = g_break_length;
  sv->compact = g_compact;
  sv->max_array_length = g_max_array_length;
  sv->max_string_length = g_max_string_length;
  sv->user_options = g_user_options;
  sv->sorted_comparator = g_sort_comparator;
  sv->stylize = g_stylize;
  sv->hidden_surface = g_hidden_surface;
  sv->hidden_spec = g_hidden_spec;
  sv->style_marks_len = g_style_marks_len;
  g_colors = false;
  g_sort_comparator = NULL;
  g_stylize = NULL;
  g_show_hidden = false;
  g_custom_inspect = true;
  g_no_break = false;
  g_numeric_separator = false;
  g_getters = 0;
  g_depth_kind = 1;
  g_depth_number = 0;
  g_user_options = NULL;
  g_max_string_length = 10000;
  scr_insp_layout(80, 3, false, 100);
  return token;
}

/* Restores the options saved by the custom call at `depth` and drops it
 * and every call above it; NULL when there is none. */
static InspCallSaved *insp_call_options_restore(size_t depth) {
  if (depth >= g_ncall_saved) return NULL;
  InspCallSaved *sv = &g_call_saved[depth];
  g_ncall_saved = depth;
  g_colors = sv->colors;
  g_show_hidden = sv->show_hidden;
  g_custom_inspect = sv->custom_inspect;
  g_no_break = sv->no_break;
  g_numeric_separator = sv->numeric_separator;
  g_getters = sv->getters;
  g_depth_kind = sv->depth_kind;
  g_depth_number = sv->depth_number;
  g_user_options = sv->user_options;
  g_sort_comparator = sv->sorted_comparator;
  g_stylize = sv->stylize;
  g_hidden_surface = sv->hidden_surface;
  g_hidden_spec = sv->hidden_spec;
  g_style_marks_len = sv->style_marks_len;
  g_max_string_length = sv->max_string_length;
  scr_insp_layout(sv->break_length, sv->compact, sv->sorted, sv->max_array_length);
  return sv;
}

void scr_insp_custom_call_end(double token) {
  InspCallSaved *sv = insp_call_options_restore((size_t)token);
  if (!sv) return; /* an enclosing end already restored it */
  while (g_nframes > sv->nframes) {
    InspFrame *f = &g_frames[--g_nframes];
    for (size_t i = 0; i < f->len; i++) scr_str_release(f->items[i]);
    free(f->items);
  }
  g_pending_seen = NULL;
  while (g_nsaved > sv->nsaved) scr_insp_nested_restore();
}

/* Every call from a render into program code (a getter, a stylize or sort
 * callback, the palette's inspect.styles getters, a toJSON, a stack or tag
 * accessor, the [util.inspect.custom] lookups) runs in this scope: a fresh
 * ctx as a custom function's call gets one. The code can log or inspect
 * another value, and none of that render's state may be the walk's, nor the
 * walk's options its: every per-render global (layout, colors, stylize,
 * sorted, showHidden, getters, the depth and string limits, the seen and
 * circular bookkeeping, the frame hand-offs, the open style spans and the
 * failure records) is set aside, reset to Node's defaults, and given back
 * at the end, a throw included. */
static double insp_user_scope_begin(void) { return scr_insp_custom_call_begin(); }
static void insp_user_scope_end(double token) { scr_insp_custom_call_end(token); }

/* scr_insp_unwind's share: the options of custom calls the refused render
 * left open. */
static void insp_call_unwind(size_t ncall) { insp_call_options_restore(ncall); }

static size_t insp_call_depth(void) { return g_ncall_saved; }

/* The current `inspect.styles` or `inspect.colors` value: the data property
 * of the inspect function value, +1, or NULL when util.inspect was never
 * used (the built-in tables below are Node's defaults then). */
static ScrDyn *insp_inspect_member(const char *key);

/* Raises Node's property-read TypeError for a null or undefined inspect
 * table: "Cannot read properties of <null|undefined> (reading '<name>')".
 * The message is built at its full length because `name` is whatever the
 * program wrote into the style tables — a fixed buffer would answer a
 * truncated message whose throw length still counted the full name, copying
 * the bytes past the buffer into the error text. */
static void insp_throw_property_read(const ScrDyn *table, const char *name, size_t len) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b, "Cannot read properties of ");
  scr_jb_puts(&b, table->kind == SCR_DYN_NULL ? "null" : "undefined");
  scr_jb_puts(&b, " (reading '");
  scr_jb_write(&b, name, len);
  scr_jb_puts(&b, "')");
  ScrStr *message = scr_jb_finish(&b);
  scr_throw_error_msg(SCR_ERR_TYPE, message->data, message->len);
  scr_str_release(message);
}

/* A color pair's `code` member as Node's template interpolation renders
 * it: ToString, so a number is its digits and a missing member is
 * "undefined". null (rather than undefined) throws the property read's
 * TypeError, as Node's `color[0]` does. +1, or NULL with the exception
 * pending. */
static ScrStr *insp_color_component(const ScrDyn *pair, double index) {
  if (pair->kind == SCR_DYN_TYPED_REF) {
    /* A pair the source typed (a tuple or an array field of a record)
     * reads through its materialized view, as a plain array would. */
    ScrDyn *view = insp_materialize(pair);
    if (!view) return NULL;
    ScrStr *text = insp_color_component(view, index);
    scr_dyn_release(view);
    return text;
  }
  if (pair->kind == SCR_DYN_NULL) {
    char index_text[32];
    int n = snprintf(index_text, sizeof index_text, "%.0f", index);
    insp_throw_property_read(pair, index_text, (size_t)n);
    return NULL;
  }
  ScrDyn *value = NULL;
  if (pair->kind == SCR_DYN_ARR) value = scr_dyn_index_get(pair, index);
  if (!value && pair->kind == SCR_DYN_STR)
    value = scr_dyn_string_index_get(pair, index);
  if (!value) {
    char key[4];
    int n = snprintf(key, sizeof key, "%.0f", index);
    value = scr_dyn_obj_read(pair, key, (size_t)n);
  }
  if (!value) return NULL;
  ScrStr *text = scr_dyn_string_coerce_js(value);
  scr_dyn_release(value);
  return text;
}

/* The SGR pair inspect.styles maps a styleType to through inspect.colors:
 * the color name the styles table holds for `type`, then the codes that
 * name has in the colors table. Node leaves the text plain when either
 * lookup answers undefined, and a null or undefined table throws the
 * property read's TypeError. false when there is no pair to apply (with
 * the exception pending for the throwing cases). */
/* A table the program assigned may be a typed record (a literal with a
 * known shape): its members read through the materialized view, as a
 * plain object's would. Moves `table` in; answers the view (+1). */
static ScrDyn *insp_table_view(ScrDyn *table) {
  if (table->kind != SCR_DYN_TYPED_REF) return table;
  ScrDyn *view = insp_materialize(table);
  scr_dyn_release(table);
  return view;
}

static bool insp_style_pair(const char *type, size_t len, ScrStr **open, ScrStr **close) {
  ScrDyn *styles = insp_inspect_member("styles");
  if (!styles) return false;
  styles = insp_table_view(styles);
  if (!styles) return false;
  if (styles->kind == SCR_DYN_NULL || styles->kind == SCR_DYN_UNDEF) {
    insp_throw_property_read(styles, type, len);
    scr_dyn_release(styles);
    return false;
  }
  if (styles->kind != SCR_DYN_OBJ) {
    scr_dyn_release(styles);
    return false;
  }
  ScrDyn *color = scr_dyn_obj_read(styles, type, len);
  scr_dyn_release(styles);
  if (!color) return false;
  if (color->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(color);
    return false;
  }
  ScrStr *name = scr_dyn_string_coerce_js(color);
  scr_dyn_release(color);
  if (!name) return false;
  ScrDyn *colors = insp_inspect_member("colors");
  if (colors) colors = insp_table_view(colors);
  if (colors && (colors->kind == SCR_DYN_NULL || colors->kind == SCR_DYN_UNDEF)) {
    insp_throw_property_read(colors, name->data, name->len);
    scr_dyn_release(colors);
    scr_str_release(name);
    return false;
  }
  ScrDyn *pair = colors ? scr_dyn_obj_read(colors, name->data, name->len) : NULL;
  scr_dyn_release(colors);
  scr_str_release(name);
  if (!pair) return false;
  if (pair->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(pair);
    return false;
  }
  ScrStr *open_code = insp_color_component(pair, 0);
  ScrStr *close_code = open_code ? insp_color_component(pair, 1) : NULL;
  scr_dyn_release(pair);
  if (!open_code || !close_code) {
    scr_str_release(open_code);
    return false;
  }
  *open = open_code;
  *close = close_code;
  return true;
}

/* The codes for one styleType, as strings: the live tables when the program
 * has util.inspect's function value (it can have replaced either), the
 * built-in defaults otherwise. The built-ins also cover regexp (red) and
 * module (underline), which only a custom styles table names. */
static bool insp_style_pair_any(const char *type, size_t len, ScrStr **open, ScrStr **close) {
  /* The palette's hooks are user code too: no lookup once the render failed. */
  if (insp_failed()) return false;
  if (scr_insp_style_pair_hook) {
    /* The hook reads inspect.styles and inspect.colors per styled leaf, so
     * the getters that answer can run user code in the middle of the outer
     * walk. That code can inspect another value, which starts its own
     * render and resets the circular bookkeeping the outer walk is using,
     * and can push frame storage that moves the outer frames. Run the hook
     * in a context of its own, like Node's stylize callbacks, and restore
     * the outer one afterwards. */
    double user_scope = insp_user_scope_begin();
    bool ok = scr_insp_style_pair_hook(type, len, open, close);
    insp_user_scope_end(user_scope);
    return ok;
  }
  static const struct {
    const char *name;
    unsigned open, close;
  } builtins[] = {
      {"special", 36, 39}, {"number", 33, 39}, {"bigint", 33, 39}, {"boolean", 33, 39},
      {"undefined", 90, 39}, {"null", 1, 22},  {"string", 32, 39}, {"symbol", 32, 39},
      {"date", 35, 39},    {"regexp", 31, 39}, {"module", 4, 24},
  };
  for (size_t i = 0; i < sizeof builtins / sizeof *builtins; i++) {
    if (len == strlen(builtins[i].name) && memcmp(type, builtins[i].name, len) == 0) {
      char codes[2][8];
      int a = snprintf(codes[0], sizeof codes[0], "%u", builtins[i].open);
      int b = snprintf(codes[1], sizeof codes[1], "%u", builtins[i].close);
      *open = scr_str_new(codes[0], (size_t)a);
      *close = scr_str_new(codes[1], (size_t)b);
      return true;
    }
  }
  return false;
}

/* options.stylize: stylizeWithColor under colors (the text in its style's
 * codes, or unchanged), stylizeNoColor otherwise (the argument itself).
 * caps[0] holds whether colors apply. */
static ScrDyn *insp_stylize_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  ScrDyn *colors = scr_box_get_ref(closure->caps[0]);
  bool colored = colors && scr_dyn_truthy(colors);
  scr_dyn_release(colors);
  ScrDyn *text = argc > 0 ? args[0] : (ScrDyn *)scr_dyn_undefined();
  if (!colored) return scr_dyn_retain(text);
  ScrStr *str = scr_dyn_string_coerce_js(text);
  if (!str) return NULL;
  ScrStr *open = NULL, *close = NULL;
  ScrStr *type = argc > 1 && args[1]->kind == SCR_DYN_STR ? args[1]->v.str : NULL;
  if (!type || !insp_style_pair_any(type->data, type->len, &open, &close)) {
    scr_str_release(open);
    if (scr_exc_pending()) {
      scr_str_release(str);
      return NULL;
    }
    ScrDyn *out = scr_dyn_new_str(str);
    scr_str_release(str);
    return out;
  }
  InspBuf b = {0};
  insp_style_emit(&b, open);
  ib_str(&b, str);
  insp_style_emit(&b, close);
  scr_str_release(open);
  scr_str_release(close);
  scr_str_release(str);
  ScrStr *styled = ib_take(&b);
  ScrDyn *out = scr_dyn_new_str(styled);
  scr_str_release(styled);
  return out;
}

static ScrDyn *insp_inspect_call(ScrClosure *closure, ScrDyn *const *args, size_t argc);

/* Whether `value` is the stylize function getUserOptions built for these
 * colors. */
static bool insp_own_stylize(const ScrDyn *value, bool colors) {
  if (value->kind != SCR_DYN_FUNC || value->v.fn.thunk != insp_stylize_call) return false;
  ScrDyn *flag = scr_box_get_ref(value->v.fn.clo->caps[0]);
  bool colored = flag && scr_dyn_truthy(flag);
  scr_dyn_release(flag);
  return colored == colors;
}

static void insp_inspect_function_cleanup(void) {
  scr_dyn_release(g_inspect_function);
  g_inspect_function = NULL;
  scr_insp_style_pair_hook = NULL;
}

/* util.inspect's own members: custom is the custom-inspect symbol, colors
 * and styles are the writable data properties the colored render reads,
 * and defaultOptions is the accessor whose object every later inspect uses
 * for the options it does not give. */
static ScrDyn *insp_inspect_member(const char *key) {
  if (!g_inspect_function) return NULL;
  return scr_dyn_fn_get(g_inspect_function, key, strlen(key));
}

/* inspect.colors: Node's standard names as enumerable properties, the
 * aliases (grey, faint, ...) as non-enumerable ones, [open, close] each. */
static ScrDyn *insp_color_table(void) {
  ScrDyn *table = scr_dyn_new_obj_null_proto();
  size_t enumerable = scr_util_style_color_enumerable_count();
  for (size_t i = 0; i < scr_util_style_color_count(); i++) {
    ScrDyn *pair = scr_dyn_new_arr();
    scr_dyn_arr_push(pair, scr_dyn_new_num((double)scr_util_style_color_open(i)));
    scr_dyn_arr_push(pair, scr_dyn_new_num((double)scr_util_style_color_close(i)));
    const char *name = scr_util_style_color_name(i);
    scr_dyn_obj_set(table, name, strlen(name), pair);
    if (i >= enumerable)
      scr_dyn_obj_set_attrs_at(table, scr_dyn_obj_count(table) - 1, true, false, true);
  }
  return table;
}

/* inspect.styles: the styleType → color name map the colored render uses. */
static ScrDyn *insp_style_table(void) {
  static const struct {
    const char *type, *color;
  } styles[] = {
      {"special", "cyan"},  {"number", "yellow"}, {"bigint", "yellow"}, {"boolean", "yellow"},
      {"undefined", "grey"}, {"null", "bold"},    {"string", "green"},  {"symbol", "green"},
      {"date", "magenta"},  {"regexp", "red"},    {"module", "underline"},
  };
  ScrDyn *table = scr_dyn_new_obj_null_proto();
  for (size_t i = 0; i < sizeof styles / sizeof *styles; i++) {
    ScrStr *color = scr_str_new(styles[i].color, strlen(styles[i].color));
    scr_dyn_obj_set(table, styles[i].type, strlen(styles[i].type), scr_dyn_new_str(color));
    scr_str_release(color);
  }
  return table;
}

/* inspect.defaultOptions: Node's twelve defaults in its order, on a sealed
 * object (writable, non-configurable properties; not extensible). */
static ScrDyn *insp_default_options_object(void) {
  ScrDyn *o = scr_dyn_new_obj();
  scr_dyn_obj_set(o, "showHidden", 10, scr_dyn_new_bool(false));
  scr_dyn_obj_set(o, "depth", 5, scr_dyn_new_num(2));
  scr_dyn_obj_set(o, "colors", 6, scr_dyn_new_bool(false));
  scr_dyn_obj_set(o, "customInspect", 13, scr_dyn_new_bool(true));
  scr_dyn_obj_set(o, "showProxy", 9, scr_dyn_new_bool(false));
  scr_dyn_obj_set(o, "maxArrayLength", 14, scr_dyn_new_num(100));
  scr_dyn_obj_set(o, "maxStringLength", 15, scr_dyn_new_num(10000));
  scr_dyn_obj_set(o, "breakLength", 11, scr_dyn_new_num(80));
  scr_dyn_obj_set(o, "compact", 7, scr_dyn_new_num(3));
  scr_dyn_obj_set(o, "sorted", 6, scr_dyn_new_bool(false));
  scr_dyn_obj_set(o, "getters", 7, scr_dyn_new_bool(false));
  scr_dyn_obj_set(o, "numericSeparator", 16, scr_dyn_new_bool(false));
  ScrDyn *sealed = scr_dyn_seal(o);
  scr_dyn_release(o);
  return sealed;
}

static void insp_apply_default_options(ScrInspFormatOptions *o);
static ScrStr *insp_str_with_defaults(ScrStr *s);

static SCR_TL ScrDyn *g_inspect_default_options;

/* scr_insp_apply_defaults_hook (scr_inspect.h): insp_default_options stores
 * insp_apply_default_options in it when the program first reads
 * util.inspect.defaultOptions. A rendering that never did keeps the
 * built-in defaults and links no reader of the object. */
SCR_TL void (*scr_insp_apply_defaults_hook)(ScrInspFormatOptions *o) = NULL;

static void insp_default_options_cleanup(void) {
  scr_dyn_release(g_inspect_default_options);
  g_inspect_default_options = NULL;
  scr_insp_apply_defaults_hook = NULL;
  scr_str_inspect_value_hook = NULL;
}

/* The defaults object, built on first access. Borrowed; NULL with the
 * exception pending when sealing failed. */
static ScrDyn *insp_default_options(void) {
  if (!g_inspect_default_options) {
    ScrDyn *o = insp_default_options_object();
    if (!o) return NULL;
    g_inspect_default_options = o;
    scr_insp_apply_defaults_hook = insp_apply_default_options;
    scr_str_inspect_value_hook = insp_str_with_defaults;
    scr_atexit(insp_default_options_cleanup);
  }
  return g_inspect_default_options;
}

static ScrDyn *insp_default_options_get(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  ScrDyn *options = insp_default_options();
  return options ? scr_dyn_retain(options) : NULL;
}

/* validateObject(options, 'options'), then the source's own enumerable
 * properties copied over the defaults, skipping undefined values (Node's
 * setter). A key the sealed object does not have throws the property
 * assignment's non-extensible TypeError. */
static ScrDyn *insp_default_options_set(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  ScrDyn *value = argc > 0 ? args[0] : (ScrDyn *)scr_dyn_undefined();
  bool object = value->kind == SCR_DYN_OBJ || value->kind == SCR_DYN_TYPED_REF ||
                value->kind == SCR_DYN_HANDLE || value->kind == SCR_DYN_PROMISE ||
                value->kind == SCR_DYN_PROXY || value->kind == SCR_DYN_BYTES;
  if (!object) {
    scr_dyn_arg_type_fail("options", "of type object", value);
    return NULL;
  }
  ScrDyn *target = insp_default_options();
  if (!target) return NULL;
  ScrDyn *view = value->kind == SCR_DYN_TYPED_REF ? insp_materialize(value)
                                                   : scr_dyn_retain(value);
  if (!view) return NULL;
  if (view->kind == SCR_DYN_OBJ) {
    /* Object.keys' snapshot, as Object.assign copies one: a getter this
     * reads can delete its own property, which frees the key the value read
     * ran under, so the keys are held across every read. */
    ScrDyn *keys = scr_dyn_obj_own_keys(view);
    if (!keys) {
      scr_dyn_release(view);
      return NULL;
    }
    for (size_t i = 0; i < keys->v.arr.len; i++) {
      const ScrStr *key = keys->v.arr.items[i]->v.str;
      if (!scr_dyn_obj_enumerable(view, key->data, key->len)) continue;
      ScrDyn *member = scr_dyn_obj_read(view, key->data, key->len);
      if (!member) {
        scr_dyn_release(keys);
        scr_dyn_release(view);
        return NULL;
      }
      /* Object.assign: an undefined value is assigned like any other, so a
       * later render sees that key as undefined. */
      scr_dyn_obj_set(target, key->data, key->len, member);
      if (scr_exc_pending()) {
        scr_dyn_release(keys);
        scr_dyn_release(view);
        return NULL;
      }
    }
    scr_dyn_release(keys);
  } else if (view->kind == SCR_DYN_ARR) {
    /* Object.assign copies an array's own enumerable indices, which the
     * sealed object does not have: the write throws for the first one. */
    size_t length = scr_dyn_arr_length(view);
    for (size_t i = 0; i < length; i++) {
      char key[24];
      int n = snprintf(key, sizeof key, "%zu", i);
      ScrDyn *member = scr_dyn_index_get(view, (double)i);
      if (!member) {
        scr_dyn_release(view);
        return NULL;
      }
      scr_dyn_obj_set(target, key, (size_t)n, member);
      if (scr_exc_pending()) {
        scr_dyn_release(view);
        return NULL;
      }
    }
  }
  scr_dyn_release(view);
  return scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *insp_inspect_value(void) {
  if (!g_inspect_function) {
    ScrClosure *closure = scr_closure_new(NULL, 0);
    g_inspect_function =
        scr_dyn_new_func(closure, insp_inspect_call, 2, "native:util.inspect", "inspect");
    scr_atexit(insp_inspect_function_cleanup);
    ScrDyn *table = scr_dyn_function_properties(g_inspect_function);
    ScrDyn *custom = scr_dyn_inspect_custom_symbol();
    if (!custom && scr_sym_for_fn) {
      /* Node's util module registers the key while it loads, so custom is
       * there before any user code runs. A program that reads
       * util.inspect as a value installs Symbol.for for this object
       * (runtime-features: inspectFunctionValue), and interning the key
       * now gives one identity with the program's own Symbol.for calls.
       * The call answers its own reference, which this eager intern does
       * not use. */
      ScrStr *desc = scr_str_new("nodejs.util.inspect.custom", 26);
      ScrSym *interned = scr_sym_for_fn(desc);
      scr_str_release(desc);
      if (interned && scr_sym_event_ops) scr_sym_event_ops->release(interned);
      custom = scr_dyn_inspect_custom_symbol();
    }
    if (custom) scr_dyn_obj_set(table, "custom", 6, scr_dyn_retain(custom));
    ScrDyn *get = scr_dyn_new_func(scr_closure_new(NULL, 0), insp_default_options_get, 0,
                                   "native:function", "defaultOptions");
    ScrDyn *set = scr_dyn_new_func(scr_closure_new(NULL, 0), insp_default_options_set, 1,
                                   "native:function", "defaultOptions");
    scr_dyn_obj_set_accessor(table, "defaultOptions", 14, get, set);
    scr_dyn_obj_set_attrs_at(table, scr_dyn_obj_count(table) - 1, true, false, false);
    scr_dyn_obj_set(table, "colors", 6, insp_color_table());
    scr_dyn_obj_set(table, "styles", 6, insp_style_table());
    scr_dyn_release(table);
    scr_insp_style_pair_hook = insp_style_pair;
  }
  return scr_dyn_retain(g_inspect_function);
}

static void insp_opt_set(ScrDyn *options, const char *key, ScrDyn *value /* moves in */) {
  scr_dyn_obj_set(options, key, strlen(key), value);
}

/* The own keys of an options layer, copied in order before any of them is
 * read: a spread copies [[OwnPropertyKeys]] first (Node's
 * CopyDataProperties), so a getter that deletes the key it lends, or adds
 * one, cannot make the walk skip an option or visit one twice. */
static ScrStr **insp_options_keys(const ScrDyn *layer, size_t *count) {
  *count = 0;
  if (layer->kind != SCR_DYN_OBJ) return NULL;
  size_t n = scr_dyn_obj_count(layer);
  ScrStr **keys = n ? calloc(n, sizeof *keys) : NULL;
  if (n && !keys) scr_trap("scriptc: out of memory\n");
  for (size_t i = 0; i < n; i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(layer, i);
    keys[(*count)++] = scr_str_new(ent.key ? ent.key : "", ent.key_len);
  }
  return keys;
}

static void insp_options_keys_release(ScrStr **keys, size_t count) {
  for (size_t i = 0; i < count; i++) scr_str_release(keys[i]);
  free(keys);
}

/* getUserOptions(ctx) for the render in progress at `depth`. +1. */
static ScrDyn *insp_user_options(double depth) {
  ScrDyn *options = scr_dyn_new_obj();
  if (g_stylize) {
    insp_opt_set(options, "stylize", scr_dyn_retain((ScrDyn *)g_stylize));
  } else {
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(closure->caps[0], scr_dyn_new_bool(g_colors));
    insp_opt_set(options, "stylize",
                 scr_dyn_new_func(closure, insp_stylize_call, 2, "native:util.stylize",
                                  g_colors ? "stylizeWithColor" : "stylizeNoColor"));
  }
  /* The callback's showHidden describes the walk it runs inside: %o renders
   * with hidden properties, so its custom inspectors see true, and %O,
   * util.inspect and console.log see false. Nested calls start from their
   * own defaults through scr_insp_custom_call_begin. */
  insp_opt_set(options, "showHidden", scr_dyn_new_bool(g_show_hidden));
  insp_opt_set(options, "depth",
               isfinite(depth)      ? scr_dyn_new_num(depth)
               : g_depth_kind == 0  ? scr_dyn_new_num(g_depth_number)
               : g_depth_kind == 1  ? scr_dyn_new_null()
                                    : scr_dyn_retain(scr_dyn_undefined()));
  insp_opt_set(options, "colors", scr_dyn_new_bool(g_colors));
  insp_opt_set(options, "customInspect", scr_dyn_new_bool(true));
  insp_opt_set(options, "showProxy", scr_dyn_new_bool(false));
  insp_opt_set(options, "maxArrayLength", scr_dyn_new_num(g_max_array_length));
  insp_opt_set(options, "maxStringLength", scr_dyn_new_num(g_max_string_length));
  insp_opt_set(options, "breakLength", scr_dyn_new_num(g_break_length));
  if (g_compact == -2) insp_opt_set(options, "compact", scr_dyn_new_bool(true));
  else insp_opt_set(options, "compact",
                    g_compact < 0 ? scr_dyn_new_bool(false) : scr_dyn_new_num(g_compact));
  insp_opt_set(options, "sorted", scr_dyn_new_bool(g_sorted));
  {
    /* Node hands the custom functions ctx.getters as it was given. */
    ScrStr *get = scr_str_new("get", 3);
    ScrStr *set = scr_str_new("set", 3);
    ScrDyn *getters = g_getters == 1   ? scr_dyn_new_bool(true)
                      : g_getters == 2 ? scr_dyn_new_str(get)
                      : g_getters == 3 ? scr_dyn_new_str(set)
                                       : scr_dyn_new_bool(false);
    scr_str_release(get);
    scr_str_release(set);
    insp_opt_set(options, "getters", getters);
  }
  insp_opt_set(options, "numericSeparator", scr_dyn_new_bool(g_numeric_separator));
  if (g_user_options && g_user_options->kind == SCR_DYN_OBJ) {
    /* Captured (and held) before any read: each read runs in the user scope,
     * which resets g_user_options to the fresh defaults' NULL. */
    ScrDyn *user = scr_dyn_retain((ScrDyn *)g_user_options);
    size_t count = 0;
    ScrStr **keys = insp_options_keys(user, &count);
    for (size_t i = 0; i < count; i++) {
      /* Looked up again: a getter an earlier read ran may have deleted this
       * key, which then contributes nothing, as in Node's spread. */
      if (!scr_dyn_obj_enumerable(user, keys[i]->data, keys[i]->len)) continue;
      double user_scope = insp_user_scope_begin();
      ScrDyn *value = scr_dyn_obj_read(user, keys[i]->data, keys[i]->len);
      insp_user_scope_end(user_scope);
      if (!value) {
        insp_options_keys_release(keys, count);
        scr_dyn_release(user);
        scr_dyn_release(options);
        return NULL;
      }
      scr_dyn_obj_set(options, keys[i]->data, keys[i]->len, value);
    }
    insp_options_keys_release(keys, count);
    scr_dyn_release(user);
  }
  return options;
}

/* The custom inspect functions of the program's classes, by the type key
 * of their instances' typed refs: compiled functions (self, depth,
 * options, inspect) that call the instance's method and answer its
 * result as a checked-dynamic value. The program registers them before
 * it runs. */
typedef struct {
  char *type_key;
  ScrDyn *fn;
} InspCustomClass;

static SCR_TL InspCustomClass *g_custom_classes;
static SCR_TL size_t g_ncustom_classes;

static void insp_custom_classes_cleanup(void) {
  for (size_t i = 0; i < g_ncustom_classes; i++) {
    free(g_custom_classes[i].type_key);
    scr_dyn_release(g_custom_classes[i].fn);
  }
  free(g_custom_classes);
  g_custom_classes = NULL;
  g_ncustom_classes = 0;
}

void scr_insp_register_custom(ScrStr *type_key, ScrDyn *fn) {
  if (g_ncustom_classes == 0) scr_atexit(insp_custom_classes_cleanup);
  InspCustomClass *grown =
      realloc(g_custom_classes, (g_ncustom_classes + 1) * sizeof *g_custom_classes);
  if (!grown) insp_oom();
  g_custom_classes = grown;
  char *key = malloc(type_key->len + 1);
  if (!key) insp_oom();
  memcpy(key, type_key->data, type_key->len);
  key[type_key->len] = '\0';
  g_custom_classes[g_ncustom_classes].type_key = key;
  g_custom_classes[g_ncustom_classes].fn = scr_dyn_retain(fn);
  g_ncustom_classes++;
}

static ScrDyn *insp_custom_class_fn(const ScrDyn *d) {
  const char *keys[2] = {scr_dyn_typed_ref_class_key(d), d->v.typed_ref.type_key};
  for (size_t k = 0; k < 2; k++) {
    if (!keys[k]) continue;
    for (size_t i = 0; i < g_ncustom_classes; i++)
      if (strcmp(g_custom_classes[i].type_key, keys[k]) == 0) return g_custom_classes[i].fn;
  }
  return NULL;
}

static ScrStr *insp_perf_entry(ScrDyn *d, double recurse, double depth, bool *thrown) {
  if (!scr_dyn_perf_entry_is_instance(d)) return NULL;
  const char *cls = scr_dyn_class_name(d);
  if (cls == NULL) return NULL;
  if (depth - recurse < 0) return NULL;
  if (scr_stack_guard != 0 && (uintptr_t)&d < scr_stack_guard) {
    scr_stack_overflow();
    *thrown = true;
    return NULL;
  }
  double read_scope = insp_user_scope_begin(); /* a toJSON getter is program code */
  ScrDyn *to_json = scr_dyn_obj_read(d, "toJSON", 6);
  insp_user_scope_end(read_scope);
  if (to_json == NULL || !scr_dyn_is_callable(to_json)) {
    scr_dyn_release(to_json);
    if (scr_exc_pending()) {
      *thrown = true;
      return NULL;
    }
    static const char message[] = "this.toJSON is not a function";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    *thrown = true;
    return NULL;
  }
  double user_scope = insp_user_scope_begin();
  scr_dyn_this_push_dyn(d);
  ScrDyn *json = scr_dyn_call(to_json, NULL, 0, "toJSON");
  scr_dyn_this_pop();
  insp_user_scope_end(user_scope);
  scr_dyn_release(to_json);
  if (json == NULL) {
    *thrown = true;
    return NULL;
  }
  scr_insp_nested_begin();
  ScrStr *body = insp_dyn_walk(json, 0, depth - 1);
  scr_dyn_release(json);
  ScrStr *prefix = scr_str_new(cls, strlen(cls));
  ScrStr *out = body ? scr_insp_nested_end(prefix, body) : NULL;
  if (!body) scr_insp_nested_restore();
  scr_str_release(prefix);
  scr_str_release(body);
  if (!out || scr_exc_pending()) {
    scr_str_release(out);
    *thrown = true;
    return NULL;
  }
  return out;
}

/* The [util.inspect.custom] result for an object kind, or NULL when the
 * value renders normally (*thrown reports a pending exception). +1. */
static ScrStr *insp_user_custom(ScrDyn *d, double recurse, double depth, bool *thrown,
                                bool *present) {
  ScrDyn *fn;
  bool compiled = d->kind == SCR_DYN_TYPED_REF;
  if (compiled) {
    /* A class instance: its class's compiled function, when it has a
     * custom inspect method. A class whose method has no compiled call
     * (the compiler refuses such classes where it renders them) refuses
     * here too. */
    fn = insp_custom_class_fn(d);
    if (!fn) {
      ScrStr *name = scr_str_new("%symbol:Symbol(nodejs.util.inspect.custom)", 42);
      bool declared = scr_dyn_typed_ref_class_has(d, name);
      scr_str_release(name);
      if (!declared) return NULL;
      static const char message[] =
          "util.inspect of this class instance's [util.inspect.custom] method has no lowering";
      scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
      *thrown = true;
      return NULL;
    }
    fn = scr_dyn_retain(fn);
  } else {
    ScrDyn *key = scr_dyn_inspect_custom_symbol();
    if (!key) return NULL;
    if (d->kind != SCR_DYN_OBJ && d->kind != SCR_DYN_ARR && d->kind != SCR_DYN_FUNC) return NULL;
    /* The [util.inspect.custom] member can be a getter: program code. */
    double get_scope = insp_user_scope_begin();
    fn = scr_dyn_reflect_get(d, key, d);
    insp_user_scope_end(get_scope);
    if (!fn) {
      *thrown = true;
      return NULL;
    }
    ScrDynProp own;
    if (fn->kind != SCR_DYN_FUNC && scr_dyn_own_symbol_prop(d, key, &own)) {
      scr_dyn_release(fn);
      *present = true;
      return NULL;
    }
  }
  if (fn->kind != SCR_DYN_FUNC || fn->v.fn.thunk == insp_inspect_call) {
    scr_dyn_release(fn);
    return NULL;
  }
  *present = true;
  /* A constructor's prototype object renders normally. Node tests
   * ObjectGetOwnPropertyDescriptor(value, 'constructor')?.value?.prototype:
   * only an own data `constructor` counts (an accessor's getter never runs),
   * and the one read that can run program code is that value's `prototype`,
   * whose throw leaves the inspection without calling the custom function. */
  ScrDyn *ctor = NULL;
  if (!compiled && d->kind == SCR_DYN_OBJ) {
    size_t at = scr_dyn_obj_index_of(d, "constructor", 11);
    if (at != SIZE_MAX) {
      ScrDynProp ent = scr_dyn_obj_prop_at(d, at);
      if (!ent.accessor && ent.value) ctor = scr_dyn_retain(ent.value);
    }
  }
  ScrDyn *prototype = NULL;
  /* A Function constructor's prototype is a function prototype, never the
   * object being inspected (and this runtime gives it no value): no read.
   * A Proxy's read runs its get trap, whose throw propagates. */
  if (ctor && !scr_dyn_is_function_constructor(ctor) &&
      (ctor->kind == SCR_DYN_FUNC || ctor->kind == SCR_DYN_OBJ || ctor->kind == SCR_DYN_PROXY)) {
    double ctor_scope = insp_user_scope_begin();
    if (ctor->kind == SCR_DYN_PROXY) {
      ScrStr *key = scr_str_new("prototype", 9);
      prototype = scr_dyn_proxy_get(ctor, key);
      scr_str_release(key);
    } else {
      prototype = ctor->kind == SCR_DYN_FUNC ? scr_dyn_fn_get(ctor, "prototype", 9)
                                             : scr_dyn_obj_read(ctor, "prototype", 9);
    }
    insp_user_scope_end(ctor_scope);
    if (scr_exc_pending()) {
      scr_dyn_release(prototype);
      scr_dyn_release(ctor);
      scr_dyn_release(fn);
      *thrown = true;
      return NULL;
    }
  }
  bool own_prototype = prototype != NULL && prototype == d;
  scr_dyn_release(prototype);
  scr_dyn_release(ctor);
  if (own_prototype) {
    scr_dyn_release(fn);
    return NULL;
  }
  ScrDyn *args[3];
  /* ctx.depth - recurseTimes, or null for a null depth. */
  args[0] = scr_insp_custom_depth(recurse, depth);
  args[1] = insp_user_options(depth);
  if (!args[1]) {
    scr_dyn_release(args[0]);
    scr_dyn_release(fn);
    *thrown = true;
    return NULL;
  }
  args[2] = insp_inspect_value();
  ScrDyn *ret;
  double token = scr_insp_custom_call_begin();
  if (compiled) {
    ScrDyn *call[4] = {d, args[0], args[1], args[2]};
    ret = scr_dyn_call(fn, call, 4, "[nodejs.util.inspect.custom]");
  } else {
    scr_dyn_this_push_dyn(d);
    ret = scr_dyn_call(fn, args, 3, "[nodejs.util.inspect.custom]");
    scr_dyn_this_pop();
  }
  scr_insp_custom_call_end(token);
  for (size_t i = 0; i < 3; i++) scr_dyn_release(args[i]);
  scr_dyn_release(fn);
  if (!ret) {
    *thrown = true;
    return NULL;
  }
  if (ret == d || scr_insp_custom_is_self(ret, d)) {
    scr_dyn_release(ret);
    return NULL;
  }
  ScrStr *out;
  if (ret->kind == SCR_DYN_STR) out = scr_insp_custom_text(ret->v.str);
  else out = insp_dyn_walk(ret, recurse, depth);
  scr_dyn_release(ret);
  if (scr_exc_pending()) {
    scr_str_release(out);
    *thrown = true;
    return NULL;
  }
  return out;
}

bool scr_insp_custom_enabled(void) { return g_custom_inspect; }

/* ctx.depth - recurseTimes, or null for a null depth (NaN for undefined). */
ScrDyn *scr_insp_custom_depth(double recurse, double depth) {
  if (isfinite(depth)) return scr_dyn_new_num(depth - recurse);
  if (g_depth_kind == 0) return scr_dyn_new_num(g_depth_number - recurse);
  return g_depth_kind == 1 ? scr_dyn_new_null() : scr_dyn_new_num(NAN);
}

ScrDyn *scr_insp_custom_options(double depth) { return insp_user_options(depth); }

ScrDyn *scr_insp_inspect_function(void) { return insp_inspect_value(); }

bool scr_insp_custom_is_self(ScrDyn *result, ScrDyn *self) {
  return result->kind == SCR_DYN_TYPED_REF && self->kind == SCR_DYN_TYPED_REF &&
         result->v.typed_ref.ptr == self->v.typed_ref.ptr;
}

ScrStr *scr_insp_custom_result(ScrDyn *result, double recurse, double depth) {
  if (result->kind == SCR_DYN_STR) return scr_insp_custom_text(result->v.str);
  return insp_dyn_walk(result, recurse, depth);
}

/* A custom function's string result: each newline followed by the
 * current indentation. +1. */
ScrStr *scr_insp_custom_text(ScrStr *text) {
  if (!memchr(text->data, '\n', text->len)) return scr_str_retain((ScrStr *)text);
  InspBuf out = {0};
  for (size_t i = 0; i < text->len; i++) {
    ib_char(&out, text->data[i]);
    if (text->data[i] == '\n') ib_spaces(&out, g_indent);
  }
  return insp_buf_take(&out);
}

/* Node's RegExp rendering: `/source/flags`, and, when the value is within
 * the depth budget, the own entries it shows (`/a/ { extra: 1 }`). A
 * RegExp always prints its pattern, even past the depth limit, but the
 * properties are dropped there. showHidden adds the own `[lastIndex]`,
 * which V8 keeps non-enumerable: any index-like keys first, then
 * lastIndex, then the properties the program added. Borrows d; +1. */
static ScrStr *scr_insp_regexp_props(ScrDyn *d, double recurse, double depth) {
  ScrStr *base = scr_insp_regex(d->v.handle.ptr);
  ScrDyn *table = NULL;
#ifdef SCR_JS_OBJECT_MODEL
  /* Only the JavaScript object model build gives a handle a property
   * table; lastIndex is modelled by the regex unit in every build. */
  if (scr_dyn_handle_props_hooks) table = scr_dyn_handle_props_hooks->table(d);
#endif
  size_t shown = 0;
  bool listed_last_index = false;
  if (table) {
    for (size_t i = 0; i < scr_dyn_obj_count(table); i++) {
      ScrDynProp ent = scr_dyn_obj_prop_at(table, i);
      if (ent.key_len == 9 && memcmp(ent.key, "lastIndex", 9) == 0) listed_last_index = true;
      shown += insp_obj_shows(&ent);
    }
    size_t nsymbols = table->symbol_keys ? table->symbol_keys->v.arr.len : 0;
    for (size_t i = 0; i < nsymbols; i++) {
      ScrDynProp ent;
      shown += scr_insp_symbol_entry(table, i, &ent);
    }
  }
  bool last_index = g_show_hidden && !listed_last_index;
  /* The pattern is styled red only where Node's early return prints it: a
   * RegExp without shown entries, or one past the depth limit. A RegExp
   * whose entries follow prints the pattern unstyled. */
  if (shown == 0 && !last_index) return insp_styled(base, INSP_REGEXP);
  if (recurse > depth) return insp_styled(base, INSP_REGEXP);
  double circular = scr_insp_circ_check(d->v.handle.ptr);
  if (circular > 0) {
    scr_str_release(base);
    return scr_insp_circular(circular);
  }
  size_t seen_before = g_nseen;
  g_pending_seen = d->v.handle.ptr;
  scr_insp_begin(recurse + 1);
  g_pending_seen = NULL;
  bool appended = !last_index;
  for (size_t i = 0; table && i < scr_dyn_obj_count(table); i++) {
    ScrDynProp ent = scr_dyn_obj_prop_at(table, i);
    if (!insp_obj_shows(&ent)) continue;
    /* The `[lastIndex]` entry below is styled before this entry is
     * rendered, and styling runs inspect.styles accessors. Hold the entry
     * first: an accessor that changes this property frees what the entry
     * lends, and this render still reads it. */
    ScrStr *own_key = NULL;
    ScrDynProp held = insp_prop_hold(&ent, &own_key);
    if (!appended && !insp_index_key(own_key->data, own_key->len)) {
      appended = true;
      InspBuf lb = {0};
      ib_cstr(&lb, "[lastIndex]: ");
      ScrStr *num = insp_styled(scr_insp_f64(((const ScrRegex *)d->v.handle.ptr)->last_index),
                                INSP_NUMBER);
      if (!num) {
        /* The style callback threw: the entry composes nothing, and the
         * frame this render opened fails with it. */
        ib_reset(&lb);
        insp_prop_drop(&held, own_key);
        insp_fail_frame();
        break;
      }
      ib_bytes(&lb, num->data, num->len);
      scr_str_release(num);
      ScrStr *entry = ib_take(&lb);
      scr_insp_entry(entry, false);
      scr_str_release(entry);
    }
    ScrStr *entry = insp_held_entry(d, &held, own_key, recurse + 1, depth);
    insp_prop_drop(&held, own_key);
    if (!entry) {
      insp_fail_frame();
      break;
    }
    scr_insp_entry(entry, false);
    scr_str_release(entry);
    if (scr_exc_pending()) break;
  }
  if (!appended && !scr_exc_pending()) {
    InspBuf lb = {0};
    ib_cstr(&lb, "[lastIndex]: ");
    ScrStr *num = insp_styled(scr_insp_f64(((const ScrRegex *)d->v.handle.ptr)->last_index),
                              INSP_NUMBER);
    if (!num) {
      ib_reset(&lb);
      insp_fail_frame();
    } else {
      ib_bytes(&lb, num->data, num->len);
      scr_str_release(num);
      ScrStr *entry = ib_take(&lb);
      scr_insp_entry(entry, false);
      scr_str_release(entry);
    }
  }
  if (table && !scr_exc_pending()) insp_table_symbols(table, d, recurse + 1, depth);
  ScrStr *b0 = scr_str_new("{", 1);
  ScrStr *b1 = scr_str_new("}", 1);
  ScrStr *out = scr_insp_end(base, b0, b1, recurse + 1, false, false);
  scr_str_release(b0);
  scr_str_release(b1);
  scr_str_release(base);
  if (g_nseen > seen_before) g_nseen = seen_before;
  return out;
}

/* Node's function rendering: [Function: name] / [Function (anonymous)],
 * and [class C extends B] / [class (anonymous)] for a class. The boxed
 * name is the compiler's best-effort static spelling (SEMANTICS.md —
 * reference-site naming). Enumerable own properties (a class's static
 * fields, properties assigned to a function) follow in braces; past the
 * depth limit such a function is [Function]. Borrows d; +1. */
static ScrStr *scr_insp_dyn_func(ScrDyn *d, double recurse, double depth) {
  const char *name = d->v.fn.name;
  const ScrClassObj *cls = d->v.fn.class_obj;
  ScrClosure *owner = scr_closure_identity(d->v.fn.clo);
  ScrBox *props = owner->props ? owner->props : cls ? cls->static_data : NULL;
  ScrDyn *table = props ? (ScrDyn *)scr_box_get_ref(props) : NULL; /* +1 */
  InspBuf out = {0};
  if (cls) {
    ib_cstr(&out, "[class ");
    ib_cstr(&out, name && name[0] ? name : "(anonymous)");
    const ScrDyn *base = table ? table->prototype : NULL;
    if (cls->base_name && cls->base_name->len) {
      ib_cstr(&out, " extends ");
      ib_bytes(&out, cls->base_name->data, cls->base_name->len);
    } else if (base && base->kind == SCR_DYN_FUNC && base->v.fn.name && base->v.fn.name[0]) {
      ib_cstr(&out, " extends ");
      ib_cstr(&out, base->v.fn.name);
    }
    ib_char(&out, ']');
  } else {
    /* The base names the function's own string `name` when its table has
     * one (Object.defineProperty, util.callbackify, util.debounce). */
    size_t name_len = name ? strlen(name) : 0;
    const ScrDyn *own_name = table && table->kind == SCR_DYN_OBJ ? scr_dyn_obj_get(table, "name", 4) : NULL;
    if (own_name && own_name->kind == SCR_DYN_STR) {
      name = own_name->v.str->data;
      name_len = own_name->v.str->len;
    }
    /* The tag names the function's call kind as Node does: a generator
     * is [GeneratorFunction: name], an async function [AsyncFunction: name]. */
    static const char *const kinds[] = {"[Function", "[GeneratorFunction", "[AsyncFunction", "[AsyncGeneratorFunction"};
    ib_cstr(&out, kinds[owner->function_kind & SCR_CLOSURE_KIND_CALL_MASK]);
    if (name_len) {
      ib_cstr(&out, ": ");
      ib_bytes(&out, name, name_len);
      ib_char(&out, ']');
    } else {
      ib_cstr(&out, " (anonymous)]");
    }
  }
  ScrStr *tag = ib_take(&out);
  if (cls && !props && cls->own_static_fields) {
    /* Node prints the static fields after the tag; the class object
     * does not hold them (the reflection fence's stance). */
    scr_str_release(tag);
    static const char message[] = "util.inspect of a class with static fields through unknown is not supported yet";
    scr_throw_error_msg_code(SCR_ERR_ERROR, message, sizeof message - 1, "SC2020");
    return NULL; /* the refusal threw; the render answers nothing */
  }
  if (g_show_hidden) {
    /* Node's showHidden dump lists every own key: length, name, prototype,
     * then the properties the program added (its functions are strict-mode
     * functions, which carry no own arguments or caller). A class also
     * lists its prototype's methods, which the class object does not hold —
     * the reflection fence's stance. */
    if (cls) {
      scr_dyn_release(table);
      scr_str_release(tag);
      insp_hidden_throw("class");
      return NULL; /* the refusal threw; the render answers nothing */
    }
    ScrDyn *ftable = table ? table : scr_dyn_function_properties(d);
    if (!ftable) {
      scr_str_release(tag);
      /* The table's build threw: the render answers nothing. */
      return NULL;
    }
    size_t shown = 0;
    for (size_t i = 0; i < scr_dyn_obj_count(ftable); i++) {
      ScrDynProp ent = scr_dyn_obj_prop_at(ftable, i);
      shown += insp_obj_shows(&ent);
    }
    size_t nsymbols = ftable->symbol_keys ? ftable->symbol_keys->v.arr.len : 0;
    for (size_t i = 0; i < nsymbols; i++) {
      ScrDynProp ent;
      shown += scr_insp_symbol_entry(ftable, i, &ent);
    }
    if (shown == 0) {
      scr_dyn_release(ftable);
      return insp_styled(tag, INSP_SPECIAL);
    }
    const void *identity = (const void *)owner;
    double circular = scr_insp_circ_check(identity);
    if (circular > 0) {
      scr_dyn_release(ftable);
      scr_str_release(tag);
      return scr_insp_circular(circular);
    }
    if (recurse > depth) {
      scr_dyn_release(ftable);
      scr_str_release(tag);
      return insp_styled_lit("[Function]", 10, INSP_SPECIAL);
    }
    size_t nseen = g_nseen;
    g_pending_seen = identity;
    scr_insp_begin(recurse + 1);
    g_pending_seen = NULL;
    for (size_t i = 0; i < scr_dyn_obj_count(ftable); i++) {
      ScrDynProp ent = scr_dyn_obj_prop_at(ftable, i);
      if (!insp_obj_shows(&ent)) continue;
      ScrStr *entry = insp_table_entry(ftable, d, &ent, recurse + 1, depth);
      if (!entry) {
        insp_fail_frame();
        break;
      }
      scr_insp_entry(entry, false);
      scr_str_release(entry);
      if (scr_exc_pending()) break;
    }
    if (!scr_exc_pending()) insp_table_symbols(ftable, d, recurse + 1, depth);
    ScrStr *b0 = scr_str_new("{", 1);
    ScrStr *b1 = scr_str_new("}", 1);
    /* Node styles the base only on the early return: with entries to
     * print, `[Function: f]` stays plain and only the values are colored. */
    ScrStr *body = scr_insp_end(tag, b0, b1, recurse + 1, false, false);
    scr_str_release(tag);
    scr_str_release(b0);
    scr_str_release(b1);
    if (g_nseen > nseen) g_nseen = nseen;
    scr_dyn_release(ftable);
    return body;
  }
  size_t shown = 0;
  if (table && table->kind == SCR_DYN_OBJ) {
    for (size_t i = 0; i < scr_dyn_obj_count(table); i++) shown += scr_dyn_obj_prop_at(table, i).enumerable;
    size_t nsymbols = table->symbol_keys ? table->symbol_keys->v.arr.len : 0;
    for (size_t i = 0; i < nsymbols; i++) {
      ScrDynProp ent;
      shown += scr_insp_symbol_entry(table, i, &ent);
    }
  }
  if (shown == 0) {
    scr_dyn_release(table);
    return insp_styled(tag, INSP_SPECIAL);
  }
  /* A function already on the traversal stack renders as [Circular *N],
   * even past the depth limit. Its identity is the class object for a class
   * (each dynamic box of a class may carry its own closure) and the closure
   * every box of a function shares otherwise. */
  const void *identity = cls ? (const void *)cls : (const void *)owner;
  double circular = scr_insp_circ_check(identity);
  if (circular > 0) {
    scr_dyn_release(table);
    scr_str_release(tag);
    return scr_insp_circular(circular);
  }
  if (recurse > depth) {
    scr_dyn_release(table);
    scr_str_release(tag);
    return insp_styled_lit("[Function]", 10, INSP_SPECIAL);
  }
  /* With properties to print, Node's formatRaw styles the function's base
   * only on its early return; here the tag stays plain. */
  char *prefix = malloc(tag->len + 1);
  if (!prefix) scr_trap("scriptc: out of memory\n");
  memcpy(prefix, tag->data, tag->len);
  prefix[tag->len] = '\0';
  scr_str_release(tag);
  size_t nseen = g_nseen;
  g_pending_seen = identity;
  ScrStr *rendered = scr_insp_obj(table, d, recurse, depth, prefix, NULL);
  g_pending_seen = NULL;
  if (g_nseen > nseen) g_nseen = nseen;
  free(prefix);
  scr_dyn_release(table);
  return rendered;
}

/* Under showHidden, the kinds whose hidden entries this inspector does not
 * render (a function's length/name/prototype, an error's stack, a weak
 * collection's entries, a SharedArrayBuffer's byte accessors, a native
 * handle's internals): the kind's name, NULL for the kinds it renders. */
static const char *insp_hidden_refusal(const ScrDyn *d) {
  switch (d->kind) {
    case SCR_DYN_FUNC:
      /* A class's own keys include its prototype's methods, which the class
       * object does not hold (the reflection fence's stance). */
      return d->v.fn.class_obj ? "class" : NULL;
    case SCR_DYN_OBJ: return NULL;
    case SCR_DYN_HANDLE:
      /* These print the same entries with or without showHidden. */
      if (d->v.handle.tag == SCR_DYNH_MAP || d->v.handle.tag == SCR_DYNH_SET ||
          d->v.handle.tag == SCR_DYNH_DATE || d->v.handle.tag == SCR_DYNH_MIME_PARAMS ||
          d->v.handle.tag == SCR_DYNH_SEARCH_PARAMS ||
          d->v.handle.tag == SCR_DYNH_ARRAY_BUFFER ||
          d->v.handle.tag == SCR_DYNH_REGEXP)
        return NULL;
      if (d->v.handle.tag == SCR_DYNH_WEAK_MAP) return "WeakMap";
      if (d->v.handle.tag == SCR_DYNH_WEAK_SET) return "WeakSet";
      return scr_dyn_handle_cls(d);
    default: return NULL;
  }
}

ScrStr *scr_insp_bytes(ScrBytes *b, double recurse, double depth) {
  if (b->is_data_view) return scr_insp_data_view(b, recurse, depth);
  if (b->is_buffer) return g_custom_inspect ? scr_insp_buffer(b) : insp_typed_array_body(b, recurse, depth, NULL);
  return scr_insp_typed_array(b, recurse, depth);
}

ScrStr *scr_insp_bytes_plain(ScrBytes *b, double recurse, double depth) {
  if (b->is_data_view) return scr_insp_data_view(b, recurse, depth);
  return insp_typed_array_body(b, recurse, depth, NULL);
}

/* Node's URLSearchParams inspector: [Object] past the depth limit, and
 * otherwise each pair as `name => value` with both strings inspected, on
 * one line, or one pair per line when the pairs' text is longer than
 * breakLength (the closing brace stays on the last pair's line). The lines
 * take the caller's indentation, as a custom inspector's text does. */
static ScrStr *scr_insp_search_params(ScrSearchParams *sp, double recurse, double depth) {
  if (recurse > depth) return scr_str_new("[Object]", 8);
  size_t n = (size_t)scr_sp_size(sp);
  if (n == 0) return scr_str_new("URLSearchParams {}", 18);
  ScrStr **items = malloc(n * sizeof *items);
  if (!items) insp_oom();
  double length = -2;
  for (size_t i = 0; i < n; i++) {
    ScrStr *name = scr_sp_key_at(sp, (double)i);
    ScrStr *value = scr_sp_val_at(sp, (double)i);
    ScrStr *name_text = scr_insp_str(name);
    /* A failed name short-circuits: the value's spans run no style code. */
    ScrStr *value_text = name_text && !scr_exc_pending() ? scr_insp_str(value) : NULL;
    if (!name_text || !value_text || scr_exc_pending()) {
      /* A style callback threw inside either half: the entries already built
       * are dropped with the render. */
      scr_str_release(name_text);
      scr_str_release(value_text);
      scr_str_release(name);
      scr_str_release(value);
      for (size_t k = 0; k < i; k++) scr_str_release(items[k]);
      free(items);
      return NULL;
    }
    InspBuf item = {0};
    ib_str(&item, name_text);
    ib_cstr(&item, " => ");
    ib_str(&item, value_text);
    items[i] = ib_take(&item);
    length += (double)insp_utf16_len(items[i]->data, items[i]->len) + 2;
    scr_str_release(name);
    scr_str_release(value);
    scr_str_release(name_text);
    scr_str_release(value_text);
  }
  bool multiline = length > g_break_length;
  InspBuf out = {0};
  ib_cstr(&out, multiline ? "URLSearchParams {\n  " : "URLSearchParams { ");
  for (size_t i = 0; i < n; i++) {
    if (i) ib_cstr(&out, multiline ? ",\n  " : ", ");
    ib_str(&out, items[i]);
    scr_str_release(items[i]);
  }
  free(items);
  ib_cstr(&out, " }");
  ScrStr *text = ib_take(&out);
  InspBuf indented = {0};
  for (size_t k = 0; k < text->len; k++) {
    ib_char(&indented, text->data[k]);
    if (text->data[k] == '\n') ib_spaces(&indented, g_indent);
  }
  scr_str_release(text);
  return insp_buf_take(&indented);
}

/* assert.ifError reaches util.inspect's defaults through scr_optional.h.
 * The compiler emits scr_inspect_install() from main() (and the library
 * initializer) only for a program that can call assert.ifError with a
 * non-Error value. Deliberately not a constructor: .init_array is a linker
 * GC root, so a constructor here kept this table, and through it the whole
 * renderer, in every program that links this unit for its own printing. The
 * build carrying the table is the one the fact selects, so every other
 * program keeps the default object without it. */
#ifdef SCR_ASSERT_INSPECT_OPS
static const ScrInspectOps scr_inspect_ops = {scr_insp_dyn};

void scr_inspect_install(void) {
  scr_optional_inspect = &scr_inspect_ops;
}
#endif

static ScrStr *insp_custom(ScrDyn *d, double recurse, double depth, bool *thrown) {
  *thrown = false;
  if (!g_custom_inspect) return NULL;
  bool present = false;
  ScrStr *custom = insp_user_custom(d, recurse, depth, thrown, &present);
  if (custom != NULL || *thrown || present) return custom;
  return insp_perf_entry(d, recurse, depth, thrown);
}

ScrStr *scr_insp_dyn(ScrDyn *d, double recurse, double depth) {
  /* A render runs program code (getters, custom inspectors, the style
   * tables): none of it runs for a value whose inspection already owes the
   * caller an exception. */
  if (scr_exc_pending()) return NULL;
  size_t outer_floor = g_fail_floor;
  /* A top-level render is a fresh ctx: an indentation a contained failure
   * leaked ends with it. Inside a walk the leak is the walk's, as Node's. */
  bool top_level = g_nframes == 0;
  size_t outer_indent = g_indent;
  g_fail_floor = g_nframes;
  ScrStr *out = insp_dyn_walk(d, recurse, depth);
  g_fail_floor = outer_floor;
  if (top_level) g_indent = outer_indent;
  /* The boundary rule: a render that left an exception pending answers no
   * text, even when a frame composed some before it failed. */
  return insp_boundary(out);
}

static ScrStr *insp_dyn_walk(ScrDyn *d, double recurse, double depth) {
  /* A render that already failed runs no more of the program's code, whose
   * getters and custom inspectors could swallow the pending exception. */
  if (insp_failed()) return NULL;
  if (d->kind == SCR_DYN_PROXY) {
    ScrDyn *target = scr_dyn_proxy_target(d, NULL);
    if (target == NULL) return insp_styled_lit("<Revoked Proxy>", 15, INSP_SPECIAL);
    return insp_dyn_walk(target, recurse, depth);
  }
  if ((scr_dyn_perf_entry_is_instance(d) ||
       (d->kind == SCR_DYN_TYPED_REF ? g_ncustom_classes > 0
                                     : scr_dyn_inspect_custom_symbol() != NULL)) &&
      (d->kind == SCR_DYN_OBJ || d->kind == SCR_DYN_ARR || d->kind == SCR_DYN_FUNC ||
       d->kind == SCR_DYN_TYPED_REF)) {
    bool thrown;
    ScrStr *custom = insp_custom(d, recurse, depth, &thrown);
    if (custom) return custom;
    /* The custom inspector threw: nothing renders for the value, and the
     * exception it left pending ends the inspection. */
    if (thrown) return NULL;
  }
  const char *refused = g_show_hidden ? insp_hidden_refusal(d) : NULL;
  if (refused) {
    insp_hidden_throw(refused);
    return NULL; /* the refusal threw; its exception ends the render */
  }
  switch (d->kind) {
    case SCR_DYN_NULL:
      return insp_styled_lit("null", 4, INSP_NULL);
    case SCR_DYN_UNDEF:
      return insp_styled_lit("undefined", 9, INSP_UNDEFINED);
    case SCR_DYN_BOOL:
      return d->v.b ? insp_styled_lit("true", 4, INSP_BOOLEAN) : insp_styled_lit("false", 5, INSP_BOOLEAN);
    case SCR_DYN_BIGINT:
      return insp_styled(scr_insp_bigint(d->v.bigint), INSP_BIGINT);
    case SCR_DYN_SYMBOL:
      return insp_styled(d->v.symbol.render(d->v.symbol.value), INSP_SYMBOL);
    case SCR_DYN_NUM:
      return insp_styled(scr_insp_f64(d->v.num), INSP_NUMBER);
    case SCR_DYN_STR:
      return scr_insp_str(d->v.str);
    case SCR_DYN_ARR: {
      /* An array already on the traversal stack (it holds itself, directly
       * or through other values) is Node's [Circular *N], decided before
       * the empty and depth answers. */
      const void *self = insp_container_key(d);
      double circular = scr_insp_circ_check(self);
      if (circular > 0) return scr_insp_circular(circular);
      size_t len = d->v.arr.len;
      /* Named and noncanonical numeric properties follow the elements as
       * `key: value` entries (Node's array extras); under showHidden the
       * own `length` comes first, and non-enumerable properties show too. */
      const ScrDyn *props = d->v.arr.properties;
      size_t nprops = 0;
      for (size_t i = 0; props && i < scr_dyn_obj_count(props); i++) {
        ScrDynProp ent = scr_dyn_obj_prop_at(props, i);
        nprops += insp_obj_shows(&ent);
      }
      /* Own symbol keys follow the string keys, enumerable ones (any under
       * showHidden), as in Node's key list. An array keeps them on itself
       * (its named properties live in v.arr.properties). */
      size_t nsymbols = d->symbol_keys ? d->symbol_keys->v.arr.len : 0;
      for (size_t i = 0; i < nsymbols; i++) {
        ScrDynProp ent;
        nprops += scr_dyn_own_symbol_prop(d, d->symbol_keys->v.arr.items[i], &ent) &&
                  (ent.enumerable || g_show_hidden);
      }
      /* An instance of a class that extends Array: Node's `Name(length) `
       * prefix (scr_arr_copy_metadata names the class). */
      const char *cls = props ? props->v.obj.class_name : NULL;
      char prefix[160] = "";
      if (cls) snprintf(prefix, sizeof prefix, "%.120s(%zu) ", cls, len);
      if (len == 0 && nprops == 0 && !g_show_hidden) {
        if (!cls) return scr_str_new("[]", 2);
        InspBuf eb = {0};
        ib_cstr(&eb, prefix);
        ib_cstr(&eb, "[]");
        return insp_buf_take(&eb);
      }
      if (recurse > depth) {
        if (!cls) return insp_styled_lit("[Array]", 7, INSP_SPECIAL);
        InspBuf eb = {0};
        ib_char(&eb, '[');
        ib_cstr(&eb, cls);
        ib_char(&eb, ']');
        return insp_styled(ib_take(&eb), INSP_SPECIAL);
      }
      size_t seen_before = g_nseen;
      g_pending_seen = self;
      scr_insp_begin(recurse + 1);
      /* Node's maxArrayLength counts output entries; a run of holes is
       * one `<n empty items>` entry (formatSpecialArray). Rendering an
       * entry runs the palette getter for the number style, and that code
       * can grow or shrink the array being inspected: growing reallocates
       * the presence bitmap, and shrinking releases the elements past the
       * new length. Nothing about the array is cached across a render --
       * membership, length and the item are read from the live value, and
       * the item is held for as long as its entry is used. `len` is the
       * entry length Node's formatArray captures, which bounds the
       * positions this walk renders; the trailing `... N more items`
       * count reads the live length, as formatSpecialArray does. */
      size_t i = 0;
      size_t shown = 0;
      for (; i < len && (double)shown < g_max_array_length; shown++) {
        size_t live_len = d->v.arr.len;
        if (i >= live_len) break; /* the array shrank past this position */
        if (!scr_dyn_arr_has_index(d, i)) {
          size_t next = i + 1;
          while (next < len && next < live_len && !scr_dyn_arr_has_index(d, next)) next++;
          char hole[48];
          int hn = snprintf(hole, sizeof hole, "<%zu empty item%s>", next - i, next - i == 1 ? "" : "s");
          ScrStr *s = insp_styled_lit(hole, (size_t)hn, INSP_UNDEFINED);
          scr_insp_entry(s, false);
          scr_str_release(s);
          i = next;
          /* The hole marker's style failed: no further element renders. */
          if (scr_exc_pending()) break;
          continue;
        }
        ScrDyn *item = scr_dyn_retain(d->v.arr.items[i++]);
        ScrStr *s = insp_dyn_walk(item, recurse + 1, depth);
        scr_insp_entry(s, item->kind == SCR_DYN_NUM);
        scr_str_release(s);
        scr_dyn_release(item);
        if (scr_exc_pending()) break;
      }
      size_t live_len = d->v.arr.len;
      bool more = i < len && live_len > i;
      size_t entries = shown + (more ? 1 : 0);
      /* The own-property entries trailing the elements and the hidden
       * `[length]`; sorted orders those. */
      size_t sort_tail = g_show_hidden ? 1 : 0;
      if (more) {
        ScrStr *m = scr_insp_more_items((double)(live_len - i));
        scr_insp_entry(m, scr_dyn_arr_has_index(d, i) && d->v.arr.items[i]->kind == SCR_DYN_NUM);
        scr_str_release(m);
      }
      if (g_show_hidden) {
        /* The own non-enumerable `length`, after the items. Node's
         * grouping reads value[k] for every output position k, this one
         * included. */
        /* formatProperty's entry: the bracketed key bare (the 'name' style
         * has no color), the count in the 'number' style. */
        ScrStr *s = insp_num_prop("[length]", (double)len, false);
        if (!s) {
          insp_fail_frame();
        } else {
          scr_insp_entry(s, scr_dyn_arr_has_index(d, entries) && d->v.arr.items[entries]->kind == SCR_DYN_NUM);
          scr_str_release(s);
          entries++;
        }
      }
      for (size_t k = 0;; k++) {
        /* A failed element above ends the walk: no trailing property
         * renders, so no getter runs after that failure. */
        if (insp_failed()) break;
        /* A getter above may have rematerialized the array's view, which
         * swaps its properties table: resolve it for each entry. */
        const ScrDyn *live_props = d->v.arr.properties;
        if (!live_props || k >= scr_dyn_obj_count(live_props)) break;
        ScrDynProp ent = scr_dyn_obj_prop_at(live_props, k);
        if (!insp_obj_shows(&ent)) continue;
        ScrStr *own_key = NULL;
        ScrDynProp held = insp_prop_hold(&ent, &own_key);
        /* The array itself is the getter's `this` (Node's formatProperty
         * calls it with the value it formats), not the property table. */
        ScrStr *val = held.accessor ? insp_accessor_value(&held, d, recurse + 1, depth)
                                    : insp_dyn_walk(held.value, recurse + 1, depth);
        if (!val) {
          /* formatArray composes an array's trailing property itself, so it
           * takes no property-child indent: nothing is undone here. */
          insp_prop_drop(&held, own_key);
          insp_fail_frame();
          break;
        }
        InspBuf eb = {0};
        /* formatProperty's hidden key: the key's rendering in brackets. */
        if (!held.enumerable) ib_char(&eb, '[');
        if (!insp_key_into(&eb, own_key->data, own_key->len)) {
          /* The key's span failed after the value composed: both are
           * dropped and the frame fails. */
          ib_reset(&eb);
          scr_str_release(val);
          insp_prop_drop(&held, own_key);
          insp_fail_frame();
          break;
        }
        if (!held.enumerable) ib_char(&eb, ']');
        ib_cstr(&eb, ": ");
        ib_bytes(&eb, val->data, val->len);
        scr_str_release(val);
        insp_prop_drop(&held, own_key);
        ScrStr *entry = ib_take(&eb);
        /* Node's grouping pads by the array element at the entry's output
         * position (value[i] in groupArrayElements), not by the entry. */
        bool number = scr_dyn_arr_has_index(d, entries) &&
                      d->v.arr.items[entries]->kind == SCR_DYN_NUM;
        scr_insp_entry(entry, number);
        scr_str_release(entry);
        entries++;
        sort_tail++;
      }
      for (size_t k = 0;; k++) {
        /* A failed entry above ends the walk, symbol-keyed ones included. */
        if (insp_failed()) break;
        const ScrDyn *live_keys = d->symbol_keys;
        if (!live_keys || k >= live_keys->v.arr.len) break;
        ScrDynProp ent;
        ScrDyn *symbol = live_keys->v.arr.items[k];
        if (!scr_dyn_own_symbol_prop(d, symbol, &ent)) continue;
        if (!(ent.enumerable || g_show_hidden)) continue;
        ScrStr *own_key = NULL;
        ScrDynProp held = insp_prop_hold(&ent, &own_key);
        ScrDyn *held_symbol = scr_dyn_retain(symbol);
        ScrStr *key = insp_dyn_walk(held_symbol, recurse + 1, depth);
        scr_dyn_release(held_symbol);
        /* The array itself is the getter's `this` (Node's formatProperty
         * calls it with the value it formats), not the property table. */
        ScrStr *val = held.accessor ? insp_accessor_value(&held, d, recurse + 1, depth)
                                    : insp_dyn_walk(held.value, recurse + 1, depth);
        if (!val) {
          /* No property-child indent is taken in this loop either. */
          scr_str_release(key);
          insp_prop_drop(&held, own_key);
          insp_fail_frame();
          break;
        }
        if (!key) {
          /* The symbol key's own render failed; its exception ends the walk. */
          scr_str_release(val);
          insp_prop_drop(&held, own_key);
          insp_fail_frame();
          break;
        }
        InspBuf eb = {0};
        /* A hidden symbol key is bracketed like a hidden string key. */
        if (!held.enumerable) ib_char(&eb, '[');
        ib_bytes(&eb, key->data, key->len);
        if (!held.enumerable) ib_char(&eb, ']');
        ib_cstr(&eb, ": ");
        ib_bytes(&eb, val->data, val->len);
        scr_str_release(key);
        scr_str_release(val);
        insp_prop_drop(&held, own_key);
        ScrStr *entry = ib_take(&eb);
        bool number = scr_dyn_arr_has_index(d, entries) &&
                      d->v.arr.items[entries]->kind == SCR_DYN_NUM;
        scr_insp_entry(entry, number);
        scr_str_release(entry);
        entries++;
        sort_tail++;
      }
      /* Node's grouping leaves out the last entry when there are more
       * entries than maxArrayLength: the `... more items` entry,
       * `[length]` under showHidden, or the last property. */
      bool last_out = (double)entries > g_max_array_length;
      ScrStr *base = scr_str_new("", 0);
      InspBuf ob = {0};
      ib_cstr(&ob, prefix);
      ib_char(&ob, '[');
      ScrStr *b0 = ib_take(&ob);
      ScrStr *b1 = scr_str_new("]", 1);
      ScrStr *out = insp_end_tail(base, b0, b1, recurse + 1, true, last_out, sort_tail);
      if (g_nseen > seen_before) g_nseen = seen_before;
      scr_str_release(base);
      scr_str_release(b0);
      scr_str_release(b1);
      return out;
    }
    case SCR_DYN_OBJ: {
      /* An Error carried as a checked-dynamic value (a caught error, an
       * Error stored in an `unknown` slot): the error's own rendering,
       * never the encoding's internal marker. */
      if (scr_dyn_obj_get(d, "%error", 6) != NULL)
        return scr_insp_dyn_error(d, recurse, depth);
      /* Object.create(null)'s dictionary: Node prefixes the rendering
       * with "[Object: null prototype]" (formatValue's constructor-less
       * base), the empty form included, and the beyond-depth answer IS
       * the bare marker (where a plain object says [Object]). */
      const void *self = insp_container_key(d);
      double circular = scr_insp_circ_check(self);
      if (circular > 0) return scr_insp_circular(circular);
      size_t seen_before = g_nseen;
      g_pending_seen = self;
      const char *cls = scr_dyn_class_name(d);
      /* PerformanceNodeTiming's inspect is its toJSON: every field but
       * uvMetricsInfo, under the class name. */
      const char *skip = cls && strcmp(cls, "PerformanceNodeTiming") == 0 ? "uvMetricsInfo" : NULL;
      ScrStr *out = scr_insp_obj(d, d, recurse, depth, cls, skip);
      g_pending_seen = NULL;
      if (g_nseen > seen_before) g_nseen = seen_before;
      return out;
    }
    case SCR_DYN_FUNC:
      return scr_insp_dyn_func(d, recurse, depth);
    case SCR_DYN_HANDLE: {
      /* An island value renders through Node's own util.inspect, which this
       * call cannot hand the options it is running with: a colored
       * rendering of one has no lowering. Every other handle below styles
       * its own entries from the same tables the walk uses. */
      if (g_colors && d->v.handle.tag == SCR_DYNH_NODE_ISLAND)
        return insp_colors_fence_values(scr_dyn_handle_cls(d));
      if (d->v.handle.tag == SCR_DYNH_ARRAY_BUFFER ||
          d->v.handle.tag == SCR_DYNH_SHARED_ARRAY_BUFFER) {
        return scr_insp_array_buffer(d->v.handle.ptr, scr_dyn_handle_cls(d), recurse, depth);
      }
      if (d->v.handle.tag == SCR_DYNH_SET || d->v.handle.tag == SCR_DYNH_MAP) {
        /* The native collection is the key, as for the compiled helpers. */
        double circular = scr_insp_circ_check(d->v.handle.ptr);
        if (circular > 0) return scr_insp_circular(circular);
        size_t seen_before = g_nseen;
        g_pending_seen = d->v.handle.ptr;
        ScrStr *out = scr_insp_dyn_collection(d, recurse, depth, d->v.handle.tag == SCR_DYNH_MAP);
        g_pending_seen = NULL;
        if (g_nseen > seen_before) g_nseen = seen_before;
        return out;
      }
      if (d->v.handle.tag == SCR_DYNH_WEAK_MAP || d->v.handle.tag == SCR_DYNH_WEAK_SET)
        return scr_insp_weak_collection(d->v.handle.tag == SCR_DYNH_WEAK_MAP ? "WeakMap" : "WeakSet",
                                        recurse, depth);
      if (d->v.handle.tag == SCR_DYNH_DATE)
        return insp_styled(scr_insp_date(scr_dyn_native_date_value(d)), INSP_DATE);
      /* A RegExp prints its pattern and flags at any depth, then its own
       * entries when it has any (`/a/ { extra: 1 }`); showHidden adds the
       * own `[lastIndex]`. */
      if (d->v.handle.tag == SCR_DYNH_REGEXP)
        return scr_insp_regexp_props(d, recurse, depth);
      if (d->v.handle.tag == SCR_DYNH_SEARCH_PARAMS)
        return scr_insp_search_params(d->v.handle.ptr, recurse, depth);
      if (d->v.handle.tag == SCR_DYNH_ITERATOR) {
        ScrStr *iterator = scr_insp_native_iterator(d, recurse, depth);
        if (iterator) return iterator;
        /* No text here is either a handle's iterator, which keeps the
         * unsupported answer below, or a render that failed inside the
         * iterator (a sorted comparator threw in one of its entries). The
         * second one's exception is the program's: the SC2020 answer below
         * would replace it. */
        if (scr_exc_pending()) return NULL;
      }
      /* An island object prints as Node's util.inspect prints it; only a
       * program that links the island units, which install the table, can
       * hold one. */
      if (d->v.handle.tag == SCR_DYNH_NODE_ISLAND)
        return scr_ni_dyn_ops->inspect(d, recurse, depth);
      const ScrDynHandleOps *ops = scr_dyn_handle_ops_of(d);
      if (ops->inspect_custom_only && !g_custom_inspect) {
        if (recurse > depth) return insp_bracketed_class(ops->cls);
        InspBuf out = {0};
        ib_cstr(&out, "util.inspect of a ");
        ib_cstr(&out, ops->cls);
        ib_cstr(&out, " with customInspect: false is not supported yet");
        { ScrStr *refused = ib_take(&out); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
        return NULL; /* the refusal threw; the render answers nothing */
      }
      if (ops->inspect_text)
        return recurse > depth ? insp_bracketed_class(ops->cls) : ops->inspect_text(d->v.handle.ptr);
      if (ops->inspect_view) {
        /* A value already on the traversal stack is Node's circular
         * reference BEFORE the depth budget applies: at any depth a nested
         * view of the same handle prints [Circular *N], not [cls]. */
        double circular = scr_insp_circ_check(d->v.handle.ptr);
        if (circular > 0) return scr_insp_circular(circular);
        /* Node's custom inspectors answer the bare class name beyond the
         * depth limit (`depth < 0`); the ones that return `this` there
         * print util.inspect's `[cls]`. */
        if (recurse > depth && !ops->inspect_view_empty) {
          /* A nested-view inspector returns the instance itself there,
           * which has no own properties: `URL {}`. */
          if (ops->inspect_view_nested) {
            InspBuf out = {0};
            ib_cstr(&out, ops->cls);
            ib_cstr(&out, " {}");
            return insp_buf_take(&out);
          }
          if (!ops->inspect_bracketed_past_depth) return scr_str_new(ops->cls, strlen(ops->cls));
          return insp_bracketed_class(ops->cls);
        }
        /* The native handle is this value's identity in the walk: the view
         * is built fresh per visit, so without this alias a value whose
         * metadata points back to it would take a new identity at every
         * step and recurse until the stack ends. The next container frame
         * (the view's own object) keys itself by the handle through
         * insp_container_key, exactly as the compiled inspect helpers key a
         * view by the value behind it. A nested-view inspector renders in a
         * context of its own, so its alias is installed inside that context
         * (below): set out here, the nested context would set it aside and
         * hand it back to the caller afterwards. */
        bool nested_view = ops->inspect_view_nested;
        if (!nested_view) g_seen_alias = d->v.handle.ptr;
        ScrDyn *view = ops->inspect_view(d->v.handle.ptr);
        /* A custom inspector may refuse the value by throwing (a released
         * stream writer's desiredSize does) or build no view at all (a
         * closed database). The error leaves the whole inspection, as it
         * does in Node, but a recursive renderer above expects a string: an
         * empty one is answered with the exception pending, which the
         * util.inspect boundary throws. The alias is cleared first so a
         * failed build leaves no half-walked identity behind. */
        if (view == NULL) {
          /* The view's build threw (a released writer's desiredSize does) or
           * the value refuses to render at all: the frame being composed for
           * it must not lay out, and no further style dispatch runs. */
          if (!nested_view) g_seen_alias = NULL;
          insp_fail_frame();
          return NULL;
        }
        if (nested_view) {
          scr_insp_nested_begin();
          /* Consumed by the view's own container inside the nested render;
           * nested_end gives the caller back its own alias. */
          g_seen_alias = d->v.handle.ptr;
          ScrStr *inner = insp_dyn_walk(view, 0, depth);
          g_seen_alias = NULL;
          scr_dyn_release(view);
          ScrStr *prefix = scr_str_new(ops->cls, strlen(ops->cls));
          ScrStr *rendered = scr_insp_nested_end(prefix, inner);
          scr_str_release(prefix);
          scr_str_release(inner);
          return rendered;
        }
        ScrStr *body = insp_dyn_walk(view, recurse, depth);
        g_seen_alias = NULL;
        scr_dyn_release(view);
        /* The view's own render failed (a sorted comparator threw inside
         * it): there is no text to compose a class name around, and the
         * exception ends the inspection here. */
        if (!body) return NULL;
        if (ops->inspect_view_bare) return body;
        /* A circular target's `<ref *N> ` prefix goes before the class
         * name, as Node's formatValue writes the base first. */
        size_t ref_len = insp_ref_prefix_len(body);
        InspBuf out = {0};
        if (ref_len) ib_bytes(&out, body->data, ref_len);
        if (insp_tag_names_class(ops->to_string_tag, ops->cls)) {
          ib_cstr(&out, ops->to_string_tag);
        } else {
          ib_cstr(&out, ops->cls);
          if (ops->to_string_tag) {
            ib_cstr(&out, " [");
            ib_cstr(&out, ops->to_string_tag);
            ib_char(&out, ']');
          }
        }
        ib_char(&out, ' ');
        ib_bytes(&out, body->data + ref_len, body->len - ref_len);
        scr_str_release(body);
        return insp_buf_take(&out);
      }
      /* Node prints the class's full property dump (ServerResponse {
       * ... }) — internals we do not model. Throw the 'not supported yet'
       * Error instead of printing a wrong shape (SEMANTICS.md). */
      InspBuf out = {0};
      ib_cstr(&out, "util.inspect of a dynamic ");
      ib_cstr(&out, scr_dyn_handle_cls(d));
      ib_cstr(&out, " is not supported yet");
      { ScrStr *refused = ib_take(&out); scr_throw_error_msg_code(SCR_ERR_ERROR, refused->data, refused->len, "SC2020"); scr_str_release(refused); }
      return NULL; /* the refusal threw; the render answers nothing */
    }

    case SCR_DYN_TYPED_REF: {
      /* A compiled generator object is the bare `Object [Generator] {}`,
       * whose tag takes no style, so colors change nothing about it. */
      if (scr_insp_is_generator(d)) return scr_insp_generator(d);
      const char *cls = NULL;
      ScrDyn *view = scr_event_ref_hooks ? scr_event_ref_hooks->inspect_view(d, &cls) : NULL;
      if (view) {
        /* The handle rule above: the class name past the depth limit. */
        if (recurse > depth) {
          scr_dyn_release(view);
          return scr_str_new(cls, strlen(cls));
        }
        ScrStr *body = insp_dyn_walk(view, recurse, depth);
        scr_dyn_release(view);
        /* The view's render failed: no body to prefix with the class
         * name, and the exception ends the inspection. */
        if (!body) return NULL;
        InspBuf out = {0};
        ib_cstr(&out, cls);
        ib_char(&out, ' ');
        ib_bytes(&out, body->data, body->len);
        scr_str_release(body);
        return insp_buf_take(&out);
      }
      /* A class instance already on the traversal stack renders as
       * [Circular *N]. The key is the native instance, the same key the
       * compiled inspect helpers push, so a cycle through both resolves. */
      const void *instance = d->v.typed_ref.ptr;
      double circular = scr_insp_circ_check(instance);
      if (circular > 0) return scr_insp_circular(circular);
      ScrDyn *materialized = insp_materialize(d);
      if (!materialized) return NULL; /* the view's build threw; exception pending */
      if (scr_exc_pending()) {
        /* The build answered (a retained undefined) and threw anyway: its
         * exception stands and the answer is dropped. */
        scr_dyn_release(materialized);
        return NULL;
      }
      /* A class instance prints with its class's name, which the checked
       * view of its fields does not carry. */
      const ScrStr *name = scr_dyn_typed_ref_class_name(d);
      ScrStr *out;
      double time;
      ScrStr *date_class = materialized->kind == SCR_DYN_OBJ && scr_dyn_date_class_time(d, &time)
          ? scr_dyn_date_class_name(d) : NULL;
      if (date_class) {
        /* An instance of a class declared `extends Date`: the class name and
         * the time as Date.prototype.toISOString formats it, then its own
         * enumerable properties when it has any. Node styles the whole head
         * with the 'date' style only when nothing follows it; a property
         * means a plain head and its own styled entries, and past the depth
         * limit Node's placeholder for a value with own keys is `[cls]`. */
        ScrStr *iso = scr_insp_date(time);
        InspBuf head = {0};
        ib_bytes(&head, date_class->data, date_class->len);
        ib_char(&head, ' ');
        ib_bytes(&head, iso->data, iso->len);
        scr_str_release(iso);
        ScrStr *prefix = ib_take(&head);
        bool fields = false;
        for (size_t i = 0; i < scr_dyn_obj_count(materialized) && !fields; i++)
          fields = scr_dyn_obj_prop_at(materialized, i).enumerable;
        if (!fields) {
          scr_str_release(date_class);
          scr_dyn_release(materialized);
          return insp_styled(prefix, INSP_DATE);
        }
        if (recurse > depth) {
          scr_str_release(prefix);
          scr_dyn_release(materialized);
          InspBuf br = {0};
          ib_char(&br, '[');
          ib_bytes(&br, date_class->data, date_class->len);
          ib_char(&br, ']');
          scr_str_release(date_class);
          return insp_styled(ib_take(&br), INSP_SPECIAL);
        }
        scr_str_release(date_class);
        char *cls = malloc(prefix->len + 1);
        if (!cls) scr_trap("scriptc: out of memory\n");
        memcpy(cls, prefix->data, prefix->len);
        cls[prefix->len] = '\0';
        scr_str_release(prefix);
        size_t nseen = g_nseen;
        g_pending_seen = instance;
        out = scr_insp_obj(materialized, materialized, recurse, depth, cls, NULL);
        g_pending_seen = NULL;
        if (g_nseen > nseen) g_nseen = nseen;
        free(cls);
      } else if (name && materialized->kind == SCR_DYN_OBJ &&
          scr_dyn_obj_get(materialized, "%error", 6) == NULL) {
        /* A tag getter that throws shows no tag (insp_inherited_tag takes
         * its exception), as in Node. */
        ScrStr *tag = insp_inherited_tag(d, name);
        size_t tag_len = tag ? tag->len + 3 : 0;
        char *cls = malloc(name->len + tag_len + 1);
        if (!cls) scr_trap("scriptc: out of memory\n");
        memcpy(cls, name->data, name->len);
        if (tag) {
          /* Node's `Name [tag]` prefix. */
          memcpy(cls + name->len, " [", 2);
          memcpy(cls + name->len + 2, tag->data, tag->len);
          cls[name->len + tag_len - 1] = ']';
          scr_str_release(tag);
        }
        cls[name->len + tag_len] = '\0';
        size_t nseen = g_nseen;
        g_pending_seen = instance;
        out = scr_insp_obj(materialized, materialized, recurse, depth, cls, NULL);
        g_pending_seen = NULL;
        if (g_nseen > nseen) g_nseen = nseen;
        free(cls);
      } else if (materialized->kind == SCR_DYN_OBJ &&
                 scr_dyn_obj_get(materialized, "%error", 6) != NULL) {
        /* An error view's shared `stack` accessor resolves through the
         * identity cache, which names the capsule, not the materialized
         * snapshot: the stack comes from the error behind it, and the
         * capsule's class names the constructor the snapshot lost. */
        ScrError *owner = scr_errdyn_err_of(d);
        bool pending = scr_exc_pending();
        double user_scope = insp_user_scope_begin();
        ScrStr *stack = owner ? scr_error_stack(owner) : NULL;
        insp_user_scope_end(user_scope);
        insp_swallow_new_exc(pending);
        const char *display_name = scr_dyn_class_name(d);
        if (display_name == NULL) display_name = insp_tag_class_name(d);
        out = insp_dyn_error(materialized, recurse, depth, owner, stack, true, display_name);
        scr_str_release(stack);
        scr_error_release(owner);
      } else {
        g_seen_alias = instance;
        out = insp_dyn_walk(materialized, recurse, depth);
        g_seen_alias = NULL;
      }
      scr_dyn_release(materialized);
      return out;
    }
    case SCR_DYN_PROMISE: {
      /* Node's formatPromise: `Promise { <pending> }`, `Promise { 42 }`,
       * `Promise { <rejected> <reason> }`. formatRaw increments
       * recurseTimes before the promise's formatter runs, and the formatter
       * renders the settled value at that incremented level, so the inner
       * value spends one level of the depth budget like a property would.
       * Past the budget the placeholder is `[Promise]`. The formatter
       * answers one entry for the promise's braces, so the layout follows
       * the same breakLength grouping as an object's properties. */
      ScrPromise *p = d->v.promise;
      /* formatValue's seen check runs before formatRaw's depth check, so a
       * promise already on the traversal stack answers [Circular *N] at any
       * depth. */
      double circular = scr_insp_circ_check(p);
      if (circular > 0) return scr_insp_circular(circular);
      if (recurse > depth) return insp_styled_lit("[Promise]", 9, INSP_SPECIAL);
      bool pending = false;
      bool rejected = false;
      ScrDyn *value = NULL;
      if (scr_promise_inspect_dyn_fn) scr_promise_inspect_dyn_fn(p, &pending, &rejected, &value);
      if (!scr_promise_inspect_dyn_fn || (!pending && !value)) {
        /* Only a box from scr_async_dyn.c reaches this case, and that
         * unit installs the reader (the hook itself lives in scr_lib.c, so
         * this unit links without the async unit); without it the shape is
         * unknown. A settled box always carries an outcome to render. */
        InspBuf refused = {0};
        ib_cstr(&refused, "util.inspect of a promise value is not supported yet");
        ScrStr *text = ib_take(&refused);
        scr_throw_error_msg_code(SCR_ERR_ERROR, text->data, text->len, "SC2020");
        scr_str_release(text);
        return NULL; /* the refusal above is the render's failure */
      }
      if (pending) return insp_promise_pending_body(recurse);
      size_t seen_before = g_nseen;
      g_pending_seen = p;
      scr_insp_begin(recurse + 1);
      g_pending_seen = NULL;
      ScrStr *entry;
      {
        ScrStr *text = insp_dyn_walk(value, recurse + 1, depth);
        scr_dyn_release(value);
        /* A failed render can answer generated text with the exception still
         * pending (a compiled helper's empty answer): the frame is dropped
         * and the failure ends the inspection, never composed further. */
        if (!text || scr_exc_pending()) {
          scr_str_release(text);
          insp_frame_pop();
          if (g_nseen > seen_before) g_nseen = seen_before;
          return NULL;
        }
        if (rejected) {
          /* The tag's entry owns `text` now: it releases it on failure. */
          entry = insp_promise_rejected_entry(text);
        } else {
          entry = text;
        }
        if (!entry) {
          insp_frame_pop();
          if (g_nseen > seen_before) g_nseen = seen_before;
          return NULL;
        }
      }
      ScrStr *out = insp_promise_braced(entry, recurse);
      scr_str_release(entry);
      if (g_nseen > seen_before) g_nseen = seen_before;
      return out;
    }
    case SCR_DYN_BYTES: {
      ScrBytes *b = d->v.bytes;
      if (b->is_data_view) return insp_data_view_body(b, recurse, depth, d);
      if (d->buffer && g_custom_inspect) {
        /* Buffer-flavored (a stream chunk): Node's <Buffer ..> form. */
        return insp_buffer_body(b, d);
      }
      return insp_typed_array_body(b, recurse, depth, d);
    }
    case SCR_DYN_PROXY:
      break; /* unwrapped to its target above */
  }
  return scr_str_new("undefined", 9); /* unreachable */
}

/* util.format's %s over a dyn value: strings pass VERBATIM (Node's
 * `typeof arg === 'string' ? arg : inspect(arg)` — the %s depth is 0,
 * the rest-args depth 2); everything else inspects at the given depth. */
ScrStr *scr_insp_dyn_s(ScrDyn *d, double depth) {
  /* The same entry guard and boundary rule as scr_insp_dyn, for the string
   * fast path included. */
  if (scr_exc_pending()) return NULL;
  size_t outer_floor = g_fail_floor;
  size_t outer_indent = g_indent; /* a fresh ctx, as insp_fmt_inspect's */
  g_fail_floor = g_nframes;
  ScrStr *out = d->kind == SCR_DYN_STR ? scr_str_retain(d->v.str) : insp_dyn_walk(d, 0, depth);
  g_fail_floor = outer_floor;
  g_indent = outer_indent;
  return insp_boundary(out);
}

/* ── util.format over checked-dynamic values ─────────────────────────────
 * formatWithOptionsInternal over argument values whose types are known
 * only at run time: util.format and util.formatWithOptions with a runtime
 * format string or spread arguments, console output with a runtime format
 * string, and debuglog's lines. The %-substitutions (%s %d %i %f %j %o %O
 * %c %%) follow Node's argument cursor, then the remaining arguments join
 * with spaces, strings verbatim and everything else inspected under the
 * options. With colors, primitives take inspect's default styles; colored
 * object renderings have no lowering. These entries call program code
 * (toString, valueOf and toJSON), so unlike the rest of this file they
 * can throw: NULL with the exception pending. */
static void insp_fmt_fence(const ScrInspFormatOptions *o, const char *what) {
  InspBuf b = {0};
  ib_cstr(&b, o->surface);
  ib_char(&b, ' ');
  ib_cstr(&b, what);
  ScrStr *message = ib_take(&b);
  scr_throw_error_msg_code(SCR_ERR_ERROR, message->data, message->len, "SC2020");
  scr_str_release(message);
}

static bool insp_fmt_object(const ScrDyn *value) {
  switch (value->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_FUNC:
  case SCR_DYN_BYTES:
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROMISE:
  case SCR_DYN_TYPED_REF:
  case SCR_DYN_PROXY:
    return true;
  default:
    return false;
  }
}

/* The values a program put on util.inspect.defaultOptions, as the options
 * an inspect/format call uses when it does not supply its own. Node copies
 * the object over the defaults with spread semantics: an undefined value
 * keeps the built-in default, null depth and maxArrayLength mean no limit,
 * and every other key is read for its truthiness or number. */
static void insp_apply_default_options(ScrInspFormatOptions *o) {
  const ScrDyn *v;
#define INSP_DEFAULT(key) scr_dyn_obj_get(g_inspect_default_options, key, strlen(key))
  if ((v = INSP_DEFAULT("showHidden"))) o->show_hidden = scr_dyn_truthy(v);
  if ((v = INSP_DEFAULT("depth")) && v->kind != SCR_DYN_UNDEF) {
    if (v->kind == SCR_DYN_NUM) {
      o->depth = isnan(v->v.num) ? INFINITY : v->v.num;
      o->depth_kind = 0;
      o->depth_number = v->v.num;
    } else if (v->kind == SCR_DYN_NULL) {
      o->depth = INFINITY;
      o->depth_kind = 1;
    }
  }
  if ((v = INSP_DEFAULT("colors"))) o->colors = scr_dyn_truthy(v);
  if ((v = INSP_DEFAULT("customInspect"))) o->custom_inspect = scr_dyn_truthy(v);
  if ((v = INSP_DEFAULT("numericSeparator"))) o->numeric_separator = scr_dyn_truthy(v);
  if ((v = INSP_DEFAULT("sorted"))) o->sorted = scr_dyn_truthy(v);
  if ((v = INSP_DEFAULT("compact"))) {
    if (v->kind == SCR_DYN_NUM) o->compact = v->v.num < 0 ? 0 : v->v.num;
    else if (v->kind == SCR_DYN_BOOL) o->compact = v->v.b ? -2 : -1;
  }
  if ((v = INSP_DEFAULT("breakLength")) && v->kind == SCR_DYN_NUM) o->break_length = v->v.num;
  if ((v = INSP_DEFAULT("maxArrayLength"))) {
    if (v->kind == SCR_DYN_NULL) o->max_array_length = INFINITY;
    else if (v->kind == SCR_DYN_NUM && v->v.num >= 0) o->max_array_length = v->v.num;
  }
  if ((v = INSP_DEFAULT("maxStringLength"))) {
    if (v->kind == SCR_DYN_NULL) o->max_string_length = INFINITY;
    else if (v->kind == SCR_DYN_NUM && v->v.num >= 0) o->max_string_length = v->v.num;
  }
  if ((v = INSP_DEFAULT("getters"))) {
    if (v->kind == SCR_DYN_BOOL && v->v.b) o->getters = 1;
    else if (v->kind == SCR_DYN_STR && v->v.str->len == 3 &&
             (memcmp(v->v.str->data, "get", 3) == 0 || memcmp(v->v.str->data, "set", 3) == 0))
      o->getters = v->v.str->data[0] == 'g' ? 2 : 3;
    else o->getters = 0;
  }
#undef INSP_DEFAULT
}

void scr_insp_format_defaults(ScrInspFormatOptions *o, const char *surface) {
  o->surface = surface;
  o->depth = 2;
  o->depth_kind = 0;
  o->depth_number = 2;
  o->colors = false;
  o->show_hidden = false;
  o->hidden_spec = false;
  o->custom_inspect = true;
  o->break_length = 80;
  o->compact = 3;
  o->sorted = false;
  o->max_array_length = 100;
  o->numeric_separator = false;
  o->max_string_length = 10000;
  o->getters = 0;
  o->sorted_comparator = NULL;
  o->stylize = NULL;
  o->user_options = NULL;
  o->user_options_owned = NULL;
  /* Only a program that touched util.inspect.defaultOptions created the
   * object; until then the built-in defaults above are Node's own. */
  if (scr_insp_apply_defaults_hook) scr_insp_apply_defaults_hook(o);
}

/* inspect(value, options) at the given depth, compact and colors, with
 * the options' breakLength, sorted, maxStringLength and numericSeparator;
 * the previous
 * layout returns afterwards. +1, or NULL with the exception pending. */
static ScrStr *insp_fmt_inspect(ScrDyn *value, const ScrInspFormatOptions *o, double depth,
                                double compact, bool colors) {
  double break_length = g_break_length, saved_compact = g_compact;
  double saved_max_array_length = g_max_array_length;
  double saved_max_string_length = g_max_string_length;
  bool sorted = g_sorted, saved_colors = g_colors, saved_custom = g_custom_inspect;
  bool saved_separator = g_numeric_separator;
  bool saved_hidden = g_show_hidden;
  const char *saved_hidden_surface = g_hidden_surface;
  bool saved_hidden_spec = g_hidden_spec;
  int saved_depth_kind = g_depth_kind, saved_getters = g_getters;
  double saved_depth_number = g_depth_number;
  const ScrDyn *saved_user = g_user_options;
  const ScrDyn *saved_sort_comparator = g_sort_comparator;
  const ScrDyn *saved_stylize = g_stylize;
  scr_insp_layout(o->break_length, compact, o->sorted, o->max_array_length);
  g_sort_comparator = o->sorted_comparator;
  g_stylize = colors ? NULL : o->stylize;
  /* The render's spans stack above any its caller has open. */
  size_t saved_style_marks = g_style_marks_len;
  g_colors = colors;
  g_custom_inspect = o->custom_inspect;
  g_show_hidden = o->show_hidden;
  g_hidden_surface = o->surface;
  g_hidden_spec = o->hidden_spec;
  g_depth_kind = o->depth_kind;
  g_depth_number = o->depth_number;
  g_getters = o->getters;
  g_user_options = o->user_options;
  g_max_string_length = o->max_string_length;
  g_numeric_separator = o->numeric_separator;
  size_t outer_floor = g_fail_floor;
  /* A fresh ctx: an indentation a contained failure leaked ends with it. */
  size_t outer_indent = g_indent;
  g_fail_floor = g_nframes;
  ScrStr *text = insp_dyn_walk(value, 0, depth);
  g_fail_floor = outer_floor;
  g_indent = outer_indent;
  g_max_string_length = saved_max_string_length;
  g_numeric_separator = saved_separator;
  g_getters = saved_getters;
  g_colors = saved_colors;
  g_custom_inspect = saved_custom;
  g_show_hidden = saved_hidden;
  g_hidden_surface = saved_hidden_surface;
  g_hidden_spec = saved_hidden_spec;
  g_depth_kind = saved_depth_kind;
  g_depth_number = saved_depth_number;
  g_user_options = saved_user;
  g_sort_comparator = saved_sort_comparator;
  g_stylize = saved_stylize;
  g_style_marks_len = saved_style_marks;
  scr_insp_layout(break_length, saved_compact, sorted, saved_max_array_length);
  if (scr_exc_pending()) {
    scr_str_release(text);
    return NULL;
  }
  return text;
}

/* scr_str_inspect_value_hook (scr_dyn.h): inspect(s) as util.inspect with
 * no options renders it, over the program's defaultOptions. +1, or NULL
 * when the render failed, which leaves the built-in layout to the caller. */
static ScrStr *insp_str_with_defaults(ScrStr *s) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.inspect");
  ScrDyn *value = scr_dyn_new_str(s);
  ScrStr *text = insp_fmt_inspect(value, &o, o.depth, o.compact, o.colors);
  scr_dyn_release(value);
  return text;
}

/* Node's hasBuiltInToString over a plain object, step for step: the
 * values it reads are real gets (a getter runs, on the value, and its throw
 * propagates), and the answers those reads gave decide, not a later look at
 * the property tables. 1 or -1 when a program object owns the conversion
 * (toString, or Symbol.toPrimitive: String(value) runs it either way), 0
 * when a built-in does; 0 with the exception pending when a read threw. */
static bool insp_fmt_owns_to_primitive(const ScrDyn *object, const ScrDyn *key) {
  return key != NULL && object->kind == SCR_DYN_OBJ && object->symbol_properties &&
         scr_dyn_own_symbol_entry(object, key) != NULL;
}

static bool insp_fmt_owns_to_string(const ScrDyn *object) {
  return object->kind == SCR_DYN_OBJ && scr_dyn_obj_index_of(object, "toString", 8) != SIZE_MAX;
}

/* Node's builtInObjects: the capitalized own names of globalThis when
 * util.inspect loads (Node v24), sorted for bsearch. */
static const char *const insp_builtin_globals[] = {
    "AbortController", "AbortSignal", "AggregateError", "Array",
    "ArrayBuffer", "AsyncDisposableStack", "Atomics", "BigInt",
    "BigInt64Array", "BigUint64Array", "Blob", "Boolean", "BroadcastChannel",
    "Buffer", "ByteLengthQueuingStrategy", "CloseEvent", "CompressionStream",
    "CountQueuingStrategy", "Crypto", "CryptoKey", "CustomEvent",
    "DOMException", "DataView", "Date", "DecompressionStream",
    "DisposableStack", "Error", "EvalError", "Event", "EventTarget", "File",
    "FinalizationRegistry", "Float16Array", "Float32Array", "Float64Array",
    "FormData", "Function", "Headers", "Infinity", "Int16Array", "Int32Array",
    "Int8Array", "Intl", "Iterator", "JSON", "Map", "Math", "MessageChannel",
    "MessageEvent", "MessagePort", "NaN", "Navigator", "Number", "Object",
    "Performance", "PerformanceEntry", "PerformanceMark",
    "PerformanceMeasure", "PerformanceObserver",
    "PerformanceObserverEntryList", "PerformanceResourceTiming", "Promise",
    "Proxy", "RangeError", "ReadableByteStreamController", "ReadableStream",
    "ReadableStreamBYOBReader", "ReadableStreamBYOBRequest",
    "ReadableStreamDefaultController", "ReadableStreamDefaultReader",
    "ReferenceError", "Reflect", "RegExp", "Request", "Response", "Set",
    "SharedArrayBuffer", "String", "SubtleCrypto", "SuppressedError",
    "Symbol", "SyntaxError", "TextDecoder", "TextDecoderStream",
    "TextEncoder", "TextEncoderStream", "TransformStream",
    "TransformStreamDefaultController", "TypeError", "URIError", "URL",
    "URLPattern", "URLSearchParams", "Uint16Array", "Uint32Array",
    "Uint8Array", "Uint8ClampedArray", "WeakMap", "WeakRef", "WeakSet",
    "WebAssembly", "WebSocket", "WritableStream",
    "WritableStreamDefaultController", "WritableStreamDefaultWriter",
};

static int insp_builtin_global_cmp(const void *key, const void *entry) {
  return strcmp((const char *)key, *(const char *const *)entry);
}

/* hasBuiltInToString's last step: the conversion's owner is built-in when
 * its own data `constructor` is a function whose name is one of Node's
 * builtInObjects (Error.prototype's Error, say). No getter runs. */
static bool insp_fmt_builtin_owner(const ScrDyn *owner) {
  if (owner->kind != SCR_DYN_OBJ) return false;
  size_t at = scr_dyn_obj_index_of(owner, "constructor", 11);
  if (at == SIZE_MAX) return false;
  ScrDynProp ent = scr_dyn_obj_prop_at(owner, at);
  if (ent.accessor || ent.value == NULL || ent.value->kind != SCR_DYN_FUNC) return false;
  const char *name = ent.value->v.fn.name;
  return name != NULL &&
         bsearch(name, insp_builtin_globals, sizeof insp_builtin_globals / sizeof *insp_builtin_globals,
                 sizeof *insp_builtin_globals, insp_builtin_global_cmp) != NULL;
}

/* typeof value[Symbol.toPrimitive] === 'function', by a real get. */
static bool insp_fmt_to_primitive_callable(const ScrDyn *value, const ScrDyn *key) {
  if (key == NULL) return false; /* no program made the symbol: nothing owns it */
  ScrDyn *member = scr_dyn_symbol_key_get(value, key, true);
  bool callable = member != NULL && scr_dyn_is_callable(member);
  scr_dyn_release(member);
  return callable;
}

static int insp_fmt_has_program_to_string(const ScrDyn *value) {
  if (value->kind != SCR_DYN_OBJ) return 0;
  bool walk_to_string = true, walk_to_primitive = true;
  /* typeof value.toString !== 'function' */
  ScrDyn *to_string = scr_dyn_obj_read(value, "toString", 8);
  bool to_string_callable = to_string != NULL && scr_dyn_is_callable(to_string);
  scr_dyn_release(to_string);
  if (scr_exc_pending()) return 0;
  /* Read only now: the toString getter above is program code that can make
   * the symbol (Symbol.toPrimitive's first evaluation) and install it. */
  const ScrDyn *to_primitive = scr_dyn_to_primitive_symbol();
  if (!to_string_callable) {
    bool callable = insp_fmt_to_primitive_callable(value, to_primitive);
    if (scr_exc_pending()) return 0;
    if (!callable) return 0;
    if (insp_fmt_owns_to_primitive(value, to_primitive)) return -1;
    walk_to_string = false;
  } else if (insp_fmt_owns_to_string(value)) {
    return 1;
  } else {
    bool callable = insp_fmt_to_primitive_callable(value, to_primitive);
    if (scr_exc_pending()) return 0;
    if (!callable) walk_to_primitive = false;
    else if (insp_fmt_owns_to_primitive(value, to_primitive)) return -1;
  }
  /* The prototype that owns the member: a program object answers custom;
   * the chain's end is Object.prototype, a built-in. */
  const ScrDyn *pointer = value;
  do {
    pointer = pointer->kind == SCR_DYN_OBJ ? pointer->prototype : NULL;
  } while (pointer != NULL && pointer->kind == SCR_DYN_OBJ &&
           !(walk_to_string && insp_fmt_owns_to_string(pointer)) &&
           !(walk_to_primitive && insp_fmt_owns_to_primitive(pointer, to_primitive)));
  if (pointer == NULL || pointer->kind != SCR_DYN_OBJ) return 0;
  if (insp_fmt_builtin_owner(pointer)) return 0;
  return walk_to_string && insp_fmt_owns_to_string(pointer) ? 1 : -1;
}

/* hasBuiltInToString's negative answer: a toString the program defined on
 * the object or its prototype chain (1). Symbol-keyed members (where
 * Symbol.toPrimitive would also count) are reported as unknown (-1), and a
 * class instance whose class defines toString as -2: its methods are
 * compiled for the class's own calls, which this runtime cannot make. A
 * class whose compiled conversion the program registered (the registry
 * scr_dyn_register_class_to_string fills) is -2 as well. */
static int insp_fmt_custom_to_string(const ScrDyn *value) {
  ScrDyn *view = NULL;
  /* hasBuiltInToString unwraps a Proxy (getProxyDetails) and asks its
   * target, so no trap runs; a revoked one counts as built-in. */
  if (value->kind == SCR_DYN_PROXY) {
    value = value->v.proxy.target;
    if (value == NULL) return 0;
  }
  if (value->kind == SCR_DYN_TYPED_REF) {
    bool has = scr_dyn_class_to_string_registered(value);
    if (!has) {
      ScrStr *to_string = scr_str_new("toString", 8);
      has = scr_dyn_typed_ref_class_has(value, to_string);
      scr_str_release(to_string);
    }
    if (has) return -2;
    /* A record that typed code built can hold a toString function of its
     * own, and answers from the object it shows untyped code. A class
     * instance is left alone: its view is not asked for here, since
     * building it can throw (fields with no checked form) where the
     * instance's own inspector would have answered. */
    if (!value->v.typed_ref.record) return 0;
    view = insp_materialize(value);
    if (scr_exc_pending()) {
      scr_dyn_release(view);
      return 0;
    }
    value = view;
  }
  int custom = insp_fmt_has_program_to_string(value);
  scr_dyn_release(view);
  return custom;
}

/* A %s conversion's answer: no text while the conversion left an exception
 * pending (a custom toString or a stylize callback that threw), so the
 * caller composes nothing for it. */
static ScrStr *insp_fmt_result(ScrStr *out) { return insp_boundary(out); }

/* util.format's conversions run program code (a toString, valueOf,
 * Symbol.toPrimitive or toJSON, and the getters that reach them): each runs
 * in the user scope, so a console.log inside it renders with Node's
 * defaults rather than the format's options. The format's own number and
 * inspect rendering stays outside, under its options. */
static ScrStr *insp_fmt_user_string(ScrDyn *value) {
  double scope = insp_user_scope_begin();
  ScrStr *out = scr_dyn_string_coerce_js(value);
  insp_user_scope_end(scope);
  return out;
}

static bool insp_fmt_user_number(ScrDyn *value, double *number) {
  double scope = insp_user_scope_begin();
  bool ok = scr_dyn_number_coerce_js(value, number);
  insp_user_scope_end(scope);
  return ok;
}

static ScrStr *insp_fmt_s(ScrDyn *value, const ScrInspFormatOptions *o) {
  /* A conversion runs program code (a custom toString, the style tables):
   * none of it runs once an exception is pending. */
  if (scr_exc_pending()) return NULL;
  if (value->kind == SCR_DYN_STR) return insp_fmt_result(scr_str_retain(value->v.str));
  if (value->kind == SCR_DYN_NUM) return insp_fmt_result(scr_insp_f64(value->v.num));
  if (value->kind == SCR_DYN_BIGINT) return insp_fmt_result(scr_insp_bigint(value->v.bigint));
  /* URL, URLSearchParams and the MIME handles own a toString on their
   * prototypes, and they are not among the ECMAScript globals Node's
   * hasBuiltInToString knows, so %s takes String(value) here: the href, the
   * serialized list, the MIME text. Date, RegExp, Map and Set are, and
   * inspect. */
  if (value->kind == SCR_DYN_HANDLE &&
      (value->v.handle.tag == SCR_DYNH_MIME_TYPE || value->v.handle.tag == SCR_DYNH_MIME_PARAMS ||
       value->v.handle.tag == SCR_DYNH_URL || value->v.handle.tag == SCR_DYNH_SEARCH_PARAMS))
    return insp_fmt_result(insp_fmt_user_string(value));
  /* A typed array or Buffer is the one object family whose toString owner
   * is not a global constructor (%TypedArray% and Buffer's own method), so
   * hasBuiltInToString answers false and Node prints String(value): the
   * elements joined, or a Buffer's decoded bytes. A DataView's toString
   * comes from Object.prototype and inspects. */
  if (value->kind == SCR_DYN_BYTES && !value->v.bytes->is_data_view)
    return insp_fmt_result(insp_fmt_user_string(value));
  if (value->kind == SCR_DYN_FUNC) {
    insp_fmt_fence(o, "%s of a function prints its source text, which a compiled binary does not keep");
    return insp_fmt_result(NULL);
  }
  /* An Error held as a dynamic value is asked too: its own conversion (a
   * toString or Symbol.toPrimitive the program gave it, a getter included)
   * is String(value) in Node; one with none inspects. A Proxy is asked
   * through its target. */
  if (value->kind == SCR_DYN_OBJ || value->kind == SCR_DYN_TYPED_REF ||
      value->kind == SCR_DYN_PROXY) {
    /* Finding the toString reads properties (getters), and calling it is
     * the program's own conversion: both in the user scope. */
    double scope = insp_user_scope_begin();
    int custom = insp_fmt_custom_to_string(value);
    insp_user_scope_end(scope);
    if (scr_exc_pending()) return NULL;
    /* A program-owned conversion is String(value): the own toString, or —
     * for an own Symbol.toPrimitive (custom -1) and a class instance whose
     * class defines toString (-2) — the full ToPrimitive protocol the
     * runtime's ToString runs. */
    if (custom) {
      scope = insp_user_scope_begin();
      ScrStr *text = scr_util_to_string(value);
      insp_user_scope_end(scope);
      return insp_fmt_result(text);
    }
  }
  return insp_fmt_result(insp_fmt_object(value) ? insp_fmt_inspect(value, o, 0, 3, false)
                                                : insp_dyn_walk(value, 0, 0));
}

/* The options of the format whose layout is installed: the lowered format
 * calls run under scr_insp_layout with their options (util.format's
 * defaults, or formatWithOptions' literal ones), and the runtime
 * conversions read them from there. */
static void insp_fmt_options_from_globals(ScrInspFormatOptions *o, const char *surface) {
  scr_insp_format_defaults(o, surface);
  o->break_length = g_break_length;
  o->sorted = g_sorted;
  o->max_array_length = g_max_array_length;
  o->max_string_length = g_max_string_length;
  o->numeric_separator = g_numeric_separator;
  o->getters = g_getters;
  o->custom_inspect = g_custom_inspect;
  o->show_hidden = g_show_hidden;
  o->hidden_spec = g_hidden_spec;
  o->depth_kind = g_depth_kind;
  o->depth_number = g_depth_number;
  o->user_options = g_user_options;
  o->colors = g_colors;
}

/* util.format's %s over a checked-dynamic value, from the lowered call
 * sites (and over a record reached through its index signature). Node's
 * rule, exactly as the typed lanes apply it: a string passes verbatim, a
 * number formats by formatNumber and a bigint by formatBigInt, and an
 * object takes String(arg) when the toString it reaches is the program's
 * own, otherwise inspect at depth 0 with compact 3 and no colors. The
 * depth argument is the caller's and is not used — %s pins depth 0. */
ScrStr *scr_insp_dyn_format_s(ScrDyn *d, double depth) {
  (void)depth;
  ScrInspFormatOptions o;
  insp_fmt_options_from_globals(&o, "util.format");
  return insp_fmt_s(d, &o);
}

static ScrStr *insp_fmt_number(ScrDyn *value, int spec) {
  if (value->kind == SCR_DYN_BIGINT && spec != 'f') return scr_insp_bigint(value->v.bigint);
  if (value->kind == SCR_DYN_SYMBOL) return scr_str_new("NaN", 3);
  double number;
  if (spec == 'd') {
    if (!insp_fmt_user_number(value, &number)) return NULL;
  } else {
    ScrStr *text = insp_fmt_user_string(value);
    if (!text) return NULL;
    number = spec == 'i' ? scr_parse_int(text, 0) : scr_parse_float(text);
    scr_str_release(text);
  }
  return scr_insp_f64(number);
}

/* One formatter's conversions: %s, %j, %d/%i/%f, %O/%o and the remaining
 * arguments' inspect (depth -1: the options' depth). The loop references
 * only the table it runs, so a program links only the conversions it uses. */
typedef struct {
  ScrStr *(*s)(ScrDyn *value, const ScrInspFormatOptions *o);
  ScrStr *(*j)(const ScrDyn *value);
  ScrStr *(*number)(ScrDyn *value, int spec);
  ScrStr *(*inspect)(ScrDyn *value, const ScrInspFormatOptions *o, double depth);
} InspFmtOps;

static ScrStr *insp_format_loop(ScrDyn *const *args, size_t argc, const ScrInspFormatOptions *o,
                                const InspFmtOps *ops) {
  if (argc == 0) return scr_str_new("", 0);
  InspBuf out = {0};
  size_t a = 0;
  const char *join = "";
  if (args[0]->kind == SCR_DYN_STR) {
    const ScrStr *first = args[0]->v.str;
    if (argc == 1) return scr_str_retain((ScrStr *)first);
    const char *text = first->data;
    size_t last = 0;
    for (size_t i = 0; first->len > 0 && i < first->len - 1; i++) {
      if (text[i] != '%') continue;
      int next = (unsigned char)text[++i];
      if (a + 1 != argc) {
        ScrStr *piece = NULL;
        switch (next) {
        case 's': piece = ops->s(args[++a], o); break;
        case 'j': {
          /* JSON.stringify runs toJSON methods and getters. */
          double scope = insp_user_scope_begin();
          piece = ops->j(args[++a]);
          insp_user_scope_end(scope);
          break;
        }
        case 'd':
        case 'i':
        case 'f': piece = ops->number(args[++a], next); break;
        case 'O': piece = ops->inspect(args[++a], o, o->depth); break;
        case 'o': {
          /* inspect(arg, { ...inspectOptions, showHidden: true, depth: 4 }) */
          ScrInspFormatOptions hidden = *o;
          hidden.show_hidden = true;
          hidden.hidden_spec = true;
          piece = ops->inspect(args[++a], &hidden, 4);
          break;
        }
        case 'c':
          a += 1;
          piece = scr_str_new("", 0);
          break;
        case '%':
          ib_bytes(&out, text + last, i - last);
          last = i + 1;
          continue;
        default:
          continue;
        }
        if (!piece) {
          free(out.data);
          return NULL;
        }
        if (last != i - 1) ib_bytes(&out, text + last, i - 1 - last);
        ib_str(&out, piece);
        scr_str_release(piece);
        last = i + 1;
      } else if (next == '%') {
        ib_bytes(&out, text + last, i - last);
        last = i + 1;
      }
    }
    if (last != 0) {
      a++;
      join = " ";
      if (last < first->len) ib_bytes(&out, text + last, first->len - last);
    }
  }
  for (; a < argc; a++) {
    ib_cstr(&out, join);
    if (args[a]->kind == SCR_DYN_STR) {
      ib_str(&out, args[a]->v.str);
    } else {
      ScrStr *piece = ops->inspect(args[a], o, o->depth);
      if (!piece) {
        free(out.data);
        return NULL;
      }
      ib_str(&out, piece);
      scr_str_release(piece);
    }
    join = " ";
  }
  return insp_buf_take(&out);
}


static ScrStr *insp_fmt_inspect_full(ScrDyn *value, const ScrInspFormatOptions *o, double depth) {
  return insp_fmt_inspect(value, o, depth, o->compact, o->colors);
}

/* The conversions run with the options' numericSeparator, which format's
 * %s, %d, %i and %f and the joined arguments take (formatNumber,
 * formatBigInt); the previous value returns afterwards. */
static ScrStr *insp_format_run(ScrDyn *const *args, size_t argc, const ScrInspFormatOptions *o,
                               const InspFmtOps *ops) {
  bool saved = g_numeric_separator;
  g_numeric_separator = o->numeric_separator;
  ScrStr *out = insp_format_loop(args, argc, o, ops);
  g_numeric_separator = saved;
  return out;
}

/* The conversion tables are filled where they run: a constant table is a
 * global, and sanitized builds keep instrumented globals (and the
 * conversions they point at) through --gc-sections. */
ScrStr *scr_insp_format(ScrDyn *const *args, size_t argc, const ScrInspFormatOptions *o) {
  InspFmtOps ops;
  ops.s = insp_fmt_s;
  ops.j = scr_util_format_j;
  ops.number = insp_fmt_number;
  ops.inspect = insp_fmt_inspect_full;
  return insp_format_run(args, argc, o, &ops);
}

/* new StringDecoder(encoding) with an encoding that may not be a string:
 * Node's normalizeEncoding. Strings, undefined and null go through
 * scr_strdec_encoding. Another value matches only as an object whose
 * `length` is 3 to 9: its string, in lower case, against the names of that
 * length (slowCases converts it once). Everything else throws
 * ERR_UNKNOWN_ENCODING, formatted as Node formats it ("Unknown encoding:
 * %s"). The canonical name (+1), or NULL with the exception pending. */
ScrStr *scr_strdec_encoding_value(const ScrDyn *enc) {
  if (enc->kind == SCR_DYN_STR || enc->kind == SCR_DYN_UNDEF || enc->kind == SCR_DYN_NULL)
    return scr_strdec_encoding(enc);
  if (insp_fmt_object(enc)) {
    ScrStr *name = scr_str_new("length", 6);
    ScrDyn *key = scr_dyn_new_str(name);
    scr_str_release(name);
    ScrDyn *length = scr_dyn_reflect_get((ScrDyn *)enc, key, (ScrDyn *)enc);
    scr_dyn_release(key);
    if (!length) return NULL;
    double count = length->kind == SCR_DYN_NUM ? length->v.num : 0;
    scr_dyn_release(length);
    static const struct { int length; const char *from; const char *to; } names[] = {
      {3, "hex", "hex"},         {4, "utf8", "utf8"},           {4, "ucs2", "utf16le"},
      {5, "utf-8", "utf8"},      {5, "ascii", "ascii"},         {5, "ucs-2", "utf16le"},
      {6, "base64", "base64"},   {6, "latin1", "latin1"},       {6, "binary", "latin1"},
      {7, "utf16le", "utf16le"}, {8, "utf-16le", "utf16le"},    {9, "base64url", "base64url"},
    };
    if (count >= 3 && count <= 9 && count == (int)count) {
      ScrStr *text = scr_dyn_string_coerce_js(enc);
      if (!text) return NULL;
      const char *match = NULL;
      for (size_t i = 0; i < sizeof names / sizeof names[0] && !match; i++) {
        size_t n = strlen(names[i].from);
        if (names[i].length != (int)count || text->len != n) continue;
        bool same = true;
        for (size_t k = 0; k < n && same; k++) {
          char c = text->data[k];
          if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
          same = c == names[i].from[k];
        }
        if (same) match = names[i].to;
      }
      scr_str_release(text);
      if (match) return scr_str_new(match, strlen(match));
    }
  }
  ScrStr *format = scr_str_new("Unknown encoding: %s", 20);
  ScrDyn *args[2] = {scr_dyn_new_str(format), (ScrDyn *)enc};
  scr_str_release(format);
  ScrInspFormatOptions options;
  scr_insp_format_defaults(&options, "new StringDecoder");
  ScrStr *message = scr_insp_format(args, 2, &options);
  scr_dyn_release(args[0]);
  if (!message) return NULL;
  scr_throw_error_msg_code(SCR_ERR_TYPE, message->data, message->len, "ERR_UNKNOWN_ENCODING");
  scr_str_release(message);
  return NULL;
}

/* The formatter over arguments that are all strings, numbers, booleans,
 * null or undefined (the compiler proves it from their types): the same
 * rules for those kinds, without the checked-dynamic walk the other
 * values need. */
static ScrStr *insp_prim_to_string(const ScrDyn *v) {
  switch (v->kind) {
  case SCR_DYN_STR: return scr_str_retain(v->v.str);
  case SCR_DYN_NUM: {
    char buf[40];
    size_t n = scr_f64_to_str(v->v.num, buf);
    return scr_str_new(buf, n);
  }
  case SCR_DYN_BOOL: return v->v.b ? scr_str_new("true", 4) : scr_str_new("false", 5);
  case SCR_DYN_NULL: return scr_str_new("null", 4);
  default: return scr_str_new("undefined", 9);
  }
}

static ScrStr *insp_prim_inspect(ScrDyn *v, const ScrInspFormatOptions *o, double depth) {
  (void)o;
  (void)depth;
  if (v->kind == SCR_DYN_STR) return scr_insp_str(v->v.str);
  if (v->kind == SCR_DYN_NUM) return scr_insp_f64(v->v.num);
  return insp_prim_to_string(v);
}

static ScrStr *insp_prim_s(ScrDyn *v, const ScrInspFormatOptions *o) {
  (void)o;
  if (v->kind == SCR_DYN_NUM) return scr_insp_f64(v->v.num);
  return insp_prim_to_string(v);
}

static ScrStr *insp_prim_j(const ScrDyn *v) {
  if (v->kind == SCR_DYN_STR) {
    ScrJsonBuf b;
    scr_jb_init(&b);
    scr_jb_put_json_str(&b, v->v.str);
    return scr_jb_finish(&b);
  }
  if (v->kind == SCR_DYN_NUM && !isfinite(v->v.num)) return scr_str_new("null", 4);
  return insp_prim_to_string(v);
}

static ScrStr *insp_prim_number(ScrDyn *v, int spec) {
  double number;
  if (spec == 'd') {
    number = v->kind == SCR_DYN_NUM    ? v->v.num
             : v->kind == SCR_DYN_STR  ? scr_string_to_number(v->v.str)
             : v->kind == SCR_DYN_BOOL ? (v->v.b ? 1 : 0)
             : v->kind == SCR_DYN_NULL ? 0
                                       : NAN;
  } else {
    ScrStr *text = insp_prim_to_string(v);
    number = spec == 'i' ? scr_parse_int(text, 0) : scr_parse_float(text);
    scr_str_release(text);
  }
  return scr_insp_f64(number);
}

/* A native list of checked values (the compiled format calls) as the
 * runtime's argument pack. +1. */
static ScrDyn *insp_list_pack(ScrArr *list) {
  ScrDyn *pack = scr_dyn_new_arr();
  for (uint32_t i = 0; i < list->len; i++) scr_dyn_arr_push(pack, scr_arr_get_ref(list, i));
  return pack;
}

ScrStr *scr_insp_format_primitives(ScrArr *list) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  ScrDyn *pack = insp_list_pack(list);
  InspFmtOps ops;
  ops.s = insp_prim_s;
  ops.j = insp_prim_j;
  ops.number = insp_prim_number;
  ops.inspect = insp_prim_inspect;
  ScrStr *out = insp_format_run(pack->v.arr.items, pack->v.arr.len, &o, &ops);
  scr_dyn_release(pack);
  return out;
}

/* The arguments of a dyn array pack (+1 text, or NULL pending). */
static ScrStr *insp_fmt_pack(ScrDyn *pack, const ScrInspFormatOptions *o) {
  if (pack->kind != SCR_DYN_ARR) return scr_insp_format(NULL, 0, o);
  return scr_insp_format(pack->v.arr.items, pack->v.arr.len, o);
}

ScrStr *scr_insp_format_pack(ScrDyn *pack) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.format");
  return insp_fmt_pack(pack, &o);
}

ScrStr *scr_insp_format_pack_snapshot(ScrDyn *pack) {
  /* A console channel subscriber can keep the published array and mutate it
   * from a value's toString or inspect hook while the formatter runs; the
   * formatter reads a private copy whose elements are retained for it. */
  ScrDyn *copy = scr_dyn_new_arr();
  if (pack->kind == SCR_DYN_ARR) {
    for (size_t i = 0; i < pack->v.arr.len; i++)
      scr_dyn_arr_push(copy, scr_dyn_retain(pack->v.arr.items[i]));
  }
  ScrStr *out = scr_insp_format_pack(copy);
  scr_dyn_release(copy);
  return out;
}

ScrStr *scr_insp_format_list(ScrArr *list) {
  ScrDyn *pack = insp_list_pack(list);
  ScrStr *out = scr_insp_format_pack(pack);
  scr_dyn_release(pack);
  return out;
}

/* Whether a format string can substitute: a '%' before its last character.
 * A string without one formats as its arguments joined with spaces. */
bool scr_insp_format_specifies(ScrStr *first) {
  return first->len > 1 && memchr(first->data, '%', first->len - 1) != NULL;
}

bool scr_insp_format_specifies_dyn(ScrDyn *first) {
  return first->kind == SCR_DYN_STR && scr_insp_format_specifies(first->v.str);
}

/* One own enumerable option of an inspect options object: +1 value, a
 * borrowed undefined when absent, or NULL with the exception pending. */
static ScrDyn *insp_opt(const ScrDyn *options, const char *key, bool *present) {
  size_t len = strlen(key);
  *present = options->kind == SCR_DYN_OBJ && scr_dyn_obj_get(options, key, len) != NULL &&
             scr_dyn_obj_enumerable(options, key, len);
  if (!*present) return scr_dyn_retain(scr_dyn_undefined());
  return scr_dyn_obj_read(options, key, len);
}

/* ctx.depth from an option or inspect's third argument: a number, null
 * or undefined (no limit for null, undefined and NaN). */
static bool insp_depth_option(const ScrDyn *value, ScrInspFormatOptions *o) {
  if (value->kind == SCR_DYN_NUM) {
    o->depth = isnan(value->v.num) ? INFINITY : value->v.num;
    o->depth_kind = 0;
    o->depth_number = value->v.num;
  } else if (value->kind == SCR_DYN_NULL || value->kind == SCR_DYN_UNDEF) {
    o->depth = INFINITY;
    o->depth_kind = value->kind == SCR_DYN_NULL ? 1 : 2;
  } else {
    return false;
  }
  return true;
}

/* inspect's option keys (inspectDefaultOptions and stylize) over an
 * options object, as `inspect(value, options)` copies them. Options at
 * their defaults, depth, colors, compact (a number or false),
 * breakLength (a number), sorted (a boolean), maxArrayLength and
 * maxStringLength (a non-negative integer or null) lower; other values of
 * the known options throw the SC2020 refusal. */
/* `{ ...into, ...layer }`: the layer's own keys, snapshotted before any read
 * (Node's spread copies [[OwnPropertyKeys]] first), each read with a get (a
 * getter is program code, run in the user scope) and set on `into`. A typed
 * record spreads the view it shows untyped code. False with the exception
 * pending when a read or the view's build threw. */
static bool insp_options_spread(ScrDyn *into, const ScrDyn *layer_in) {
  ScrDyn *layer = NULL;
  if (layer_in->kind == SCR_DYN_TYPED_REF) {
    layer = insp_materialize(layer_in);
    if (!layer) return false;
  } else {
    layer = scr_dyn_retain((ScrDyn *)layer_in);
  }
  size_t count = 0;
  ScrStr **keys = insp_options_keys(layer, &count);
  bool ok = true;
  for (size_t i = 0; i < count && ok; i++) {
    /* Looked up again: a getter an earlier read ran may have deleted this
     * key, which then contributes nothing, as in Node's spread. */
    if (!scr_dyn_obj_enumerable(layer, keys[i]->data, keys[i]->len)) continue;
    double scope = insp_user_scope_begin();
    ScrDyn *value = scr_dyn_obj_read(layer, keys[i]->data, keys[i]->len);
    insp_user_scope_end(scope);
    if (!value || scr_exc_pending()) {
      scr_dyn_release(value);
      ok = false;
      break;
    }
    scr_dyn_obj_set(into, keys[i]->data, keys[i]->len, value);
  }
  insp_options_keys_release(keys, count);
  scr_dyn_release(layer);
  return ok;
}

bool scr_insp_format_read_options(const ScrDyn *options, ScrInspFormatOptions *o) {
  ScrDyn *view = NULL;
  if (options->kind == SCR_DYN_TYPED_REF) {
    view = insp_materialize(options);
    if (!view) {
      /* The view's build threw: answer as the read's failures do (done:
       * below), releasing whatever the options already hold. */
      scr_insp_format_options_release(o);
      return false;
    }
    options = view;
  }
  bool ok = false, present;
  ScrDyn *value = NULL;
#define INSP_OPT(key)                                  \
  do {                                                 \
    scr_dyn_release(value);                            \
    value = insp_opt(options, key, &present);          \
    if (!value) goto done;                             \
  } while (0)
  INSP_OPT("depth");
  if (present) {
    if (!insp_depth_option(value, o)) {
      insp_fmt_fence(o, "with a depth option that is not a number or null has no lowering");
      goto done;
    }
  }
  INSP_OPT("colors");
  if (present) o->colors = scr_dyn_truthy(value);
  INSP_OPT("showHidden");
  if (present) o->show_hidden = scr_dyn_truthy(value);
  INSP_OPT("customInspect");
  if (present) o->custom_inspect = scr_dyn_truthy(value);
  INSP_OPT("compact");
  if (present) {
    if (value->kind == SCR_DYN_NUM) o->compact = value->v.num < 0 ? 0 : value->v.num;
    else if (value->kind == SCR_DYN_BOOL) o->compact = value->v.b ? -2 : -1;
    else {
      insp_fmt_fence(o, "with this compact option has no lowering (compact must be true, false or a number)");
      goto done;
    }
  }
  INSP_OPT("breakLength");
  if (present) {
    if (value->kind != SCR_DYN_NUM) {
      insp_fmt_fence(o, "with a breakLength option that is not a number has no lowering");
      goto done;
    }
    o->break_length = value->v.num;
  }
  INSP_OPT("sorted");
  if (present) {
    if (value->kind == SCR_DYN_BOOL) {
      o->sorted = value->v.b;
      scr_dyn_release(o->sorted_comparator);
      o->sorted_comparator = NULL;
    } else if (scr_dyn_is_callable(value)) {
      o->sorted = true;
      scr_dyn_release(o->sorted_comparator);
      o->sorted_comparator = scr_dyn_retain(value);
    } else {
      insp_fmt_fence(o, "with a sorted option that is not a boolean or a comparison function has no lowering");
      goto done;
    }
  }
  INSP_OPT("maxArrayLength");
  if (present) {
    if (value->kind == SCR_DYN_NULL) {
      o->max_array_length = INFINITY;
    } else if (value->kind == SCR_DYN_NUM && value->v.num >= 0 && floor(value->v.num) == value->v.num) {
      o->max_array_length = value->v.num;
    } else {
      insp_fmt_fence(o, "with this maxArrayLength option has no lowering (maxArrayLength must be a non-negative integer or null)");
      goto done;
    }
  }
  /* Node reads ctx.getters' truthiness first and compares it to true and
   * to 'get'/'set' after: any other value keeps the labels. */
  INSP_OPT("getters");
  if (present) {
    if (value->kind == SCR_DYN_BOOL && value->v.b) o->getters = 1;
    else if (value->kind == SCR_DYN_STR && value->v.str->len == 3 &&
             (memcmp(value->v.str->data, "get", 3) == 0 || memcmp(value->v.str->data, "set", 3) == 0))
      o->getters = value->v.str->data[0] == 'g' ? 2 : 3;
    else o->getters = 0;
  }
  INSP_OPT("maxStringLength");
  if (present) {
    if (value->kind == SCR_DYN_NULL) {
      o->max_string_length = INFINITY;
    } else if (value->kind == SCR_DYN_NUM && value->v.num >= 0 &&
               floor(value->v.num) == value->v.num) {
      o->max_string_length = value->v.num;
    } else {
      insp_fmt_fence(o, "with this maxStringLength option has no lowering (maxStringLength must be a non-negative integer or null)");
      goto done;
    }
  }
  INSP_OPT("numericSeparator");
  if (present) o->numeric_separator = scr_dyn_truthy(value);
  INSP_OPT("showProxy");
  if (present && scr_dyn_truthy(value)) {
    insp_fmt_fence(o, "with the showProxy option has no lowering");
    goto done;
  }
  INSP_OPT("stylize");
  if (present && !o->colors && !insp_own_stylize(value, o->colors)) {
    scr_dyn_release(o->stylize);
    o->stylize = scr_dyn_retain(value);
  }
#undef INSP_OPT
  /* Keys inspect does not read: the custom functions receive the whole
   * options object (Node's ctx.userOptions), a typed record's view
   * included, which the options then own. */
  if (options->kind == SCR_DYN_OBJ) {
    static const char *const known[] = {
        "showHidden", "depth",    "colors",  "customInspect", "showProxy",
        "maxArrayLength", "maxStringLength", "breakLength", "compact", "sorted",
        "getters",    "numericSeparator", "stylize",
    };
    bool unknown = false;
    for (size_t i = 0; i < scr_dyn_obj_count(options) && !unknown; i++) {
      ScrDynProp ent = scr_dyn_obj_prop_at(options, i);
      if (!ent.enumerable) continue;
      bool read = false;
      for (size_t k = 0; k < sizeof known / sizeof *known && !read; k++)
        read = ent.key_len == strlen(known[k]) && memcmp(ent.key, known[k], ent.key_len) == 0;
      unknown = !read;
    }
    if (unknown) {
      if (view) {
        scr_dyn_release(o->user_options_owned);
        o->user_options_owned = scr_dyn_retain(view);
      }
      o->user_options = options;
    }
  }
  ok = true;
done:
  scr_dyn_release(value);
  scr_dyn_release(view);
  if (!ok) scr_insp_format_options_release(o);
  return ok;
}

/* Releases the function values an options read retained; every caller of
 * scr_insp_format_read_options calls it once its renders are done. */
void scr_insp_format_options_release(ScrInspFormatOptions *o) {
  scr_dyn_release(o->sorted_comparator);
  scr_dyn_release(o->stylize);
  scr_dyn_release(o->user_options_owned);
  o->sorted_comparator = NULL;
  o->stylize = NULL;
  if (o->user_options == o->user_options_owned) o->user_options = NULL;
  o->user_options_owned = NULL;
}

/* util.inspect(value[, options]) and inspect(value, showHidden, depth,
 * colors) over checked-dynamic arguments; `argc` is the call's argument
 * count. A third argument other than undefined sets the depth and a
 * fourth the colors; a boolean second argument is showHidden, and an
 * object supplies the options, which apply after the legacy arguments.
 * +1, or NULL with the exception pending. */
ScrStr *scr_insp_inspect(ScrDyn *value, ScrDyn *options, ScrDyn *depth, ScrDyn *colors,
                         double argc) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.inspect");
  if (argc >= 3 && depth->kind != SCR_DYN_UNDEF) {
    if (!insp_depth_option(depth, &o)) {
      insp_fmt_fence(&o, "with a depth argument that is not a number or null has no lowering");
      return NULL;
    }
  }
  if (argc >= 4 && colors->kind != SCR_DYN_UNDEF) o.colors = scr_dyn_truthy(colors);
  if (options->kind == SCR_DYN_BOOL) {
    o.show_hidden = options->v.b;
  } else if (options->kind == SCR_DYN_OBJ || options->kind == SCR_DYN_TYPED_REF) {
    if (!scr_insp_format_read_options(options, &o)) return NULL;
  }
  ScrStr *text = insp_fmt_inspect(value, &o, o.depth, o.compact, o.colors);
  scr_insp_format_options_release(&o);
  return text;
}

ScrDyn *scr_insp_inspect_value(ScrDyn *value, ScrDyn *options, ScrDyn *depth, ScrDyn *colors,
                               double argc) {
  ScrDyn **saved_out = g_verbatim_out;
  ScrDyn *verbatim = NULL;
  g_verbatim_out = &verbatim;
  ScrStr *text = scr_insp_inspect(value, options, depth, colors, argc);
  g_verbatim_out = saved_out;
  if (!text) {
    scr_dyn_release(verbatim);
    return NULL;
  }
  if (verbatim != NULL && (value->kind == SCR_DYN_NUM || value->kind == SCR_DYN_BOOL ||
                           value->kind == SCR_DYN_BIGINT || value->kind == SCR_DYN_SYMBOL ||
                           value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL)) {
    scr_str_release(text);
    return verbatim;
  }
  scr_dyn_release(verbatim);
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

/* console.dir(value[, options]): Node inspects with { customInspect:
 * false, ...options }, where the defaults answer every key the call does
 * not give. `argc` counts the call's arguments (the options argument is
 * undefined when argc is 1). +1, or NULL with the exception pending. */
ScrStr *scr_insp_inspect_dir(ScrDyn *value, ScrDyn *options, double argc) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "console.dir");
  o.custom_inspect = false;
  /* `{ ...options }` copies the enumerable members of an object; null,
   * undefined, arrays (numeric keys only) and primitives contribute no
   * option. */
  if (argc > 1 && (options->kind == SCR_DYN_OBJ || options->kind == SCR_DYN_TYPED_REF)) {
    if (!scr_insp_format_read_options(options, &o)) return NULL;
  }
  ScrStr *text = insp_fmt_inspect(value, &o, o.depth, o.compact, o.colors);
  scr_insp_format_options_release(&o);
  return text;
}

/* Whether the options record spells `colors` (anything but undefined):
 * Node's kGetInspectOptions applies colorMode only when it does not. */
static bool insp_console_options_has_colors(const ScrDyn *options) {
  if (options == NULL || options->kind == SCR_DYN_UNDEF || options->kind == SCR_DYN_NULL)
    return false;
  bool has = false;
  ScrDyn *view = NULL;
  if (options->kind == SCR_DYN_TYPED_REF) {
    view = insp_materialize(options);
    if (view == NULL) return false;
    options = view;
  }
  if (options->kind == SCR_DYN_OBJ) {
    /* Node reads `inspectOptions.colors` with a get: an own accessor's
     * getter runs (program code, in the user scope) and its answer decides;
     * its throw leaves false with the exception pending. */
    double scope = insp_user_scope_begin();
    ScrDyn *colors = scr_dyn_option_read(options, "colors", 6);
    insp_user_scope_end(scope);
    has = colors != NULL && colors->kind != SCR_DYN_UNDEF;
    scr_dyn_release(colors);
  }
  scr_dyn_release(view);
  return has && !scr_exc_pending();
}

/* The colorMode answer over the instance's options: 1 forces colors, 2
 * forces none, 0 leaves the options' own answer. */
static void insp_console_colors(ScrInspFormatOptions *o, int colors_mode) {
  if (colors_mode == 1) o->colors = true;
  else if (colors_mode == 2 || colors_mode == 3) o->colors = false;
}

static bool insp_console_read_options(ScrInspFormatOptions *o, ScrDyn *options) {
  if (options == NULL || options->kind == SCR_DYN_UNDEF || options->kind == SCR_DYN_NULL)
    return true;
  return scr_insp_format_read_options(options, o);
}

ScrStr *scr_insp_console_format(ScrDyn *pack, ScrDyn *inspect_options, const char *surface,
                                int colors_mode) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, surface);
  if (!insp_console_read_options(&o, inspect_options)) return NULL;
  if (!insp_console_options_has_colors(inspect_options)) {
    if (scr_exc_pending()) {
      scr_insp_format_options_release(&o);
      return NULL;
    }
    insp_console_colors(&o, colors_mode);
  }
  ScrStr *text = insp_fmt_pack(pack, &o);
  scr_insp_format_options_release(&o);
  return text;
}

ScrStr *scr_insp_console_format_argv(ScrDyn *const *args, size_t argc, ScrDyn *inspect_options,
                                     const char *surface, int colors_mode) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, surface);
  if (!insp_console_read_options(&o, inspect_options)) return NULL;
  if (!insp_console_options_has_colors(inspect_options)) {
    if (scr_exc_pending()) {
      scr_insp_format_options_release(&o);
      return NULL;
    }
    insp_console_colors(&o, colors_mode);
  }
  ScrStr *text = scr_insp_format(args, argc, &o);
  scr_insp_format_options_release(&o);
  return text;
}

ScrStr *scr_insp_console_inspect(ScrDyn *value, ScrDyn *inspect_options, ScrDyn *call_options,
                                 double argc, int colors_mode) {
  /* Node's console.dir inspects one object: `{ customInspect: false,
   * ...this[kGetInspectOptions](stream), ...options }`. kGetInspectOptions
   * reads the instance options' `colors` and, when it is undefined, sets it
   * from the color mode before the spread copies the instance's keys (Node
   * writes it onto the program's object; here it lands on the copy, in the
   * same place); with no instance options it answers `{ colors: true }` or
   * `{}`. The spread object is what inspect parses, and what a custom
   * inspect function receives as the options' pass-through. */
  ScrDyn *merged = scr_dyn_new_obj();
  scr_dyn_obj_set(merged, "customInspect", 13, scr_dyn_new_bool(false));
  bool ok = true;
  bool instance = inspect_options != NULL &&
                  (inspect_options->kind == SCR_DYN_OBJ || inspect_options->kind == SCR_DYN_TYPED_REF);
  if (instance) {
    bool has_colors = insp_console_options_has_colors(inspect_options);
    ok = !scr_exc_pending() && insp_options_spread(merged, inspect_options);
    /* 3: 'auto' over a stream that is not a terminal, whose answer is
     * undefined; the render's colors are off either way. */
    if (ok && !has_colors)
      scr_dyn_obj_set(merged, "colors", 6,
                      colors_mode == 3 ? scr_dyn_retain(scr_dyn_undefined())
                                       : scr_dyn_new_bool(colors_mode == 1));
  } else if (colors_mode == 1) {
    scr_dyn_obj_set(merged, "colors", 6, scr_dyn_new_bool(true));
  }
  if (ok && argc > 1 && call_options != NULL &&
      (call_options->kind == SCR_DYN_OBJ || call_options->kind == SCR_DYN_TYPED_REF))
    ok = insp_options_spread(merged, call_options);
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "console.dir");
  ScrStr *text = NULL;
  if (ok && scr_insp_format_read_options(merged, &o)) {
    /* The options name the spread object when it holds keys inspect does
     * not read: they own it from here. */
    if (o.user_options == merged && o.user_options_owned == NULL) o.user_options_owned = scr_dyn_retain(merged);
    text = insp_fmt_inspect(value, &o, o.depth, o.compact, o.colors);
    scr_insp_format_options_release(&o);
  }
  scr_dyn_release(merged);
  return text;
}

static ScrDyn *insp_inspect_call(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  ScrDyn *undefined = scr_dyn_undefined();
  scr_insp_nested_begin();
  ScrStr *text = scr_insp_inspect(argc > 0 ? args[0] : undefined, argc > 1 ? args[1] : undefined,
                                  argc > 2 ? args[2] : undefined, argc > 3 ? args[3] : undefined,
                                  (double)argc);
  scr_insp_nested_restore();
  if (!text) return NULL;
  ScrDyn *out = scr_dyn_new_str(text);
  scr_str_release(text);
  return out;
}

/* util.formatWithOptions(inspectOptions, ...pack): validateObject (arrays
 * pass, null and functions do not), then the options as inspect reads
 * them. */
ScrStr *scr_insp_format_with_options(ScrDyn *options, ScrDyn *pack) {
  if (options->kind != SCR_DYN_OBJ && options->kind != SCR_DYN_ARR &&
      options->kind != SCR_DYN_TYPED_REF) {
    scr_dyn_arg_type_fail("inspectOptions", "of type object", options);
    return NULL;
  }
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "util.formatWithOptions");
  if (!scr_insp_format_read_options(options, &o)) return NULL;
  ScrStr *text = insp_fmt_pack(pack, &o);
  scr_insp_format_options_release(&o);
  return text;
}

/* A showHidden render of a checked-dynamic value: the walk with the given
 * surface name (for the refusals whose hidden entries it cannot render),
 * the %o spec flag, and custom inspection off (custom < 0 keeps the
 * caller's setting, 0 disables it). */
ScrStr *scr_insp_dyn_hidden_as(ScrDyn *d, double depth, const char *surface, bool spec, int custom) {
  bool outer = g_show_hidden;
  const char *outer_surface = g_hidden_surface;
  bool outer_spec = g_hidden_spec;
  g_show_hidden = true;
  g_hidden_surface = surface;
  g_hidden_spec = spec;
  bool previous_custom = custom < 0 ? true : scr_insp_custom_inspect(custom != 0);
  size_t outer_floor = g_fail_floor;
  size_t outer_indent = g_indent; /* a fresh ctx, as insp_fmt_inspect's */
  g_fail_floor = g_nframes;
  ScrStr *out = insp_dyn_walk(d, 0, depth);
  g_fail_floor = outer_floor;
  g_indent = outer_indent;
  if (custom >= 0) scr_insp_custom_inspect(previous_custom);
  g_show_hidden = outer;
  g_hidden_surface = outer_surface;
  g_hidden_spec = outer_spec;
  return insp_boundary(out);
}

/* util.format's %o over a dyn value: util.inspect with showHidden at the
 * given depth. */
ScrStr *scr_insp_dyn_hidden(ScrDyn *d, double depth) {
  return scr_insp_dyn_hidden_as(d, depth, "util.format", true, -1);
}

/* ── console.table cells ─────────────────────────────────────────────── */

/* Node's cli_table measures each cell with getStringWidth over text that may
 * carry the color codes, so the escape sequences take no cells. */
size_t scr_insp_display_width(const char *data, size_t len) { return insp_styled_width(data, len); }

/* Node's table inspects every cell with { depth, maxArrayLength: 3,
 * breakLength: Infinity } and then the console's own inspectOptions spread
 * over those (its `{ depth, maxArrayLength: 3, breakLength: Infinity,
 * ...kGetInspectOptions(stream) }`), where depth is -1 for an object that is
 * not an array — a typed array and a Buffer count as arrays — and has more
 * than two own enumerable keys, and 0 otherwise. The table's inspect call
 * leaves custom inspection on. +1, or NULL with the exception pending. */
ScrStr *scr_insp_table_cell(ScrDyn *value, ScrDyn *inspect_options, int colors_mode) {
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "console.table");
  double depth = 0;
  ScrDyn *view = value;
  ScrDyn *view_hold = NULL;
  /* The depth rule reads the value's own keys, so walk through every proxy
   * and typed reference on the way to the object that holds them: a proxy
   * over a typed record is still the record. */
  for (;;) {
    if (view->kind == SCR_DYN_PROXY) {
      view = scr_dyn_proxy_target(view, "IsArray");
      if (view == NULL) {
        scr_dyn_release(view_hold);
        return NULL;
      }
      continue;
    }
    if (view->kind == SCR_DYN_TYPED_REF) {
      ScrDyn *materialized = insp_materialize(view);
      if (materialized == NULL) {
        scr_dyn_release(view_hold);
        return NULL;
      }
      scr_dyn_release(view_hold);
      view = view_hold = materialized;
      continue;
    }
    break;
  }
  if (view->kind == SCR_DYN_OBJ) {
    size_t own = 0;
    for (size_t i = 0; i < scr_dyn_obj_count(view); i++) {
      if (scr_dyn_obj_prop_at(view, i).enumerable) own++;
    }
    if (own > 2) depth = -1;
  }
  o.depth = depth;
  o.depth_kind = 0;
  o.depth_number = depth;
  o.max_array_length = 3;
  o.break_length = INFINITY;
  if (!insp_console_read_options(&o, inspect_options)) {
    scr_dyn_release(view_hold);
    return NULL;
  }
  if (!insp_console_options_has_colors(inspect_options)) {
    if (scr_exc_pending()) {
      scr_insp_format_options_release(&o);
      scr_dyn_release(view_hold);
      return NULL;
    }
    insp_console_colors(&o, colors_mode);
  }
  ScrStr *out = insp_fmt_inspect(value, &o, o.depth, o.compact, o.colors);
  scr_insp_format_options_release(&o);
  scr_dyn_release(view_hold);
  return out;
}
