/* White-box check for the UTF-16 index facts across an in-place mixed
 * concatenation whose first piece completes a surrogate pair with the
 * head's last unit. scr_wtf8_add_piece then rewrites the head's final three
 * bytes in place, so the head's cached anchors describe bytes that changed:
 * the builder must drop the index rather than carry the old terminal anchor
 * (which would land inside the fused four-byte character) forward. Built by
 * scr_str_anchor.test.ts against scr_string.c; the head is 64 KiB of 'e'
 * with an acute accent followed by a lone high surrogate, so it crosses the
 * sparse-index threshold and owns anchors before the append. */
#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Effects the path under test does not reach, recorded instead of delivered
 * or provided by other runtime translation units. */
static int throws;

void scr_throw_error_msg(int kind, const char *message, size_t len) {
  (void)kind;
  (void)message;
  (void)len;
  throws++;
}
uint32_t scr_to_uint32(double d) { return (uint32_t)(int64_t)d; }
/* No operand of the case is a number, so this formatter is never called. */
size_t scr_f64_to_str(double x, char *buf) {
  (void)x;
  (void)buf;
  abort();
}
_Noreturn void scr_trap(const char *message) {
  (void)message;
  abort();
}

#define E_ACUTE_BYTES 2
#define E_ACUTE_COUNT 32768
#define HEAD_UNITS (E_ACUTE_COUNT + 1)
#define HEAD_BYTES (E_ACUTE_BYTES * E_ACUTE_COUNT + 3)
#define HEAD_CAP (HEAD_BYTES + 8)

int main(void) {
  static const char high[] = "\xED\xA0\x80"; /* lone high surrogate */
  static const char low[] = "\xED\xB0\x80";  /* lone low surrogate */
  ScrStr *head = malloc(sizeof(ScrStr) + HEAD_CAP + 1);
  ScrStr *piece = malloc(sizeof(ScrStr) + 4);
  assert(head && piece);
  memset(head, 0, sizeof(ScrStr));
  head->rc = 1;
  head->len = HEAD_BYTES;
  head->cap = HEAD_CAP;
  for (size_t i = 0; i < E_ACUTE_COUNT; i++) {
    head->data[E_ACUTE_BYTES * i] = (char)0xC3;
    head->data[E_ACUTE_BYTES * i + 1] = (char)0xA9;
  }
  memcpy(head->data + E_ACUTE_BYTES * E_ACUTE_COUNT, high, sizeof high - 1);
  head->data[HEAD_BYTES] = 0;
  memset(piece, 0, sizeof(ScrStr));
  piece->rc = 1;
  piece->len = sizeof low - 1;
  piece->cap = sizeof low - 1;
  memcpy(piece->data, low, sizeof low);
  scr_wtf8_lone = true;

  /* Reading the length claims the sparse index and its old terminal
   * anchor (HEAD_UNITS, HEAD_BYTES). */
  assert(scr_str_utf16_len(head) == HEAD_UNITS);

  ScrStr *parts[1] = {piece};
  ScrStr *out = scr_str_concat_mixed(head, parts, NULL, 1);
  assert(out == head);
  assert(head->len == HEAD_BYTES + 1); /* the pair fuses: 6 bytes -> 4 */
  assert(throws == 0);

  /* N copies of a one-unit character, then the astral pair's two units. */
  double units = scr_str_utf16_len(head);
  double low_unit = scr_str_char_code_at(head, (double)HEAD_UNITS);
  printf("head-seam append: length %.0f, unit %d -> 0x%x\n", units, HEAD_UNITS,
         (unsigned)low_unit);
  assert(units == (double)HEAD_UNITS + 1);
  assert(low_unit == 0xDC00);
  free(head);
  free(piece);
  return 0;
}
