/* Native matcher for one-byte (ASCII) subjects — included only by
 * scr_regex.c (and the standalone differential fuzz harness in
 * packages/runtime/test/regex-native-fuzz.c).
 *
 * libregexp compiles every non-sticky pattern with a `.*?` search prefix and
 * then interprets its bytecode one opcode at a time; an unanchored search
 * pays a backtrack push/pop plus ~7 dispatches for every subject position,
 * and every iteration of `x+` pushes a backtrack state. This file translates
 * the libregexp bytecode body (the bytecode stays the source of truth for
 * parsing, flags, case folding and capture numbering) into a small program
 * for ASCII subjects:
 *
 * - every single-character opcode becomes a 128-entry membership table,
 *   computed by evaluating the opcode's own predicate (lre_canonicalize,
 *   lre_is_space, the range pairs) for each ASCII code unit, so /i and /u
 *   behave exactly as the interpreter does on these subjects;
 * - quantifiers over a single character (`x*`, `x+`, `x?`, `x{n,m}` and lazy
 *   forms) become counted loops that backtrack by count; greedy loops whose
 *   continuation can never start with a character of the loop's own class
 *   are possessive (giving characters back cannot succeed);
 * - runs of single-byte literals become one memcmp;
 * - splits, gotos, saves and capture resets keep libregexp's exact
 *   backtracking order and capture undo semantics;
 * - an unanchored search starts the program only at positions whose byte can
 *   begin a match (memchr when exactly one byte can, a 16-byte SIMD scan for
 *   a small set, Horspool over a required literal run when there is one);
 * - lookarounds run their body as a nested attempt sharing the captures:
 *   a positive body's captures and undo records survive, a negative body's
 *   always unwind; a lookbehind body runs right to left and restores the
 *   outer position afterwards;
 * - a back reference copies the first participating capture (forward or
 *   backward, exact or case-folded) or matches empty when none did;
 * - a split whose branch cannot start with the current byte skips its
 *   frame, so a disjoint alternation dispatches without trying each branch.
 *
 * A pattern that can only match at position 0 (every path meets a
 * non-multiline `^` first) is searched with one attempt, here and in the
 * interpreter: see scr_re_anchor_search.
 *
 * Every libregexp opcode is translated. Subjects with non-ASCII text keep
 * the interpreter.
 */
#ifndef SCR_REGEX_NATIVE_H
#define SCR_REGEX_NATIVE_H

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "libregexp.h"
#include "libunicode.h"

#if defined(__SSE2__)
#include <emmintrin.h>
#endif

/* Thread-local scratch for the executor's capture and backtrack buffers.
 * The runtime defines RN_ATEXIT before including this header so a worker
 * thread releases its buffers when its context ends; the standalone fuzz
 * harness lets the process own them. */
#ifndef RN_TL
#if defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L && !defined(__STDC_NO_THREADS__)
#define RN_TL _Thread_local
#else
#define RN_TL
#endif
#endif
#ifndef RN_ATEXIT
#define RN_ATEXIT(fn) ((void)0)
#endif

/* libregexp's opcode numbering and bytecode header (pinned vendored
 * version; any opcode outside the translated subset is rejected). */
enum {
#define DEF(id, size) SCR_REOP_##id,
#include "libregexp-opcode.h"
#undef DEF
  SCR_REOP_COUNT
};
static const uint8_t scr_reop_size[SCR_REOP_COUNT] = {
#define DEF(id, size) size,
#include "libregexp-opcode.h"
#undef DEF
};
#define SCR_RE_HEADER_LEN 8

/* Translation runs once per pattern: optimize it for size. */
#if defined(__clang__)
#define RN_ONCE __attribute__((minsize))
#else
#define RN_ONCE
#endif

enum {
  RN_CLASS,      /* one byte in tab */
  RN_STR,        /* n literal bytes at str */
  RN_LOOP,       /* tab repeated [min, max] times */
  RN_SAVE,       /* capture slot a = position */
  RN_RESET,      /* capture slots a..b = unset */
  RN_SPLIT_NEXT, /* continue; alternative at target */
  RN_SPLIT_GOTO, /* jump to target; alternative is the next op */
  RN_GOTO,
  RN_BOL,
  RN_BOL_M,
  RN_EOL,
  RN_EOL_M,
  RN_WORDB,
  RN_NWORDB,
  RN_MATCH,
  RN_SETPOS,   /* register slot a = position */
  RN_CHECKADV, /* fail when register slot a == position */
  RN_SETI32,   /* register slot a = b */
  RN_LOOPCNT,  /* --slot a; jump to target unless it reached 0 */
  RN_LOOPSPLIT, /* --slot a; loop while > b, then split (chk: empty check) */
  RN_PREV,       /* step back one character */
  RN_LOOKAHEAD,  /* run at a, continue at b, keep its captures on success */
  RN_NEG_LOOKAHEAD, /* run at a, continue at b, undo its captures either way */
  RN_LOOKAHEAD_MATCH, /* end of a lookahead body */
  RN_NEG_LOOKAHEAD_MATCH,
  RN_BACKREF,      /* copy group(s) at str, a of them, forward, exact */
  RN_BACKREF_I,    /* ... case-insensitive */
  RN_BACKREF_BACK,
  RN_BACKREF_BACK_I,
};

typedef struct {
  uint8_t op;
  uint8_t greedy;
  uint8_t possessive;
  uint8_t chk;
  int a, b; /* LOOP: min, max; SAVE: slot; RESET: first/last slot; STR: length;
               LOOKAHEAD: body op, continuation op; BACKREF: group count */
  int target;
  const uint8_t *tab; /* CLASS/LOOP: 128-entry table */
  const uint8_t *str; /* STR bytes, or BACKREF's group list */
  /* First-byte set of the branch a split would take on backtracking, when
   * the branch consumes and no path through it can match empty. A split
   * whose alternative cannot start with the current byte skips its frame,
   * and SPLIT_GOTO jumps straight to the alternative. */
  uint64_t alt_lo, alt_hi;
  bool alt_known;
  bool backward; /* inside a lookbehind body, which runs right to left */
} RnOp;

typedef struct ScrReNative {
  RnOp *ops;
  int nops;
  uint8_t *tabs; /* backing store for every table and literal run */
  int ncap;      /* capture pairs, including the whole match */
  int nslots;    /* 2 * ncap capture slots, then the loop registers */
  bool sticky;    /* one attempt at the start index: /y, or scr_re_anchor_search */
  bool first_any; /* the program may match without consuming a first byte */
  bool first_bol; /* some path is anchored at position 0 */
  int first_byte; /* the only byte that can start a match, or -1 */
  uint8_t first[128];
  uint8_t first_list[8]; /* the set's members when it has at most 8 */
  int first_count;
  /* A literal run every match starts with (after leading zero-width
   * instructions), for Horspool skipping, or NULL. */
  const uint8_t *lit_prefix;
  int lit_len;
  /* A literal run can be longer than 65535 bytes; the shift is the run's
   * length, so it must not truncate to zero (which would stop the search
   * from advancing). */
  uint32_t bmh_shift[256];
  /* scr_regex.c: the ScrStr text of a pattern that matches only itself,
   * or NULL. Owned by the matcher; released before scr_re_native_free. */
  void *lit;
} ScrReNative;

static uint32_t rn_u16(const uint8_t *p) {
  uint16_t v;
  memcpy(&v, p, sizeof v);
  return v;
}

static uint32_t rn_u32(const uint8_t *p) {
  uint32_t v;
  memcpy(&v, p, sizeof v);
  return v;
}

static bool rn_single_char_op(int opcode) {
  switch (opcode) {
    case SCR_REOP_char: case SCR_REOP_char_i: case SCR_REOP_char32: case SCR_REOP_char32_i:
    case SCR_REOP_dot: case SCR_REOP_any: case SCR_REOP_space: case SCR_REOP_not_space:
    case SCR_REOP_range: case SCR_REOP_range_i: case SCR_REOP_range32: case SCR_REOP_range32_i:
      return true;
    default:
      return false;
  }
}

/* The interpreter's own predicate for one ASCII code unit (see
 * lre_exec_backtrack's char/range/dot/space cases). */
RN_ONCE static bool rn_char_matches(const uint8_t *ins, uint32_t c, bool unicode) {
  int opcode = ins[0];
  switch (opcode) {
    case SCR_REOP_char: return c == rn_u16(ins + 1);
    case SCR_REOP_char_i: return (uint32_t)lre_canonicalize(c, unicode) == rn_u16(ins + 1);
    case SCR_REOP_char32: return c == rn_u32(ins + 1);
    case SCR_REOP_char32_i: return (uint32_t)lre_canonicalize(c, unicode) == rn_u32(ins + 1);
    case SCR_REOP_dot: return c != '\n' && c != '\r';
    case SCR_REOP_any: return true;
    case SCR_REOP_space: return lre_is_space(c) != 0;
    case SCR_REOP_not_space: return lre_is_space(c) == 0;
    case SCR_REOP_range:
    case SCR_REOP_range_i: {
      uint32_t cc = opcode == SCR_REOP_range_i ? (uint32_t)lre_canonicalize(c, unicode) : c;
      int n = (int)rn_u16(ins + 1);
      for (int i = 0; i < n; i++) {
        if (cc >= rn_u16(ins + 3 + 4 * i) && cc <= rn_u16(ins + 3 + 4 * i + 2)) return true;
      }
      return false;
    }
    case SCR_REOP_range32:
    case SCR_REOP_range32_i: {
      uint32_t cc = opcode == SCR_REOP_range32_i ? (uint32_t)lre_canonicalize(c, unicode) : c;
      int n = (int)rn_u16(ins + 1);
      for (int i = 0; i < n; i++) {
        if (cc >= rn_u32(ins + 3 + 8 * i) && cc <= rn_u32(ins + 3 + 8 * i + 4)) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

RN_ONCE static int rn_ins_len(const uint8_t *p, const uint8_t *end) {
  int opcode = p[0];
  if (opcode <= 0 || opcode >= SCR_REOP_COUNT) return -1;
  int len = scr_reop_size[opcode];
  if (opcode == SCR_REOP_range || opcode == SCR_REOP_range_i) {
    if (end - p < 3) return -1;
    len += (int)rn_u16(p + 1) * 4;
  } else if (opcode == SCR_REOP_range32 || opcode == SCR_REOP_range32_i) {
    if (end - p < 3) return -1;
    len += (int)rn_u16(p + 1) * 8;
  } else if (opcode >= SCR_REOP_back_reference && opcode <= SCR_REOP_backward_back_reference_i) {
    if (end - p < 2) return -1;
    len += p[1];
  }
  if (len > end - p) return -1;
  return len;
}

/* Absolute body offset of a 5-byte jump's target (offset relative to the
 * end of the instruction, as lre_exec_backtrack reads it). */
static int rn_jump(const uint8_t *body, int off) {
  return off + 5 + (int32_t)rn_u32(body + off + 1);
}

/* Target of a counted loop: `loop r, rel32` jumps from off+6,
 * `loop_split r, limit, rel32` from off+10. */
static int rn_loop_jump(const uint8_t *body, int off) {
  if (body[off] == SCR_REOP_loop) return off + 6 + (int32_t)rn_u32(body + off + 2);
  return off + 10 + (int32_t)rn_u32(body + off + 6);
}

/* The search prefix of every non-sticky pattern: `split_goto_first +6; any;
 * goto -11`, which tries the body at each position in turn. */
enum { RN_SEARCH_PREFIX_LEN = 11 };
static bool rn_search_prefix(const uint8_t *body, int blen) {
  return blen >= RN_SEARCH_PREFIX_LEN && body[0] == SCR_REOP_split_goto_first &&
         rn_u32(body + 1) == 6 && body[5] == SCR_REOP_any && body[6] == SCR_REOP_goto &&
         (int32_t)rn_u32(body + 7) == -RN_SEARCH_PREFIX_LEN;
}

/* Whether the pattern can match only at subject position 0: every path
 * through the body meets a non-multiline `^` before it consumes a character
 * or reaches the match. The search prefix of such a pattern retries a body
 * that fails at once at every other position, so a miss costs time linear
 * in the subject for nothing.
 *
 * The walk follows the bytecode from the body's first instruction through
 * every instruction that leaves the position where it is: saves and
 * register writes, the other zero-width assertions, both sides of every
 * split and loop, and the continuation of a lookaround (its body is not
 * read: a `^` inside one proves nothing about a negative lookaround, and
 * skipping it only loses an anchor). A path that reaches `line_start` is
 * anchored. Anything else (an instruction that consumes, a back reference,
 * the match, an unknown or malformed instruction) makes the pattern
 * unanchored. Every instruction is visited once, and split targets go on
 * `work`, not the C stack. */
RN_ONCE static bool rn_anchored(const uint8_t *body, int blen, int start) {
  const uint8_t *end = body + blen;
  uint8_t *seen = calloc((size_t)blen + 1, 1);
  int *work = malloc(((size_t)blen + 1) * sizeof *work);
  bool anchored = seen != NULL && work != NULL && start < blen;
  int top = 0;
  if (anchored) {
    seen[start] = 1;
    work[top++] = start;
  }
  while (anchored && top > 0) {
    int off = work[--top];
    for (;;) {
      int len = rn_ins_len(body + off, end);
      if (len < 0) {
        anchored = false;
        break;
      }
      int next = off + len, target = -1;
      bool reached = false;
      switch (body[off]) {
        case SCR_REOP_line_start:
          reached = true;
          break;
        case SCR_REOP_save_start: case SCR_REOP_save_end: case SCR_REOP_save_reset:
        case SCR_REOP_set_i32: case SCR_REOP_set_char_pos: case SCR_REOP_check_advance:
        case SCR_REOP_line_start_m: case SCR_REOP_line_end: case SCR_REOP_line_end_m:
        case SCR_REOP_word_boundary: case SCR_REOP_word_boundary_i:
        case SCR_REOP_not_word_boundary: case SCR_REOP_not_word_boundary_i:
          break;
        case SCR_REOP_goto:
        case SCR_REOP_lookahead:
        case SCR_REOP_negative_lookahead:
          next = rn_jump(body, off);
          break;
        case SCR_REOP_split_goto_first:
        case SCR_REOP_split_next_first:
          target = rn_jump(body, off);
          break;
        case SCR_REOP_loop:
        case SCR_REOP_loop_split_goto_first:
        case SCR_REOP_loop_split_next_first:
        case SCR_REOP_loop_check_adv_split_goto_first:
        case SCR_REOP_loop_check_adv_split_next_first:
          target = rn_loop_jump(body, off);
          break;
        default:
          anchored = false;
          break;
      }
      if (reached || !anchored) break;
      if (next < start || next >= blen || (target >= 0 && (target < start || target >= blen))) {
        anchored = false;
        break;
      }
      if (target >= 0 && !seen[target]) {
        seen[target] = 1;
        work[top++] = target;
      }
      if (seen[next]) break;
      seen[next] = 1;
      off = next;
    }
  }
  free(seen);
  free(work);
  return anchored;
}

/* First-byte analysis of one op: which bytes can be its first consumed
 * character (`lo` holds bytes 0-63, `hi` bytes 64-127), whether a path
 * through it reaches the match without consuming (`any`), and whether it is
 * anchored at position 0 (`bol`) or checks the current position
 * (`positional`). */
typedef struct {
  uint64_t lo, hi;
  bool any, bol, positional;
} RnFirst;

/* The bytes op i itself contributes, before its successors' sets. */
RN_ONCE static void rn_first_local(const RnOp *op, RnFirst *f) {
  memset(f, 0, sizeof *f);
  switch (op->op) {
    case RN_CLASS:
    case RN_LOOP:
      for (int c = 0; c < 128; c++) {
        if (!op->tab[c]) continue;
        if (c < 64) f->lo |= UINT64_C(1) << c;
        else f->hi |= UINT64_C(1) << (c - 64);
      }
      break;
    case RN_STR:
      if (op->str[0] < 64) f->lo |= UINT64_C(1) << op->str[0];
      else f->hi |= UINT64_C(1) << (op->str[0] - 64);
      break;
    case RN_BOL:
      f->bol = true;
      f->positional = true;
      break;
    case RN_EOL:
    case RN_BOL_M:
    case RN_EOL_M:
    case RN_WORDB:
    case RN_NWORDB:
    case RN_CHECKADV:
      /* Zero-width: the position is restricted but nothing is consumed. */
      f->positional = true;
      break;
    case RN_LOOKAHEAD:
    case RN_NEG_LOOKAHEAD:
      /* Zero-width: the body constrains the position but consumes nothing
       * in the outer stream. A loop before one cannot be possessive,
       * because giving characters back changes the position the lookahead
       * evaluates. */
      f->positional = true;
      break;
    case RN_MATCH:
    /* Reaching a lookahead body's end completes it without consuming: a
     * branch that jumps here can match empty. */
    case RN_LOOKAHEAD_MATCH:
    case RN_NEG_LOOKAHEAD_MATCH:
    case RN_BACKREF:
    case RN_BACKREF_I:
    case RN_BACKREF_BACK:
    case RN_BACKREF_BACK_I:
      /* Any byte, or nothing at all (an unset group). */
      f->any = true;
      break;
    default: /* SAVE, RESET, SETPOS, SETI32, PREV: transparent */
      break;
  }
}

/* The positions whose sets op i adds to its own. A consuming op, the match
 * and a back reference add none: the walk stops there. */
RN_ONCE static int rn_first_succs(const RnOp *op, int i, int out[2]) {
  switch (op->op) {
    case RN_CLASS:
    case RN_STR:
    case RN_MATCH:
    case RN_LOOKAHEAD_MATCH:
    case RN_NEG_LOOKAHEAD_MATCH:
    case RN_BOL:
    case RN_BACKREF:
    case RN_BACKREF_I:
    case RN_BACKREF_BACK:
    case RN_BACKREF_BACK_I:
      return 0;
    case RN_LOOP:
      /* min > 0 consumes a character of the class before anything else. */
      if (op->a > 0) return 0;
      out[0] = i + 1;
      return 1;
    case RN_GOTO:
      out[0] = op->target;
      return 1;
    case RN_LOOKAHEAD:
    case RN_NEG_LOOKAHEAD:
      /* The body is not read; execution continues after the lookaround. */
      out[0] = op->b;
      return 1;
    case RN_SPLIT_NEXT:
    case RN_SPLIT_GOTO:
    case RN_LOOPCNT:
    case RN_LOOPSPLIT:
      out[0] = op->target;
      out[1] = i + 1;
      return 2;
    default:
      out[0] = i + 1;
      return 1;
  }
}

#ifdef SCR_REGEX_TEST_HOOKS
/* Counts the edge relaxations rn_first_all performs, so a test can assert the
 * whole-program FIRST analysis is linear in the bytecode size instead of
 * timing it. Defined once by the translation unit that includes this header
 * (scr_regex.c) and read by the test through its extern declaration. */
long scr_first_work_hook;
#endif

/* Fills `out` (nops + 1 entries; the last stays the empty set, for a
 * successor that leaves the program) with every op's first-byte set: the
 * union of its own contribution and its successors' sets, taken to the least
 * fixpoint because splits and loops jump backwards.
 *
 * Computing it once for the whole program instead of per query is what keeps
 * construction linear: a flat sequence of optional multi-character groups
 * makes every split's alternative the rest of the body, so a fresh walk per
 * split cost time quadratic in the bytecode size. Here an op is re-examined
 * only when a successor's set gained something, and a set has 128 bits and
 * three flags to gain, so each edge is relaxed at most that many times. */
RN_ONCE static bool rn_first_all(const ScrReNative *p, RnFirst *out) {
  int n = p->nops;
  int *beg = calloc((size_t)n + 2, sizeof *beg);  /* predecessor slices */
  int *pos = malloc(((size_t)n + 1) * sizeof *pos);
  int *pred = malloc(((size_t)n + 1) * 2 * sizeof *pred);
  int *queue = malloc(((size_t)n + 1) * sizeof *queue);
  uint8_t *queued = calloc((size_t)n + 1, 1);
  if (!beg || !pos || !pred || !queue || !queued) {
    free(beg);
    free(pos);
    free(pred);
    free(queue);
    free(queued);
    return false;
  }
  for (int i = 0; i < n; i++) {
    int s[2], k = rn_first_succs(&p->ops[i], i, s);
    rn_first_local(&p->ops[i], &out[i]);
    for (int e = 0; e < k; e++)
      if (s[e] >= 0 && s[e] < n) beg[s[e] + 1]++;
  }
  for (int i = 0; i < n; i++) beg[i + 1] += beg[i];
  memcpy(pos, beg, ((size_t)n + 1) * sizeof *pos);
  for (int i = 0; i < n; i++) {
    int s[2], k = rn_first_succs(&p->ops[i], i, s);
    for (int e = 0; e < k; e++)
      if (s[e] >= 0 && s[e] < n) pred[pos[s[e]]++] = i;
  }
  /* Relax every edge backwards, propagating a set to its predecessors when it
   * grew. Each entry is queued at most once at a time, so n slots suffice. */
  int top = 0;
  for (int i = 0; i < n; i++) {
    queue[top++] = i;
    queued[i] = 1;
  }
  while (top > 0) {
    int j = queue[--top];
    queued[j] = 0;
    for (int k = beg[j]; k < beg[j + 1]; k++) {
#ifdef SCR_REGEX_TEST_HOOKS
      scr_first_work_hook++;
#endif
      int i = pred[k];
      RnFirst merged = out[i];
      merged.lo |= out[j].lo;
      merged.hi |= out[j].hi;
      merged.any |= out[j].any;
      merged.bol |= out[j].bol;
      merged.positional |= out[j].positional;
      if (merged.lo == out[i].lo && merged.hi == out[i].hi && merged.any == out[i].any &&
          merged.bol == out[i].bol && merged.positional == out[i].positional)
        continue;
      out[i] = merged;
      if (!queued[i]) {
        queued[i] = 1;
        queue[top++] = i;
      }
    }
  }
  free(beg);
  free(pos);
  free(pred);
  free(queue);
  free(queued);
  return true;
}

/* Whether byte `c` is in `f`'s set. */
static bool rn_first_has(const RnFirst *f, int c) {
  return c < 64 ? (f->lo >> c) & 1u : (f->hi >> (c - 64)) & 1u;
}

RN_ONCE static void scr_re_native_free(ScrReNative *p) {
  if (!p) return;
  free(p->ops);
  free(p->tabs);
  free(p);
}

/* Translate libregexp bytecode into a program for one-byte subjects, or
 * NULL when the bytecode is malformed or allocation fails (callers keep
 * lre_exec). */
RN_ONCE static ScrReNative *scr_re_native_build(const uint8_t *bc) {
  int flags = (int)rn_u16(bc);
  bool unicode = (flags & (LRE_FLAG_UNICODE | LRE_FLAG_UNICODE_SETS)) != 0;
  int blen = (int)rn_u32(bc + 4);
  const uint8_t *body = bc + SCR_RE_HEADER_LEN;
  const uint8_t *end = body + blen;
  int start = 0;
  if (!(flags & LRE_FLAG_STICKY)) {
    if (!rn_search_prefix(body, blen)) return NULL;
    start = RN_SEARCH_PREFIX_LEN;
  }

  /* Decode instruction boundaries. */
  int cap = 16, n = 0;
  int *offs = malloc((size_t)cap * sizeof *offs);
  int *map = malloc(((size_t)blen + 1) * sizeof *map);
  if (!offs || !map) goto fail_alloc;
  for (int k = 0; k <= blen; k++) map[k] = -1;
  for (int off = start; off < blen;) {
    int len = rn_ins_len(body + off, end);
    if (len < 0) goto fail_alloc;
    if (n + 1 >= cap) {
      cap *= 2;
      int *grown = realloc(offs, (size_t)cap * sizeof *offs);
      if (!grown) goto fail_alloc;
      offs = grown;
    }
    offs[n++] = off;
    off += len;
  }
  offs[n] = blen;

  ScrReNative *p = calloc(1, sizeof *p);
  if (!p) goto fail_alloc;
  p->ncap = bc[2];
  p->nslots = 2 * bc[2] + bc[3];
  p->sticky = (flags & LRE_FLAG_STICKY) != 0;
  p->ops = calloc((size_t)n + 1, sizeof *p->ops);
  /* Upper bound: one 128-byte table per instruction plus the literal run,
   * or a back reference's list of up to 255 group numbers. */
  p->tabs = malloc((size_t)n * 384 + 1);
  int *open = malloc(((size_t)n + 1) * sizeof *open);
  uint8_t *open_back = calloc((size_t)n + 1, 1);
  /* The fail label releases both lookaround stacks it allocated; freeing
   * them here too would release them twice. */
  if (!p->ops || !p->tabs || !open || !open_back) goto fail;
  int open_top = 0;
  size_t tab_used = 0;

  /* Jump-target offsets, resolved after emission. Interior instructions of a
   * fused construct must never be targets: map[] marks them -2. */
  for (int k = 0; k < n;) {
    int off = offs[k];
    const uint8_t *ins = body + off;
    int opcode = ins[0];
    RnOp *op = &p->ops[p->nops];
    memset(op, 0, sizeof *op);
    int used = 1;
#define RN_OP_AT(j) (k + (j) < n ? body[offs[k + (j)]] : -1)
    if (rn_single_char_op(opcode)) {
      int next = RN_OP_AT(1);
      if ((next == SCR_REOP_split_goto_first || next == SCR_REOP_split_next_first) &&
          rn_jump(body, offs[k + 1]) == off) {
        /* x; split -> x  ==  x+ (goto_first loops first: greedy) */
        op->op = RN_LOOP;
        op->a = 1;
        op->b = INT32_MAX;
        op->greedy = next == SCR_REOP_split_goto_first;
        used = 2;
      } else {
        op->op = RN_CLASS;
      }
      uint8_t *tab = p->tabs + tab_used;
      for (uint32_t c = 0; c < 128; c++) tab[c] = rn_char_matches(ins, c, unicode);
      tab_used += 128;
      op->tab = tab;
    } else if ((opcode == SCR_REOP_split_goto_first || opcode == SCR_REOP_split_next_first) &&
               k + 2 < n && rn_single_char_op(RN_OP_AT(1)) && RN_OP_AT(2) == SCR_REOP_goto &&
               rn_jump(body, off) == offs[k + 3] && rn_jump(body, offs[k + 2]) == off) {
      /* split -> end; x; goto split  ==  x* (next_first enters: greedy) */
      op->op = RN_LOOP;
      op->a = 0;
      op->b = INT32_MAX;
      op->greedy = opcode == SCR_REOP_split_next_first;
      used = 3;
    } else if ((opcode == SCR_REOP_split_goto_first || opcode == SCR_REOP_split_next_first) &&
               k + 1 < n && rn_single_char_op(RN_OP_AT(1)) && rn_jump(body, off) == offs[k + 2]) {
      /* split -> end; x  ==  x? */
      op->op = RN_LOOP;
      op->a = 0;
      op->b = 1;
      op->greedy = opcode == SCR_REOP_split_next_first;
      used = 2;
    } else if (opcode == SCR_REOP_set_i32 && k + 2 < n && rn_single_char_op(RN_OP_AT(1)) &&
               (RN_OP_AT(2) == SCR_REOP_loop || RN_OP_AT(2) == SCR_REOP_loop_split_goto_first ||
                RN_OP_AT(2) == SCR_REOP_loop_split_next_first) &&
               body[offs[k + 2] + 1] == ins[1] && rn_loop_jump(body, offs[k + 2]) == offs[k + 1]) {
      /* set_i32 r N; x; loop r -> x  ==  x{N}
       * set_i32 r N; x; loop_split r L -> x  ==  x{max(1,N-L),N}: the
       * counter drops after each x and loops unconditionally while it
       * exceeds L. (x{0,N} wraps this in a skip split with L == N.) */
      int count = (int32_t)rn_u32(ins + 2);
      const uint8_t *lp = body + offs[k + 2];
      if (count <= 0) goto fail;
      op->op = RN_LOOP;
      op->b = count;
      if (lp[0] == SCR_REOP_loop) {
        op->a = count;
        op->greedy = 1;
      } else {
        int limit = (int32_t)rn_u32(lp + 2);
        if (limit < 0 || limit > count) goto fail;
        op->a = count - limit > 1 ? count - limit : 1;
        op->greedy = lp[0] == SCR_REOP_loop_split_goto_first;
      }
      used = 3;
    } else {
      used = 1;
      switch (opcode) {
        case SCR_REOP_save_start:
        case SCR_REOP_save_end:
          if (ins[1] >= p->ncap) goto fail;
          op->op = RN_SAVE;
          op->a = 2 * ins[1] + (opcode == SCR_REOP_save_end);
          break;
        case SCR_REOP_save_reset:
          if (ins[2] >= p->ncap || ins[1] > ins[2]) goto fail;
          op->op = RN_RESET;
          op->a = 2 * ins[1];
          op->b = 2 * ins[2] + 1;
          break;
        case SCR_REOP_split_goto_first:
          op->op = RN_SPLIT_GOTO;
          op->target = rn_jump(body, off);
          break;
        case SCR_REOP_split_next_first:
          op->op = RN_SPLIT_NEXT;
          op->target = rn_jump(body, off);
          break;
        case SCR_REOP_goto:
          op->op = RN_GOTO;
          op->target = rn_jump(body, off);
          break;
        case SCR_REOP_line_start: op->op = RN_BOL; break;
        case SCR_REOP_line_start_m: op->op = RN_BOL_M; break;
        case SCR_REOP_line_end: op->op = RN_EOL; break;
        case SCR_REOP_line_end_m: op->op = RN_EOL_M; break;
        /* the _i forms differ only for U+017F and U+212A */
        case SCR_REOP_word_boundary:
        case SCR_REOP_word_boundary_i: op->op = RN_WORDB; break;
        case SCR_REOP_not_word_boundary:
        case SCR_REOP_not_word_boundary_i: op->op = RN_NWORDB; break;
        case SCR_REOP_match: op->op = RN_MATCH; break;
        case SCR_REOP_set_char_pos:
        case SCR_REOP_check_advance:
          if (2 * p->ncap + ins[1] >= p->nslots) goto fail;
          op->op = opcode == SCR_REOP_set_char_pos ? RN_SETPOS : RN_CHECKADV;
          op->a = 2 * p->ncap + ins[1];
          break;
        case SCR_REOP_set_i32:
          if (2 * p->ncap + ins[1] >= p->nslots || (int32_t)rn_u32(ins + 2) < 0) goto fail;
          op->op = RN_SETI32;
          op->a = 2 * p->ncap + ins[1];
          op->b = (int32_t)rn_u32(ins + 2);
          break;
        case SCR_REOP_loop:
          if (2 * p->ncap + ins[1] >= p->nslots) goto fail;
          op->op = RN_LOOPCNT;
          op->a = 2 * p->ncap + ins[1];
          op->target = rn_loop_jump(body, off);
          break;
        case SCR_REOP_lookahead:
        case SCR_REOP_negative_lookahead:
          /* The body follows the instruction; the operand is the
           * continuation after the matching lookahead_match. */
          op->op = opcode == SCR_REOP_lookahead ? RN_LOOKAHEAD : RN_NEG_LOOKAHEAD;
          op->a = off + 5;
          op->b = rn_jump(body, off);
          if (open_top >= n) goto fail;
          open[open_top++] = p->nops;
          break;
        case SCR_REOP_lookahead_match:
        case SCR_REOP_negative_lookahead_match:
          if (open_top == 0) goto fail;
          {
            int opener = open[--open_top];
            if (open_back[open_top]) {
              /* A prev inside makes this a lookbehind body: its first
               * forward byte analysis does not describe a position. */
              for (int j = opener + 1; j <= p->nops; j++) p->ops[j].backward = true;
            }
            open_back[open_top] = 0;
          }
          op->op = opcode == SCR_REOP_lookahead_match ? RN_LOOKAHEAD_MATCH : RN_NEG_LOOKAHEAD_MATCH;
          break;
        case SCR_REOP_prev:
          op->op = RN_PREV;
          if (open_top > 0) open_back[open_top - 1] = 1;
          break;
        case SCR_REOP_back_reference:
        case SCR_REOP_back_reference_i:
        case SCR_REOP_backward_back_reference:
        case SCR_REOP_backward_back_reference_i: {
          int count = ins[1];
          uint8_t *groups = p->tabs + tab_used;
          memcpy(groups, ins + 2, (size_t)count);
          tab_used += (size_t)count;
          op->op = opcode == SCR_REOP_back_reference     ? RN_BACKREF
                   : opcode == SCR_REOP_back_reference_i ? RN_BACKREF_I
                   : opcode == SCR_REOP_backward_back_reference ? RN_BACKREF_BACK
                                                                 : RN_BACKREF_BACK_I;
          op->a = count;
          op->str = groups;
          break;
        }
        case SCR_REOP_loop_split_goto_first:
        case SCR_REOP_loop_split_next_first:
        case SCR_REOP_loop_check_adv_split_goto_first:
        case SCR_REOP_loop_check_adv_split_next_first:
          op->chk = opcode == SCR_REOP_loop_check_adv_split_goto_first ||
                    opcode == SCR_REOP_loop_check_adv_split_next_first;
          /* the empty check reads the register after the counter */
          if (2 * p->ncap + ins[1] + op->chk >= p->nslots) goto fail;
          op->op = RN_LOOPSPLIT;
          op->a = 2 * p->ncap + ins[1];
          op->b = (int32_t)rn_u32(ins + 2);
          op->greedy = opcode == SCR_REOP_loop_split_goto_first ||
                       opcode == SCR_REOP_loop_check_adv_split_goto_first;
          op->target = rn_loop_jump(body, off);
          break;
        default:
          goto fail;
      }
    }
    if (op->op == RN_LOOP && op->tab == NULL) {
      /* fused forms whose character op is second */
      const uint8_t *x = body + offs[k + 1];
      uint8_t *tab = p->tabs + tab_used;
      for (uint32_t c = 0; c < 128; c++) tab[c] = rn_char_matches(x, c, unicode);
      tab_used += 128;
      op->tab = tab;
    }
    map[off] = p->nops;
    for (int j = 1; j < used; j++) map[offs[k + j]] = -2;
    p->nops++;
    k += used;
#undef RN_OP_AT
  }
  map[blen] = -1;

  if (open_top != 0) goto fail;

  /* Resolve jump targets. */
  for (int i = 0; i < p->nops; i++) {
    RnOp *op = &p->ops[i];
    if (op->op == RN_GOTO || op->op == RN_SPLIT_NEXT || op->op == RN_SPLIT_GOTO ||
        op->op == RN_LOOPCNT || op->op == RN_LOOPSPLIT) {
      if (op->target < 0 || op->target >= blen || map[op->target] < 0) goto fail;
      op->target = map[op->target];
    } else if (op->op == RN_LOOKAHEAD || op->op == RN_NEG_LOOKAHEAD) {
      if (op->a < 0 || op->a >= blen || map[op->a] < 0) goto fail;
      if (op->b < 0 || op->b >= blen || map[op->b] < 0) goto fail;
      op->a = map[op->a];
      op->b = map[op->b];
    }
  }

  /* Fuse runs of single-byte literals (CLASS with one member) that no jump
   * enters into RN_STR. */
  {
    uint8_t *targeted = calloc((size_t)p->nops + 1, 1);
    if (!targeted) goto fail;
    for (int i = 0; i < p->nops; i++) {
      RnOp *op = &p->ops[i];
      if (op->op == RN_GOTO || op->op == RN_SPLIT_NEXT || op->op == RN_SPLIT_GOTO ||
          op->op == RN_LOOPCNT || op->op == RN_LOOPSPLIT)
        targeted[op->target] = 1;
      else if (op->op == RN_LOOKAHEAD || op->op == RN_NEG_LOOKAHEAD) {
        targeted[op->a] = 1;
        targeted[op->b] = 1;
      }
    }
    int *remap = malloc(((size_t)p->nops + 1) * sizeof *remap);
    if (!remap) {
      free(targeted);
      goto fail;
    }
    int out = 0;
    for (int i = 0; i < p->nops;) {
      int run = 0;
      if (p->ops[i].op == RN_CLASS) {
        for (int j = i; j < p->nops && p->ops[j].op == RN_CLASS && (j == i || !targeted[j]); j++) {
          int count = 0;
          for (int c = 0; c < 128; c++) count += p->ops[j].tab[c];
          if (count != 1) break;
          run++;
        }
      }
      remap[i] = out;
      if (run >= 2) {
        uint8_t *bytes = p->tabs + tab_used;
        for (int j = 0; j < run; j++) {
          for (int c = 0; c < 128; c++) {
            if (p->ops[i + j].tab[c]) bytes[j] = (uint8_t)c;
          }
          if (j > 0) remap[i + j] = -1;
        }
        tab_used += (size_t)run;
        RnOp fused = {0};
        fused.op = RN_STR;
        fused.a = run;
        fused.str = bytes;
        p->ops[out++] = fused;
        i += run;
      } else {
        p->ops[out++] = p->ops[i];
        i++;
      }
    }
    remap[p->nops] = out;
    for (int i = 0; i < out; i++) {
      RnOp *op = &p->ops[i];
      if (op->op == RN_GOTO || op->op == RN_SPLIT_NEXT || op->op == RN_SPLIT_GOTO ||
          op->op == RN_LOOPCNT || op->op == RN_LOOPSPLIT)
        op->target = remap[op->target];
      else if (op->op == RN_LOOKAHEAD || op->op == RN_NEG_LOOKAHEAD) {
        op->a = remap[op->a];
        op->b = remap[op->b];
      }
    }
    p->nops = out;
    free(remap);
    free(targeted);
  }

  /* First-byte prefilter: one analysis of the whole program answers the
   * program's own set and every split's alternative. */
  {
    RnFirst *firsts = calloc((size_t)p->nops + 1, sizeof *firsts);
    if (!firsts || !rn_first_all(p, firsts)) {
      free(firsts);
      goto fail;
    }
    memset(p->first, 0, sizeof p->first);
    for (int c = 0; c < 128; c++) p->first[c] = rn_first_has(&firsts[0], c);
    p->first_any = firsts[0].any;
    p->first_bol = firsts[0].bol;
    p->first_byte = -1;
    int count = 0;
    for (int c = 0; c < 128; c++) {
      if (p->first[c]) {
        count++;
        p->first_byte = c;
      }
    }
    if (count != 1) p->first_byte = -1;
    p->first_count = count;
    if (count <= (int)sizeof p->first_list)
      for (int c = 0, k = 0; c < 128; c++)
        if (p->first[c]) p->first_list[k++] = (uint8_t)c;

    /* For each split, the first-byte set of the branch it would take:
     * SPLIT_NEXT's alternative (op->target) or SPLIT_GOTO's primary
     * (op->target). A branch that can start with none of the possible
     * bytes is not entered, which keeps the common alternation shape from
     * pushing and popping a frame per alternative per position. */
    for (int i = 0; i < p->nops; i++) {
      RnOp *op = &p->ops[i];
      if ((op->op != RN_SPLIT_NEXT && op->op != RN_SPLIT_GOTO) || op->backward) continue;
      const RnFirst *branch =
          op->target >= 0 && op->target < p->nops ? &firsts[op->target] : &firsts[p->nops];
      if (branch->any || branch->bol) continue;
      op->alt_lo = branch->lo;
      op->alt_hi = branch->hi;
      op->alt_known = true;
    }

    /* A literal run every match starts with, after leading zero-width
     * instructions: Horspool can skip the text between its occurrences. */
    int start = 0;
    while (start < p->nops) {
      RnOp *op = &p->ops[start];
      if (op->op == RN_SAVE || op->op == RN_RESET || op->op == RN_BOL || op->op == RN_BOL_M) {
        start++;
        continue;
      }
      if (op->op == RN_LOOKAHEAD || op->op == RN_NEG_LOOKAHEAD) {
        start = op->b;
        continue;
      }
      break;
    }
    if (start < p->nops && p->ops[start].op == RN_STR && p->ops[start].a >= 2) {
      p->lit_prefix = p->ops[start].str;
      p->lit_len = p->ops[start].a;
      for (int c = 0; c < 256; c++) p->bmh_shift[c] = (uint32_t)p->lit_len;
      for (int k = 0; k < p->lit_len - 1; k++)
        p->bmh_shift[p->lit_prefix[k]] = (uint32_t)(p->lit_len - 1 - k);
    }

    /* Possessive greedy loops: when no continuation path can start with a
     * byte of the loop's class (and none can match without consuming),
     * giving characters back can never succeed. */
    for (int i = 0; i < p->nops; i++) {
      RnOp *op = &p->ops[i];
      if (op->op != RN_LOOP || !op->greedy || op->a == op->b || op->backward) continue;
      /* A continuation of saves and then the match always succeeds on the
       * first attempt, so the loop is never re-entered. */
      int next = i + 1;
      while (next < p->nops && p->ops[next].op == RN_SAVE) next++;
      if (next < p->nops && p->ops[next].op == RN_MATCH) {
        op->possessive = 1;
        continue;
      }
      const RnFirst *follow = &firsts[i + 1];
      if (follow->any || follow->bol || follow->positional) continue;
      bool disjoint = true;
      for (int c = 0; c < 128; c++) {
        if (rn_first_has(follow, c) && op->tab[c]) {
          disjoint = false;
          break;
        }
      }
      op->possessive = disjoint;
    }
    free(firsts);
  }
  free(open);
  free(open_back);
  free(offs);
  free(map);
  return p;

fail:
  free(open);
  free(open_back);
  scr_re_native_free(p);
fail_alloc:
  free(offs);
  free(map);
  return NULL;
}

/* Make the search of a pattern that can only match at position 0 one
 * attempt at its start index, in both engines: the bytecode's search prefix
 * becomes a jump to the body (the split's operand is the jump's), and the
 * translated program (NULL when there is none) runs like a sticky one. The
 * flags in the bytecode header stay as they are, so lastIndex handling does
 * not change. Call it after scr_re_native_build, which reads the prefix.
 * Returns whether the pattern is anchored. */
RN_ONCE static bool scr_re_anchor_search(uint8_t *bc, ScrReNative *native) {
  if (rn_u16(bc) & LRE_FLAG_STICKY) return false;
  int blen = (int)rn_u32(bc + 4);
  uint8_t *body = bc + SCR_RE_HEADER_LEN;
  if (!rn_search_prefix(body, blen) || !rn_anchored(body, blen, RN_SEARCH_PREFIX_LEN))
    return false;
  body[0] = SCR_REOP_goto;
  if (native) native->sticky = true;
  return true;
}

/* ── execution ─────────────────────────────────────────────────────────── */

typedef struct {
  int kind; /* 0 split alternative, 1 greedy loop give-back, 2 lazy loop extend */
  int pc;
  int pos;
  int undo;
  int count;
} RnFrame;

typedef struct {
  int slot;
  int old;
} RnUndo;

typedef struct RnArena RnArena;
typedef struct {
  RnFrame *frames;
  int nframes, frames_cap;
  RnUndo *undo;
  int nundo, undo_cap;
  RnFrame frames_buf[64];
  RnUndo undo_buf[128];
  RnArena *frames_arena;
  RnArena *undo_arena;
  /* A lookahead body records every capture/register write, even before its
   * first choice point, so the caller can restore the entry state when the
   * body fails or a negative lookahead matches. */
  bool record_all;
} RnStack;

/* Reusable per-thread buffer for the executor's growable arrays. A call
 * takes an arena for its own use; the next call on the same thread reuses
 * the grown block with no allocation. Past `RN_SCRATCH_MAX` bytes (or when
 * a call is nested, which the matcher never does but a future embedder
 * might) the array falls back to the heap for that call. */
struct RnArena {
  void *p;
  size_t cap;
  bool busy;
};

enum {
  RN_CAP_SCRATCH_MAX = 64 * 1024,
  RN_FRAMES_SCRATCH_MAX = 64 * 1024,
  RN_UNDO_SCRATCH_MAX = 64 * 1024,
};

static RN_TL RnArena rn_cap_arena, rn_frames_arena, rn_undo_arena;
static RN_TL bool rn_scratch_armed;

static void rn_scratch_free(void) {
  free(rn_cap_arena.p);
  free(rn_frames_arena.p);
  free(rn_undo_arena.p);
  rn_cap_arena.p = rn_frames_arena.p = rn_undo_arena.p = NULL;
  rn_cap_arena.cap = rn_frames_arena.cap = rn_undo_arena.cap = 0;
}

static void *rn_scratch_take(RnArena *a, size_t bytes, size_t limit) {
  if (!rn_scratch_armed) {
    rn_scratch_armed = true;
    RN_ATEXIT(rn_scratch_free);
  }
  if (a->busy || bytes > limit) return NULL;
  if (a->cap < bytes) {
    void *grown = realloc(a->p, bytes);
    if (!grown) return NULL;
    a->p = grown;
    a->cap = bytes;
  }
  a->busy = true;
  return a->p;
}

static void rn_scratch_give(RnArena *a) { a->busy = false; }

/* Grow a growable array whose current block came from `inline_buf` (the
 * stack), from a scratch arena, or from the heap. */
static bool rn_grow(void **buf, int *cap, size_t elem, void *inline_buf, RnArena *arena,
                    size_t arena_limit) {
  int ncap = *cap * 2;
  size_t bytes = (size_t)ncap * elem;
  void *grown;
  if (*buf == inline_buf) {
    grown = malloc(bytes);
    if (grown) memcpy(grown, *buf, (size_t)*cap * elem);
  } else if (arena != NULL && *buf == arena->p) {
    if (bytes <= arena_limit) {
      grown = realloc(arena->p, bytes);
      if (!grown) return false;
      arena->p = grown;
      arena->cap = bytes;
    } else {
      grown = malloc(bytes);
      if (grown) memcpy(grown, *buf, (size_t)*cap * elem);
    }
  } else {
    grown = realloc(*buf, bytes);
  }
  if (!grown) return false;
  *buf = grown;
  *cap = ncap;
  return true;
}

static inline bool rn_word(const uint8_t *s, int len, int i) {
  return i >= 0 && i < len && lre_is_word_byte(s[i]);
}

static inline bool rn_bit(uint64_t lo, uint64_t hi, unsigned c);

static void rn_stack_dispose(RnStack *st) {
  if (st->frames != st->frames_buf &&
      (st->frames_arena == NULL || st->frames != st->frames_arena->p))
    free(st->frames);
  if (st->undo != st->undo_buf && (st->undo_arena == NULL || st->undo != st->undo_arena->p))
    free(st->undo);
}

/* Restore every recorded write, newest first. Re-applying an entry that an
 * inner backtrack already undid is harmless: the values are the ones the
 * slot held before that write. */
static void rn_undo_all(int *cap, RnStack *st) {
  while (st->nundo > 0) {
    st->nundo--;
    cap[st->undo[st->nundo].slot] = st->undo[st->nundo].old;
  }
}

/* Carry a successful lookahead body's undo records to the caller, so a
 * later outer backtrack past the lookahead restores its captures. */
static bool rn_undo_append(RnStack *dst, const RnUndo *src, int n) {
  while (dst->nundo + n > dst->undo_cap) {
    if (!rn_grow((void **)&dst->undo, &dst->undo_cap, sizeof(RnUndo), dst->undo_buf,
                 dst->undo_arena, RN_UNDO_SCRATCH_MAX))
      return false;
  }
  memcpy(dst->undo + dst->nundo, src, (size_t)n * sizeof *src);
  dst->nundo += n;
  return true;
}

/* One lookaround body suspended on the interpreter's explicit stack. A body
 * runs on the same loop with its own backtracking stack, so nesting costs
 * heap rather than C stack and deeply nested lookarounds cannot overflow it.
 * A body stops at its LOOKAHEAD_MATCH/NEG_LOOKAHEAD_MATCH instruction; a
 * match carries its undo records to the outer stack, and a body that runs
 * out of backtracking states returns to the lookaround that started it. */
typedef struct RnBody {
  RnStack *outer;  /* the stack the body returns to */
  int outer_pc;    /* the continuation after the lookaround */
  int outer_pos;   /* the position the lookaround started at */
  bool positive;   /* a positive body keeps its captures on success */
  RnStack body;
} RnBody;

static RnBody *rn_body_new(void) {
  RnBody *b = malloc(sizeof *b);
  if (b == NULL) return NULL;
  RnStack *body = &b->body;
  body->frames = body->frames_buf;
  body->frames_cap = (int)(sizeof body->frames_buf / sizeof body->frames_buf[0]);
  body->undo = body->undo_buf;
  body->undo_cap = (int)(sizeof body->undo_buf / sizeof body->undo_buf[0]);
  body->frames_arena = NULL;
  body->undo_arena = NULL;
  body->record_all = true;
  body->nframes = 0;
  body->nundo = 0;
  return b;
}

static void rn_body_free(RnBody *b) {
  if (b == NULL) return;
  rn_stack_dispose(&b->body);
  free(b);
}

/* One anchored attempt at `pos`. Returns 1 on match (cap filled), 0 on
 * failure, -1 on allocation failure. A lookaround body runs on this same
 * loop (see RnBody), so the attempt never recurses. */
static int rn_run(const ScrReNative *p, int *cap, const uint8_t *s, int len, int pos,
                  int start_pc, RnStack *st) {
  const RnOp *ops = p->ops;
  int pc = start_pc;
  st->nframes = 0;
  st->nundo = 0;
  RnBody **bodies = NULL;
  int nbodies = 0, bodies_cap = 0;
  int rc = 0;
#define RN_PUSH_FRAME(k, tpc, tpos, cnt)                                              \
  do {                                                                                \
    if (st->nframes == st->frames_cap &&                                              \
        !rn_grow((void **)&st->frames, &st->frames_cap, sizeof(RnFrame), st->frames_buf, \
                 st->frames_arena, RN_FRAMES_SCRATCH_MAX))                            \
      { rc = -1; goto done; }                                                         \
    RnFrame *f_ = &st->frames[st->nframes++];                                         \
    f_->kind = (k);                                                                   \
    f_->pc = (tpc);                                                                   \
    f_->pos = (tpos);                                                                 \
    f_->undo = st->nundo;                                                             \
    f_->count = (cnt);                                                                \
  } while (0)
#define RN_SET_CAP(slot_, value_)                                                     \
  do {                                                                                \
    if (st->record_all || st->nframes > 0) {                                          \
      if (st->nundo == st->undo_cap &&                                                \
          !rn_grow((void **)&st->undo, &st->undo_cap, sizeof(RnUndo), st->undo_buf,   \
                   st->undo_arena, RN_UNDO_SCRATCH_MAX))                              \
        { rc = -1; goto done; }                                                       \
      st->undo[st->nundo].slot = (slot_);                                             \
      st->undo[st->nundo].old = cap[slot_];                                           \
      st->nundo++;                                                                    \
    }                                                                                 \
    cap[slot_] = (value_);                                                            \
  } while (0)
  for (;;) {
    const RnOp *op = &ops[pc];
    switch (op->op) {
      case RN_CLASS:
        if (pos >= len || !op->tab[s[pos]]) goto fail;
        pos++;
        pc++;
        continue;
      case RN_STR:
        if (len - pos < op->a || s[pos] != op->str[0] || memcmp(s + pos, op->str, (size_t)op->a) != 0)
          goto fail;
        pos += op->a;
        pc++;
        continue;
      case RN_LOOP: {
        int min = op->a, max = op->b;
        const uint8_t *tab = op->tab;
        if (op->greedy) {
          int limit = len - pos < max ? len - pos : max;
          int k = 0;
          while (k < limit && tab[s[pos + k]]) k++;
          if (k < min) goto fail;
          if (k > min && !op->possessive) RN_PUSH_FRAME(1, pc, pos, k);
          pos += k;
        } else {
          if (len - pos < min) goto fail;
          for (int k = 0; k < min; k++) {
            if (!tab[s[pos + k]]) goto fail;
          }
          pos += min;
          if (min < max) RN_PUSH_FRAME(2, pc, pos - min, min);
        }
        pc++;
        continue;
      }
      case RN_SAVE:
        RN_SET_CAP(op->a, pos);
        pc++;
        continue;
      case RN_RESET:
        for (int slot = op->a; slot <= op->b; slot++) RN_SET_CAP(slot, -1);
        pc++;
        continue;
      case RN_SPLIT_NEXT:
        /* The alternative at target is only reached by backtracking; when
         * its first byte cannot match here, it would fail at once. */
        if (op->alt_known && (pos >= len || !rn_bit(op->alt_lo, op->alt_hi, s[pos]))) {
          pc++;
          continue;
        }
        RN_PUSH_FRAME(0, op->target, pos, 0);
        pc++;
        continue;
      case RN_SPLIT_GOTO:
        /* The primary branch is target; when it cannot start here, the
         * fallthrough is the only remaining choice. */
        if (op->alt_known && (pos >= len || !rn_bit(op->alt_lo, op->alt_hi, s[pos]))) {
          pc++;
          continue;
        }
        RN_PUSH_FRAME(0, pc + 1, pos, 0);
        pc = op->target;
        continue;
      case RN_GOTO:
        pc = op->target;
        continue;
      case RN_BOL:
        if (pos != 0) goto fail;
        pc++;
        continue;
      case RN_BOL_M:
        if (pos != 0 && s[pos - 1] != '\n' && s[pos - 1] != '\r') goto fail;
        pc++;
        continue;
      case RN_EOL:
        if (pos != len) goto fail;
        pc++;
        continue;
      case RN_EOL_M:
        if (pos != len && s[pos] != '\n' && s[pos] != '\r') goto fail;
        pc++;
        continue;
      case RN_WORDB:
      case RN_NWORDB: {
        bool boundary = rn_word(s, len, pos - 1) != rn_word(s, len, pos);
        if (boundary != (op->op == RN_WORDB)) goto fail;
        pc++;
        continue;
      }
      case RN_MATCH:
        rc = 1;
        goto done;
      case RN_LOOKAHEAD:
      case RN_NEG_LOOKAHEAD: {
        RnBody *body = rn_body_new();
        if (body == NULL) { rc = -1; goto done; }
        if (nbodies == bodies_cap) {
          int ncap = bodies_cap == 0 ? 8 : bodies_cap * 2;
          RnBody **grown = realloc(bodies, (size_t)ncap * sizeof *grown);
          if (grown == NULL) { rn_body_free(body); rc = -1; goto done; }
          bodies = grown;
          bodies_cap = ncap;
        }
        body->outer = st;
        body->outer_pc = op->b;
        body->outer_pos = pos;
        body->positive = op->op == RN_LOOKAHEAD;
        bodies[nbodies++] = body;
        st = &body->body;
        pc = op->a;
        continue;
      }
      case RN_LOOKAHEAD_MATCH:
      case RN_NEG_LOOKAHEAD_MATCH: {
        if (nbodies == 0) goto fail;
        RnBody *body = bodies[nbodies - 1];
        if (body->positive != (op->op == RN_LOOKAHEAD_MATCH)) goto fail;
        nbodies--;
        if (body->positive) {
          bool carried = rn_undo_append(body->outer, body->body.undo, body->body.nundo);
          RnStack *outer = body->outer;
          int outer_pc = body->outer_pc, outer_pos = body->outer_pos;
          rn_body_free(body);
          if (!carried) { rc = -1; goto done; }
          st = outer;
          pc = outer_pc;
          pos = outer_pos;
          continue;
        }
        /* A negative body that matched fails the lookaround. */
        rn_undo_all(cap, &body->body);
        RnStack *outer = body->outer;
        int outer_pos = body->outer_pos;
        rn_body_free(body);
        st = outer;
        pos = outer_pos;
        goto fail;
      }
      case RN_PREV:
        if (pos <= 0) goto fail;
        pos--;
        pc++;
        continue;
      case RN_BACKREF:
      case RN_BACKREF_I:
      case RN_BACKREF_BACK:
      case RN_BACKREF_BACK_I: {
        bool back = op->op == RN_BACKREF_BACK || op->op == RN_BACKREF_BACK_I;
        bool ignore = op->op == RN_BACKREF_I || op->op == RN_BACKREF_BACK_I;
        int n = op->a;
        for (int gi = 0; gi < n; gi++) {
          int g = op->str[gi];
          if (g >= p->ncap) goto fail;
          int gs = cap[2 * g], ge = cap[2 * g + 1];
          /* The first capture with both ends set is the reference; unset
           * and empty ones are skipped, and a list with none matches
           * empty. */
          if (gs < 0 || ge < 0) continue;
          if (!back) {
            for (int k = gs; k < ge; k++) {
              if (pos >= len) goto fail;
              int a = s[k], b = s[pos];
              if (ignore && a >= 'A' && a <= 'Z') a += 'a' - 'A';
              if (ignore && b >= 'A' && b <= 'Z') b += 'a' - 'A';
              if (a != b) goto fail;
              pos++;
            }
          } else {
            for (int k = ge - 1; k >= gs; k--) {
              if (pos <= 0) goto fail;
              pos--;
              int a = s[k], b = s[pos];
              if (ignore && a >= 'A' && a <= 'Z') a += 'a' - 'A';
              if (ignore && b >= 'A' && b <= 'Z') b += 'a' - 'A';
              if (a != b) goto fail;
            }
          }
          break;
        }
        pc++;
        continue;
      }
      case RN_SETPOS:
        RN_SET_CAP(op->a, pos);
        pc++;
        continue;
      case RN_CHECKADV:
        if (cap[op->a] == pos) goto fail;
        pc++;
        continue;
      case RN_SETI32:
        RN_SET_CAP(op->a, op->b);
        pc++;
        continue;
      case RN_LOOPCNT: {
        int v = cap[op->a] - 1;
        RN_SET_CAP(op->a, v);
        pc = v != 0 ? op->target : pc + 1;
        continue;
      }
      case RN_LOOPSPLIT: {
        /* lre_exec_backtrack's loop_split / loop_check_adv_split */
        int v = cap[op->a] - 1;
        RN_SET_CAP(op->a, v);
        if (v > op->b) {
          pc = op->target;
          continue;
        }
        if (op->chk && cap[op->a + 1] == pos && v != op->b) goto fail;
        if (v != 0) {
          if (op->greedy) {
            RN_PUSH_FRAME(0, pc + 1, pos, 0);
            pc = op->target;
          } else {
            RN_PUSH_FRAME(0, op->target, pos, 0);
            pc++;
          }
        } else {
          pc++;
        }
        continue;
      }
    }
  fail:
    for (;;) {
      if (st->nframes == 0) {
        if (nbodies == 0) {
          rc = 0;
          goto done;
        }
        RnBody *body = bodies[--nbodies];
        rn_undo_all(cap, &body->body);
        RnStack *outer = body->outer;
        int outer_pc = body->outer_pc, outer_pos = body->outer_pos;
        bool positive = body->positive;
        rn_body_free(body);
        st = outer;
        pos = outer_pos;
        if (positive) goto fail; /* the body failed: the lookaround fails */
        pc = outer_pc;           /* the negative body found no match */
        break;
      }
      RnFrame *f = &st->frames[st->nframes - 1];
      while (st->nundo > f->undo) {
        st->nundo--;
        cap[st->undo[st->nundo].slot] = st->undo[st->nundo].old;
      }
      if (f->kind == 0) {
        pc = f->pc;
        pos = f->pos;
        st->nframes--;
        break;
      }
      const RnOp *lp = &ops[f->pc];
      if (f->kind == 1) {
        /* give back one character */
        f->count--;
        pc = f->pc + 1;
        pos = f->pos + f->count;
        if (f->count <= lp->a) st->nframes--;
        break;
      }
      /* lazy: take one more character */
      int at = f->pos + f->count;
      if (f->count < lp->b && at < len && lp->tab[s[at]]) {
        f->count++;
        pc = f->pc + 1;
        pos = at + 1;
        if (f->count >= lp->b) st->nframes--;
        break;
      }
      st->nframes--;
    }
  }
done:
  while (nbodies > 0) rn_body_free(bodies[--nbodies]);
  free(bodies);
  return rc;
#undef RN_PUSH_FRAME
#undef RN_SET_CAP
}

/* Search (or, for sticky patterns, an anchored attempt) from `start` in a
 * one-byte subject. Same contract as lre_exec: returns 1 on a match with
 * capture[0 .. 2*ncap) set to pointers into `s` (NULL when unset), 0 when
 * nothing matches, < 0 on allocation failure. */
static inline bool rn_bit(uint64_t lo, uint64_t hi, unsigned c) {
  return c < 64 ? (lo >> c) & 1 : (hi >> (c - 64)) & 1;
}

/* The first position >= at holding a byte of a small start set. */
static int rn_scan_set(const ScrReNative *p, const uint8_t *s, int at, int len) {
#if defined(__SSE2__)
  const int n = p->first_count;
  while (at + 16 <= len) {
    __m128i v = _mm_loadu_si128((const __m128i *)(const void *)(s + at));
    __m128i hit = _mm_setzero_si128();
    for (int k = 0; k < n; k++)
      hit = _mm_or_si128(hit, _mm_cmpeq_epi8(v, _mm_set1_epi8((char)p->first_list[k])));
    unsigned mask = (unsigned)_mm_movemask_epi8(hit);
    if (mask != 0) return at + __builtin_ctz(mask);
    at += 16;
  }
#endif
  for (; at < len; at++)
    if (p->first[s[at]]) return at;
  return -1;
}

/* Horspool over a literal run every match starts with. */
static int rn_bmh(const ScrReNative *p, const uint8_t *s, int at, int len) {
  int m = p->lit_len;
  int last = len - m;
  while (at <= last) {
    uint8_t c = s[at + m - 1];
    if (c == p->lit_prefix[m - 1] && memcmp(s + at, p->lit_prefix, (size_t)m) == 0) return at;
    at += p->bmh_shift[c];
  }
  return -1;
}

/* The next position >= at where an unanchored match can begin, or -1. */
static int rn_next(const ScrReNative *p, const uint8_t *s, int at, int len) {
  if (p->first_any) return at <= len ? at : -1;
  if (at == 0 && p->first_bol) return 0;
  if (at >= len) return -1;
  if (p->lit_len >= 4) return rn_bmh(p, s, at, len);
  if (p->first_byte >= 0) {
    const uint8_t *hit = memchr(s + at, p->first_byte, (size_t)(len - at));
    return hit ? (int)(hit - s) : -1;
  }
  if (p->first_count > 0 && p->first_count <= (int)sizeof p->first_list)
    return rn_scan_set(p, s, at, len);
  for (; at < len; at++) {
    if (p->first[s[at]]) return at;
  }
  return -1;
}

static int scr_re_native_exec(const ScrReNative *p, uint8_t **capture, const uint8_t *s,
                              int start, int len) {
  int cap_buf[64];
  int *cap = cap_buf;
  RnArena *cap_arena = NULL;
  if (p->nslots > 64) {
    cap = rn_scratch_take(&rn_cap_arena, (size_t)p->nslots * sizeof *cap, RN_CAP_SCRATCH_MAX);
    if (cap != NULL) cap_arena = &rn_cap_arena;
    else if ((cap = malloc((size_t)p->nslots * sizeof *cap)) == NULL) return -1;
  }
  RnStack st;
  st.frames = rn_scratch_take(&rn_frames_arena, sizeof st.frames_buf, RN_FRAMES_SCRATCH_MAX);
  st.frames_arena = st.frames != NULL ? &rn_frames_arena : NULL;
  if (st.frames == NULL) st.frames = st.frames_buf;
  st.frames_cap = (int)((st.frames_arena ? rn_frames_arena.cap : sizeof st.frames_buf) /
                        sizeof(RnFrame));
  st.undo = rn_scratch_take(&rn_undo_arena, sizeof st.undo_buf, RN_UNDO_SCRATCH_MAX);
  st.undo_arena = st.undo != NULL ? &rn_undo_arena : NULL;
  if (st.undo == NULL) st.undo = st.undo_buf;
  st.undo_cap = (int)((st.undo_arena ? rn_undo_arena.cap : sizeof st.undo_buf) / sizeof(RnUndo));
  st.record_all = false;
  int rc = 0;
  for (int at = start; at <= len; at++) {
    if (!p->sticky && (at = rn_next(p, s, at, len)) < 0) break;
    cap[0] = cap[1] = -1; /* nslots >= 2: the whole-match pair */
    for (int i = 2; i < p->nslots; i++) cap[i] = -1;
    rc = rn_run(p, cap, s, len, at, 0, &st);
    if (rc != 0 || p->sticky) break;
  }
  if (rc == 1) {
    for (int i = 0; i < 2 * p->ncap; i++)
      capture[i] = cap[i] < 0 ? NULL : (uint8_t *)(s + cap[i]);
  }
  rn_stack_dispose(&st);
  if (st.frames_arena != NULL) rn_scratch_give(st.frames_arena);
  if (st.undo_arena != NULL) rn_scratch_give(st.undo_arena);
  if (cap != cap_buf && cap_arena == NULL) free(cap);
  if (cap_arena != NULL) rn_scratch_give(cap_arena);
  return rc;
}

#endif /* SCR_REGEX_NATIVE_H */
