/* Raw byte strings through the UTF-8 consumers, on random input: the buffer
 * may end anywhere inside a sequence and hold any byte. Drives charAt, slice,
 * substring, indexOf, lastIndexOf and negative-index reads at random offsets
 * with the sanitized build, whose cursor assert checks that a walked unit count
 * never falls behind the bytes it covers. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned long long state = 88172645463325252ull;

static unsigned rnd(void) {
  state ^= state << 13;
  state ^= state >> 7;
  state ^= state << 17;
  return (unsigned)(state >> 32);
}

int main(void) {
  size_t iterations = 2000000;
  const char *configured = getenv("SCR_FUZZ_ITERS");
  if (configured != NULL && configured[0] != '\0') iterations = (size_t)strtoul(configured, NULL, 10);
  for (size_t n = 0; n < iterations; n++) {
    uint8_t buffer[64];
    size_t len = 1 + rnd() % 63;
    for (size_t i = 0; i < len; i++) {
      unsigned kind = rnd() % 100;
      if (kind < 45) buffer[i] = (uint8_t)(0x20 + rnd() % 95);
      else if (kind < 65) buffer[i] = (uint8_t)(0xC2 + rnd() % 30);
      else if (kind < 80) buffer[i] = (uint8_t)(0xF0 + rnd() % 5);
      else buffer[i] = (uint8_t)(0x80 + rnd() % 64);
    }
    ScrBytes *bytes = scr_bytes_from_data(buffer, len);
    ScrStr *s = scr_str_from_bytes_raw(bytes);
    double length = scr_str_utf16_len(s);
    double reach = length + 3;
    for (int step = 0; step < 8; step++) {
      double start = (double)(rnd() % (size_t)reach);
      switch (rnd() % 5) {
        case 0: {
          ScrStr *c = scr_str_char_at(s, start);
          if (c != NULL) scr_str_release(c);
          break;
        }
        case 1: {
          ScrStr *c = scr_str_slice(s, start, start + (double)(rnd() % 6));
          if (c != NULL) scr_str_release(c);
          break;
        }
        case 2: {
          ScrStr *c = scr_str_substring(s, start, start + (double)(rnd() % 6));
          if (c != NULL) scr_str_release(c);
          break;
        }
        case 3: {
          ScrStr *needle = scr_str_slice(s, start, start + (double)(rnd() % 3));
          if (needle != NULL) {
            (void)scr_str_index_of(s, needle, 0);
            (void)scr_str_last_index_of(s, needle);
            scr_str_release(needle);
          }
          break;
        }
        default: {
          ScrStr *c = scr_str_slice(s, length - (double)(1 + rnd() % 4), length);
          if (c != NULL) scr_str_release(c);
          break;
        }
      }
    }
    scr_str_release(s);
    scr_bytes_release(bytes);
  }
  printf("raw string fuzz ok: %zu iterations\n", iterations);
  return 0;
}
