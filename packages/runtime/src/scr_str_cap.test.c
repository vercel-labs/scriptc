/* White-box check for the builders' seam-aware width accounting
 * (scr_string.h) and for the fused write: a piece whose leading lone low
 * surrogate completes the pair of the lone high surrogate before it stores
 * the pair's four bytes, two fewer than the two three-byte units. The
 * builders therefore check the result's ACTUAL width, so a result at the
 * cap that the temporary six-byte seam form would refuse is admitted. The
 * limits here are a few bytes, so the check allocates nothing. */
#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

/* The runtime's error delivery, recorded instead of delivered. */
static int throws;
static int throw_kind;
static char thrown[64];

void scr_throw_error_msg(int kind, const char *message, size_t len) {
  throws++;
  throw_kind = kind;
  assert(len < sizeof thrown);
  memcpy(thrown, message, len);
  thrown[len] = 0;
}

int main(void) {
  /* A lone high surrogate and a lone low one, three WTF-8 bytes each. */
  static const char high[] = "\xED\xA0\x80";
  static const char low[] = "\xED\xB0\x80";
  static const char plain[] = "abc";
  /* Until the runtime notes a lone surrogate, nothing fuses. */
  assert(!scr_wtf8_any());
  scr_wtf8_lone = true;

  /* The pair completes at the seam: six bytes of units take four. */
  size_t len = 0;
  assert(scr_str_add_width(&len, NULL, 0, high, 3, 8));
  assert(len == 3);
  assert(scr_str_add_width(&len, high, 3, low, 3, 8));
  assert(len == 4);
  /* The same piece at a limit equal to the fused width fits... */
  len = 3;
  assert(scr_str_add_width(&len, high, 3, low, 3, 4));
  assert(len == 4);
  /* ... and one byte less refuses it, leaving the length alone. */
  len = 3;
  assert(!scr_str_add_width(&len, high, 3, low, 3, 3));
  assert(len == 3);
  /* Pieces without a lone surrogate at the seam add their own width. */
  len = 0;
  assert(scr_str_add_width(&len, NULL, 0, plain, 3, 6));
  assert(scr_str_add_width(&len, plain, 3, plain, 3, 6));
  assert(len == 6);
  assert(!scr_str_add_width(&len, plain, 3, plain, 3, 6));
  /* A pair needs both sides: two highs keep their own three bytes each. */
  len = 0;
  assert(scr_str_add_width(&len, NULL, 0, high, 3, 6));
  assert(scr_str_add_width(&len, high, 3, high, 3, 6));
  assert(len == 6);

  /* The write side stores the pair's character (U+10000, four bytes). */
  char text[8];
  memcpy(text, high, 3);
  size_t at = scr_wtf8_add_piece(text, 3, low, 3);
  assert(at == 4);
  assert(memcmp(text, "\xF0\x90\x80\x80", 4) == 0);
  /* A piece that does not join is copied as it is. */
  at = scr_wtf8_add_piece(text, 0, plain, 3);
  assert(at == 3);
  assert(memcmp(text, plain, 3) == 0);
  at = scr_wtf8_add_piece(text, 3, plain, 3);
  assert(at == 6);
  assert(memcmp(text, "abcabc", 6) == 0);

  assert(throws == 0);
  assert(throw_kind == 0 && thrown[0] == 0);
  printf("seam width: high+low takes 4 bytes, not 6; a limit of the fused width admits it\n");
  printf("fused write: the pair is U+10000 (4 bytes)\n");
  return 0;
}
