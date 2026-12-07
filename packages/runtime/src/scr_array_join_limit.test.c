/* Node's maximum string length on Array.prototype.join. The limit is forced
 * small (-DSCR_STR_MAX_UNITS=64) so a result crosses it with a few pieces:
 * the join throws Node's catchable RangeError "Invalid string length",
 * returns the empty string, and never traps. The typed string-array join
 * (scr_arr_join_str) makes the same check in UTF-16 units, so an astral
 * piece whose bytes pass the limit still counts as its two units.
 * Prints one line per check; the runner compares the output. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

static int failures;

/* A string array holding `s` once per entry. */
static ScrArr *join_parts(size_t count, const ScrStr *s) {
  ScrArr *a = scr_arr_new(SCR_ELEM_STR, count);
  for (size_t i = 0; i < count; i++) scr_arr_push_ref(a, scr_str_retain(s));
  return a;
}

static bool is_range_error(ScrStr *result) {
  ScrExcCell *cell = scr_exc_current_cell();
  bool ok = result != NULL && result->len == 0 && scr_exc_pending() && cell->kind == SCR_EXC_OBJ;
  if (ok) {
    ScrError *e = (ScrError *)cell->payload;
    ok = e->name != NULL && strcmp(e->name->data, "RangeError") == 0 && e->message != NULL &&
         strcmp(e->message->data, "Invalid string length") == 0;
  }
  if (scr_exc_pending()) scr_exc_clear();
  scr_str_release(result);
  return ok;
}

static void check_range(const char *what, ScrStr *result) {
  bool ok = is_range_error(result);
  printf("%s: %s\n", what, ok ? "RangeError" : "FAILED");
  if (!ok) failures++;
}

static void check_fits(const char *what, ScrStr *result, size_t want_len) {
  bool ok = result != NULL && result->len == want_len && !scr_exc_pending();
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
  if (scr_exc_pending()) scr_exc_clear();
  scr_str_release(result);
}

int main(void) {
  ScrStr *sep = scr_str_new("-", 1);
  ScrStr *a20 = scr_str_new("aaaaaaaaaaaaaaaaaaaa", 20);
  ScrStr *a30 = scr_str_new("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", 30);
  /* Fifteen astral characters: 60 bytes, 30 UTF-16 units. */
  ScrStr *astral = scr_str_new("\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80\xF0\x9F\x98\x80", 60);

  ScrArr *fits = join_parts(2, a20);
  check_fits("join fits", scr_arr_join(fits, sep), 41);
  scr_arr_release(fits);

  ScrArr *over = join_parts(3, a30);
  check_range("join over", scr_arr_join(over, sep));
  scr_arr_release(over);

  ScrArr *typed_fits = join_parts(2, a20);
  check_fits("typed join fits", scr_arr_join_str(typed_fits, sep), 41);
  scr_arr_release(typed_fits);

  ScrArr *typed_over = join_parts(3, a30);
  check_range("typed join over", scr_arr_join_str(typed_over, sep));
  scr_arr_release(typed_over);

  /* A sparse array long enough that the separators alone pass the runtime's
   * byte capacity: the preallocation must not trap before the length guard
   * reports Node's RangeError. */
  ScrArr *sparse = scr_arr_new(SCR_ELEM_STR, 0);
  scr_arr_set_len(sparse, 3000000000.0);
  check_range("sparse join over", scr_arr_join(sparse, sep));
  scr_arr_release(sparse);

  /* 30 + 1 + 30 units fit (61) although the pieces' 121 bytes do not. */
  ScrArr *astral_fits = join_parts(2, astral);
  check_fits("typed join counts units", scr_arr_join_str(astral_fits, sep), 121);
  scr_arr_release(astral_fits);

  scr_str_release(sep);
  scr_str_release(a20);
  scr_str_release(a30);
  scr_str_release(astral);
  if (failures == 0) printf("array join limit checks passed\n");
  return failures == 0 ? 0 : 1;
}
