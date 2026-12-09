/* SCR_STR_MAX_CAP boundary checks at a reduced cap of 200 bytes, so the
 * cases run with small allocations. A lone high surrogate followed by a
 * lone low one stores one four-byte character: the seam-aware width check
 * must admit a result that reaches the cap only after that fusion, in both
 * scr_str_replace_bytes and the JSON buffer's scr_jb_write. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

static bool is_range_error(void) {
  ScrExcCell *cell = scr_exc_current_cell();
  bool ok = scr_exc_pending() && cell->kind == SCR_EXC_OBJ;
  if (ok) {
    ScrError *e = (ScrError *)cell->payload;
    ok = e->name != NULL && strcmp(e->name->data, "RangeError") == 0 && e->message != NULL &&
         strcmp(e->message->data, "Invalid string length") == 0;
  }
  if (scr_exc_pending()) scr_exc_clear();
  return ok;
}

static void check(const char *what, bool ok) {
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
}

int main(void) {
  static const char high[] = "\xED\xA0\x80";
  static const char low[] = "\xED\xB0\x80";
  static const char pair[] = "\xF0\x90\x80\x80";
  /* The subject's last byte is the match; replacing it with the lone low
   * surrogate completes the pair of the lone high surrogate before it. */
  char subject_bytes[200];
  memset(subject_bytes, 'a', 196);
  memcpy(subject_bytes + 196, high, 3);
  subject_bytes[199] = 'X';
  scr_wtf8_lone = true;

  ScrStr *subject = scr_str_new(subject_bytes, sizeof subject_bytes);
  ScrStr *pattern = scr_str_new("X", 1);
  ScrStr *replacement = scr_str_new(low, 3);
  ScrStr *replaced = scr_str_replace_bytes(subject, pattern->data, pattern->len, replacement, false);
  check("replace bytes fused at cap", !scr_exc_pending() && replaced->len == SCR_STR_MAX_CAP &&
                                         memcmp(replaced->data, subject_bytes, 196) == 0 &&
                                         memcmp(replaced->data + 196, pair, 4) == 0);
  scr_str_release(replaced);

  /* One more result byte than the cap refuses it. */
  char over_bytes[199];
  memset(over_bytes, 'a', 195);
  memcpy(over_bytes + 195, high, 3);
  over_bytes[198] = 'X';
  char over_rep[5];
  memcpy(over_rep, low, 3);
  over_rep[3] = 'Y';
  over_rep[4] = 'Z';
  ScrStr *over_subject = scr_str_new(over_bytes, sizeof over_bytes);
  ScrStr *over_replacement = scr_str_new(over_rep, sizeof over_rep);
  ScrStr *over = scr_str_replace_bytes(over_subject, pattern->data, pattern->len, over_replacement,
                                       false);
  check("replace bytes over cap throws", is_range_error());
  scr_str_release(over);
  scr_str_release(over_replacement);
  scr_str_release(over_subject);

  /* The JSON buffer reserves the fused width for the same seam. */
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_write(&b, subject_bytes, 196);
  scr_jb_write(&b, high, 3);
  scr_jb_write(&b, low, 3);
  check("json write fused at cap", !scr_exc_pending() && b.len == SCR_STR_MAX_CAP);
  ScrStr *json = scr_jb_finish(&b);
  check("json finish keeps fused pair", json->len == SCR_STR_MAX_CAP &&
                                            memcmp(json->data + 196, pair, 4) == 0);
  scr_str_release(json);

  scr_jb_init(&b);
  char a197[197];
  memset(a197, 'a', sizeof a197);
  scr_jb_write(&b, a197, sizeof a197);
  scr_jb_write(&b, high, 3);
  scr_jb_write(&b, low, 3);
  check("json write over cap throws", is_range_error());
  scr_jb_abandon(&b);

  scr_str_release(replacement);
  scr_str_release(pattern);
  scr_str_release(subject);
  printf(failures ? "string cap boundary checks FAILED\n" : "string cap boundary checks passed\n");
  return failures != 0;
}
