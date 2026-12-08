/* scriptc runtime — integer-keyed unordered maps (scr_umap.c). Included by
 * scr_runtime.h, which says where new declarations go.
 */
#ifndef SCR_UMAP_H
#define SCR_UMAP_H

#include <stdint.h>

#include "scr_map.h"

/* ── unordered maps (scr_umap.c) ────────────────────────────────────
 * A flat, open-addressing table for maps whose keys are integers the
 * compiler proved exact (UnorderedMap in @scriptc/experimental). Every slot
 * is 16 bytes — a sign-extended int64 key and an 8-byte value — and a
 * lookup is one Fibonacci multiply, a mask and a short linear probe. There
 * is no insertion-ordered entries array and no bucket indirection, which is
 * what makes this ~2x the hashed fallback of scr_map.c for the sparse
 * numeric-key maps a type checker keeps; it is never used for the dense
 * sequential id tables that scr_map.c's direct index already serves.
 *
 * Keys are compared as int64 values. The compiler admits only values the
 * integer-range analysis proves exact, so a double->int64 conversion at a
 * call site never rounds and the SameValueZero semantics of the source
 * `number` key are the integer equality here (-0 is 0 either way).
 *
 * Values are one uniform kind per map (like scr_map.c): f64, bool, or a
 * refcounted pointer whose RC entry points arrive in a ScrMapOps descriptor
 * (only its value adapters are used; the key side is never refcounted). A
 * value type that carries cycle headers sets val_trace: the map then takes
 * a collector header, traces every live value, and the collector teardown
 * releases the complement. Maps without a trace adapter keep the lean RC
 * header.
 *
 * Ownership matches scr_map.c: set MOVES a reference value in (+1;
 * replacing releases the old one), get returns +1 on ref values (NULL =
 * absent), has/delete borrow the key, delete releases the entry's value,
 * and clear/release release every live value.
 */

/* One slot. EMPTY and TOMBSTONE are key sentinels no admitted key can be:
 * the contract admits only integers a double represents exactly, while the
 * sentinels sit at the bottom of int64. */
typedef struct {
  int64_t key;
  uint64_t val;
} ScrUMapSlot;

#define SCR_UMAP_EMPTY INT64_MIN
#define SCR_UMAP_TOMBSTONE (INT64_MIN + 1)

/* The first cache line holds the counts, the table pointer and the value
 * descriptors a lookup and a mutation read. */
typedef struct ScrUMap {
  size_t rc; /* SIZE_MAX = immortal (kept per convention) */
  uint32_t cap; /* power of two, 0 before the first insertion */
  uint32_t used; /* live slots + tombstones */
  uint32_t nlive; /* live entries (Map.size) */
  uint8_t val_kind; /* ScrMapValKind: F64, BOOL or REF */
  uint8_t traced; /* 1: a collector header, every live value traced */
  uint8_t shift; /* 64 - log2(cap), the Fibonacci index shift */
  const ScrMapOps *ops; /* value adapters; never NULL */
  ScrUMapSlot *slots;
} ScrUMap;

/* Fresh empty map; val_kind selects the value representation, `ops` supplies
 * the value retain/release/trace adapters (NULL for scalar values). An ops
 * with val_trace non-NULL makes the map traced. Returns +1. */
ScrUMap *scr_umap_new(int val_kind, const ScrMapOps *ops);
ScrUMap *scr_umap_retain(ScrUMap *m);
void scr_umap_release(ScrUMap *m); /* NULL-tolerant */
void *scr_umap_retain_v(void *m);
void scr_umap_release_v(void *m);
void scr_umap_trace_v(void *m, ScrTraceVisit visit, void *ctx);

double scr_umap_size(const ScrUMap *m); /* live entries */
void scr_umap_clear(ScrUMap *m);

bool scr_umap_has(const ScrUMap *m, int64_t key);
bool scr_umap_delete(ScrUMap *m, int64_t key);

/* set: the value MOVES in for _ref (replacing releases the old value). */
void scr_umap_set_f64(ScrUMap *m, int64_t key, double v);
void scr_umap_set_bool(ScrUMap *m, int64_t key, bool v);
void scr_umap_set_ref(ScrUMap *m, int64_t key, void *v);

/* get: scalar variants fill *out and return the found flag; the ref variant
 * returns +1 or NULL (values are never NULL). */
bool scr_umap_get_f64(const ScrUMap *m, int64_t key, double *out);
bool scr_umap_get_bool(const ScrUMap *m, int64_t key, bool *out);
void *scr_umap_get_ref(const ScrUMap *m, int64_t key);

#ifdef SCR_RC_AUDIT
long scr_umap_live_count(void);
void scr_umap_live_forget(void);
#endif

#endif /* SCR_UMAP_H */
