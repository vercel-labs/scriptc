/* The UTF-16 length and characters of a raw byte string against Node's
 * decoder. Node writes one U+FFFD for a maximal subpart of a malformed
 * sequence, so that subpart is one unit and has one character. Prints the
 * length, the string's own bytes, and one line per unit. */
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int hex_value(int c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  const char *hex = argv[1];
  size_t n = strlen(hex) / 2;
  uint8_t *bytes = malloc(n ? n : 1);
  if (!bytes) return 2;
  for (size_t i = 0; i < n; i++) {
    int hi = hex_value(hex[i * 2]), lo = hex_value(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return 2;
    bytes[i] = (uint8_t)((hi << 4) | lo);
  }
  ScrBytes *data = scr_bytes_from_data(bytes, n);
  ScrStr *s = scr_str_from_bytes_raw(data);
  double length = (double)scr_str_utf16_len(s);
  printf("length %.0f\nsliced ", length);
  for (size_t i = 0; i < s->len; i++) printf("%02x", (unsigned char)s->data[i]);
  printf("\n");
  /* An index past a 32-bit size_t (2^32) is out of range for every string:
   * the conversion must answer each read's sentinel, not wrap to 0. */
  printf(
      "far %.0f %.0f\n",
      scr_str_cp_code_at_index(s, 4294967296.0),
      scr_str_byte_at(s, 4294967296.0));
  for (size_t i = 0; i < (size_t)length; i++) {
    ScrStr *c = scr_str_char_at(s, (double)i);
    if (c == NULL || c->len == 0) {
      printf("unit %zu empty\n", i);
    } else {
      printf("unit %zu ", i);
      for (size_t k = 0; k < c->len; k++) printf("%02x", (unsigned char)c->data[k]);
      printf("\n");
    }
    if (c != NULL) scr_str_release(c);
  }
  scr_str_release(s);
  scr_bytes_release(data);
  free(bytes);
  return 0;
}
