#include "scr_runtime.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#if defined(__unix__) || defined(__APPLE__)
#include <sys/mman.h>
#include <unistd.h>
#endif

#ifdef SCR_RC_AUDIT
long scr_str_live_count(void);
#endif

/* A string from raw WTF-8 bytes, so a lone surrogate is writable as the
 * three-byte sequence canonical storage keeps. */
static ScrStr *lit(const char *bytes) { return scr_str_new(bytes, strlen(bytes)); }

/* The +1 view of the same bytes, compared by what a program sees. */
static void expect_text(ScrStr *s, const char *bytes) {
  assert(s->len == strlen(bytes));
  assert(memcmp(s->data, bytes, s->len) == 0);
  assert(s->data[s->len] == '\0');
}

#define ASTR " \t hello world \r\n"
#define ASTR_TRIMMED "hello world"
/* UTF-16 units: nbsp, 'a', U+FEFF, 'b', U+3000, e-acute, U+2028. */
#define USTR "\xC2\xA0" "a" "\xEF\xBB\xBF" "b" "\xE3\x80\x80" "\xC3\xA9" "\xE2\x80\xA8"
#define USTR_TRIMMED "a" "\xEF\xBB\xBF" "b" "\xE3\x80\x80" "\xC3\xA9"
/* Emoji (a surrogate pair), still one astral character after trimming. */
#define ASTRAL " " "\xF0\x9F\x98\x80" " "
/* A lone high surrogate (U+D800) and a lone low one (U+DE00), as canonical
 * WTF-8 keeps them; PAIR_HIGH is the high half U+1F600 actually splits into. */
#define LONE_HIGH "\xED\xA0\x80"
#define LONE_LOW "\xED\xB8\x80"
#define PAIR_HIGH "\xED\xA0\xBD"

/* Nothing trimmed keeps the receiver itself: no copy, and the caller's
 * release is balanced by the retain the result took. */
static void no_op_trim_returns_the_receiver(void) {
  ScrStr *s = lit(ASTR_TRIMMED);
  ScrStr *trimmed = scr_str_trim(s);
  ScrStr *start = scr_str_trim_start(s);
  ScrStr *end = scr_str_trim_end(s);
  assert(trimmed == s && start == s && end == s);
  assert(s->rc == 4); /* the call and the three retains */
  scr_str_release(trimmed);
  scr_str_release(start);
  scr_str_release(end);
  assert(s->rc == 1);
  assert(s->ascii);
  scr_str_release(s);

  /* A one-sided trim that removes nothing is the same no-op, and one that
   * removes something copies. */
  ScrStr *leading = lit("\t  padded");
  ScrStr *kept_end = scr_str_trim_end(leading);
  ScrStr *kept_start = scr_str_trim_start(leading);
  assert(kept_end == leading);
  assert(kept_start != leading);
  expect_text(kept_start, "padded");
  assert(kept_start->ascii);
  scr_str_release(kept_end);
  scr_str_release(kept_start);
  scr_str_release(leading);

  ScrStr *trailing = lit("padded  ");
  ScrStr *kept_start2 = scr_str_trim_start(trailing);
  ScrStr *kept_end2 = scr_str_trim_end(trailing);
  assert(kept_start2 == trailing);
  assert(kept_end2 != trailing);
  expect_text(kept_end2, "padded");
  scr_str_release(kept_end2);
  scr_str_release(kept_start2);
  scr_str_release(trailing);
}

/* The copy of a proven-ASCII span carries the flag, so no later index, length
 * or slice of the result rescans it; a non-ASCII span does not. */
static void trimmed_copy_keeps_the_ascii_bit(void) {
  ScrStr *ascii = lit(ASTR);
  assert(ascii->ascii);
  ScrStr *trimmed = scr_str_trim(ascii);
  assert(trimmed != ascii && trimmed->ascii);
  expect_text(trimmed, ASTR_TRIMMED);
  scr_str_release(trimmed);
  scr_str_release(ascii);

  ScrStr *wide = lit(USTR);
  assert(!wide->ascii);
  ScrStr *wide_trimmed = scr_str_trim(wide);
  assert(wide_trimmed != wide && !wide_trimmed->ascii);
  expect_text(wide_trimmed, USTR_TRIMMED);
  assert(scr_str_units_count(wide_trimmed) == 5);
  scr_str_release(wide_trimmed);
  scr_str_release(wide);
}

/* Every ECMA-262 WhiteSpace and LineTerminator character is trimmed, and
 * the characters just outside the set are kept. */
static void unicode_whitespace_is_trimmed(void) {
  /* nbsp, U+FEFF, U+2028, U+2029, U+3000, U+2000..U+200A, U+1680, U+202F,
   * U+205F, and the ASCII members, on both sides. */
  ScrStr *s = lit(
      "\xC2\xA0\xEF\xBB\xBF\xE2\x80\xA8\xE2\x80\xA9\xE3\x80\x80\xE2\x80\x80"
      "\xE1\x9A\x80\xE2\x80\xAF\xE2\x81\x9F\xE2\x80\x8B" "x" "\xE2\x80\x8B"
      "\xEF\xBB\xBF\xC2\xA0\xE3\x80\x80\xE2\x80\xA8\xE2\x80\xA9\xE2\x80\x80"
      "\xE1\x9A\x80\xE2\x80\xAF\xE2\x81\x9F"
      "\t\n\v\f\r ");
  /* U+200B ZERO WIDTH SPACE and U+2060 WORD JOINER flank the payload and are
   * not whitespace, so the trimmed text keeps them. */
  ScrStr *trimmed = scr_str_trim(s);
  expect_text(trimmed, "\xE2\x80\x8B" "x" "\xE2\x80\x8B");
  scr_str_release(trimmed);

  /* U+180E MONGOLIAN VOWEL SEPARATOR left the WhiteSpace set and stays. */
  ScrStr *mongolian = lit(" \xE1\xA0\x8E ");
  ScrStr *kept = scr_str_trim(mongolian);
  expect_text(kept, "\xE1\xA0\x8E");
  scr_str_release(kept);
  scr_str_release(mongolian);
  scr_str_release(s);
}

/* A receiver that is all whitespace trims to the shared empty string instead
 * of a fresh allocation, for all three trims. */
static void all_whitespace_trims_to_the_shared_empty(void) {
  ScrStr *s = lit(" \t\r\n\xC2\xA0\xEF\xBB\xBF\xE3\x80\x80 ");
  ScrStr *trimmed = scr_str_trim(s);
  ScrStr *start = scr_str_trim_start(s);
  ScrStr *end = scr_str_trim_end(s);
  assert(trimmed == scr_str_empty_value());
  assert(start == scr_str_empty_value());
  assert(end == scr_str_empty_value());
  assert(trimmed->len == 0 && trimmed->ascii);
  /* The argument keeps its own reference through every call. */
  assert(s->len == strlen(" \t\r\n\xC2\xA0\xEF\xBB\xBF\xE3\x80\x80 "));
  scr_str_release(trimmed);
  scr_str_release(start);
  scr_str_release(end);
  scr_str_release(s);
  assert(scr_str_trim(scr_str_empty_value()) == scr_str_empty_value());
}

/* Trimming walks characters, never bytes: an astral character or a lone
 * surrogate next to whitespace survives whole. */
static void trim_never_splits_a_character(void) {
  ScrStr *astral = lit(ASTRAL);
  ScrStr *trimmed = scr_str_trim(astral);
  expect_text(trimmed, "\xF0\x9F\x98\x80");
  assert(scr_str_units_count(trimmed) == 2);
  scr_str_release(trimmed);
  scr_str_release(astral);

  /* A whitespace character inside the pair is impossible, but the pair must
   * still be intact when whitespace follows it. */
  ScrStr *pair_then_space = lit("\xF0\x9F\x98\x80 ");
  ScrStr *pair = scr_str_trim_end(pair_then_space);
  expect_text(pair, "\xF0\x9F\x98\x80");
  scr_str_release(pair);
  scr_str_release(pair_then_space);

  for (int i = 0; i < 2; i++) {
    const char *lone = i == 0 ? LONE_HIGH : LONE_LOW;
    char buf[8];
    size_t n = strlen(lone);
    memcpy(buf, lone, n);
    buf[n] = ' ';
    buf[n + 1] = '\0';
    ScrStr *s = lit(buf);
    ScrStr *kept = scr_str_trim(s);
    expect_text(kept, lone);
    /* A lone surrogate is a single UTF-16 unit, so the trim left one. */
    assert(scr_str_units_count(kept) == 1);
    scr_str_release(kept);
    scr_str_release(s);
  }
}

/* startsWith(needle, position) over two proven-ASCII strings: the position is
 * a byte offset, and every clamp and coercion keeps its JS meaning. */
static void starts_with_from_ascii_positions(void) {
  ScrStr *s = lit("hello world");
  struct {
    const char *needle;
    double position;
    bool expect;
  } cases[] = {
      {"hello", 0, true},      {"hello", -3, true},   {"hello", -INFINITY, true},
      {"ello", 1, true},       {"ello", 1.9, true},   {"ello", 1.99, true},
      {"lo", 3, true},         {"world", 6, true},    {"world", 6.5, true},
      {"hell", 1, false},      {"hello", 1, false},   {"", 11, true},
      {"", 12, true},          {"", -1, true},        {"d", 10, true},
      {"d", 11, false},        {"hello world", 0, true},
      {"hello world", 1, false}, {"hello", 1e9, false}, {"hello", INFINITY, false},
      {"hello", NAN, true},    {"h", -0.0, true},
  };
  for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
    ScrStr *needle = lit(cases[i].needle);
    bool got = scr_str_starts_with_from(s, needle, cases[i].position);
    if (got != cases[i].expect)
      fprintf(stderr, "startsWith case %zu (%s, %g) answered %d\n", i, cases[i].needle,
              cases[i].position, (int)got);
    assert(got == cases[i].expect);
    scr_str_release(needle);
  }
  scr_str_release(s);

  /* The fast path is the general one: an ASCII receiver moved behind a
   * non-ASCII prefix answers the same verdict at the shifted position, and
   * that receiver takes the indexed path. */
  ScrStr *prefixed = lit("\xC3\xA9hello world");
  ScrStr *needle = lit("world");
  for (int position = 0; position <= 12; position++) {
    ScrStr *plain = lit("hello world");
    bool fast = scr_str_starts_with_from(plain, needle, position);
    bool indexed = scr_str_starts_with_from(prefixed, needle, position + 1);
    assert(fast == indexed);
    scr_str_release(plain);
  }
  scr_str_release(needle);
  scr_str_release(prefixed);
}

/* endsWith(needle, endPosition) over two proven-ASCII strings. */
static void ends_with_from_ascii_positions(void) {
  ScrStr *s = lit("hello world");
  struct {
    const char *needle;
    double end_position;
    bool expect;
  } cases[] = {
      {"hello", 5, true},     {"hello", 5.9, true},   {"hello", 4.9, false},
      {"hell", 4, true},      {"hell", 4.2, true},    {"hello", 6, false},
      {"hello ", 6, true},    {"world", 10.9, false},
      {"world", 11, true},    {"world", 10.5, false}, {"d", 11, true},
      {"", 0, true},          {"", -5, true},         {"", NAN, true},
      {"h", NAN, false},      {"hello", -1, false},   {"hello", 0, false},
      {"world", INFINITY, true}, {"x", INFINITY, false},
      {"hello world", INFINITY, true}, {"hello", 1e300, false},
      {"hello", 4.999999999, false},
  };
  for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
    ScrStr *needle = lit(cases[i].needle);
    bool got = scr_str_ends_with_from(s, needle, cases[i].end_position);
    if (got != cases[i].expect)
      fprintf(stderr, "endsWith case %zu (%s, %g) answered %d\n", i, cases[i].needle,
              cases[i].end_position, (int)got);
    assert(got == cases[i].expect);
    scr_str_release(needle);
  }
  scr_str_release(s);

  ScrStr *prefixed = lit("\xC3\xA9hello world");
  ScrStr *needle = lit("hello");
  for (int end = 0; end <= 12; end++) {
    ScrStr *plain = lit("hello world");
    bool fast = scr_str_ends_with_from(plain, needle, end);
    bool indexed = scr_str_ends_with_from(prefixed, needle, end + 1);
    assert(fast == indexed);
    scr_str_release(plain);
  }
  scr_str_release(needle);
  scr_str_release(prefixed);
}

/* A non-ASCII receiver indexes UTF-16 units: astral positions address the
 * halves of a pair, and a needle that halves a pair still matches one. */
static void non_ascii_positions_are_utf16(void) {
  /* The compiler notes a module's lone surrogate literal at start-up
   * (scr_wtf8_note), which is what turns the pair-halving searches on;
   * scr_str_new alone never does, so note it the way a compiled literal
   * does before the cases below can create such a string. */
  scr_wtf8_note();
  assert(scr_wtf8_any());
  /* "a" + emoji + "b": units a, high, low, b. */
  ScrStr *s = lit("a" "\xF0\x9F\x98\x80" "b");
  assert(!s->ascii && scr_str_units_count(s) == 4);
  ScrStr *low = lit(LONE_LOW);
  ScrStr *high = lit(PAIR_HIGH);
  ScrStr *b = lit("b");
  ScrStr *whole = lit("a" "\xF0\x9F\x98\x80" "b");
  ScrStr *pair = lit("\xF0\x9F\x98\x80");

  /* The low half sits at unit 2, never at the pair's start. */
  assert(scr_str_starts_with_from(s, low, 2));
  assert(!scr_str_starts_with_from(s, low, 1));
  /* A lone high surrogate is the pair's first unit. */
  assert(scr_str_starts_with_from(s, high, 1));
  assert(!scr_str_starts_with_from(s, high, 2));
  /* A position inside the pair matches neither half of a whole needle. */
  assert(!scr_str_starts_with_from(s, pair, 2));
  assert(scr_str_starts_with_from(s, pair, 1));
  assert(scr_str_starts_with_from(s, whole, 0));
  assert(scr_str_starts_with_from(s, b, 3));
  assert(!scr_str_starts_with_from(s, b, 2));

  /* endsWith at a mid-pair end position can land on a lone half. */
  assert(scr_str_ends_with_from(s, low, 3));
  assert(scr_str_ends_with_from(s, high, 2));
  assert(!scr_str_ends_with_from(s, low, 2));
  assert(!scr_str_ends_with_from(s, high, 1));
  assert(scr_str_ends_with_from(s, whole, 4));
  assert(scr_str_ends_with_from(s, pair, 3));
  assert(!scr_str_ends_with_from(s, pair, 2));

  scr_str_release(pair);
  scr_str_release(whole);
  scr_str_release(b);
  scr_str_release(high);
  scr_str_release(low);
  scr_str_release(s);
}

/* Trim, trimStart and trimEnd allocate nothing they can avoid: the audit lane
 * counts live strings, and every call below returns to its starting count. */
static void trims_balance_their_strings(void) {
#ifdef SCR_RC_AUDIT
  long before = scr_str_live_count();
  ScrStr *s = lit(ASTR);
  ScrStr *trimmed = scr_str_trim(s);
  ScrStr *start = scr_str_trim_start(s);
  ScrStr *end = scr_str_trim_end(s);
  scr_str_release(trimmed);
  scr_str_release(start);
  scr_str_release(end);
  scr_str_release(s);
  assert(scr_str_live_count() == before);

  ScrStr *wide = lit(USTR);
  ScrStr *wide_trimmed = scr_str_trim(wide);
  scr_str_release(wide_trimmed);
  scr_str_release(wide);
  assert(scr_str_live_count() == before);
#endif
}

/* Exhaustive length, alignment, mismatch-position, and left/right guard-page
 * checks for scr_bytes_ascii_span and scr_bytes_all_ascii (including 63 B and
 * every overlapping-load boundary). */
static void ascii_span_matches_exact_positions_and_guard_pages(void) {
  static const unsigned char non_ascii[] = {0x80, 0xbf, 0xc3, 0xff};
  char buf[8256];
  for (size_t i = 0; i < sizeof buf; i++) buf[i] = (char)(i & 0x7f);

  for (size_t n = 0; n <= 260; n++) {
    assert(scr_bytes_ascii_span(buf, n) == n);
    assert(scr_bytes_all_ascii(buf, n));
    for (size_t pos = 0; pos < n; pos++) {
      char saved = buf[pos];
      buf[pos] = (char)non_ascii[pos & 3];
      assert(scr_bytes_ascii_span(buf, n) == pos);
      assert(!scr_bytes_all_ascii(buf, n));
      if (pos + 1 < n) {
        char saved2 = buf[n - 1];
        buf[n - 1] = (char)0xff;
        assert(scr_bytes_ascii_span(buf, n) == pos);
        assert(!scr_bytes_all_ascii(buf, n));
        buf[n - 1] = saved2;
      }
      buf[pos] = saved;
    }
  }

  /* Misaligned base offsets across overlapping-load boundaries. */
  for (size_t align = 0; align < 32; align++) {
    char *p = buf + align;
    static const size_t lens[] = {0, 1, 3, 4, 7, 8, 15, 16, 24, 31, 32, 33, 48, 63, 64, 65, 96, 127, 128, 160};
    for (size_t k = 0; k < sizeof lens / sizeof lens[0]; k++) {
      size_t n = lens[k];
      assert(scr_bytes_ascii_span(p, n) == n);
      assert(scr_bytes_all_ascii(p, n));
      if (n > 0) {
        char s0 = p[0], sl = p[n - 1];
        p[n - 1] = (char)0x80;
        assert(scr_bytes_ascii_span(p, n) == n - 1);
        assert(!scr_bytes_all_ascii(p, n));
        p[0] = (char)0xff;
        assert(scr_bytes_ascii_span(p, n) == 0);
        assert(!scr_bytes_all_ascii(p, n));
        p[0] = s0;
        p[n - 1] = sl;
      }
    }
  }

  /* Multi-kilobyte spans. */
  static const size_t big_lens[] = {4095, 4096, 4097, 8192};
  for (size_t k = 0; k < sizeof big_lens / sizeof big_lens[0]; k++) {
    size_t n = big_lens[k];
    assert(scr_bytes_ascii_span(buf, n) == n);
    assert(scr_bytes_all_ascii(buf, n));
    size_t probes[] = {0, 63, 127, 4094, n - 1};
    for (size_t j = 0; j < sizeof probes / sizeof probes[0]; j++) {
      size_t pos = probes[j];
      if (pos >= n) continue;
      char saved = buf[pos];
      buf[pos] = (char)0x80;
      assert(scr_bytes_ascii_span(buf, n) == pos);
      assert(!scr_bytes_all_ascii(buf, n));
      buf[pos] = saved;
    }
  }

  /* String construction and lazy ASCII proof across medium and long spans. */
  static const size_t str_lens[] = {0, 15, 16, 17, 31, 32, 33, 63, 64, 127, 128, 4096};
  for (size_t k = 0; k < sizeof str_lens / sizeof str_lens[0]; k++) {
    size_t n = str_lens[k];
    ScrStr *a = scr_str_new(buf, n);
    assert(a->ascii);
    scr_str_release(a);
    if (n > 0) {
      char saved = buf[n - 1];
      buf[n - 1] = (char)0xc3;
      ScrStr *u = scr_str_new(buf, n);
      assert(!u->ascii);
      assert(!scr_str_prove_ascii(u));
      scr_str_release(u);
      buf[n - 1] = saved;
    }
  }

#if defined(__unix__) || defined(__APPLE__)
  /* Separate left-edge and right-edge guard-page placements prove overlapping
   * vector and word loads never under-read or over-read past the span. */
  long ps = sysconf(_SC_PAGESIZE);
  assert(ps > 0);
  size_t page = (size_t)ps;
  char *region = mmap(NULL, page * 3, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  assert(region != MAP_FAILED);
  assert(mprotect(region, page, PROT_NONE) == 0);
  assert(mprotect(region + page * 2, page, PROT_NONE) == 0);
  char *rw = region + page;
  memset(rw, 'a', page);
  for (size_t n = 0; n <= 300; n++) {
    /* Left-edge: starts at byte 0 right after PROT_NONE page. */
    assert(scr_bytes_ascii_span(rw, n) == n);
    assert(scr_bytes_all_ascii(rw, n));
    if (n > 0) {
      rw[n - 1] = (char)0x80;
      assert(scr_bytes_ascii_span(rw, n) == n - 1);
      assert(!scr_bytes_all_ascii(rw, n));
      rw[n - 1] = 'a';
    }
    /* Right-edge: ends flush against trailing PROT_NONE page. */
    char *tail = rw + page - n;
    assert(scr_bytes_ascii_span(tail, n) == n);
    assert(scr_bytes_all_ascii(tail, n));
    if (n > 0) {
      tail[0] = (char)0x80;
      assert(scr_bytes_ascii_span(tail, n) == 0);
      assert(!scr_bytes_all_ascii(tail, n));
      tail[0] = 'a';
    }
  }
  assert(munmap(region, page * 3) == 0);
#endif
}

/* Reference UTF-16 code-unit count over canonical WTF-8 bytes. */
static size_t ref_utf16_units(const char *p, size_t n) {
  size_t u = 0;
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)p[i];
    if ((c & 0xC0) == 0x80) continue;
    u += c >= 0xF0 ? 2 : 1;
  }
  return u;
}

/* Exhaustive UTF-16 length tests over ASCII, 2-byte, 3-byte (BMP + lone
 * surrogates), 4-byte astral, and mixed strings across short/medium/long SIMD
 * boundaries (including 63 B and > 4096 B) plus guard-page over-read checks. */
static void utf16_length_matches_reference_and_guard_pages(void) {
  static const char *const atoms[] = {
      "a",              /* 1 B ASCII -> 1 unit */
      "\xC3\xA9",       /* 2 B BMP -> 1 unit */
      "\xE6\x9D\xB1",   /* 3 B BMP -> 1 unit */
      "\xED\xA0\x80",   /* 3 B lone high surrogate -> 1 unit */
      "\xF0\x9F\x98\x80", /* 4 B astral -> 2 units */
  };
  char buf[8400];

  /* Pure patterns of each atom plus mixed sequences across 0..260 chars and 4096+ B. */
  for (size_t mode = 0; mode < 6; mode++) {
    size_t pos = 0;
    for (size_t step = 0; step < 300; step++) {
      const char *atom = mode < 5 ? atoms[mode] : atoms[(step * 7 + 3) % 5];
      size_t alen = strlen(atom);
      memcpy(buf + pos, atom, alen);
      pos += alen;
      /* Build an unflagged heap string so scr_str_utf16_len scans it directly. */
      ScrStr *s = scr_str_alloc_raw(pos, pos);
      memcpy(s->data, buf, pos);
      s->data[pos] = '\0';
      s->ascii = 0;
      size_t expected = ref_utf16_units(buf, pos);
      assert((size_t)scr_str_utf16_len(s) == expected);
      assert(s->ascii == (mode == 0 ? 1u : 0u));
      /* Repeat read hits cache / proven ASCII bit cleanly. */
      assert((size_t)scr_str_utf16_len(s) == expected);
      scr_str_release(s);
    }
    /* Multi-kilobyte spans (> 4096 B, exercising batched psadbw/NEON flushes). */
    while (pos < 8200) {
      const char *atom = mode < 5 ? atoms[mode] : atoms[(pos * 5 + 1) % 5];
      size_t alen = strlen(atom);
      memcpy(buf + pos, atom, alen);
      pos += alen;
    }
    ScrStr *big = scr_str_alloc_raw(pos, pos);
    memcpy(big->data, buf, pos);
    big->data[pos] = '\0';
    big->ascii = 0;
    size_t exp_big = ref_utf16_units(buf, pos);
    assert((size_t)scr_str_utf16_len(big) == exp_big);
    assert(big->ascii == (mode == 0 ? 1u : 0u));
    scr_str_release(big);
  }

  /* Exact 63 B medium-size checks for ASCII and mixed UTF-8. */
  memset(buf, 'k', 63);
  ScrStr *a63 = scr_str_alloc_raw(63, 63);
  memcpy(a63->data, buf, 63);
  a63->data[63] = '\0';
  a63->ascii = 0;
  assert((size_t)scr_str_utf16_len(a63) == 63 && a63->ascii);
  scr_str_release(a63);

  /* 15 x 4-byte emoji (60 B, 30 units) + 3-byte CJK (3 B, 1 unit) = 63 B, 31 units. */
  for (size_t i = 0; i < 15; i++) memcpy(buf + i * 4, "\xF0\x9F\x98\x80", 4);
  memcpy(buf + 60, "\xE6\x9D\xB1", 3);
  ScrStr *u63 = scr_str_alloc_raw(63, 63);
  memcpy(u63->data, buf, 63);
  u63->data[63] = '\0';
  u63->ascii = 0;
  assert((size_t)scr_str_utf16_len(u63) == 31 && !u63->ascii);
  scr_str_release(u63);

#if defined(__unix__) || defined(__APPLE__)
  /* Right-edge guard page: immortal ScrStr flush against PROT_NONE page proves
   * masked overlapping final loads never over-read past the string. Use 8
   * separate guarded mappings (indexed by n & 7) so every length gets a unique
   * ScrStr address and never collides in the immortal length cache. */
  long ps = sysconf(_SC_PAGESIZE);
  assert(ps > 0);
  size_t page = (size_t)ps;
  char *regions[8];
  for (size_t k = 0; k < 8; k++) {
    regions[k] = mmap(NULL, page * 2, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    assert(regions[k] != MAP_FAILED);
    assert(mprotect(regions[k] + page, page, PROT_NONE) == 0);
  }
  for (size_t n = 0; n <= 300; n++) {
    size_t total = sizeof(ScrStr) + n + 1;
    size_t aligned_off = (page - total) & ~(size_t)7;
    ScrStr *s = (ScrStr *)(regions[n & 7] + aligned_off);
    s->rc = SIZE_MAX;
    s->len = n;
    s->cap = n;
    s->ascii = 0;
    /* Fill with valid 2-byte UTF-8 pairs + optional trailing ASCII byte. */
    size_t j = 0;
    for (; j + 2 <= n; j += 2) {
      s->data[j] = (char)0xC3;
      s->data[j + 1] = (char)0xA9;
    }
    if (j < n) s->data[j] = 'x';
    s->data[n] = '\0';
    assert((size_t)scr_str_utf16_len(s) == (n / 2) + (n & 1));
  }
  for (size_t k = 0; k < 8; k++) assert(munmap(regions[k], page * 2) == 0);
#endif
}

int main(void) {
  scr_init();
  no_op_trim_returns_the_receiver();
  trimmed_copy_keeps_the_ascii_bit();
  unicode_whitespace_is_trimmed();
  all_whitespace_trims_to_the_shared_empty();
  trim_never_splits_a_character();
  starts_with_from_ascii_positions();
  ends_with_from_ascii_positions();
  non_ascii_positions_are_utf16();
  trims_balance_their_strings();
  ascii_span_matches_exact_positions_and_guard_pages();
  utf16_length_matches_reference_and_guard_pages();
  assert(!scr_exc_pending());
  puts("string trim and from-position checks passed");
  return 0;
}
