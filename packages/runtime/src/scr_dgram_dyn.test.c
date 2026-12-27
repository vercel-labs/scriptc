/* White-box checks for the dynamic dgram unit's member lookup and unknown
 * method error. Both take a length-carrying key or spelling from untyped
 * code: a read must compare all of the key's bytes, and a message must hold
 * all of the callee's spelling. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "scr_platform.h"
#include "scr_runtime.h"

/* The dgram unit's block-list checks call into scr_net.c's matcher; this
 * binary links neither the net unit nor its dependencies, and the cases
 * below install no block list. */
bool scr_net_is_block_list(const ScrDyn *value) {
  (void)value;
  return false;
}

bool scr_net_block_list_blocks(const ScrDyn *list, const char *ip, int family) {
  (void)list;
  (void)ip;
  (void)family;
  return false;
}

#include "scr_dgram_dyn.c"

/* The pending exception's text, consumed. */
static void expect_type_error_text(const char *expected) {
  assert(scr_exc_pending());
  ScrCaught *caught = scr_exc_take();
  ScrStr *text = scr_caught_to_string(caught);
  assert(text->len == strlen(expected) && memcmp(text->data, expected, text->len) == 0);
  scr_str_release(text);
  scr_caught_release(caught);
}

int main(void) {
  /* A property key carries its own length: "send\0x" has six bytes and is
   * not the method "send". */
  assert(scr_dgram_dynh_get(NULL, "send\0x", 6) == NULL);
  ScrDyn *send = scr_dgram_dynh_get(NULL, "send", 4);
  assert(send != NULL);
  assert(send->kind == SCR_DYN_FUNC);
  scr_dyn_release(send);
  printf("a dynamic method read matches the key's full length\n");

  /* An unknown method's TypeError holds the whole callee spelling, however
   * long it is, as Node's message does. */
  char long_name[201];
  memset(long_name, 'a', sizeof long_name - 1);
  long_name[sizeof long_name - 1] = '\0';
  ScrDgramDyn entry;
  memset(&entry, 0, sizeof entry);
  ScrDyn *result = scr_dgram_dynh_invoke(&entry, NULL, long_name, NULL, 0, long_name);
  assert(result == NULL);
  char expected[256];
  int n = snprintf(expected, sizeof expected, "TypeError: %s is not a function", long_name);
  assert(n > 0 && (size_t)n < sizeof expected);
  expect_type_error_text(expected);
  printf("an unknown method's TypeError holds the whole callee spelling\n");

  scr_dgram_dyn_cleanup();
  return 0;
}
