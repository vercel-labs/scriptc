/* Oracle test for querystring.parse's sep/eq scan (scr_qs.c): each case
 * below is Node v24's answer, printed by
 *   node -e 'const qs = require("node:querystring");
 *            console.log(qs.parse("aè1", "é", "è"), ...)'
 * The scan compares UTF-16 code units, so characters that share a UTF-8
 * lead byte ('é' C3 A9, 'è' C3 A8) must not steal each other's prefix.
 * Parsing goes through scr_qs_parse_into on the checked record's overflow
 * map (str_tag 0, arr_tag 1). Built with ASan + the RC audit: the parse
 * allocates the code-unit buffers and the key/value buffers, so a leak or
 * double free fails here too.
 *
 * A string is not always well-formed UTF-8 (a POSIX environment variable
 * arrives as raw OS bytes), so the cases below also end the query inside a
 * sequence: the decoder must stay within the supplied length, which ASan
 * checks, and answer with U+FFFD per maximal subpart. With -DSCR_QS_TEST
 * the wide scan's decoded-unit count is checked as well, so the pair budget
 * keeps bounding the work.
 *
 * Exit 0 = every case matches; prints each mismatch and exits 1 otherwise.
 */
#include "../src/scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
  const char *key;
  const char *value;
} Want;

/* The record overflow map's value adapters for a string-or-array union
 * (llvm/shapes.ts mapOps for the same shape). */
static const ScrMapOps map_ops = {NULL, NULL, NULL, scr_union_retain_v,
                                  scr_union_release_v, NULL, NULL};

static int failures;
static size_t cases_run;
static const char *current;

#ifdef SCR_QS_TEST
/* scr_qs.c's count of the query units the wide scan decoded, compiled in by
 * -DSCR_QS_TEST for check_bounded_decode. */
extern size_t scr_qs_test_units_decoded;
/* The largest unit window the wide scan allocated, for
 * check_bounded_window. */
extern size_t scr_qs_test_units_peak_cap;
#endif

static void fail(const char *what, const char *detail) {
  fprintf(stderr, "%s: %s%s%s\n", current, what, detail ? " " : "",
          detail ? detail : "");
  failures++;
}

/* Runs the scan on the given strings and compares the answer to `want`.
 * Borrows every string; a NULL sep/eq means Node's default. */
static void check_parse(const char *name, ScrStr *qs, ScrStr *sep, ScrStr *eq,
                        double max_keys, const Want *want, size_t want_n) {
  current = name;
  cases_run++;
  ScrMap *out = scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_REF, &map_ops);
  scr_qs_parse_into(out, qs, sep, eq, max_keys, 0, 1);
  if ((size_t)scr_map_size(out) != want_n) {
    char buf[32];
    snprintf(buf, sizeof buf, "got %zu entries", (size_t)scr_map_size(out));
    fail("entry count", buf);
  }
  for (size_t i = 0; i < want_n; i++) {
    ScrStr *key = scr_str_new(want[i].key, strlen(want[i].key));
    ScrUnion *cell = scr_map_get_str_ref(out, key);
    if (!cell) {
      fail("missing key", want[i].key);
    } else if (cell->tag != 0) {
      fail("value is not the string arm for", want[i].key);
    } else {
      ScrStr *v = scr_union_peek(cell);
      size_t n = strlen(want[i].value);
      if (v->len != n || memcmp(v->data, want[i].value, n) != 0) {
        char buf[128];
        snprintf(buf, sizeof buf, "key %s: got \"%.*s\"", want[i].key, (int)v->len,
                 v->data);
        fail("value", buf);
      }
      scr_union_release(cell);
    }
    scr_str_release(key);
  }
  scr_map_release(out);
}

static void check_case(const char *name, const char *qs_text, const char *sep_text,
                       const char *eq_text, const Want *want, size_t want_n) {
  ScrStr *qs = scr_str_new(qs_text, strlen(qs_text));
  ScrStr *sep = sep_text ? scr_str_new(sep_text, strlen(sep_text)) : NULL;
  ScrStr *eq = eq_text ? scr_str_new(eq_text, strlen(eq_text)) : NULL;
  check_parse(name, qs, sep, eq, 1000, want, want_n);
  if (eq) scr_str_release(eq);
  if (sep) scr_str_release(sep);
  scr_str_release(qs);
}

/* The wide scan stops at the pair budget, so it must not decode the suffix
 * it never compares: the query string here is 8 MiB and its first pair
 * exhausts maxKeys. Without the hook compiled in, the answer is still
 * checked; with it, the decoded-unit count is too. */
static void check_bounded_decode(void) {
  enum { SUFFIX = 8u << 20 };
  static const char head[] = "a=1\xC3\xA9"; /* the pair, then its sep */
  char *text = malloc(sizeof head - 1 + SUFFIX);
  if (!text) abort();
  memcpy(text, head, sizeof head - 1);
  memset(text + sizeof head - 1, 'x', SUFFIX);
  ScrStr *qs = scr_str_new(text, sizeof head - 1 + SUFFIX);
  ScrStr *sep = scr_str_new("\xC3\xA9", 2); /* non-ASCII: the wide scan */
  const Want a_one[] = {{"a", "1"}};
#ifdef SCR_QS_TEST
  scr_qs_test_units_decoded = 0;
#endif
  check_parse("bounded decode", qs, sep, NULL, 1, a_one, 1);
#ifdef SCR_QS_TEST
  if (scr_qs_test_units_decoded > 1024) {
    char buf[64];
    snprintf(buf, sizeof buf, "decoded %zu units", scr_qs_test_units_decoded);
    current = "bounded decode";
    fail("the scan decoded past its pair budget:", buf);
  }
#endif
  scr_str_release(sep);
  scr_str_release(qs);
  free(text);
}

/* The wide scan's unit window drops the units of finished pairs, so a
 * full scan over many discarded pairs holds one chunk's worth, not a copy
 * of the input. Two 8 MiB scans with no pair budget: every unit an empty
 * pair (no output at all), and many short pairs of one repeated key. A
 * pending span that crosses a slide still slices from the right units:
 * after 1000 empty pairs, a 600-unit astral key, then its value. */
static void check_bounded_window(void) {
  enum { REPEATS = 4u << 20 };
  {
    /* 8 MiB of 'é' with sep 'é': Node answers {}. */
    char *text = malloc(2 * (size_t)REPEATS);
    if (!text) abort();
    for (size_t i = 0; i < REPEATS; i++) memcpy(text + 2 * i, "\xC3\xA9", 2);
    ScrStr *qs = scr_str_new(text, 2 * (size_t)REPEATS);
    ScrStr *sep = scr_str_new("\xC3\xA9", 2);
#ifdef SCR_QS_TEST
    scr_qs_test_units_peak_cap = 0;
#endif
    check_parse("bounded window over empty pairs", qs, sep, NULL, 0, NULL, 0);
#ifdef SCR_QS_TEST
    if (scr_qs_test_units_peak_cap > 1024) {
      char buf[64];
      snprintf(buf, sizeof buf, "window grew to %zu units", scr_qs_test_units_peak_cap);
      fail("the scan kept the units of finished pairs:", buf);
    }
#endif
    scr_str_release(sep);
    scr_str_release(qs);
    free(text);
  }
  {
    /* "é" x 1000, then 300 🎉 (600 units) + "=v", sep 'é': the key's span
     * starts in one chunk and ends three chunks later, across slides. */
    enum { EMPTY = 1000, ASTRAL = 300 };
    size_t n = 2 * EMPTY + 4 * ASTRAL + 2;
    char *text = malloc(n);
    char *key = malloc(4 * ASTRAL + 1);
    if (!text || !key) abort();
    for (size_t i = 0; i < EMPTY; i++) memcpy(text + 2 * i, "\xC3\xA9", 2);
    for (size_t i = 0; i < ASTRAL; i++) {
      memcpy(text + 2 * EMPTY + 4 * i, "\xF0\x9F\x8E\x89", 4);
      memcpy(key + 4 * i, "\xF0\x9F\x8E\x89", 4);
    }
    memcpy(text + 2 * EMPTY + 4 * ASTRAL, "=v", 2);
    key[4 * ASTRAL] = '\0';
    const Want want[] = {{key, "v"}};
    ScrStr *qs = scr_str_new(text, n);
    ScrStr *sep = scr_str_new("\xC3\xA9", 2);
    check_parse("pending span across a window slide", qs, sep, NULL, 0, want, 1);
    scr_str_release(sep);
    scr_str_release(qs);
    free(key);
    free(text);
  }
#ifdef SCR_QS_TEST
  {
    /* 8 MiB of "a=1é": 2 Mi pairs of key 'a', which grows the answer's
     * array but must not grow the unit window. */
    enum { PAIRS = 2u << 20 };
    char *text = malloc(5 * (size_t)PAIRS);
    if (!text) abort();
    for (size_t i = 0; i < PAIRS; i++) memcpy(text + 5 * i, "a=1\xC3\xA9", 5);
    ScrStr *qs = scr_str_new(text, 5 * (size_t)PAIRS);
    ScrStr *sep = scr_str_new("\xC3\xA9", 2);
    ScrMap *out = scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_REF, &map_ops);
    current = "bounded window over finished pairs";
    cases_run++;
    scr_qs_test_units_peak_cap = 0;
    scr_qs_parse_into(out, qs, sep, NULL, 0, 0, 1);
    if (scr_map_size(out) != 1) fail("entry count", NULL);
    if (scr_qs_test_units_peak_cap > 1024) {
      char buf[64];
      snprintf(buf, sizeof buf, "window grew to %zu units", scr_qs_test_units_peak_cap);
      fail("the scan kept the units of finished pairs:", buf);
    }
    scr_map_release(out);
    scr_str_release(sep);
    scr_str_release(qs);
    free(text);
  }
#endif
}

/* The wide scan decodes the query string a chunk at a time, so a separator
 * that straddles a chunk edge must still match, and a long astral run that
 * crosses one must still re-encode byte for byte. */
static void check_chunk_boundary(void) {
  {
    /* "k=" + 253 'x' + "éè": the two-unit sep starts at unit 255, the last
     * unit of the first 256-unit chunk. */
    char text[2 + 253 + 4];
    memcpy(text, "k=", 2);
    memset(text + 2, 'x', 253);
    memcpy(text + 255, "\xC3\xA9\xC3\xA8", 4);
    char value[254];
    memset(value, 'x', 253);
    value[253] = '\0';
    const Want want[] = {{"k", value}};
    ScrStr *qs = scr_str_new(text, sizeof text);
    ScrStr *sep = scr_str_new("\xC3\xA9\xC3\xA8", 4);
    check_parse("separator across a chunk edge", qs, sep, NULL, 1000, want, 1);
    scr_str_release(sep);
    scr_str_release(qs);
  }
  {
    /* "k=" + 200 😀 (800 bytes, 400 units) + "éè": the value is re-encoded
     * from units decoded past the first chunk. */
    enum { ASTRAL = 200 };
    char text[2 + ASTRAL * 4 + 4];
    memcpy(text, "k=", 2);
    char *at = text + 2;
    for (int i = 0; i < ASTRAL; i++, at += 4) memcpy(at, "\xF0\x9F\x98\x80", 4);
    memcpy(at, "\xC3\xA9\xC3\xA8", 4);
    char *value = malloc(ASTRAL * 4 + 1);
    if (!value) abort();
    for (int i = 0; i < ASTRAL; i++) memcpy(value + i * 4, "\xF0\x9F\x98\x80", 4);
    value[ASTRAL * 4] = '\0';
    const Want want[] = {{"k", value}};
    ScrStr *qs = scr_str_new(text, sizeof text);
    ScrStr *sep = scr_str_new("\xC3\xA9\xC3\xA8", 4);
    check_parse("astral value across a chunk edge", qs, sep, NULL, 1000, want, 1);
    scr_str_release(sep);
    scr_str_release(qs);
    free(value);
  }
}

int main(void) {
  /* aè1 with sep é and eq è: both are C3-lead characters. */
  const Want a_one[] = {{"a", "1"}};
  check_case("accent", "a\xC3\xA8"
                       "1",
             "\xC3\xA9", "\xC3\xA8", a_one, 1);
  /* a€1 with sep ₫ and eq €: both are E2 82-lead characters. */
  check_case("currency", "a\xE2\x82\xAC"
                         "1",
             "\xE2\x82\xAB", "\xE2\x82\xAC", a_one, 1);
  /* a🎉1 with sep 😀 and eq 🎉: distinct high surrogates (D83C, D83D). */
  check_case("astral", "a\xF0\x9F\x8E\x89"
                       "1",
             "\xF0\x9F\x98\x80", "\xF0\x9F\x8E\x89", a_one, 1);
  /* a😀1 with sep 😁 and eq 😀: one high surrogate (D83D) in common, so
   * Node never matches the eq either. */
  const Want astral_key[] = {{"a\xF0\x9F\x98\x80"
                              "1",
                              ""}};
  check_case("shared high surrogate", "a\xF0\x9F\x98\x80"
                                      "1",
             "\xF0\x9F\x98\x81", "\xF0\x9F\x98\x80", astral_key, 1);
  /* A non-ASCII sep with the default eq still matches. */
  const Want sep_only[] = {{"a\xC3\xA8"
                            "1&b",
                            "2"}};
  check_case("non-ascii sep", "a\xC3\xA8"
                              "1&b=2",
             "\xC3\xA9", NULL, sep_only, 1);
  /* A non-ASCII eq nothing matches leaves the pair as one key. */
  const Want no_match[] = {{"x=y", ""}};
  check_case("no match", "x=y", "\xC3\xA9", "\xC3\xA8", no_match, 1);
  /* A lone surrogate as the eq (WTF-8 ED A0 BC) still matches. */
  check_case("lone surrogate eq", "a\xED\xA0\xBC"
                                  "1",
             "\xF0\x9F\x98\x80", "\xED\xA0\xBC", a_one, 1);
  /* The ASCII fast path is unchanged. */
  const Want plain[] = {{"a", "1"}, {"b", "2"}};
  check_case("ascii defaults", "a=1&b=2", NULL, NULL, plain, 2);
  /* Key characters that set keyEncoded must not feed the value's encode
   * check: after '%3a%ba' the value '%€' stays undecoded (Node's
   * "Don't let key characters affect value encoding"). keyEncoded and
   * valEncoded are separate, but they share encodeCheck. */
  const Want encoded_key[] = {{":\xEF\xBF\xBD", "%\xE2\x82\xAC"}};
  check_case("encoded key does not mark the value", "%3a%baX%\xE2\x82\xAC", NULL, "X",
             encoded_key, 1);

  /* Malformed input: a string is not always well-formed (scr_env_get copies
   * raw OS bytes), so decoding must stay inside the supplied length. Each
   * malformed sequence is one U+FFFD (EF BF BD), consumed by its maximal
   * subpart. Node v24's answers, given the same bytes through
   * Buffer.toString('utf8'):
   *   node -e 'console.log(require("node:querystring").parse(
   *            Buffer.from("a\xF0", "latin1").toString("utf8"), "é", "è"))' */

  /* A four-byte lead as the last byte: the read that used to run past the
   * string. */
  const Want a_fffd[] = {{"a\xEF\xBF\xBD", ""}};
  check_case("truncated four-byte lead at the end", "a\xF0", "\xC3\xA9", "\xC3\xA8",
             a_fffd, 1);
  /* A truncated three-byte sequence before the eq: one replacement, and the
   * eq still matches right after it. */
  const Want a_fffd_one[] = {{"a\xEF\xBF\xBD", "1"}};
  check_case("truncated three-byte sequence before eq", "a\xE2\x82=1", "\xC3\xA9", NULL,
             a_fffd_one, 1);
  /* Two stray continuation bytes: one replacement each. */
  const Want two_fffd[] = {{"a\xEF\xBF\xBD\xEF\xBF\xBD=1", ""}};
  check_case("stray continuation bytes", "a\x80\x80=1", "\xC3\xA9", "\xC3\xA8", two_fffd,
             1);
  /* 0xF5 is not a leading byte. */
  const Want f5_fffd[] = {{"a\xEF\xBF\xBD"
                           "b",
                           "1"}};
  check_case("invalid lead byte", "a\xF5"
                                  "b=1",
             "\xC3\xA9", NULL, f5_fffd, 1);
  /* Truncated sequences with the default sep and a non-ASCII eq: the pair
   * separator still splits them. */
  const Want split_fffd[] = {{"a\xEF\xBF\xBD", ""}, {"b\xEF\xBF\xBD", ""}};
  check_case("truncated sequences around an ascii sep", "a\xF0&b\xC3", NULL, "\xC3\xA8",
             split_fffd, 2);
  /* A truncated four-byte lead as the separator: it decodes to U+FFFD, and a
   * query holding one still splits on it. This read used to run past the
   * separator's own allocation. */
  const Want fffd_split[] = {{"a", ""}, {"b", "1"}};
  check_case("truncated separator", "a\xEF\xBF\xBD"
                                    "b=1",
             "\xF0", NULL, fffd_split, 2);

  check_bounded_decode();
  check_chunk_boundary();
  check_bounded_window();

  if (failures) {
    fprintf(stderr, "%d failure(s)\n", failures);
    return 1;
  }
  printf("%zu/%zu cases passed\n", cases_run, cases_run);
  return 0;
}
