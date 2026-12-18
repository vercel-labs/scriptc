/* ICU keyword values read through uloc_getKeywordValue, made safe for a
 * caller's buffer.

 * The call reports the value's length, which is NOT bounded by the buffer:
 * a value that exactly fills it comes back with
 * U_STRING_NOT_TERMINATED_WARNING (nothing was NUL-terminated, and the
 * length equals the capacity), and a longer one with
 * U_BUFFER_OVERFLOW_ERROR reporting the full needed length. Indexing the
 * buffer by that length would write and read past its end. This helper
 * terminates only a complete value that fits, and tells the caller when the
 * keyword exists but cannot be used. */
#ifndef SCR_INTL_KEYWORD_H
#define SCR_INTL_KEYWORD_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/** 0: no keyword; 1: `buffer` holds it, NUL-terminated; 2: the keyword
 * exists but does not fit (or its status is not trusted), `buffer` is not
 * valid text. `complete` is the status was U_ZERO_ERROR, `too_long` the
 * status was U_STRING_NOT_TERMINATED_WARNING or U_BUFFER_OVERFLOW_ERROR. */
static inline int scr_intl_keyword_value(int32_t length, bool complete, bool too_long,
                                         char *buffer, size_t capacity) {
  if (length <= 0) return 0;
  if (!complete || too_long || (size_t)length >= capacity) return 2;
  buffer[length] = '\0';
  return 1;
}

#endif /* SCR_INTL_KEYWORD_H */
