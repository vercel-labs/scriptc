/* White-box checks for the handle own-property table's three rules
 * (scr_dyn_handle_props.c):
 *
 * 1. A class whose native object adopts and traces the table (ScrDynHandleOps
 *    .adopt_props) lets the collector reclaim an expando that refers back to
 *    its own handle. The fake class below is the same shape as the fetch
 *    classes: a cycle-headered native object that holds its property table.
 * 2. The serialization guard's visited set is an identity hash, so a wide
 *    JSON graph costs a lookup per object, not a scan over everything it has
 *    already visited.
 * 3. A definition the table or the class's define_own hook refuses is a
 *    rejected definition: Reflect.defineProperty answers false for it, and
 *    Object.defineProperty keeps the TypeError.
 *
 * Built by scr_handle_props_cycle.test.ts with -DSCR_CYC_TESTING and the
 * core runtime plus scr_blob.c and scr_dyn_handle_props.c. */
#include "scr_runtime.h"

#include <assert.h>
#include <stdio.h>

/* The child and dyn-invoke units are out of this white-box link. Only the
 * member query is reached by the writes below; the fake class declares no
 * inherited members, so the borrowed `read` value is the answer. */
void scr_child_on_dyn(ScrChild *child, ScrStr *event, ScrDyn *listener) {
  (void)child;
  (void)event;
  (void)listener;
}

ScrDyn *scr_dyn_inherited_read(const ScrDyn *d, const ScrStr *key, ScrDyn *read) {
  (void)d;
  (void)key;
  return read;
}

#ifdef SCR_CYC_TESTING
extern size_t scr_dyn_handle_props_seen_probes(void);
#endif

/* The checked-dynamic keyed write (`h.k = v`), borrowing its operands. */
static void setkey(ScrDyn *recv, const char *key, size_t key_len, ScrDyn *value) {
  ScrStr *k = scr_str_new(key, key_len);
  scr_dyn_key_set(recv, k, value);
  scr_str_release(k);
}

typedef struct {
  size_t rc;
  ScrDyn *props; /* adopted from the table unit */
  int freed;
  int releases;
} FakeHandle;

static int fake_freed;
static int fake_release_total;

static void fake_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  FakeHandle *h = ptr;
  if (h->props) visit(h->props, ctx);
}

static void fake_gcfree(void *ptr) {
  fake_freed++;
  scr_cyc_free(ptr);
}

static void fake_destroy(void *ptr) {
  FakeHandle *h = ptr;
  scr_dyn_release(h->props);
  h->props = NULL;
  fake_gcfree(h);
}

static ScrCycType fake_cyc_type = {
    &fake_trace, &fake_gcfree, SCR_CYC_KIND_NONE, 0};

static void *fake_retain(void *ptr) {
  ((FakeHandle *)ptr)->rc++;
  return ptr;
}

static void fake_release(void *ptr) {
  FakeHandle *h = ptr;
  h->releases++;
  fake_release_total++;
  if (--h->rc == 0) {
    scr_cyc_dead(h);
    scr_rc_destroy(h, fake_destroy);
  } else {
    scr_cyc_released(h);
  }
}

static void fake_adopt_props(void *ptr, ScrDyn *props) {
  ((FakeHandle *)ptr)->props = props;
}

static const ScrDynHandleOps fake_ops = {
    "Response", &fake_retain, &fake_release, NULL, NULL, NULL, NULL,
    .adopt_props = &fake_adopt_props};

static FakeHandle *fake_new(void) {
  FakeHandle *h = scr_cyc_alloc(sizeof *h, &fake_cyc_type);
  h->rc = 1;
  h->props = NULL;
  h->freed = 0;
  h->releases = 0;
  return h;
}

/* 1. The table's value refers back to its handle: the collector reclaims
 * the handle, the table, the value and the handle box together. */
static void check_backreference_is_collected(void) {
  FakeHandle *h = fake_new();
  ScrDyn *box = scr_dyn_new_handle(h, SCR_DYNH_FETCH_RESPONSE);
  fake_release(h); /* the constructor's reference becomes the box's */
  ScrDyn *value = scr_dyn_new_obj();
  setkey(value, "owner", 5, box);
  setkey(box, "context", 7, value);
  scr_dyn_release(value);
  scr_dyn_release(box);
  assert(h->rc == 1); /* the table's value holds the handle box */
  fake_freed = 0;
  scr_collect_cycles();
  assert(fake_freed == 1);
}

/* A handle that stays reachable keeps its table: an external reference to
 * the value makes the whole component survive the pass. */
static void check_reachable_backreference_survives(void) {
  FakeHandle *h = fake_new();
  ScrDyn *box = scr_dyn_new_handle(h, SCR_DYNH_FETCH_RESPONSE);
  fake_release(h);
  ScrDyn *value = scr_dyn_new_obj();
  ScrDyn *root = scr_dyn_new_obj();
  setkey(value, "owner", 5, box);
  setkey(box, "context", 7, value);
  setkey(root, "keep", 4, value);
  scr_dyn_release(value);
  scr_dyn_release(box);
  fake_freed = 0;
  scr_collect_cycles();
  assert(fake_freed == 0);
  assert(h->props != NULL);
  scr_dyn_release(root); /* drops the external reference */
  fake_freed = 0;
  scr_collect_cycles();
  assert(fake_freed == 1);
}

/* 2. A wide graph with no handle in it costs one lookup per object. */
static void check_wide_guard_is_linear(void) {
  FakeHandle *h = fake_new();
  ScrDyn *box = scr_dyn_new_handle(h, SCR_DYNH_FETCH_RESPONSE);
  fake_release(h);
  ScrDyn *one = scr_dyn_new_num(1);
  setkey(box, "context", 7, one);
  scr_dyn_release(one);
  scr_dyn_release(box);

  enum { WIDTH = 2000 };
  ScrDyn *wide = scr_dyn_new_arr();
  for (size_t i = 0; i < WIDTH; i++) {
    ScrDyn *item = scr_dyn_new_obj();
    scr_dyn_arr_push(wide, item);
  }
  ScrStr *consumer = scr_str_new("JSON.stringify", 14);
  size_t before = scr_dyn_handle_props_seen_probes();
  ScrDyn *kept = scr_dyn_handle_props_guard(wide, consumer);
  size_t probes = scr_dyn_handle_props_seen_probes() - before;
  assert(kept != NULL);
  assert(!scr_exc_pending());
  scr_dyn_release(kept);
  scr_str_release(consumer);
  /* The hash probes a few slots per object; the linear scan probed
   * WIDTH * WIDTH / 2 times. */
  if (probes > WIDTH * 4) {
    fprintf(stderr, "wide guard probes: %zu for %d objects\n", probes, WIDTH);
    assert(0);
  }
  scr_dyn_release(wide);
  scr_collect_cycles(); /* reclaims the handle and its table */
}

/* 3. A class that adopts its own-property table is held weakly there: the
 * native object owns and releases the table, so the thread's cleanup must
 * not release the handle again while something else still holds it. */
void scr_dyn_handle_props_cleanup_for_test(void);

static void check_cleanup_skips_adopted_handles(void) {
  FakeHandle *h = fake_new();
  ScrDyn *box = scr_dyn_new_handle(h, SCR_DYNH_DATE);
  fake_release(h); /* the box holds the constructor's reference */
  ScrStr *key = scr_str_new("x", 1);
  ScrDyn *table = scr_dyn_handle_props_hooks->write_table(box, key);
  scr_str_release(key);
  assert(table != NULL);
  assert(h->props == table);
  int releases_before = fake_release_total;
  scr_dyn_handle_props_cleanup_for_test();
  /* The cleanup found the weak slot and released the handle: a certificate
   * frozen and still held would be freed twice. */
  if (fake_release_total != releases_before) {
    fprintf(stderr, "cleanup released an adopted handle %d time(s)\n",
            fake_release_total - releases_before);
    assert(0);
  }
  scr_dyn_release(box); /* the box's own release frees it once */
  assert(fake_release_total == releases_before + 1);
}

/* 4. A REJECTED definition reaches Reflect.defineProperty as false and
 * Object.defineProperty as the throw, through both hooks that can decide it:
 * the handle table's own definition (hp_define, which scr_json.c asks first)
 * and the class's define_own hook (for a tag whose properties the table does
 * not hold). The rejection result travels as an argument of the operation, so
 * the callback's own failure is not turned into an answer. */

/* The class's own-property definition for this check: it refuses every
 * definition the way a non-configurable class accessor does. */
static bool refuse_define_own(void *ptr, const char *key, size_t key_len, ScrDyn *descriptor,
                              bool *rejected) {
  (void)ptr;
  (void)descriptor;
  char message[160];
  snprintf(message, sizeof message, "Cannot redefine property: %.*s", (int)key_len, key);
  scr_throw_error_msg(SCR_ERR_TYPE, message, strlen(message));
  if (rejected != NULL) *rejected = true;
  return true;
}

static const ScrDynHandleOps fake_refuse_ops = {
    "DatabaseSync", &fake_retain, &fake_release, NULL, NULL, NULL, NULL,
    .define_own = &refuse_define_own};

/* One operation, both callers: Reflect answers false with no exception, and
 * Object.defineProperty keeps the TypeError. */
static void check_reflect_define_rejection(ScrDyn *object, ScrDyn *key, ScrDyn *descriptor,
                                           const char *what) {
  bool answer = scr_dyn_reflect_define_property(object, key, descriptor);
  if (answer || scr_exc_pending()) {
    fprintf(stderr, "Reflect.defineProperty did not answer false for %s\n", what);
    assert(0);
  }
  ScrDyn *thrown = scr_dyn_define_property(object, key, descriptor);
  if (thrown != NULL || !scr_exc_pending()) {
    fprintf(stderr, "Object.defineProperty did not throw for %s\n", what);
    assert(0);
  }
  scr_dyn_release(thrown);
  scr_exc_clear();
}

static void check_define_rejections(void) {
  ScrStr *name = scr_str_new("locked", 6);
  ScrDyn *key = scr_dyn_new_str(name);
  scr_str_release(name);
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));

  /* The handle table's definition: a non-configurable expando refuses the
   * redefinition, and the table is the record that knows it. */
  FakeHandle *table_handle = fake_new();
  ScrDyn *table_box = scr_dyn_new_handle(table_handle, SCR_DYNH_FETCH_RESPONSE);
  fake_release(table_handle);
  ScrDyn *first = scr_dyn_new_obj();
  scr_dyn_obj_set(first, "value", 5, scr_dyn_new_num(1));
  ScrDyn *defined = scr_dyn_define_property(table_box, key, first);
  assert(defined != NULL && !scr_exc_pending());
  scr_dyn_release(defined);
  scr_dyn_release(first);
  check_reflect_define_rejection(table_box, key, descriptor, "a locked table property");
  scr_dyn_release(table_box);

  /* The class hook: a tag the table does not hold reaches define_own, whose
   * refusal is the same rejected definition. */
  scr_dyn_handle_install(SCR_DYNH_SQLITE_DB, &fake_refuse_ops);
  FakeHandle *class_handle = fake_new();
  ScrDyn *class_box = scr_dyn_new_handle(class_handle, SCR_DYNH_SQLITE_DB);
  fake_release(class_handle);
  check_reflect_define_rejection(class_box, key, descriptor, "a refused class accessor");
  scr_dyn_release(class_box);

  scr_dyn_release(descriptor);
  scr_dyn_release(key);
}

static ScrDyn *fake_child_get(void *ptr, const char *key, size_t key_len) {
  (void)ptr;
  return key_len == 3 && memcmp(key, "pid", 3) == 0 ? scr_dyn_new_num(4242) : NULL;
}

static const ScrDynHandleOps fake_child_ops = {
    "ChildProcess", &fake_retain, &fake_release, NULL, &fake_child_get, NULL, NULL};

static void check_delete_answers_the_class_field(void) {
  scr_dyn_handle_install(SCR_DYNH_CHILD, &fake_child_ops);
  FakeHandle *child_handle = fake_new();
  ScrDyn *child_box = scr_dyn_new_handle(child_handle, SCR_DYNH_CHILD);
  fake_release(child_handle);
  ScrStr *pid = scr_str_new("pid", 3);
  scr_dyn_key_delete(child_box, pid, false);
  scr_str_release(pid);
  if (!scr_exc_pending()) {
    fputs("a child field the class answers claimed a successful delete\n", stderr);
    assert(0);
  }
  scr_exc_clear();
  scr_dyn_release(child_box);

  FakeHandle *tabled_handle = fake_new();
  ScrDyn *tabled = scr_dyn_new_handle(tabled_handle, SCR_DYNH_DATE);
  fake_release(tabled_handle);
  ScrStr *name = scr_str_new("tag", 3);
  ScrDyn *key = scr_dyn_new_str(name);
  ScrDyn *one = scr_dyn_new_num(1);
  setkey(tabled, "tag", 3, one);
  scr_dyn_release(one);
  if (!scr_dyn_has_own_computed(tabled, key)) {
    fputs("an added property is not an own property before its delete\n", stderr);
    assert(0);
  }
  scr_dyn_key_delete(tabled, name, true);
  if (scr_exc_pending() || scr_dyn_has_own_computed(tabled, key)) {
    fputs("an added property did not delete from the table\n", stderr);
    assert(0);
  }
  scr_dyn_release(key);
  scr_str_release(name);
  scr_dyn_release(tabled);
}

int main(void) {
  scr_init();
  scr_dyn_handle_install(SCR_DYNH_FETCH_RESPONSE, &fake_ops);
  scr_dyn_handle_install(SCR_DYNH_DATE, &fake_ops);
  scr_dyn_handle_props_install(0.0);
  check_delete_answers_the_class_field();
  check_backreference_is_collected();
  check_reachable_backreference_survives();
  check_wide_guard_is_linear();
  /* Before the cleanup check, which runs the thread-exit hook and clears the
   * installed hooks as a thread's exit does. */
  check_define_rejections();
  check_cleanup_skips_adopted_handles();
  puts("handle property ownership, guard width and define rejections ok");
  return 0;
}
