/* The consumer table's publication protocol: a worker may publish the real
 * table while other threads read it, so the pointer must be a release store
 * and acquire loads. ThreadSanitizer proves the protocol; the plain build
 * runs the same program as a smoke test. */
#include "scr_dyn_ops.h"

#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>

static atomic_int releases;

static void plain_release(ScrDyn *d) {
  (void)d;
  atomic_fetch_add(&releases, 1);
}
static void plain_release_v(void *d) { plain_release((ScrDyn *)d); }
static void *plain_retain_v(void *d) { return d; }

static const ScrDynConsumerOps real = {
    .release = plain_release,
    .release_v = plain_release_v,
    .retain_v = plain_retain_v,
};

/* The table a program starts with (scr_context.c's no-op table). */
static const ScrDynConsumerOps none = {
    .release = plain_release,
    .release_v = plain_release_v,
    .retain_v = plain_retain_v,
};
const ScrDynConsumerOps *scr_dyn_consumer_ops = &none;

static void *publisher(void *arg) {
  (void)arg;
  for (int i = 0; i < 1000; i++) scr_dyn_consumer_ops_publish(&real);
  return NULL;
}

int main(void) {
  pthread_t threads[4];
  for (int i = 0; i < 4; i++) pthread_create(&threads[i], NULL, publisher, NULL);
  for (int i = 0; i < 20000; i++) {
    const ScrDynConsumerOps *ops = scr_dyn_consumer_ops_acquire();
    ops->release(NULL);
  }
  for (int i = 0; i < 4; i++) pthread_join(threads[i], NULL);
  printf("released %d\n", atomic_load(&releases) > 0 ? 1 : 0);
  return 0;
}
