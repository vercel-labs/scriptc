/* White-box duplicate-name check: a component's names go into an
 * open-addressed set, so recording one name compares the slots its hash
 * reaches and growing the set reinserts each slot once. The counters compiled
 * in with -DSCR_URLPATTERN_TEST_HOOKS report that work for two set sizes:
 * four times as many names must cost about four times as much, where a scan
 * over the earlier parts would cost about sixteen times, and no size may cost
 * more than a small constant per name. The duplicate check runs below the
 * capture limit too, so a repeated name there must still be found.
 * Prints one line per check; the runner compares the output. */
#if !defined(SCR_URLPATTERN_TEST_HOOKS)
#error "build scr_urlpattern.test.c with -DSCR_URLPATTERN_TEST_HOOKS"
#endif

#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* The duplicate-name set and the counters live beside the parser code; the
 * white-box binary compiles the unit itself and links the rest, the way a
 * program that uses URLPattern does. */
#include "scr_urlpattern.c"

static int failures;

/* Names "g0".."g<count-1>", each kept alive for the set, which borrows them. */
static ScrStr **make_names(size_t count) {
  ScrStr **names = calloc(count, sizeof *names);
  assert(names != NULL);
  char text[32];
  for (size_t i = 0; i < count; i++) {
    int n = snprintf(text, sizeof text, "g%zu", i);
    assert(n > 0 && (size_t)n < sizeof text);
    names[i] = scr_str_new(text, (size_t)n);
  }
  return names;
}

static void free_names(ScrStr **names, size_t count) {
  for (size_t i = 0; i < count; i++) scr_str_release(names[i]);
  free(names);
}

/* Records `count` distinct names and reports the set's work. */
static void measure(size_t count, unsigned long long *probes, unsigned long long *moves) {
  WsNameSet set;
  memset(&set, 0, sizeof set);
  ScrStr **names = make_names(count);
  ws_name_set_probes = 0;
  ws_name_set_moves = 0;
  for (size_t i = 0; i < count; i++) assert(ws_name_set_add(&set, names[i]));
  *probes = ws_name_set_probes;
  *moves = ws_name_set_moves;
  ws_name_set_free(&set);
  free_names(names, count);
}

static void check_linear(size_t small, size_t large) {
  unsigned long long small_probes, small_moves, large_probes, large_moves;
  measure(small, &small_probes, &small_moves);
  measure(large, &large_probes, &large_moves);
  unsigned long long small_work = small_probes + small_moves;
  unsigned long long large_work = large_probes + large_moves;
  printf("%zu names: %llu probes, %llu moved\n", small, small_probes, small_moves);
  printf("%zu names: %llu probes, %llu moved\n", large, large_probes, large_moves);
  /* Four times the names may cost up to six times the work: the set's probes
   * and its reinsertions both grow with the number of names. Comparing each
   * name against the earlier ones would grow with their square. */
  bool scaled = large_work <= small_work * 6;
  printf("scaling %zu to %zu: %s\n", small, large, scaled ? "linear" : "FAILED");
  if (!scaled) failures++;
  /* A scan of `large` names would already compare hundreds per name at this
   * size, so a per-name bound is what a quadratic check cannot meet. */
  bool bounded = large_work <= 16 * (unsigned long long)large;
  printf("%zu names cost at most 16 per name: %s\n", large, bounded ? "yes" : "FAILED");
  if (!bounded) failures++;
}

/* A repeated name below the capture limit is still reported as a duplicate. */
static void check_duplicate(size_t count, const char *again) {
  WsNameSet set;
  memset(&set, 0, sizeof set);
  ScrStr **names = make_names(count);
  for (size_t i = 0; i < count; i++) assert(ws_name_set_add(&set, names[i]));
  ScrStr *duplicate = scr_str_new(again, strlen(again));
  bool added = ws_name_set_add(&set, duplicate);
  printf("repeat of %s after %zu names: %s\n", again, count, added ? "FAILED" : "duplicate");
  if (added) failures++;
  scr_str_release(duplicate);
  ws_name_set_free(&set);
  free_names(names, count);
}

int main(void) {
  check_linear(1000, 4000);
  check_duplicate(200, "g7");
  if (failures == 0) printf("urlpattern name set checks passed\n");
  return failures == 0 ? 0 : 1;
}
