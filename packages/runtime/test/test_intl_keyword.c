#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "scr_intl_keyword.h"

int main(void) {
  char buffer[16];
  /* U_STRING_NOT_TERMINATED_WARNING: the value fills the buffer and
   * nothing was terminated; the length equals the capacity. */
  memset(buffer, 'x', sizeof buffer);
  assert(scr_intl_keyword_value(16, true, false, buffer, sizeof buffer) == 2);
  /* U_BUFFER_OVERFLOW_ERROR: the length is the full value, longer still. */
  assert(scr_intl_keyword_value(20, true, true, buffer, sizeof buffer) == 2);
  assert(scr_intl_keyword_value(200, false, true, buffer, sizeof buffer) == 2);
  /* The largest valid numbering keyword (8 bytes) fits and terminates. */
  memset(buffer, 'x', sizeof buffer);
  assert(scr_intl_keyword_value(8, true, false, buffer, sizeof buffer) == 1);
  assert(buffer[8] == '\0');
  /* 15 bytes (one below capacity) fit and terminate at the last byte. */
  memset(buffer, 'x', sizeof buffer);
  assert(scr_intl_keyword_value(15, true, false, buffer, sizeof buffer) == 1);
  assert(buffer[15] == '\0');
  /* Absent, and a status that is not trusted to have produced text. */
  assert(scr_intl_keyword_value(0, true, false, buffer, sizeof buffer) == 0);
  assert(scr_intl_keyword_value(-1, false, true, buffer, sizeof buffer) == 0);
  assert(scr_intl_keyword_value(12, false, false, buffer, sizeof buffer) == 2);
  printf("intl keyword buffer checks passed\n");
  return 0;
}
