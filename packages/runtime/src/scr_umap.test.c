/* scr_umap.c: a randomized run compares every operation with a plain
 * unsorted model, and explicit cases pin growth, tombstone reuse, value
 * ownership, clearing and tracing. Built with ASan+UBSan by scr_umap.test.ts. */
#include "scr_runtime.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MODEL_CAP 1024

typedef struct {
  int64_t key[MODEL_CAP];
  double val[MODEL_CAP];
  size_t n;
} Model;

static long model_find(const Model *m, int64_t k) {
  for (size_t i = 0; i < m->n; i++)
    if (m->key[i] == k) return (long)i;
  return -1;
}

static void model_set(Model *m, int64_t k, double v) {
  long i = model_find(m, k);
  if (i >= 0) {
    m->val[i] = v;
    return;
  }
  assert(m->n < MODEL_CAP);
  m->key[m->n] = k;
  m->val[m->n++] = v;
}

static bool model_delete(Model *m, int64_t k) {
  long i = model_find(m, k);
  if (i < 0) return false;
  memmove(&m->key[i], &m->key[i + 1], (m->n - (size_t)i - 1) * sizeof m->key[0]);
  memmove(&m->val[i], &m->val[i + 1], (m->n - (size_t)i - 1) * sizeof m->val[0]);
  m->n--;
  return true;
}

static uint64_t state = UINT64_C(0x243f6a8885a308d3);
static uint64_t next(void) {
  state ^= state << 13;
  state ^= state >> 7;
  state ^= state << 17;
  return state;
}

/* Keys spread over a small range (collisions and replacements) plus large
 * ids and the extremes the compiler's exact-integer proof can admit through
 * a double (2^53) and the sign boundary. */
static int64_t random_key(void) {
  static const int64_t large[] = {
    1000003, 4000037, 5000087, 9007199254740992LL, -9007199254740992LL,
    -1000000000000LL, 1000000000000LL, 4294967295LL, -2147483648LL,
    2147483647LL, 0, -1, 1, 131072, 999999937, -999999937,
  };
  uint64_t r = next() % 16;
  if (r < 12) return (int64_t)(next() % 401) - 200;
  return large[next() % (sizeof large / sizeof *large)];
}

static void randomized(void) {
  ScrUMap *m = scr_umap_new(SCR_MAP_VAL_F64, NULL);
  Model model = {0};
  for (long step = 0; step < 200000; step++) {
    int64_t k = random_key();
    unsigned op = (unsigned)(next() % 3);
    if (op == 0) {
      double v = (double)(int64_t)(next() % 100000) / 7.0;
      scr_umap_set_f64(m, k, v);
      model_set(&model, k, v);
    } else if (op == 1) {
      bool want = model_delete(&model, k);
      bool got = scr_umap_delete(m, k);
      assert(got == want);
    } else {
      double out = 0;
      bool got = scr_umap_get_f64(m, k, &out);
      long i = model_find(&model, k);
      assert(got == (i >= 0));
      if (got) assert(out == model.val[i]);
      assert(scr_umap_has(m, k) == (i >= 0));
    }
    if ((step & 1023) == 0) assert(scr_umap_size(m) == (double)model.n);
  }
  assert(scr_umap_size(m) == (double)model.n);
  for (size_t i = 0; i < model.n; i++) {
    double out = 0;
    assert(scr_umap_get_f64(m, model.key[i], &out));
    assert(out == model.val[i]);
  }
  /* The load factor leaves every probe chain an EMPTY slot to stop at. */
  assert(m->used * 10 <= (uint64_t)m->cap * 7);
  scr_umap_release(m);
}

/* Delete-heavy churn must reuse tombstones at the same capacity instead of
 * growing, and must keep every surviving value. */
static void churn(void) {
  ScrUMap *m = scr_umap_new(SCR_MAP_VAL_F64, NULL);
  for (int64_t i = 0; i < 1000; i++) scr_umap_set_f64(m, i, (double)i);
  uint32_t grown = m->cap;
  assert(grown >= 1000);
  for (int64_t i = 0; i < 900; i++) assert(scr_umap_delete(m, i));
  assert(scr_umap_size(m) == 100);
  for (int64_t i = 0; i < 900; i++) scr_umap_set_f64(m, 1000 + i, (double)(1000 + i));
  assert(scr_umap_size(m) == 1000);
  /* 1000 live + 900 tombstones in the same table: tombstones were reused or
   * the table was rebuilt, never doubled. */
  assert(m->cap == grown);
  for (int64_t i = 900; i < 1000; i++) {
    double out = -1;
    assert(scr_umap_get_f64(m, i, &out) && out == (double)i);
  }
  for (int64_t i = 1000; i < 1900; i++) {
    double out = -1;
    assert(scr_umap_get_f64(m, i, &out) && out == (double)i);
  }
  scr_umap_clear(m);
  assert(scr_umap_size(m) == 0);
  assert(m->cap == 0);
  for (int64_t i = 0; i < 1900; i++) assert(!scr_umap_has(m, i));
  scr_umap_release(m);
}

/* Reference values: set moves ownership in, get returns +1, delete and
 * clear release, and a traced map visits every live value. */
typedef struct {
  long rc;
  long value;
} Ref;

static long live_refs = 0;
static long released_refs = 0;
static long traced_visits = 0;

static void *ref_retain(void *p) {
  ((Ref *)p)->rc++;
  return p;
}

static void ref_release(void *p) {
  Ref *r = p;
  if (--r->rc == 0) {
    released_refs++;
    live_refs--;
    free(r);
  }
}

static Ref *ref_new(long value) {
  Ref *r = calloc(1, sizeof *r);
  assert(r != NULL);
  r->rc = 1;
  r->value = value;
  live_refs++;
  return r;
}

static void count_visit(void *child, void *ctx) {
  (void)child;
  (void)ctx;
  traced_visits++;
}

/* The traced value's own trace: one child edge per value. */
static void ref_trace(void *obj, ScrTraceVisit visit, void *ctx) { visit(obj, ctx); }

static const ScrMapOps ref_ops = {
  .val_retain = ref_retain,
  .val_release = ref_release,
};

static const ScrMapOps traced_ref_ops = {
  .val_retain = ref_retain,
  .val_release = ref_release,
  .val_trace = ref_trace,
};

static void references(void) {
  live_refs = 0;
  released_refs = 0;
  ScrUMap *m = scr_umap_new(SCR_MAP_VAL_REF, &ref_ops);
  for (int64_t i = 0; i < 500; i++) {
    Ref *r = ref_new(i);
    scr_umap_set_ref(m, i, r); /* moves the caller's +1 into the map */
  }
  assert(live_refs == 500);
  assert(scr_umap_size(m) == 500);
  for (int64_t i = 0; i < 500; i += 7) {
    Ref *r = scr_umap_get_ref(m, i);
    assert(r != NULL && r->value == i);
    assert(r->rc == 2); /* the map's + the read's */
    ref_release(r);
  }
  /* Overwriting releases the old value. */
  for (int64_t i = 0; i < 100; i++) {
    Ref *r = ref_new(1000 + i);
    scr_umap_set_ref(m, i, r);
  }
  assert(live_refs == 500);
  assert(released_refs == 100);
  for (int64_t i = 0; i < 100; i++) {
    Ref *r = scr_umap_get_ref(m, i);
    assert(r != NULL && r->value == 1000 + i);
    ref_release(r);
  }
  for (int64_t i = 100; i < 200; i++) assert(scr_umap_delete(m, i));
  assert(live_refs == 400);
  assert(released_refs == 200);
  scr_umap_clear(m);
  assert(live_refs == 0);
  for (int64_t i = 0; i < 200; i++) assert(!scr_umap_has(m, i));
  /* The map itself holds nothing after the clear. */
  Ref *r = ref_new(7);
  scr_umap_set_ref(m, 7, r);
  scr_umap_release(m);
  assert(live_refs == 0);

  /* Traced maps visit each live value exactly once. */
  live_refs = 0;
  traced_visits = 0;
  ScrUMap *traced = scr_umap_new(SCR_MAP_VAL_REF, &traced_ref_ops);
  for (int64_t i = 0; i < 64; i++) scr_umap_set_ref(traced, i * 3, ref_new(i));
  scr_umap_trace_v(traced, count_visit, NULL);
  assert(traced_visits == 64);
  for (int64_t i = 0; i < 20; i++) scr_umap_delete(traced, i * 3);
  traced_visits = 0;
  scr_umap_trace_v(traced, count_visit, NULL);
  assert(traced_visits == 44);
  scr_umap_release(traced);
  assert(live_refs == 0);
}

int main(void) {
  randomized();
  churn();
  references();
  puts("unordered maps passed");
  return 0;
}
