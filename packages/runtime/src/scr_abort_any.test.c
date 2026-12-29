/* AbortSignal.any's storage over a chain of folds. Folding a signal in one at
 * a time used to keep every intermediate composite and its root list alive
 * behind the follower, so the live storage grew with the square of the fold
 * count. The follower now holds the deduplicated roots, and the growth is
 * linear. The ceiling is generous: linear folding over 1500 signals spends a
 * few hundred kilobytes, the square held tens of megabytes. */
#include "scr_generator.h"
#include "scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>

/* The test runner's signal accessor (scr_test.c); the runtime headers keep it
 * out of the program's surface because only tests read it. */
ScrDyn *scr_test_abort_controller_signal(ScrDyn *controller);

/* The dedup's slot comparisons (scr_fetch.c): a fixture can hold the cost to a
 * constant per root instead of a quadratic pair count. */
unsigned long long scr_test_abort_any_probes_get(void);
void scr_test_abort_any_probes_reset(void);

static int failures;

static void check(const char *what, int ok) {
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) failures++;
}

static long resident_kb(void) {
  struct rusage usage;
  if (getrusage(RUSAGE_SELF, &usage) != 0) return -1;
#if defined(__APPLE__)
  return (long)(usage.ru_maxrss / 1024);
#else
  return (long)usage.ru_maxrss;
#endif
}

int main(void) {
  /* The emitted program installs each unit's handle ops; this fixture boxes
   * abort signals, so it installs the fetch unit's before the first one. */
  scr_fetch_install();
  const size_t folds = 1500;
  scr_test_abort_any_probes_reset();
  long before = resident_kb();
  ScrDyn *follower = NULL;
  for (size_t i = 0; i < folds; i++) {
    ScrDyn *controller = scr_fetch_abort_controller_new();
    ScrDyn *signal = scr_test_abort_controller_signal(controller);
    ScrDyn *list = scr_dyn_new_arr();
    if (follower != NULL) scr_dyn_arr_push(list, follower);
    scr_dyn_arr_push(list, signal);
    ScrDyn *next = scr_fetch_abort_any(list);
    scr_dyn_release(list);
    if (follower != NULL) scr_dyn_release(follower);
    scr_dyn_release(signal);
    scr_dyn_release(controller);
    follower = next;
    if (follower == NULL) break;
  }
  long after = resident_kb();
  unsigned long long fold_probes = scr_test_abort_any_probes_get();
  printf("fold dedup probes: %llu over %zu folds\n", fold_probes, folds);
  /* Each fold copies the previous composite's roots, so the total is
   * quadratic in the fold count; a scan of the roots collected so far made it
   * cubic, which this bound would show. */
  check("folding dedupes each fold in linear work",
        fold_probes < (unsigned long long)folds * folds * 16);
  check("a chain of folds produces a composite", follower != NULL);
  long grew = after - before;
  printf("fold storage: %ld KB over %zu folds\n", grew, folds);
  check("live storage stays linear", grew >= 0 && grew < 16 * 1024);
  scr_dyn_release(follower);

  /* One batch of distinct signals: every root is inserted once, so the batch
   * costs a constant number of probes per signal. */
  const size_t batch = 1000;
  ScrDyn *many = scr_dyn_new_arr();
  ScrDyn **held = (ScrDyn **)calloc(batch, sizeof *held);
  for (size_t i = 0; i < batch; i++) {
    ScrDyn *controller = scr_fetch_abort_controller_new();
    ScrDyn *signal = scr_test_abort_controller_signal(controller);
    scr_dyn_arr_push(many, signal);
    held[i] = signal;
    scr_dyn_release(controller);
  }
  scr_test_abort_any_probes_reset();
  ScrDyn *joined = scr_fetch_abort_any(many);
  scr_dyn_release(many);
  for (size_t i = 0; i < batch; i++) scr_dyn_release(held[i]);
  free(held);
  unsigned long long batch_probes = scr_test_abort_any_probes_get();
  printf("batch dedup probes: %llu over %zu signals\n", batch_probes, batch);
  /* A scan of the roots collected so far would spend one probe per pair. */
  check("one batch of signals dedupes linearly",
        joined != NULL && batch_probes < (unsigned long long)batch * 8);
  scr_dyn_release(joined);
  if (failures != 0) {
    printf("%d checks failed\n", failures);
    return 1;
  }
  printf("abort any checks passed\n");
  return 0;
}
