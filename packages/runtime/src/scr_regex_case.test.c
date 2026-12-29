/* toUpperCase/toLowerCase on raw-byte strings (scr_regex.c). The review's
 * repro: a raw string ending in a truncated lead. The decoder must never
 * read past the buffer, and a non-scalar decodes as its lead byte, matching
 * scr_string.c. Sanitizer builds fail on any out-of-bounds read. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

typedef struct {
  const char *what;
  const uint8_t *bytes;
  size_t len;
  const uint8_t *upper;
  size_t upper_len;
  const uint8_t *lower;
  size_t lower_len;
} CaseCase;

static void check(const char *what, const ScrStr *got, const uint8_t *want, size_t want_len) {
  bool ok = got != NULL && got->len == want_len &&
            (want_len == 0 || memcmp(got->data, want, want_len) == 0);
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) {
    printf("  wanted %zu bytes, got %zu:", want_len, got ? got->len : 0);
    for (size_t i = 0; got != NULL && i < got->len; i++)
      printf(" %02x", (unsigned char)got->data[i]);
    printf("\n");
    failures++;
  }
}

static ScrStr *str(const char *text) { return scr_str_new(text, strlen(text)); }

int main(void) {
  /* Plain ASCII, valid UTF-8, and truncated sequences at and before the end
     (latine-1 letters, so the mapping is visible). */
  static const uint8_t c0[] = {'a', 'b', 'C'};
  static const uint8_t c0u[] = {'A', 'B', 'C'};
  static const uint8_t c0l[] = {'a', 'b', 'c'};
  static const uint8_t c1[] = {0xC3, 0xA9}; /* é */
  static const uint8_t c1u[] = {0xC3, 0x89}; /* É */
  static const uint8_t c1l[] = {0xC3, 0xA9};
  static const uint8_t c2[] = {'a', 0xF0}; /* 4-byte lead at the end */
  static const uint8_t c2u[] = {'A', 0xC3, 0x90}; /* U+00F0 -> U+00D0 */
  static const uint8_t c2l[] = {'a', 0xC3, 0xB0};
  static const uint8_t c3[] = {0xE2}; /* 3-byte lead alone */
  static const uint8_t c3u[] = {0xC3, 0x82}; /* U+00E2 -> U+00C2 */
  static const uint8_t c3l[] = {0xC3, 0xA2};
  static const uint8_t c4[] = {0xF0, 0x9F, 0xE2}; /* swallowed continuation */
  static const uint8_t c4u[] = {0xC3, 0x90, 0xC2, 0x9F, 0xC3, 0x82};
  static const uint8_t c4l[] = {0xC3, 0xB0, 0xC2, 0x9F, 0xC3, 0xA2};
  static const uint8_t c5[] = {0x61, 0xE2, 0x82}; /* truncated 3-byte at end */
  static const uint8_t c5u[] = {'A', 0xC3, 0x82, 0xC2, 0x82};
  static const uint8_t c5l[] = {'a', 0xC3, 0xA2, 0xC2, 0x82};
  static const uint8_t c6[] = {0xC0, 0xA9}; /* overlong lead */
  static const uint8_t c6u[] = {0xC3, 0x80, 0xC2, 0xA9};
  static const uint8_t c6l[] = {0xC3, 0xA0, 0xC2, 0xA9};

  static const CaseCase cases[] = {
    {"ascii", c0, sizeof c0, c0u, sizeof c0u, c0l, sizeof c0l},
    {"valid two-byte", c1, sizeof c1, c1u, sizeof c1u, c1l, sizeof c1l},
    {"final four-byte lead", c2, sizeof c2, c2u, sizeof c2u, c2l, sizeof c2l},
    {"final three-byte lead", c3, sizeof c3, c3u, sizeof c3u, c3l, sizeof c3l},
    {"swallowed continuation", c4, sizeof c4, c4u, sizeof c4u, c4l, sizeof c4l},
    {"truncated three-byte at end", c5, sizeof c5, c5u, sizeof c5u, c5l, sizeof c5l},
    {"overlong lead", c6, sizeof c6, c6u, sizeof c6u, c6l, sizeof c6l},
  };
  char name[64];
  for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
    const CaseCase *c = &cases[i];
    ScrBytes *data = scr_bytes_from_data(c->bytes, c->len);
    ScrStr *s = scr_str_from_bytes_raw(data);
    ScrStr *upper = scr_str_to_upper(s);
    ScrStr *lower = scr_str_to_lower(s);
    snprintf(name, sizeof name, "%s upper", c->what);
    check(name, upper, c->upper, c->upper_len);
    snprintf(name, sizeof name, "%s lower", c->what);
    check(name, lower, c->lower, c->lower_len);
    scr_str_release(upper);
    scr_str_release(lower);
    scr_str_release(s);
    scr_bytes_release(data);
  }
  /* RegExp.escape's decoder must stop at the string's end: a raw-byte
     string can end in a truncated lead. A non-scalar decodes as its lead
     byte and passes through, exactly like the shared string decoder. */
  ScrStr *escaped = scr_regexp_escape(str("a.b"));
  static const uint8_t esc_plain[] = {'\\', 'x', '6', '1', '\\', '.', 'b'};
  check("RegExp.escape keeps its escapes", escaped, esc_plain, sizeof esc_plain);
  scr_str_release(escaped);

  static const uint8_t esc_tail_bytes[2] = {0x61, 0xE2};
  ScrBytes *esc_tail_data = scr_bytes_from_data(esc_tail_bytes, 2);
  ScrStr *esc_tail = scr_str_from_bytes_raw(esc_tail_data);
  escaped = scr_regexp_escape(esc_tail);
  static const uint8_t esc_tail_want[] = {'\\', 'x', '6', '1', 0xE2};
  check("RegExp.escape on a final lead", escaped, esc_tail_want, sizeof esc_tail_want);
  scr_str_release(escaped);
  scr_str_release(esc_tail);
  scr_bytes_release(esc_tail_data);

  static const uint8_t esc_four[2] = {0xF0, 0x9F};
  ScrBytes *esc_four_data = scr_bytes_from_data(esc_four, 2);
  ScrStr *esc_four_str = scr_str_from_bytes_raw(esc_four_data);
  escaped = scr_regexp_escape(esc_four_str);
  check("RegExp.escape on a truncated four-byte lead", escaped, esc_four, sizeof esc_four);
  scr_str_release(escaped);
  scr_str_release(esc_four_str);
  scr_bytes_release(esc_four_data);

  if (failures) {
    printf("case mapping checks FAILED (%d)\n", failures);
    return 1;
  }
  printf("case mapping checks passed\n");
  return 0;
}
