/* Integer-keyed unordered maps — the flat open-addressing design (see
 * scr_umap.h for the API contract). One 16-byte slot per entry, a linear
 * probe over Fibonacci-hashed bucket indices, tombstones on delete, and a
 * rebuild when the table is 70% occupied. A rebuild drops tombstones and
 * only doubles the table when the live entries need it, so a map that
 * repeatedly deletes and inserts keeps its storage.
 *
 * Values are released through the ScrMapOps value adapters; the key side is
 * an int64 and owns nothing. A traced value type gives the map a collector
 * header and one traced edge per live value, exactly like scr_map.c.
 */
#include "scr_runtime.h"

#include <string.h>

/* Live heap-map count for the RC audit lane (-DSCR_RC_AUDIT); same contract
 * as scr_map_live_count in scr_map.c. */
#ifdef SCR_RC_AUDIT
static SCR_TL long scr_lumaps = 0;
long scr_umap_live_count(void) { return scr_lumaps; }
/* A published map is immortal: it is never freed, so it leaves the count. */
void scr_umap_live_forget(void) { scr_lumaps--; }
#endif

static void scr_umap_oom(void) {
  scr_trap("scriptc: out of memory\n");
}

/* The table never exceeds 2^31 slots: cap is a uint32 and doubles. */
#define SCR_UMAP_MAX_CAP UINT32_C(0x40000000)
#define SCR_UMAP_LOAD_NUM 7
#define SCR_UMAP_LOAD_DEN 10

static inline bool scr_umap_slot_live(const ScrUMapSlot *s) {
  return s->key != SCR_UMAP_EMPTY && s->key != SCR_UMAP_TOMBSTONE;
}

/* The bucket for a key: the top bits of a 64-bit Fibonacci hash, so small
 * sequential ids and packed id/kind words spread across the table. `shift`
 * is 64 - log2(cap), kept on the map (`cap` is a power of two >= 16). */
static inline uint32_t scr_umap_index(int64_t key, uint8_t shift) {
  uint64_t h = (uint64_t)key * UINT64_C(0x9e3779b97f4a7c15);
  return (uint32_t)(h >> shift);
}

static inline uint8_t scr_umap_shift(uint32_t cap) {
  uint8_t bits = 0;
  while ((UINT32_C(1) << bits) < cap) bits++;
  return (uint8_t)(64 - bits);
}

static inline void scr_umap_release_val(ScrUMap *m, uint64_t val) {
  if (m->val_kind == SCR_MAP_VAL_REF) m->ops->val_release((void *)(uintptr_t)val);
}

/* Allocates zeroed slots for `cap` (every key EMPTY). */
static ScrUMapSlot *scr_umap_slots_alloc(uint32_t cap) {
  if (cap > SCR_UMAP_MAX_CAP || cap > SIZE_MAX / sizeof(ScrUMapSlot)) scr_umap_oom();
  ScrUMapSlot *slots = scr_mem_alloc((size_t)cap * sizeof(ScrUMapSlot));
  if (!slots) scr_umap_oom();
  memset(slots, 0, (size_t)cap * sizeof(ScrUMapSlot));
  /* 0 is a valid key; fill the keys with EMPTY, not zero bytes. */
  for (uint32_t i = 0; i < cap; i++) slots[i].key = SCR_UMAP_EMPTY;
  return slots;
}

static void scr_umap_slots_free(ScrUMap *m) {
  if (m->slots) scr_mem_free(m->slots);
  m->slots = NULL;
  m->cap = 0;
  m->used = 0;
  m->nlive = 0;
  m->shift = 0;
}

/* Moves the live slots into a fresh table of `cap`. The values keep their
 * ownership; tombstones are dropped. */
static void scr_umap_rebuild(ScrUMap *m, uint32_t cap) {
  ScrUMapSlot *old = m->slots;
  uint32_t oldcap = m->cap;
  uint32_t live = m->nlive;
  m->slots = scr_umap_slots_alloc(cap);
  m->cap = cap;
  m->shift = scr_umap_shift(cap);
  m->used = live;
  m->nlive = 0;
  for (uint32_t i = 0; i < oldcap; i++) {
    if (!scr_umap_slot_live(&old[i])) continue;
    uint32_t mask = cap - 1;
    uint32_t j = scr_umap_index(old[i].key, m->shift);
    while (m->slots[j].key != SCR_UMAP_EMPTY) j = (j + 1) & mask;
    m->slots[j] = old[i];
    m->nlive++;
  }
  if (old) scr_mem_free(old);
}

/* Makes room for one absent key: a rebuild at the same size when tombstones
 * alone cause the load, otherwise a doubling. */
static void scr_umap_reserve(ScrUMap *m) {
  if (m->cap == 0) {
    scr_umap_rebuild(m, 16);
    return;
  }
  if ((uint64_t)(m->used + 1) * SCR_UMAP_LOAD_DEN <= (uint64_t)m->cap * SCR_UMAP_LOAD_NUM)
    return;
  if ((uint64_t)(m->nlive + 1) * SCR_UMAP_LOAD_DEN <= (uint64_t)m->cap * SCR_UMAP_LOAD_NUM) {
    scr_umap_rebuild(m, m->cap);
    return;
  }
  if (m->cap >= SCR_UMAP_MAX_CAP) scr_umap_oom();
  scr_umap_rebuild(m, m->cap * 2);
}

/* The slot holding `key`, or NULL. */
static ScrUMapSlot *scr_umap_find(const ScrUMap *m, int64_t key) {
  if (m->cap == 0) return NULL;
  uint32_t mask = m->cap - 1;
  uint32_t i = scr_umap_index(key, m->shift);
  for (;;) {
    ScrUMapSlot *s = &m->slots[i];
    if (s->key == key) return s;
    if (s->key == SCR_UMAP_EMPTY) return NULL;
    i = (i + 1) & mask;
  }
}

/* Stores an owned value under an absent key. */
static void scr_umap_insert(ScrUMap *m, int64_t key, uint64_t val) {
  scr_umap_reserve(m);
  uint32_t mask = m->cap - 1;
  uint32_t i = scr_umap_index(key, m->shift);
  uint32_t tomb = UINT32_MAX;
  for (;;) {
    ScrUMapSlot *s = &m->slots[i];
    if (s->key == SCR_UMAP_TOMBSTONE) {
      if (tomb == UINT32_MAX) tomb = i;
    } else if (s->key == SCR_UMAP_EMPTY) {
      if (tomb != UINT32_MAX) {
        m->slots[tomb].key = key;
        m->slots[tomb].val = val;
        m->nlive++;
        return;
      }
      s->key = key;
      s->val = val;
      m->nlive++;
      m->used++;
      return;
    }
    i = (i + 1) & mask;
  }
}

/* ── lifecycle ─────────────────────────────────────────────────────────── */

static void scr_umap_trace(void *o, ScrTraceVisit visit, void *ctx) {
  ScrUMap *m = o;
  for (uint32_t i = 0; i < m->cap; i++) {
    if (scr_umap_slot_live(&m->slots[i])) visit((void *)(uintptr_t)m->slots[i].val, ctx);
  }
}

/* The collector accounts for traced edges; release only the complement. */
static void scr_umap_gcfree(void *o) {
  ScrUMap *m = o;
  scr_weak_dispose_inline(m);
  if (!m->traced) {
    for (uint32_t i = 0; i < m->cap; i++)
      if (scr_umap_slot_live(&m->slots[i])) scr_umap_release_val(m, m->slots[i].val);
  }
  if (m->slots) scr_mem_free(m->slots);
#ifdef SCR_RC_AUDIT
  scr_lumaps--;
#endif
  scr_cyc_free(m);
}

static void scr_umap_destroy(void *o) {
  ScrUMap *m = o;
  scr_weak_dispose_inline(m);
  if (m->val_kind == SCR_MAP_VAL_REF) {
    for (uint32_t i = 0; i < m->cap; i++)
      if (scr_umap_slot_live(&m->slots[i])) scr_umap_release_val(m, m->slots[i].val);
  }
  if (m->slots) scr_mem_free(m->slots);
#ifdef SCR_RC_AUDIT
  scr_lumaps--;
#endif
  if (m->traced) scr_cyc_free(m);
  else scr_mem_free(m);
}

static const ScrMapOps scr_umap_no_ops = {0};

ScrUMap *scr_umap_new(int val_kind, const ScrMapOps *ops) {
  if (!ops) ops = &scr_umap_no_ops;
  ScrUMap *m;
  if (ops->val_trace) {
    static ScrCycType cyc_type = { &scr_umap_trace, &scr_umap_gcfree, SCR_CYC_KIND_MAP };
    m = scr_cyc_alloc(sizeof *m, &cyc_type);
  } else {
    m = scr_mem_calloc_ref(sizeof *m);
    if (!m) scr_umap_oom();
  }
  m->rc = 1;
  m->val_kind = (uint8_t)val_kind;
  m->traced = ops->val_trace ? 1 : 0;
  m->ops = ops;
#ifdef SCR_RC_AUDIT
  scr_lumaps++;
#endif
  return m;
}

ScrUMap *scr_umap_retain(ScrUMap *m) {
  if (m->rc != SIZE_MAX) m->rc++;
  return m;
}

void scr_umap_release(ScrUMap *m) {
  if (!m || m->rc == SIZE_MAX) return;
  if (--m->rc == 0) {
    if (m->traced) scr_cyc_dead(m);
    scr_rc_destroy(m, scr_umap_destroy);
  } else if (m->traced) {
    scr_cyc_released(m);
  }
}

void *scr_umap_retain_v(void *m) { return scr_umap_retain((ScrUMap *)m); }
void scr_umap_release_v(void *m) { scr_umap_release((ScrUMap *)m); }
void scr_umap_trace_v(void *m, ScrTraceVisit visit, void *ctx) {
  scr_umap_trace(m, visit, ctx);
}

/* ── operations ────────────────────────────────────────────────────────── */

double scr_umap_size(const ScrUMap *m) { return (double)m->nlive; }

bool scr_umap_has(const ScrUMap *m, int64_t key) { return scr_umap_find(m, key) != NULL; }

bool scr_umap_delete(ScrUMap *m, int64_t key) {
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s == NULL) return false;
  if (m->val_kind == SCR_MAP_VAL_REF) scr_umap_release_val(m, s->val);
  s->key = SCR_UMAP_TOMBSTONE;
  s->val = 0;
  m->nlive--;
  /* An empty map keeps no table: the tombstones would otherwise pin it. */
  if (m->nlive == 0) scr_umap_slots_free(m);
  return true;
}

void scr_umap_clear(ScrUMap *m) {
  if (m->val_kind == SCR_MAP_VAL_REF) {
    for (uint32_t i = 0; i < m->cap; i++)
      if (scr_umap_slot_live(&m->slots[i])) scr_umap_release_val(m, m->slots[i].val);
  }
  scr_umap_slots_free(m);
}

void scr_umap_set_f64(ScrUMap *m, int64_t key, double v) {
  uint64_t bits;
  memcpy(&bits, &v, sizeof bits);
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s != NULL) {
    s->val = bits;
    return;
  }
  scr_umap_insert(m, key, bits);
}

void scr_umap_set_bool(ScrUMap *m, int64_t key, bool v) {
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s != NULL) {
    s->val = v ? 1 : 0;
    return;
  }
  scr_umap_insert(m, key, v ? 1 : 0);
}

void scr_umap_set_ref(ScrUMap *m, int64_t key, void *v) {
  uint64_t slot = (uint64_t)(uintptr_t)v;
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s != NULL) {
    if (m->val_kind == SCR_MAP_VAL_REF) scr_umap_release_val(m, s->val);
    s->val = slot;
    return;
  }
  scr_umap_insert(m, key, slot);
}

bool scr_umap_get_f64(const ScrUMap *m, int64_t key, double *out) {
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s == NULL) return false;
  memcpy(out, &s->val, sizeof *out);
  return true;
}

bool scr_umap_get_bool(const ScrUMap *m, int64_t key, bool *out) {
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s == NULL) return false;
  *out = s->val != 0;
  return true;
}

void *scr_umap_get_ref(const ScrUMap *m, int64_t key) {
  ScrUMapSlot *s = scr_umap_find(m, key);
  if (s == NULL) return NULL;
  return m->ops->val_retain((void *)(uintptr_t)s->val); /* +1 */
}
