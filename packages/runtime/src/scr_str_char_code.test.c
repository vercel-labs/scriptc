/* White-box check for the character append's range check: a head already at
 * SCR_STR_MAX_CAP cannot take one more unit, and the builder must report
 * Node's catchable "Invalid string length" RangeError rather than silently
 * answering the unchanged head (the caller only observes the pending
 * exception). Built by scr_str_char_code.test.ts against scr_string.c with
 * unused sections dropped, so the head is a bare header: the overflow path
 * never reads its bytes. */
#undef NDEBUG
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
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

/* The path under test never converts a fractional code or aborts. */
uint32_t scr_to_uint32(double d) { return (uint32_t)(int64_t)d; }
_Noreturn void scr_trap(const char *message) {
  (void)message;
  abort();
}

int main(void) {
  ScrStr *head = malloc(sizeof(ScrStr) + 1);
  assert(head);
  memset(head, 0, sizeof(ScrStr));
  head->rc = 1;
  head->len = SCR_STR_MAX_CAP;
  head->cap = SCR_STR_MAX_CAP;
  head->ascii = 1;
  assert(throws == 0);
  /* U+20AC is a three-byte heap piece, so the overflow path also releases it. */
  ScrStr *out = scr_str_concat_move_char_code(head, 8364.0);
  assert(out == head);
  assert(throws == 1);
  assert(throw_kind == SCR_ERR_RANGE);
  assert(strcmp(thrown, "Invalid string length") == 0);
  free(head);
  printf("char-code append past the cap: RangeError \"%s\"\n", thrown);
  return 0;
}
