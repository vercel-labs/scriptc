/* The checked-dynamic consumer operations, reached through a table the
 * dynamic object unit publishes on its first allocation.
 *
 * A container/exception unit calls these only on a value that already is a
 * checked-dynamic value. Such a value exists only when its producer (a dyn
 * constructor, JSON, an island boundary, or an untyped value's native
 * conversion) is linked, and that producer strongly references the dynamic
 * object unit. The unit fills this table before it hands out any value, so a
 * container holding one always reaches the real entry points; a program with
 * no dyn value links no such unit and never executes the paths. Before the
 * first install (and in that no-value program) the pointer is a no-op table,
 * so a path is never a null dereference.
 *
 * Producer constructors (scr_dyn_new_*, obj_set on a fresh value, ...) stay
 * direct references: they decide whether the unit is linked at all. */
#ifndef SCR_DYN_OPS_H
#define SCR_DYN_OPS_H

#include "scr_dyn.h"

typedef struct ScrDynConsumerOps {
  void (*release)(ScrDyn *d);
  void (*release_v)(void *d);
  void *(*retain_v)(void *d);
} ScrDynConsumerOps;

extern const ScrDynConsumerOps *scr_dyn_consumer_ops;

/* The table is installed by whichever thread first allocates a
 * checked-dynamic value (or throws one) and read by every thread, so the
 * pointer is published with release semantics and read with acquire
 * semantics. A plain load/store would be a data race as soon as a Worker
 * starts before the parent allocates. */
static inline const ScrDynConsumerOps *scr_dyn_consumer_ops_acquire(void) {
  return __atomic_load_n(&scr_dyn_consumer_ops, __ATOMIC_ACQUIRE);
}
static inline void scr_dyn_consumer_ops_publish(const ScrDynConsumerOps *ops) {
  __atomic_store_n(&scr_dyn_consumer_ops, ops, __ATOMIC_RELEASE);
}

#endif
