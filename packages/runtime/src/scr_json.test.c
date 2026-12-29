#include "scr_runtime.h"
#include "scr_record_source_get.h"
#include <assert.h>
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#if defined(__unix__) || defined(__APPLE__)
#include <sys/mman.h>
#include <unistd.h>
#endif

#ifdef SCR_RC_AUDIT
long scr_str_live_count(void);
long scr_dyn_key_live_count(void);
void scr_layout_reset_idle(void);
void scr_layout_key_strs_usage(size_t *bytes, size_t *budget);
#endif

static void put(ScrDyn *map, ScrDyn *key, ScrDyn *value) {
  ScrDyn *args[] = {key, value};
  ScrDyn *result = scr_dyn_handle_ops_of(map)->invoke(map->v.handle.ptr, map, "set", args, 2, "map.set");
  assert(result == map && !scr_exc_pending());
  scr_dyn_release(result);
}

static void erase(ScrDyn *map, ScrDyn *key) {
  ScrDyn *result = scr_dyn_handle_ops_of(map)->invoke(map->v.handle.ptr, map, "delete", &key, 1, "map.delete");
  assert(result && result->kind == SCR_DYN_BOOL && result->v.b && !scr_exc_pending());
  scr_dyn_release(result);
}

static ScrDyn *nothing(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure; (void)args; (void)argc;
  return scr_dyn_retain(scr_dyn_undefined());
}

/* A value for a weak entry: an object that holds `owner` (when given) and
 * the witness, whose count says how many such values are alive. */
static ScrDyn *holder(ScrDyn *owner, ScrDyn *witness) {
  ScrDyn *value = scr_dyn_new_obj();
  if (owner) scr_dyn_obj_set(value, "owner", 5, scr_dyn_retain(owner));
  scr_dyn_obj_set(value, "witness", 7, scr_dyn_retain(witness));
  return value;
}

static bool holds(ScrDyn *map, ScrDyn *key) {
  ScrDyn *result = scr_dyn_handle_ops_of(map)->invoke(map->v.handle.ptr, map, "has", &key, 1, "map.has");
  assert(result && result->kind == SCR_DYN_BOOL && !scr_exc_pending());
  bool found = result->v.b;
  scr_dyn_release(result);
  return found;
}

/* A native value without a collector header, and its capsule's callbacks. */
typedef struct { size_t rc; } Unheadered;
static void *unheadered_retain(void *ptr) {
  ((Unheadered *)ptr)->rc++;
  return ptr;
}
static void unheadered_release(void *ptr) {
  if (--((Unheadered *)ptr)->rc) return;
  scr_weak_dispose(ptr); /* native frees notify the dispose hook */
  free(ptr);
}
static ScrDyn *unheadered_view(void *ptr) {
  (void)ptr;
  return scr_dyn_new_obj();
}
void scr_dyn_decl_become(ScrDyn *n, const ScrDyn *capsule);

/* A weak entry lasts while its key and its collection are alive without it:
 * scr_weak_collect_entries ends the ones only their own values keep, and
 * leaves every count of what stays as it found it. */
static void weak_entries_held_by_their_values(ScrDyn *witness) {
  size_t idle = witness->rc;
  ScrDyn *map = scr_weak_map_new(scr_dyn_undefined());
  assert(scr_weak_collect_entries() == 0);

  /* The value holds its key; the key is held elsewhere, then not. */
  ScrDyn *key = scr_dyn_new_obj();
  ScrDyn *value = holder(key, witness);
  put(map, key, value);
  scr_dyn_release(value);
  assert(scr_weak_collect_entries() == 0);
  assert(key->rc == 2 && value->rc == 1 && witness->rc == idle + 1 && holds(map, key));
  scr_dyn_release(key);
  assert(witness->rc == idle + 1);
  assert(scr_weak_collect_entries() == 1);
  assert(witness->rc == idle);

  /* The key is its own value. */
  key = scr_dyn_new_obj();
  scr_dyn_obj_set(key, "witness", 7, scr_dyn_retain(witness));
  put(map, key, key);
  scr_dyn_release(key);
  assert(witness->rc == idle + 1 && scr_weak_collect_entries() == 1 && witness->rc == idle);

  /* A value that holds nothing of its key ends with the key, as before. */
  key = scr_dyn_new_obj();
  value = holder(NULL, witness);
  put(map, key, value);
  scr_dyn_release(value);
  assert(scr_weak_collect_entries() == 0 && witness->rc == idle + 1);
  scr_dyn_release(key);
  assert(witness->rc == idle);

  /* A chain: each value holds its own key and the next key, and only the
   * first key is held elsewhere. The entries are judged in the order that
   * makes each depend on one judged later. */
  enum { CHAIN = 3000 };
  ScrDyn *head = scr_dyn_new_obj();
  ScrDyn *at = scr_dyn_retain(head);
  for (int i = 0; i < CHAIN; i++) {
    ScrDyn *next = scr_dyn_new_obj();
    value = holder(at, witness);
    scr_dyn_obj_set(value, "next", 4, scr_dyn_retain(next));
    put(map, at, value);
    scr_dyn_release(value);
    scr_dyn_release(at);
    at = next;
  }
  scr_dyn_release(at);
  assert(scr_weak_collect_entries() == 0);
  assert(witness->rc == idle + CHAIN && head->rc == 2 && holds(map, head));
  scr_dyn_release(head);
  assert(scr_weak_collect_entries() == CHAIN && witness->rc == idle);

  /* Two collections, each value holding the other's key. */
  ScrDyn *other = scr_weak_map_new(scr_dyn_undefined());
  key = scr_dyn_new_obj();
  ScrDyn *second = scr_dyn_new_obj();
  value = holder(second, witness);
  put(map, key, value);
  scr_dyn_release(value);
  value = holder(key, witness);
  put(other, second, value);
  scr_dyn_release(value);
  assert(scr_weak_collect_entries() == 0 && witness->rc == idle + 2);
  scr_dyn_release(key);
  assert(scr_weak_collect_entries() == 0 && witness->rc == idle + 2 && holds(map, key));
  scr_dyn_release(second);
  assert(scr_weak_collect_entries() == 2 && witness->rc == idle);

  /* A collection that only a dead entry's value reaches: its entries end
   * although their key is alive. */
  ScrDyn *inner = scr_weak_map_new(scr_dyn_undefined());
  ScrDyn *kept = scr_dyn_new_obj();
  value = holder(NULL, witness);
  put(inner, kept, value);
  scr_dyn_release(value);
  key = scr_dyn_new_obj();
  value = holder(key, witness);
  scr_dyn_obj_set(value, "inner", 5, inner);
  put(map, key, value);
  scr_dyn_release(value);
  assert(scr_weak_collect_entries() == 0 && witness->rc == idle + 2);
  scr_dyn_release(key);
  size_t ended = scr_weak_collect_entries();
  assert(ended == 2);
  assert(witness->rc == idle);
  assert(kept->rc == 1);
  scr_dyn_release(kept);

  /* A collection that only a live entry's value reaches stays, with its
   * entries, and every count is what it was. */
  inner = scr_weak_map_new(scr_dyn_undefined());
  kept = scr_dyn_new_obj();
  ScrDyn *filed = holder(kept, witness);
  put(inner, kept, filed);
  scr_dyn_release(filed);
  key = scr_dyn_new_obj();
  value = holder(key, witness);
  scr_dyn_obj_set(value, "inner", 5, scr_dyn_retain(inner));
  scr_dyn_obj_set(value, "kept", 4, scr_dyn_retain(kept));
  put(map, key, value);
  scr_dyn_release(value);
  scr_dyn_release(kept);
  assert(scr_weak_collect_entries() == 0);
  assert(inner->rc == 2 && filed->rc == 1 && value->rc == 1 && kept->rc == 2 && key->rc == 2);
  assert(witness->rc == idle + 2 && holds(inner, kept));
  scr_dyn_release(inner);
  assert(scr_weak_collect_entries() == 0 && filed->rc == 1 && witness->rc == idle + 2);
  scr_dyn_release(key);
  assert(scr_weak_collect_entries() == 2);
  assert(witness->rc == idle);

  /* One value under two keys: a live key keeps it, and what it holds. */
  key = scr_dyn_new_obj();
  second = scr_dyn_new_obj();
  value = holder(key, witness);
  put(map, key, value);
  put(map, second, value);
  scr_dyn_release(value);
  scr_dyn_release(key);
  assert(scr_weak_collect_entries() == 0 && value->rc == 2 && witness->rc == idle + 1);
  scr_dyn_release(second);
  assert(scr_weak_collect_entries() == 1 && witness->rc == idle);

  /* A function key that its value holds. */
  ScrClosure *closure = scr_closure_new(NULL, 0);
  key = scr_dyn_new_func(closure, nothing, 0, "", "key");
  value = holder(key, witness);
  put(map, key, value);
  scr_dyn_release(value);
  assert(scr_weak_collect_entries() == 0);
  scr_dyn_release(key);
  assert(scr_weak_collect_entries() == 1 && witness->rc == idle);

  /* A key that becomes, in place, a capsule of a native value (a checked
   * cast of a shared object does that): its entry moves to the value's
   * identity. A native value need not have a collector header, so nothing
   * may be read in front of it and the entry stays, as before. */
  Unheadered *native = malloc(sizeof *native);
  assert(native);
  native->rc = 1;
  ScrDyn *capsule = scr_dyn_new_typed_ref(native, unheadered_retain, unheadered_release, "plain", 5,
                                          unheadered_view, NULL);
  key = scr_dyn_new_obj();
  value = holder(key, witness);
  put(map, key, value);
  scr_dyn_release(value);
  scr_dyn_decl_become(key, capsule);
  scr_dyn_release(capsule);
  unheadered_release(native);
  assert(holds(map, key));
  scr_dyn_release(key);
  assert(scr_weak_collect_entries() == 0 && witness->rc == idle + 1 && native->rc >= 1);
  /* Nothing can reach that entry again; it ends with the collection. */
  ScrDyn *moved = scr_weak_map_new(scr_dyn_undefined());
  ScrDyn *swap = map;
  map = moved;
  scr_dyn_release(swap);
  assert(witness->rc == idle);

  /* A WeakSet member has no value to hold it. */
  ScrDyn *set = scr_weak_set_new(scr_dyn_undefined());
  key = scr_dyn_new_obj();
  ScrDyn *added = scr_dyn_handle_ops_of(set)->invoke(set->v.handle.ptr, set, "add", &key, 1, "set.add");
  scr_dyn_release(added);
  assert(scr_weak_collect_entries() == 0 && holds(set, key));
  scr_dyn_release(key);
  scr_dyn_release(set);

  /* Left to itself, the runtime keeps such entries bounded by the heap's
   * growth since the last analysis. */
  for (int i = 0; i < 200000; i++) {
    key = scr_dyn_new_obj();
    value = holder(key, witness);
    put(map, key, value);
    scr_dyn_release(value);
    scr_dyn_release(key);
    assert(witness->rc < idle + 10000);
  }
  scr_weak_collect_entries();
  assert(witness->rc == idle);
  scr_dyn_release(other);
  scr_dyn_release(map);
}

size_t scr_cyc_pass_at(unsigned gen);

static void count_trace_visit(void *ptr, void *ctx) {
  (void)ptr;
  (*(size_t *)ctx)++;
}

/* Marks a weak collection (its handle and the collection itself) as having
 * survived earlier passes. A candidate is listed under its generation, so
 * each leaves its candidate list first. */
static ScrDyn *aged(ScrDyn *collection, unsigned gen) {
  void *both[2] = {collection, collection->v.handle.ptr};
  for (int i = 0; i < 2; i++) {
    scr_cyc_dead(both[i]);
    scr_cyc_set_gen(scr_cyc_hdr(both[i]), gen);
  }
  return collection;
}

/* A collector object of a type of its own (so no other test's survivors
 * decide which pass walks it) that holds itself and one value. */
typedef struct { size_t rc; void *self; ScrDyn *held; } YoungHolder;
static void young_trace(void *ptr, ScrTraceVisit visit, void *ctx) {
  visit(((YoungHolder *)ptr)->self, ctx);
  visit(((YoungHolder *)ptr)->held, ctx);
}
static void young_free(void *ptr) { scr_cyc_free(ptr); }
static YoungHolder *young_holder(ScrDyn *held) {
  static ScrCycType type = { &young_trace, &young_free, 0 };
  YoungHolder *young = scr_cyc_alloc(sizeof *young, &type);
  assert(young);
  young->rc = 2; /* its own edge and the caller */
  young->self = young;
  young->held = held;
  return young;
}

/* Hangs `collection` (given up by the caller) off a fresh object on a cycle
 * of its own, drops the object, and runs a pass over the nursery. An aged
 * collection is not walked by that pass: the edge to it is recorded, and
 * once the young cycle is freed the drain gives the edge up for real. */
static void drop_through_young_cycle(ScrDyn *collection) {
  YoungHolder *young = young_holder(collection);
  young->rc--;
  scr_cyc_on_release(young);
  scr_cyc_pass_at(SCR_CYC_NURSERY);
}

/* A weak collection older than the garbage that holds it is freed by the
 * cross-generation drain of a restricted pass (scr_xg_release): generically,
 * by a walk of its entries that releases each value, then its free.
 * Releasing a value can free keys, and a freed key ends its entries in
 * every collection, the one being walked included (scr_weak_remove's
 * invariant). Each shape must leave every value released exactly once (the
 * witness's count is back where it was) and no entry freed under the walk
 * (the address sanitizer watches the entries). This runs in both flavors;
 * the one without the count audit has the release build's parked capsules
 * and free lists. */
static void weak_collection_freed_by_drain(ScrDyn *witness) {
  size_t idle = witness->rc;
  for (unsigned gen = SCR_CYC_MATURE; gen <= SCR_CYC_OLD; gen++) {
    /* One entry whose value holds its key: the key dies inside the visit of
     * its own entry. */
    ScrDyn *map = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    ScrDyn *key = scr_dyn_new_obj();
    ScrDyn *value = holder(key, witness);
    put(map, key, value);
    scr_dyn_release(value);
    scr_dyn_release(key);
    assert(witness->rc == idle + 1);
    drop_through_young_cycle(map);
    assert(witness->rc == idle);

    /* Two entries, each value holding the other's key. The walk starts at
     * the newer entry: releasing its value frees the older entry's key
     * (an entry ends before the walk reaches it), and releasing the older
     * value then frees the newer entry's key (an entry ends after the walk
     * has passed it). */
    map = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    key = scr_dyn_new_obj();
    ScrDyn *second = scr_dyn_new_obj();
    value = holder(second, witness);
    put(map, key, value);
    scr_dyn_release(value);
    value = holder(key, witness);
    put(map, second, value);
    scr_dyn_release(value);
    scr_dyn_release(key);
    scr_dyn_release(second);
    assert(witness->rc == idle + 2);
    drop_through_young_cycle(map);
    assert(witness->rc == idle);

    /* A ring: each value holds the next entry's key, so every visit of the
     * walk frees the key of another entry, one it has passed or one it has
     * yet to reach. */
    enum { RING = 40 };
    map = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    ScrDyn *first = scr_dyn_new_obj();
    ScrDyn *at = scr_dyn_retain(first);
    for (int i = 0; i < RING; i++) {
      ScrDyn *next = i + 1 < RING ? scr_dyn_new_obj() : scr_dyn_retain(first);
      value = holder(next, witness);
      put(map, at, value);
      scr_dyn_release(value);
      scr_dyn_release(at);
      at = next;
    }
    scr_dyn_release(at);
    scr_dyn_release(first);
    assert(witness->rc == idle + RING);
    drop_through_young_cycle(map);
    assert(witness->rc == idle);

    /* Nested: the outer entry's value holds a second aged collection, whose
     * entry's value holds the outer entry's key, and then the inner entry's
     * key. The outer key dies inside the inner collection's walk, while the
     * outer walk is on its entry. */
    map = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    ScrDyn *inner = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    key = scr_dyn_new_obj();
    second = scr_dyn_new_obj();
    value = holder(key, witness);
    put(inner, second, value);
    scr_dyn_release(value);
    value = holder(NULL, witness);
    scr_dyn_obj_set(value, "inner", 5, inner);
    scr_dyn_obj_set(value, "second", 6, scr_dyn_retain(second));
    put(map, key, value);
    scr_dyn_release(value);
    scr_dyn_release(key);
    scr_dyn_release(second);
    assert(witness->rc == idle + 2);
    drop_through_young_cycle(map);
    assert(witness->rc == idle);

    /* A weak set's member is also a key of the collection whose value holds
     * the set and the member: the member dies while both are being freed. */
    map = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    ScrDyn *set = aged(scr_weak_set_new(scr_dyn_undefined()), gen);
    key = scr_dyn_new_obj();
    ScrDyn *added = scr_dyn_handle_ops_of(set)->invoke(set->v.handle.ptr, set, "add", &key, 1, "set.add");
    assert(added == set);
    scr_dyn_release(added);
    value = holder(key, witness);
    scr_dyn_obj_set(value, "set", 3, set);
    put(map, key, value);
    scr_dyn_release(value);
    scr_dyn_release(key);
    assert(witness->rc == idle + 1);
    drop_through_young_cycle(map);
    assert(witness->rc == idle);

    /* The young garbage is a key of the aged collection it holds: its free
     * ends the entry while the collection is still alive (the drain has not
     * reached it), and the value is released then. */
    map = aged(scr_weak_map_new(scr_dyn_undefined()), gen);
    key = scr_dyn_new_obj();
    value = holder(NULL, witness);
    put(map, key, value);
    scr_dyn_release(value);
    YoungHolder *young = young_holder(key);
    scr_dyn_obj_set(key, "collection", 10, map);
    assert(witness->rc == idle + 1);
    young->rc--;
    scr_cyc_on_release(young);
    scr_cyc_pass_at(SCR_CYC_NURSERY);
    assert(witness->rc == idle);
  }
  /* Nothing aged: the collection, its keys and its values are one dead set
   * (a value holds the collection), and each is freed by the pass itself,
   * the collection and its keys in whatever order the pass takes them. */
  ScrDyn *map = scr_weak_map_new(scr_dyn_undefined());
  ScrDyn *key = scr_dyn_new_obj();
  ScrDyn *second = scr_dyn_new_obj();
  ScrDyn *value = holder(second, witness);
  put(map, key, value);
  scr_dyn_release(value);
  value = holder(key, witness);
  scr_dyn_obj_set(value, "collection", 10, scr_dyn_retain(map));
  put(map, second, value);
  scr_dyn_release(value);
  scr_dyn_release(key);
  scr_dyn_release(second);
  scr_dyn_release(map);
  scr_collect_cycles();
  assert(witness->rc == idle);
}

static void json_string_boundaries(void) {
  /* Every escape/control at every word alignment, followed by raw UTF-8.
   * ASan also checks short tails that cannot supply a complete word. */
  const char suffix[] = "tail\xF0\x9F\x99\x82\xE9\x9B\xAA";
  for (size_t prefix = 0; prefix < 64; prefix++) {
    for (unsigned special = 0; special < 34; special++) {
      char bytes[96];
      memset(bytes, 'a', prefix);
      bytes[prefix] = special < 32 ? (char)special : special == 32 ? '"' : '\\';
      memcpy(bytes + prefix + 1, suffix, sizeof suffix - 1);
      size_t length = prefix + sizeof suffix;
      ScrStr *original = scr_str_new(bytes, length);
      ScrJsonBuf buffer;
      scr_jb_init(&buffer);
      scr_jb_put_json_str(&buffer, original);
      ScrStr *encoded = scr_jb_finish(&buffer);
      ScrDyn *parsed = scr_json_parse(encoded);
      assert(parsed && parsed->kind == SCR_DYN_STR && !scr_exc_pending());
      assert(scr_str_eq(original, parsed->v.str));
      scr_dyn_release(parsed);
      scr_str_release(encoded);
      scr_str_release(original);

      if (special < 32) {
        char invalid[68];
        invalid[0] = '"';
        memset(invalid + 1, 'a', prefix);
        invalid[prefix + 1] = (char)special;
        invalid[prefix + 2] = '"';
        ScrStr *input = scr_str_new(invalid, prefix + 3);
        assert(!scr_json_parse(input) && scr_exc_pending());
        scr_exc_clear();
        scr_str_release(input);
      }
    }
    char plain[68];
    plain[0] = '"';
    memset(plain + 1, 'z', prefix);
    plain[prefix + 1] = '"';
    ScrStr *input = scr_str_new(plain, prefix + 2);
    ScrDyn *parsed = scr_json_parse(input);
    assert(parsed && parsed->v.str->len == prefix && !scr_exc_pending());
    scr_dyn_release(parsed);
    scr_str_release(input);
    input = scr_str_new(plain, prefix + 1);
    assert(!scr_json_parse(input) && scr_exc_pending());
    scr_exc_clear();
    scr_str_release(input);
  }
  /* Lone surrogates escape as \udXXX at every alignment and parse back
   * lone; U+D7FF shares their lead byte and stays raw. */
  scr_wtf8_note();
  static const char *const units[] = {"\xED\xA0\xBD", "\xED\xB8\x80", "\xED\x9F\xBF"};
  static const char *const escapes[] = {"\\ud83d", "\\ude00", "\xED\x9F\xBF"};
  for (size_t prefix = 0; prefix < 24; prefix++) {
    for (size_t u = 0; u < 3; u++) {
      char bytes[64];
      memset(bytes, 'b', prefix);
      memcpy(bytes + prefix, units[u], 3);
      memcpy(bytes + prefix + 3, "\xC3\xA9xyz", 5);
      ScrStr *original = scr_str_new(bytes, prefix + 8);
      ScrJsonBuf buffer;
      scr_jb_init(&buffer);
      scr_jb_put_json_str(&buffer, original);
      ScrStr *encoded = scr_jb_finish(&buffer);
      size_t escape_len = strlen(escapes[u]);
      assert(encoded->len == prefix + 7 + escape_len);
      assert(memcmp(encoded->data + 1 + prefix, escapes[u], escape_len) == 0);
      ScrDyn *parsed = scr_json_parse(encoded);
      assert(parsed && parsed->kind == SCR_DYN_STR && scr_str_eq(original, parsed->v.str));
      scr_dyn_release(parsed);
      scr_str_release(encoded);
      scr_str_release(original);
    }
  }

  /* Long and medium SIMD boundaries (32/48/63/64/80/127/128/255/4096 B) with
   * plain ASCII, raw UTF-8 high bytes, and escapes at every boundary. */
  static const size_t simd_lens[] = {31, 32, 33, 47, 48, 49, 63, 64, 65, 79, 80, 81, 127, 128, 129, 255, 256, 4095, 4096, 4097};
  char *big = malloc(4200);
  assert(big != NULL);
  for (size_t k = 0; k < sizeof simd_lens / sizeof simd_lens[0]; k++) {
    size_t n = simd_lens[k];
    memset(big, 'x', n);
    /* Plain string roundtrip (including raw UTF-8 high byte 0xC3 0xA9). */
    if (n >= 2) {
      big[n - 2] = (char)0xC3;
      big[n - 1] = (char)0xA9;
    }
    ScrStr *plain_s = scr_str_new(big, n);
    ScrJsonBuf buf;
    scr_jb_init(&buf);
    scr_jb_put_json_str(&buf, plain_s);
    ScrStr *enc = scr_jb_finish(&buf);
    assert(enc->len == n + 2);
    ScrDyn *parsed = scr_json_parse(enc);
    assert(parsed && parsed->kind == SCR_DYN_STR && scr_str_eq(plain_s, parsed->v.str));
    scr_dyn_release(parsed);
    scr_str_release(enc);
    scr_str_release(plain_s);

    /* Special bytes ('"', '\\', 0x00, 0x1f) at start, middle, and final byte. */
    static const char specs[] = {'"', '\\', '\x00', '\x1f'};
    size_t spots[3] = {0, n / 2, n - 1};
    for (size_t sp = 0; sp < 3; sp++) {
      for (size_t sc = 0; sc < sizeof specs; sc++) {
        memset(big, 'y', n);
        big[spots[sp]] = specs[sc];
        ScrStr *orig = scr_str_new(big, n);
        scr_jb_init(&buf);
        scr_jb_put_json_str(&buf, orig);
        enc = scr_jb_finish(&buf);
        parsed = scr_json_parse(enc);
        assert(parsed && parsed->kind == SCR_DYN_STR && scr_str_eq(orig, parsed->v.str));
        scr_dyn_release(parsed);
        scr_str_release(enc);
        scr_str_release(orig);
      }
    }
  }
  free(big);

#if defined(__unix__) || defined(__APPLE__)
  /* Right-edge guard page: place ScrStr storage flush against a trailing
   * PROT_NONE page so any over-read by overlapping SIMD loads traps. */
  long ps = sysconf(_SC_PAGESIZE);
  assert(ps > 0);
  size_t page = (size_t)ps;
  char *region = mmap(NULL, page * 2, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  assert(region != MAP_FAILED);
  assert(mprotect(region + page, page, PROT_NONE) == 0);
  for (size_t n = 0; n <= 300; n++) {
    size_t total = sizeof(ScrStr) + n + 3;
    size_t aligned_off = (page - total) & ~(size_t)7;
    ScrStr *s = (ScrStr *)(region + aligned_off);
    s->rc = SIZE_MAX;
    s->len = n + 2;
    s->cap = n + 2;
    s->ascii = 1;
    s->data[0] = '"';
    memset(s->data + 1, 'm', n);
    s->data[n + 1] = '"';
    s->data[n + 2] = '\0';
    ScrDyn *parsed = scr_json_parse(s);
    assert(parsed && parsed->kind == SCR_DYN_STR && parsed->v.str->len == n && !scr_exc_pending());
    scr_dyn_release(parsed);
    ScrJsonBuf jb;
    scr_jb_init(&jb);
    scr_jb_put_json_str(&jb, s);
    ScrStr *enc = scr_jb_finish(&jb);
    assert(enc->len == n + 6);
    scr_str_release(enc);
  }
  assert(munmap(region, page * 2) == 0);
#endif
}

static void json_indent_ownership(void) {
  const char compact[] = "{\"a\":[],\"b\":[1,{}]}";
  const char expected[] = "{\n  \"a\": [],\n  \"b\": [\n    1,\n    {}\n  ]\n}";
  ScrStr *input = scr_str_new(compact, sizeof compact - 1);
  ScrStr *same = scr_json_indent(input, "", 0);
  assert(same == input && input->rc == 2);
  scr_str_release(same);
  ScrStr *pretty = scr_json_indent(input, "  ", 2);
  assert(pretty->len == sizeof expected - 1);
  assert(!memcmp(pretty->data, expected, sizeof expected - 1));
  scr_str_release(input);
  assert(!memcmp(pretty->data, expected, sizeof expected - 1));
  scr_str_release(pretty);
}

static void checked_storage(void) {
  /* Reuse after deletion, changing field order, embedded NUL and escaped
   * duplicate names must leave independently owned keys and values. */
  for (int round = 0; round < 100; round++) {
    const char *text = round % 2 ? "{\"alpha\":1,\"beta\":2,\"gamma\":3}"
      : "{\"gamma\":3,\"alpha\":0,\"\\u0061lpha\":1,\"beta\":2}";
    ScrStr *input = scr_str_new(text, strlen(text));
    ScrDyn *object = scr_json_parse(input);
    scr_str_release(input);
    assert(object && object->v.obj.len == 3);
    assert(scr_dyn_obj_get(object, "alpha", 5)->v.num == 1);
    ScrStr *key = scr_str_new("beta", 4);
    scr_dyn_key_delete(object, key, true);
    scr_str_release(key);
    assert(!scr_dyn_obj_get(object, "beta", 4));
    assert(scr_dyn_obj_get(object, "gamma", 5)->v.num == 3);
    char mutable_key[] = "new\0key";
    scr_dyn_obj_set(object, mutable_key, sizeof mutable_key - 1, scr_dyn_new_num(4));
    mutable_key[0] = 'x';
    assert(scr_dyn_obj_get(object, "new\0key", 7)->v.num == 4);
    scr_dyn_release(object);
  }
  /* Larger objects and long names leave no stale pooled tail keys when a
   * later small object grows through the same capacity. */
  for (int round = 0; round < 4; round++) {
    ScrDyn *object = scr_dyn_new_obj();
    for (int i = 0; i < 80; i++) {
      char key[160];
      memset(key, 'a' + i % 20, sizeof key);
      int prefix = snprintf(key, sizeof key, "%d:", i);
      memset(key + prefix, 'a' + i % 20, sizeof key - (size_t)prefix);
      scr_dyn_obj_set(object, key, sizeof key, scr_dyn_new_num(i));
      assert(scr_dyn_obj_get(object, key, sizeof key)->v.num == i);
    }
    scr_dyn_release(object);
  }
  /* Cross index growth boundaries, invalidate moved entry positions, then
   * recreate the index from survivors. Repeat after pool reuse. */
  /* Wide records parsed and released in a loop, with a traced child and a
   * self-cycle: tracing >64 slots allocates the snapshot bitmap, and
   * dictionary conversion, teardown and pooled reuse must free it with the
   * allocator that made it and keep the slot buffer for the pool. LSan and
   * the RC audit watch a mismatch, a leak, or a dropped buffer. */
  for (int round = 0; round < 64; round++) {
    ScrDyn *object = scr_dyn_new_obj();
    for (int i = 0; i < 127; i++) {
      char key[16];
      int length = snprintf(key, sizeof key, "col-%d", i);
      scr_dyn_obj_set(object, key, (size_t)length, scr_dyn_new_num(i));
    }
    scr_dyn_obj_set(object, "col-127", 7, scr_dyn_new_obj());
    size_t visits = 0;
    scr_dyn_trace_v(object, count_trace_visit, &visits);
    assert(visits == 1);
    if (round % 2 == 0) scr_dyn_to_dictionary(object);
    scr_dyn_release(object);
  }
  /* The same shape closing a self-cycle reaches teardown through the
   * collector, where the snapshot is read and released. */
  for (int round = 0; round < 32; round++) {
    ScrDyn *object = scr_dyn_new_obj();
    for (int i = 0; i < 127; i++) {
      char key[16];
      int length = snprintf(key, sizeof key, "col-%d", i);
      scr_dyn_obj_set(object, key, (size_t)length, scr_dyn_new_num(i));
    }
    scr_dyn_obj_set(object, "col-127", 7, scr_dyn_retain(object));
    scr_dyn_release(object);
    scr_cyc_pass_at(SCR_CYC_NURSERY);
  }
  /* Wide JSON text parsed and released in a loop: the parser builds the same
   * 128-key layout-mode object, and repeated release exercises pooled slot
   * buffers; LSan and the RC audit watch the snapshot and the pool. */
  for (int round = 0; round < 32; round++) {
    char text[4096];
    size_t n = (size_t)snprintf(text, sizeof text, "{");
    for (int i = 0; i < 128; i++)
      n += (size_t)snprintf(text + n, sizeof text - n, "\"col-%d\":%d%s", i, i, i < 127 ? "," : "");
    n += (size_t)snprintf(text + n, sizeof text - n, "}");
    ScrStr *encoded = scr_str_new(text, n);
    ScrDyn *parsed = scr_json_parse(encoded);
    assert(parsed && parsed->kind == SCR_DYN_OBJ && parsed->v.obj.layout);
    scr_dyn_release(parsed);
    scr_str_release(encoded);
  }
  /* A 128-column CSV/JSON row stays in layout mode: one 8-byte slot per
   * property, not a 48-byte dictionary entry. Before the wide cap it
   * crossed at 64 keys and dominated heap on wide documents. */
  {
    ScrDyn *object = scr_dyn_new_obj();
    for (int i = 0; i < 128; i++) {
      char key[16];
      int length = snprintf(key, sizeof key, "col-%d", i);
      scr_dyn_obj_set(object, key, (size_t)length, scr_dyn_new_num(i));
    }
    assert(object->v.obj.layout != NULL);
    assert(object->v.obj.index == NULL);
    assert(object->v.obj.len == 128);
    scr_dyn_release(object);
  }
  const int wide_keys = (int)SCR_LAYOUT_MAX_KEYS + 1;
  for (int round = 0; round < 4; round++) {
    ScrDyn *object = scr_dyn_new_obj();
    assert(!object->v.obj.index);
    for (int i = 0; i < wide_keys; i++) {
      char key[16];
      int length = snprintf(key, sizeof key, "key-%d", i);
      scr_dyn_obj_set(object, key, (size_t)length, scr_dyn_new_num(i));
      assert((object->v.obj.index != NULL) == (i >= (int)SCR_LAYOUT_MAX_KEYS));
    }
    for (int i = 0; i < wide_keys; i++) {
      char key[16];
      int length = snprintf(key, sizeof key, "key-%d", i);
      assert(scr_dyn_obj_get(object, key, (size_t)length)->v.num == i);
      if (i % 3 == 0) {
        ScrStr *name = scr_str_new(key, (size_t)length);
        scr_dyn_key_delete(object, name, true);
        scr_str_release(name);
        assert(!scr_dyn_obj_get(object, key, (size_t)length));
      }
    }
    const int survivors = wide_keys - (wide_keys + 2) / 3;
    scr_dyn_obj_set(object, "last", 4, scr_dyn_new_num(wide_keys));
    assert(object->v.obj.index);
    for (int i = 0; i < wide_keys; i++) {
      char key[16];
      int length = snprintf(key, sizeof key, "key-%d", i);
      ScrDyn *value = scr_dyn_obj_get(object, key, (size_t)length);
      assert(i % 3 == 0 ? value == NULL : value && value->v.num == i);
    }
    char last_key[16];
    int last_len = snprintf(last_key, sizeof last_key, "key-%d", wide_keys - 2);
    scr_dyn_obj_set(object, last_key, (size_t)last_len, scr_dyn_new_num(900));
    assert(object->v.obj.len == survivors + 1);
    assert(scr_dyn_obj_get(object, last_key, (size_t)last_len)->v.num == 900);
    scr_dyn_release(object);
  }
  /* A direct step is authorized only by the captured builtin method. */
  ScrDyn *source = scr_dyn_new_arr();
  scr_dyn_arr_push(source, scr_dyn_new_num(7));
  scr_dyn_arr_push(source, scr_dyn_retain(scr_dyn_undefined()));
  ScrStr *spell = scr_str_new("source", 6);
  ScrDyn *iterator = scr_dyn_iterator(source, spell);
  scr_str_release(spell);
  ScrDyn *next = scr_dyn_handle_ops_of(iterator)->get(iterator->v.handle.ptr, "next", 4);
  assert(scr_dyn_iterator_can_step(iterator, next));
  assert(!scr_dyn_iterator_can_step(source, next));
  assert(!scr_dyn_iterator_can_step(iterator, scr_dyn_undefined()));
  ScrDyn *item = scr_dyn_iterator_step(iterator);
  assert(item->v.num == 7 && !scr_dyn_iterator_step_done(iterator));
  scr_dyn_release(item);
  item = scr_dyn_iterator_step(iterator);
  assert(item->kind == SCR_DYN_UNDEF && !scr_dyn_iterator_step_done(iterator));
  scr_dyn_release(item);
  scr_dyn_arr_push(source, scr_dyn_new_num(9));
  item = scr_dyn_iterator_step(iterator);
  assert(item->v.num == 9 && !scr_dyn_iterator_step_done(iterator));
  scr_dyn_release(item);
  item = scr_dyn_iterator_step(iterator);
  assert(item->kind == SCR_DYN_UNDEF && scr_dyn_iterator_step_done(iterator));
  scr_dyn_release(item);
  scr_dyn_arr_push(source, scr_dyn_new_num(11));
  item = scr_dyn_iterator_step(iterator);
  assert(item->kind == SCR_DYN_UNDEF && scr_dyn_iterator_step_done(iterator));
  scr_dyn_release(item);
  scr_dyn_release(next);
  scr_dyn_release(iterator);
  scr_dyn_release(source);
  assert(!scr_exc_pending());
}

/* A layout-mode object traced at 65–128 properties caches a two-word
 * traced-slot bitmap. Adding properties past 128 must keep every bitmap
 * read inside the allocation: dictionary conversion and teardown ask for
 * one bit per current slot, so the snapshot records its capacity and a
 * read past it stops. */
static void wide_layout_snapshot_growth(void) {
  static const size_t traced_at[] = {65, 96, 128};
  static const size_t grown_to[] = {129, 200, 255};
  for (size_t round = 0; round < sizeof traced_at / sizeof traced_at[0]; round++) {
    ScrDyn *object = scr_dyn_new_obj();
    for (size_t i = 0; i < traced_at[round]; i++) {
      char key[24];
      int length = snprintf(key, sizeof key, "col-%zu", i);
      ScrDyn *value = i + 1 == traced_at[round] ? scr_dyn_new_obj() : scr_dyn_new_num((double)i);
      scr_dyn_obj_set(object, key, (size_t)length, value);
    }
    assert(object->v.obj.layout != NULL && object->v.obj.len == traced_at[round]);
    size_t visits = 0;
    scr_dyn_trace_v(object, count_trace_visit, &visits);
    assert(visits == 1);
    assert(object->v.obj.index != NULL);
    for (size_t i = traced_at[round]; i < grown_to[round]; i++) {
      char key[24];
      int length = snprintf(key, sizeof key, "col-%zu", i);
      scr_dyn_obj_set(object, key, (size_t)length, scr_dyn_new_obj());
    }
    assert(object->v.obj.layout != NULL && object->v.obj.len == grown_to[round]);
    scr_dyn_to_dictionary(object);
    assert(object->v.obj.layout == NULL && object->v.obj.len == grown_to[round]);
    for (size_t i = 0; i < grown_to[round]; i++) {
      char key[24];
      int length = snprintf(key, sizeof key, "col-%zu", i);
      ScrDyn *value = scr_dyn_obj_get(object, key, (size_t)length);
      assert(value != NULL);
      if (i + 1 >= traced_at[round]) {
        assert(value->kind == SCR_DYN_OBJ);
      } else {
        assert(value->kind == SCR_DYN_NUM && value->v.num == (double)i);
      }
    }
    scr_dyn_release(object);
  }
  /* An append that exhausts the layout budget converts from the same
   * snapshot: trace at 128 properties, append to 255, then let the 256th
   * key move the object to dictionary mode through scr_dyn_obj_set. */
  ScrDyn *object = scr_dyn_new_obj();
  for (size_t i = 0; i < 128; i++) {
    char key[24];
    int length = snprintf(key, sizeof key, "col-%zu", i);
    ScrDyn *value = i == 127 ? scr_dyn_new_obj() : scr_dyn_new_num((double)i);
    scr_dyn_obj_set(object, key, (size_t)length, value);
  }
  size_t visits = 0;
  scr_dyn_trace_v(object, count_trace_visit, &visits);
  assert(visits == 1);
  assert(object->v.obj.index != NULL);
  for (size_t i = 128; i < SCR_LAYOUT_MAX_KEYS; i++) {
    char key[24];
    int length = snprintf(key, sizeof key, "col-%zu", i);
    scr_dyn_obj_set(object, key, (size_t)length, scr_dyn_new_num((double)i));
  }
  assert(object->v.obj.layout != NULL && object->v.obj.len == SCR_LAYOUT_MAX_KEYS);
  scr_dyn_obj_set(object, "col-last", 8, scr_dyn_new_num(255));
  assert(object->v.obj.layout == NULL && object->v.obj.len == SCR_LAYOUT_MAX_KEYS + 1);
  assert(scr_dyn_obj_get(object, "col-127", 7)->kind == SCR_DYN_OBJ);
  assert(scr_dyn_obj_get(object, "col-254", 7)->v.num == 254);
  assert(scr_dyn_obj_get(object, "col-last", 8)->v.num == 255);
  scr_dyn_release(object);
}

/* An Error's payload edges — the shared layout's cause, an
 * AggregateError's errors list, a DOMException's cause — hold
 * checked-dynamic values that can refer back to the error. The collector
 * must visit them, or a self-referential error is never reclaimed; a
 * replaced or deleted cause must publish the new slot before the old value
 * is released, so a release that runs a pass never traces a dangling
 * edge. Covers the collector path with and without an outside reference. */
static void error_payload_cycles(void) {
  scr_error_set_traced();
  static const char key[] = "object:%Error";
  for (int external = 0; external < 2; external++) {
    for (int kind = 0; kind < 3; kind++) {
#ifdef SCR_RC_AUDIT
      long before_objects = scr_obj_live_count();
      long before_dyns = scr_dyn_live_count();
#endif
      ScrError *e = kind == 1   ? scr_aggregate_alloc()
                    : kind == 2 ? scr_domex_alloc()
                                : scr_error_new(SCR_ERR_ERROR, NULL);
      assert(e != NULL);
      ScrDyn *ref = scr_dyn_new_typed_ref_traced(
          e, &scr_error_retain_v, &scr_error_release_v, key, sizeof key - 1, NULL, NULL);
      if (kind == 1) {
        ScrDyn *list = scr_dyn_new_arr();
        scr_dyn_arr_push(list, ref);
        scr_aggregate_set_errors(e, list);
        scr_dyn_release(list);
      } else {
        scr_error_set_cause(e, ref);
        scr_dyn_release(ref);
      }
      ScrError *alias = external ? scr_error_retain(e) : NULL;
      scr_error_release(e); /* the only outside reference goes away */
      scr_collect_cycles();
      if (alias != NULL) {
        /* The outside reference plus the typed reference the cause holds. */
        assert(alias->rc == 2);
        scr_error_release(alias);
        scr_collect_cycles();
      }
#ifdef SCR_RC_AUDIT
      assert(scr_obj_live_count() == before_objects);
      assert(scr_dyn_live_count() == before_dyns);
#endif
    }
  }
  /* Replacing and deleting a cause drops the old cycle: the slot is
   * published first, then the old value released. */
  for (int replace = 0; replace < 2; replace++) {
#ifdef SCR_RC_AUDIT
    long before_objects = scr_obj_live_count();
    long before_dyns = scr_dyn_live_count();
#endif
    ScrError *e = scr_error_new(SCR_ERR_ERROR, NULL);
    ScrDyn *ref = scr_dyn_new_typed_ref_traced(
        e, &scr_error_retain_v, &scr_error_release_v, key, sizeof key - 1, NULL, NULL);
    scr_error_set_cause(e, ref);
    scr_dyn_release(ref);
    if (replace) {
      scr_error_set_cause(e, scr_dyn_undefined());
    } else {
      scr_error_delete_cause(e);
    }
    scr_collect_cycles();
    scr_error_release(e);
    scr_collect_cycles();
#ifdef SCR_RC_AUDIT
    assert(scr_obj_live_count() == before_objects);
    assert(scr_dyn_live_count() == before_dyns);
#endif
  }
}

static void shared_property_keys(void) {
#ifdef SCR_RC_AUDIT
  /* Layouts hold key references until the thread's state is torn down. */
  scr_layout_reset_idle();
  long before = scr_dyn_key_live_count();
#endif
  /* Distinct objects share bytes, not values or property attributes. Key
   * deletion, a collected owner and a caller-owned input cannot invalidate
   * the surviving entry. */
  ScrDyn *first = scr_dyn_new_obj(), *second = scr_dyn_new_obj();
  char key[] = "shared\0name";
  scr_dyn_obj_set(first, key, sizeof key - 1, scr_dyn_new_num(1));
  scr_dyn_obj_set(second, key, sizeof key - 1, scr_dyn_new_num(2));
  size_t first_len, second_len;
  assert(scr_dyn_obj_key_at(first, 0, &first_len) == scr_dyn_obj_key_at(second, 0, &second_len));
  key[0] = 'x';
  ScrStr *name = scr_str_new("shared\0name", sizeof key - 1);
  scr_dyn_key_delete(first, name, true);
  scr_str_release(name);
  assert(scr_dyn_obj_get(second, "shared\0name", sizeof key - 1)->v.num == 2);
  scr_dyn_obj_set(first, "shared\0name", sizeof key - 1, scr_dyn_new_num(3));
  scr_dyn_obj_set(first, "self", 4, scr_dyn_retain(first));
  scr_dyn_release(first);
  scr_collect_cycles();
  assert(scr_dyn_obj_get(second, "shared\0name", sizeof key - 1)->v.num == 2);
  scr_dyn_release(second);

  /* More distinct live names than weak slots force collisions. Releasing
   * an evicted owner must not clear or free the replacement's storage. */
  ScrDyn *objects[600];
  for (int round = 0; round < 2; round++) {
    for (int i = 0; i < 600; i++) {
      char bytes[32];
      int length = snprintf(bytes, sizeof bytes, "field-%d", i);
      objects[i] = scr_dyn_new_obj();
      scr_dyn_obj_set(objects[i], bytes, (size_t)length, scr_dyn_new_num(i));
    }
    for (int i = 0; i < 600; i++) {
      char bytes[32];
      int length = snprintf(bytes, sizeof bytes, "field-%d", i);
      assert(scr_dyn_obj_get(objects[i], bytes, (size_t)length)->v.num == i);
      scr_dyn_release(objects[i]);
    }
  }
#ifdef SCR_RC_AUDIT
  scr_layout_reset_idle();
  assert(scr_dyn_key_live_count() == before);
#endif
}

/* The key of `object`'s Object.keys at `i` equals `bytes`. */
static void assert_walk_key(ScrDyn *keys, size_t i, const char *bytes, size_t len) {
  assert(keys->kind == SCR_DYN_ARR && i < keys->v.arr.len);
  ScrStr *key = keys->v.arr.items[i]->v.str;
  assert(key->len == len && !memcmp(key->data, bytes, len));
}

/* Key walks over layout-mode objects cache each layout's key strings. A
 * long key that many layouts extend is one string, not one per layout, the
 * cache stays within its byte budget however many wide layouts are walked
 * (walks past it build their keys and report the same ones), and every
 * cached string goes with the layouts. */
static void layout_key_strings_bounded(void) {
#ifdef SCR_RC_AUDIT
  scr_layout_reset_idle();
  long strings_before = scr_str_live_count();
  long keys_before = scr_dyn_key_live_count();
  size_t bytes, budget;
  scr_layout_key_strs_usage(&bytes, &budget);
  assert(bytes == 0);
#endif
  enum { LONG_KEY = 64 * 1024, SIBLINGS = 1000 };
  char *long_key = malloc(LONG_KEY);
  assert(long_key);
  memset(long_key, 'k', LONG_KEY);
  for (int i = 0; i < SIBLINGS; i++) {
    ScrDyn *object = scr_dyn_new_obj();
    scr_dyn_obj_set(object, long_key, LONG_KEY, scr_dyn_new_num(i));
    char name[32];
    int length = snprintf(name, sizeof name, "sibling-%d", i);
    scr_dyn_obj_set(object, name, (size_t)length, scr_dyn_new_num(i));
    assert(object->v.obj.layout);
    ScrDyn *keys = scr_dyn_obj_keys(object);
    assert(keys->v.arr.len == 2);
    assert_walk_key(keys, 0, long_key, LONG_KEY);
    assert_walk_key(keys, 1, name, (size_t)length);
    scr_dyn_release(keys);
    scr_dyn_release(object);
  }
#ifdef SCR_RC_AUDIT
  /* One copy of the long key, plus a small array and key per sibling: a
   * copy per layout would be SIBLINGS * LONG_KEY. */
  scr_layout_key_strs_usage(&bytes, &budget);
  assert(bytes < 2 * (size_t)LONG_KEY + (size_t)SIBLINGS * 256);
#endif
  /* Chains of distinct 1 KiB keys walked after every added key: far more
   * key bytes than the budget once every walk has cached its layout. */
  enum { KEY = 1024, CHAINS = 12, WIDTH = 250 };
  char *key = malloc(KEY);
  assert(key);
  for (int chain = 0; chain < CHAINS; chain++) {
    ScrDyn *object = scr_dyn_new_obj();
    for (int i = 0; i < WIDTH; i++) {
      memset(key, 'a' + chain % 26, KEY);
      int length = snprintf(key, KEY, "%d-%d", chain, i);
      key[length] = '_';
      scr_dyn_obj_set(object, key, KEY, scr_dyn_new_num(i));
      ScrDyn *keys = scr_dyn_obj_keys(object);
      assert(keys->v.arr.len == (size_t)(i + 1));
      assert_walk_key(keys, (size_t)i, key, KEY);
      scr_dyn_release(keys);
#ifdef SCR_RC_AUDIT
      scr_layout_key_strs_usage(&bytes, &budget);
      assert(bytes <= budget);
#endif
    }
    scr_dyn_release(object);
  }
  free(key);
  free(long_key);
  assert(!scr_exc_pending());
#ifdef SCR_RC_AUDIT
  scr_layout_reset_idle();
  scr_layout_key_strs_usage(&bytes, &budget);
  assert(bytes == 0);
  assert(scr_str_live_count() == strings_before);
  assert(scr_dyn_key_live_count() == keys_before);
#endif
}

static void checked_leaf_cycles(void) {
  /* Object properties omit primitives from trial deletion, while arrays and
   * captured unknown values still trace them. Exercise shared leaves through
   * both edge kinds, with and without an external owner, in every generation. */
  for (uint16_t gen = SCR_CYC_NURSERY; gen < SCR_CYC_NGENS; gen++) {
    for (int external = 0; external < 2; external++) {
#ifdef SCR_RC_AUDIT
      long before_dyns = scr_dyn_live_count();
      long before_strings = scr_str_live_count();
#endif
      ScrStr *text = scr_str_new("survives either edge", 20);
      ScrDyn *leaf = scr_dyn_new_str(text);
      scr_str_release(text);
      scr_cyc_set_gen(scr_cyc_hdr(leaf), gen);
      ScrDyn *first = scr_dyn_new_obj(), *second = scr_dyn_new_obj();
      ScrDyn *array = scr_dyn_new_arr();
      ScrClosure *closure = scr_closure_new(NULL, 1);
      closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
      scr_box_set_ref(closure->caps[0], scr_dyn_retain(leaf));
      scr_dyn_obj_set(first, "callback", 8, scr_dyn_new_func(closure, nothing, 0, "func()=>dyn", "leaf"));
      scr_dyn_obj_set(first, "leaf", 4, scr_dyn_retain(leaf));
      scr_dyn_obj_set(second, "leaf", 4, scr_dyn_retain(leaf));
      scr_dyn_obj_set(second, "number", 6, scr_dyn_new_num(42));
      scr_dyn_obj_set(second, "empty", 5, scr_dyn_new_null());
      scr_dyn_obj_set(second, "missing", 7, scr_dyn_retain(scr_dyn_undefined()));
      scr_dyn_arr_push(array, scr_dyn_retain(leaf));
      scr_dyn_arr_push(array, scr_dyn_retain(first));
      scr_dyn_obj_set(first, "next", 4, scr_dyn_retain(second));
      scr_dyn_obj_set(second, "back", 4, scr_dyn_retain(first));
      scr_dyn_obj_set(second, "array", 5, array);
      if (!external) scr_dyn_release(leaf);
      scr_dyn_release(first);
      scr_dyn_release(second);
      scr_cyc_collect_scheduled();
      scr_collect_cycles();
      if (external) {
        assert(leaf->rc == 1 && leaf->v.str->len == 20);
        scr_dyn_release(leaf);
      }
#ifdef SCR_RC_AUDIT
      assert(scr_dyn_live_count() == before_dyns);
      assert(scr_str_live_count() == before_strings);
#endif
    }
  }

  /* A previous trace snapshot must not survive a property mutation: the
   * next collection must trace a new object edge or release a new leaf. */
  for (int leaf_after = 0; leaf_after < 2; leaf_after++) {
#ifdef SCR_RC_AUDIT
    long before = scr_dyn_live_count();
#endif
    ScrDyn *object = scr_dyn_new_obj(), *child = scr_dyn_new_obj();
    scr_dyn_obj_set(object, "self", 4, scr_dyn_retain(object));
    scr_dyn_obj_set(object, "value", 5, leaf_after ? scr_dyn_retain(child) : scr_dyn_new_num(1));
    scr_dyn_release(scr_dyn_retain(object));
    scr_collect_cycles();
    scr_dyn_obj_set(object, "value", 5, leaf_after ? scr_dyn_new_num(2) : scr_dyn_retain(child));
    scr_dyn_obj_set(child, "parent", 6, scr_dyn_retain(object));
    scr_dyn_release(child);
    scr_dyn_release(object);
    scr_collect_cycles();
#ifdef SCR_RC_AUDIT
    assert(scr_dyn_live_count() == before);
#endif
  }
}

static void checked_number_storage(void) {
#ifdef SCR_RC_AUDIT
  long before = scr_dyn_live_count();
#endif
  for (int value = -130; value < 258; value++) {
    ScrDyn *first = scr_dyn_new_num(value), *second = scr_dyn_new_num(value);
    assert(first->kind == SCR_DYN_NUM && first->v.num == value);
    assert(scr_dyn_strict_eq(first, second));
    if (value >= -128 && value <= 255) assert(first == second && first->rc == SIZE_MAX);
    ScrDyn *array = scr_dyn_new_arr();
    scr_dyn_arr_push(array, first);
    scr_dyn_arr_push(array, second);
    scr_dyn_arr_push(array, scr_dyn_retain(array));
    scr_dyn_release(array);
    scr_collect_cycles();
  }
  const double special[] = {-0.0, 0.5, -0.5, NAN, INFINITY, -INFINITY, 9007199254740991.0};
  for (size_t i = 0; i < sizeof special / sizeof special[0]; i++) {
    ScrDyn *value = scr_dyn_new_num(special[i]);
    assert(value->rc != SIZE_MAX);
    assert(isnan(special[i]) ? isnan(value->v.num) : value->v.num == special[i]);
    if (special[i] == 0) assert(signbit(value->v.num));
    scr_dyn_release(value);
  }
  const char raw[] = "[-0,0,1.0,1e2,-128,255,256,1e400]";
  ScrStr *input = scr_str_new(raw, sizeof raw - 1);
  ScrDyn *parsed = scr_json_parse(input);
  assert(parsed && parsed->v.arr.len == 8);
  assert(signbit(parsed->v.arr.items[0]->v.num));
  assert(!signbit(parsed->v.arr.items[1]->v.num));
  assert(parsed->v.arr.items[2] == scr_dyn_new_num(1));
  assert(parsed->v.arr.items[3] == scr_dyn_new_num(100));
  assert(isinf(parsed->v.arr.items[7]->v.num));
  scr_dyn_release(parsed);
  scr_str_release(input);
#ifdef SCR_RC_AUDIT
  assert(scr_dyn_live_count() == before);
#endif
}

/* A number box never carries a NaN payload from outside: a jsval word reads a
 * bit pattern at or above the double limit as a tag, so a payload in the
 * tagged range and a positive one are both stored as the canonical quiet NaN. */
static void checked_number_nan_payload(void) {
  const uint64_t payloads[] = {UINT64_C(0xfff9123456789abc), UINT64_C(0x7ff9000000000001)};
  for (size_t i = 0; i < sizeof payloads / sizeof payloads[0]; i++) {
    double n;
    uint64_t bits;
    memcpy(&n, &payloads[i], sizeof n);
    assert(isnan(n));
    ScrDyn *value = scr_dyn_new_num(n);
    assert(value->rc != SIZE_MAX);
    memcpy(&bits, &value->v.num, sizeof bits);
    assert(bits == UINT64_C(0x7ff8000000000000));
    scr_dyn_release(value);
  }
}

/* `typeof` names come back as immortal statics a caller releases like any
 * string it owns, in ScrStr's layout, and hash as Map keys without a write to
 * their read-only storage. */
static void dyn_typeof_name_strings(void) {
#ifdef SCR_RC_AUDIT
  long before = scr_dyn_live_count();
#endif
  ScrStr *text = scr_str_new("text", 4);
  ScrDyn *values[] = {scr_dyn_new_num(1.5), scr_dyn_new_bool(true), scr_dyn_undefined(),
                      scr_dyn_new_null(),   scr_dyn_new_obj(),      scr_dyn_new_str(text)};
  const char *expected[] = {"number", "boolean", "undefined", "object", "object", "string"};
  scr_str_release(text);
  ScrMap *map = scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_F64, NULL);
  for (size_t i = 0; i < sizeof values / sizeof values[0]; i++) {
    ScrStr *name = scr_dyn_typeof(values[i]);
    assert(name->rc == SIZE_MAX);
    assert(name->len == strlen(expected[i]));
    assert(memcmp(name->data, expected[i], name->len) == 0);
    assert(name->data[name->len] == '\0');
    assert(scr_dyn_typeof(values[i]) == name);
    scr_str_release(scr_str_retain(name));
    scr_map_set_str_f64(map, name, (double)i);
    scr_str_release(name);
  }
  for (size_t i = 0; i < sizeof values / sizeof values[0]; i++) {
    ScrStr *name = scr_dyn_typeof(values[i]);
    double found = -1;
    double want = (i == 3) ? 4.0 : (double)i;
    assert(scr_map_has_str(map, name));
    assert(scr_map_get_str_f64(map, name, &found));
    assert(found == want);
    scr_str_release(name);
  }
  scr_map_release(map);
  for (size_t i = 0; i < sizeof values / sizeof values[0]; i++) scr_dyn_release(values[i]);
#ifdef SCR_RC_AUDIT
  assert(scr_dyn_live_count() == before);
#endif
}

/* ── intact parse regions ───────────────────────────────────────────── */

static bool buffered(ScrDyn *d) { return scr_cyc_is_buffered(scr_cyc_hdr(d)); }

/* Drop a temporary reference the way member reads do. */
static bool buffered_after_read(ScrDyn *d) {
  scr_dyn_release(scr_dyn_retain(d));
  return buffered(d);
}

/* A collector pass can buffer a number or string box that it reached
 * through an owner that traces it: scr_xg_release, settling an edge a
 * restricted pass skipped, calls scr_cyc_on_release on the target. The
 * box's last release must take it out of its candidate buffer before its
 * block returns to the free list, which hands it to the next box. */
static void buffered_leaf_release(void) {
  for (uint16_t gen = SCR_CYC_NURSERY; gen < SCR_CYC_NGENS; gen++) {
    ScrStr *text = scr_str_new("buffered", 8);
    ScrDyn *leaves[2] = {scr_dyn_new_str(text), scr_dyn_new_num(0.5)};
    scr_str_release(text);
    for (int i = 0; i < 2; i++) {
      scr_cyc_set_gen(scr_cyc_hdr(leaves[i]), gen);
      scr_cyc_on_release(leaves[i]);
      scr_dyn_release(leaves[i]);
    }
    ScrDyn *fresh[2] = {scr_dyn_new_num(1.5), scr_dyn_new_num(2.5)};
    assert(!buffered(fresh[0]) && !buffered(fresh[1]));
    scr_collect_cycles();
    assert(fresh[0]->v.num == 1.5 && fresh[1]->v.num == 2.5);
    scr_dyn_release(fresh[0]);
    scr_dyn_release(fresh[1]);
  }
}

static ScrDyn *parse_text(const char *text) {
  ScrStr *input = scr_str_new(text, strlen(text));
  ScrDyn *parsed = scr_json_parse(input);
  scr_str_release(input);
  assert(parsed && !scr_exc_pending());
  return parsed;
}

static const char region_doc[] = "{\"a\":{\"b\":[1,{\"c\":2}],\"s\":\"text\"},\"n\":300}";

/* Store a reference to `root` into a member of its own document through one
 * of the barriered writers. */
static void close_cycle(ScrDyn *root, int writer) {
  ScrDyn *a = scr_dyn_obj_get(root, "a", 1);
  ScrDyn *b = scr_dyn_obj_get(a, "b", 1);
  switch (writer) {
  case 0: scr_dyn_obj_set(a, "parent", 6, scr_dyn_retain(root)); break;
  case 1: scr_dyn_arr_push(b, scr_dyn_retain(root)); break;
  case 2: {
    ScrStr *key = scr_str_new("0", 1);
    scr_dyn_key_set(b, key, root);
    scr_str_release(key);
    break;
  }
  case 3: {
    ScrStr *key = scr_str_new("extra", 5);
    scr_dyn_key_set(b, key, root);
    scr_str_release(key);
    break;
  }
  case 4: scr_dyn_release(scr_dyn_set_prototype(a, root)); break;
  case 5: {
    ScrDyn *descriptor = scr_dyn_new_obj();
    scr_dyn_obj_set(descriptor, "value", 5, scr_dyn_retain(root));
    ScrStr *text = scr_str_new("p", 1);
    ScrDyn *key = scr_dyn_new_str(text);
    scr_str_release(text);
    scr_dyn_release(scr_dyn_define_property(a, key, descriptor));
    scr_dyn_release(key);
    scr_dyn_release(descriptor);
    break;
  }
  }
  assert(!scr_exc_pending());
}

static void json_intact_regions(void) {
#ifdef SCR_RC_AUDIT
  long before = scr_dyn_live_count();
#endif
  /* Member reads of an intact document buffer nothing, and primitive
   * stores keep it intact. */
  ScrDyn *root = parse_text(region_doc);
  ScrDyn *a = scr_dyn_obj_get(root, "a", 1);
  ScrDyn *b = scr_dyn_obj_get(a, "b", 1);
  assert(!buffered_after_read(root) && !buffered_after_read(a) && !buffered_after_read(b));
  assert(!buffered_after_read(b->v.arr.items[1]));
  scr_dyn_obj_set(a, "n", 1, scr_dyn_new_num(1000.5));
  scr_dyn_arr_push(b, scr_dyn_new_null());
  scr_dyn_obj_set(a, "u", 1, scr_dyn_retain(scr_dyn_undefined()));
  assert(!buffered_after_read(a) && !buffered_after_read(b));

  /* A store of another document's node invalidates only the written one. */
  ScrDyn *other = parse_text(region_doc);
  scr_dyn_obj_set(a, "other", 5, scr_dyn_retain(other));
  assert(!buffered_after_read(scr_dyn_obj_get(other, "a", 1)));
  assert(buffered_after_read(root));
  scr_dyn_release(other);
  scr_dyn_release(root);
  scr_collect_cycles();
#ifdef SCR_RC_AUDIT
  assert(scr_dyn_live_count() == before);
#endif

  /* The cycle runs through the root, which was never written. A pass while
   * the root is still referenced finds everything alive and drains the
   * candidates; the later release of the root alone must buffer it again. */
  for (int writer = 0; writer < 6; writer++) {
    root = parse_text(region_doc);
    close_cycle(root, writer);
    assert(buffered_after_read(scr_dyn_obj_get(root, "a", 1)));
    scr_collect_cycles();
    assert(root->rc == 2);
    scr_dyn_release(root);
    assert(buffered(root));
    scr_collect_cycles();
#ifdef SCR_RC_AUDIT
    assert(scr_dyn_live_count() == before);
#endif
  }
}

/* ── schema-directed parse ──────────────────────────────────────────── */

typedef struct {
  size_t rc;
  double qty;
  ScrStr *sku;
  uint8_t ok;
  ScrArr *tags;
} TestItem;

static long test_items_live;

static void *test_item_new(void) {
  TestItem *item = calloc(1, sizeof *item);
  assert(item);
  item->rc = 1;
  test_items_live++;
  return item;
}

static void *test_item_retain(void *ptr) {
  ((TestItem *)ptr)->rc++;
  return ptr;
}

static void test_item_release(void *ptr) {
  TestItem *item = ptr;
  if (!item || --item->rc) return;
  scr_str_release(item->sku);
  scr_arr_release(item->tags);
  test_items_live--;
  scr_weak_dispose(item); /* emitted record frees notify the dispose hook */
  free(item);
}

static ScrDyn *test_item_box(TestItem *item) {
  static const char key[] = "class:TestItem";
  return scr_dyn_new_typed_ref(item, test_item_retain, test_item_release, key, sizeof key - 1, NULL,
                               NULL);
}

/* The ring of parked capsules owns one reference to each capsule in it
 * (scr_typed_ref_park): a parked capsule keeps its identity and its
 * referent, is never parked twice however often it is held again, and lets
 * its referent go when it loses its slot or a collector pass flushes the
 * ring. The RC audit parks nothing. */
static void parked_capsules(void) {
  enum { MANY = 40, RING = 16 };
  long live = test_items_live;
  TestItem *one = test_item_new(), *others[MANY];
  ScrDyn *first = test_item_box(one);
  assert(first->rc == 1 && one->rc == 2);
  scr_dyn_release(first);
#ifndef SCR_RC_AUDIT
  assert(one->rc == 2);
  ScrDyn *again = test_item_box(one);
  assert(again == first);
  for (int i = 0; i < MANY; i++) scr_dyn_release(scr_dyn_retain(again));
  scr_dyn_release(again);
  for (int i = 0; i < MANY; i++) {
    ScrDyn *boxed = test_item_box(one);
    assert(boxed == first && one->rc == 2);
    scr_dyn_release(boxed);
  }
#else
  assert(one->rc == 1);
#endif
  /* More capsules than the ring has slots: the oldest ones are disposed. */
  for (int i = 0; i < MANY; i++) {
    others[i] = test_item_new();
    scr_dyn_release(test_item_box(others[i]));
  }
  assert(one->rc == 1);
#ifndef SCR_RC_AUDIT
  int parked = 0;
  for (int i = 0; i < MANY; i++) parked += others[i]->rc == 2;
  assert(parked == RING);
  /* A capsule held again when its slot's turn comes only leaves the ring,
   * and parks again when it dies. */
  ScrDyn *kept = test_item_box(others[MANY - 1]);
  for (int i = 0; i < RING + 4; i++) {
    TestItem *brief = test_item_new();
    scr_dyn_release(test_item_box(brief));
    test_item_release(brief);
  }
  assert(kept->rc == 1 && others[MANY - 1]->rc == 2);
  assert(test_item_box(others[MANY - 1]) == kept);
  scr_dyn_release(kept);
  scr_dyn_release(kept);
  assert(others[MANY - 1]->rc == 2);
#endif
  scr_collect_cycles();
  for (int i = 0; i < MANY; i++) {
    assert(others[i]->rc == 1);
    test_item_release(others[i]);
  }
  test_item_release(one);
  assert(test_items_live == live);
}

/* A candidate that is buffered and then dies leaves the inline window open
 * while the nursery buffer's capacity, not the trigger, is what bounds it
 * (scr_cyc_window_shrink): the window is at zero once per trigger, not for
 * every release past the capacity. The trigger counts arrivals, deaths or
 * not, so a pass falls due at the same arrival as before, and the cycle
 * planted here, which is garbage, is collected by exactly that pass.
 *
 * The trigger is this binary's SCR_CYCLE_THRESHOLD (scr_json.test.ts runs
 * it with 1, 7 and 256), which takes precedence over
 * scr_cyc_set_nursery_threshold. With 1 every release takes the call and
 * runs a pass, with 7 the trigger is below the capacity and the window
 * closes one round in seven; with 256 it stayed closed for 191 rounds of
 * every 256 before the window kept its slack. */
static void candidate_window_after_deaths(void) {
#if SCR_CYC_INLINE_BUFFERING
  enum { ROUNDS = 20480 };
  const char *pinned = getenv("SCR_CYCLE_THRESHOLD");
  long trigger = pinned ? strtol(pinned, NULL, 10) : 0;
  scr_collect_cycles(); /* arms the trigger over an empty nursery buffer */
  long live = test_items_live;
  TestItem *item = test_item_new();
  ScrDyn *cycle = scr_dyn_new_obj();
  scr_dyn_obj_set(cycle, "self", 4, scr_dyn_retain(cycle));
  scr_dyn_obj_set(cycle, "item", 4, test_item_box(item));
  test_item_release(item);
  scr_dyn_release(cycle); /* the first arrival; the cycle is garbage from here */
  int closed = 0, collected_after = test_items_live == live ? 0 : -1;
  for (int i = 0; i < ROUNDS; i++) {
    ScrDyn *brief = scr_dyn_new_obj();
    scr_dyn_release(scr_dyn_retain(brief)); /* one arrival */
    scr_dyn_release(brief);                 /* and its death */
    if (collected_after < 0 && test_items_live == live) collected_after = i + 1;
    closed += scr_cyc_buffers.window == 0;
  }
  /* The cycle went with the pass some arrival brought about. */
  assert(collected_after >= 0);
  if (trigger > 0) {
    /* That pass is the one the trigger's arrival runs: the cycle's own
     * release is arrival 1, round r's candidate is arrival r + 1. */
    assert(collected_after == trigger - 1);
    /* The window is at zero once per trigger (and always with a trigger of
     * one, where no append is inline). */
    assert(closed <= ROUNDS / trigger + 1);
  }
  assert(test_items_live == live);
#endif
}

static ScrArr *test_tags_new(size_t cap) { return scr_arr_new(SCR_ELEM_STR, cap); }
static ScrArr *test_list_new(size_t cap) {
  static ScrArrOps item_ops = { test_item_retain, test_item_release, NULL };
  return scr_arr_new_ops(&item_ops, cap);
}
static void test_arr_release(void *ptr) { scr_arr_release(ptr); }

static const ScrJsonSchema test_f64 = {SCR_JSCHEMA_F64, 0, NULL, NULL, NULL, NULL, NULL};
static const ScrJsonSchema test_bool = {SCR_JSCHEMA_BOOL, 0, NULL, NULL, NULL, NULL, NULL};
static const ScrJsonSchema test_str = {SCR_JSCHEMA_STR, 0, NULL, NULL, NULL, NULL, NULL};
static const ScrJsonSchema test_tags = {SCR_JSCHEMA_ARR, 0, NULL, &test_str, NULL, test_tags_new, test_arr_release};
static const ScrJsonSchemaField test_item_fields[] = {
    {"sku", 3, offsetof(TestItem, sku), &test_str},
    {"qty", 3, offsetof(TestItem, qty), &test_f64},
    {"ok", 2, offsetof(TestItem, ok), &test_bool},
    {"tags", 4, offsetof(TestItem, tags), &test_tags},
};
static const ScrJsonSchema test_item = {SCR_JSCHEMA_REC, 4, test_item_fields, NULL, test_item_new, NULL, test_item_release};
static const ScrJsonSchema test_list = {SCR_JSCHEMA_ARR, 0, NULL, &test_item, NULL, test_list_new, test_arr_release};

static bool str_is(const ScrStr *s, const char *text) {
  return s->len == strlen(text) && memcmp(s->data, text, s->len) == 0;
}

static ScrArr *schema_parse(const char *text) {
  ScrStr *input = scr_str_new(text, strlen(text));
  ScrArr *list = scr_json_parse_schema(input, &test_list);
  scr_str_release(input);
  assert(!scr_exc_pending()); /* declining never throws */
  return list;
}

/* Member names a direct text comparison must not match: a quote or a
 * backslash in a name is written escaped in JSON text. */
typedef struct {
  size_t rc;
  double quoted, slashed;
} TestPair;
static int test_pairs_live = 0;
static void *test_pair_new(void) {
  TestPair *pair = calloc(1, sizeof *pair);
  assert(pair);
  pair->rc = 1;
  test_pairs_live++;
  return pair;
}
static void test_pair_release(void *ptr) {
  TestPair *pair = ptr;
  if (!pair || --pair->rc) return;
  test_pairs_live--;
  scr_weak_dispose(pair); /* emitted record frees notify the dispose hook */
  free(pair);
}
static const ScrJsonSchemaField test_pair_fields[] = {
    {"a\"b", 3, offsetof(TestPair, quoted), &test_f64},
    {"c\\d", 3, offsetof(TestPair, slashed), &test_f64},
};
static const ScrJsonSchema test_pair = {SCR_JSCHEMA_REC, 2, test_pair_fields, NULL, test_pair_new, NULL, test_pair_release};

static TestPair *pair_parse(const char *text) {
  ScrStr *input = scr_str_new(text, strlen(text));
  TestPair *pair = scr_json_parse_schema(input, &test_pair);
  scr_str_release(input);
  assert(!scr_exc_pending());
  return pair;
}

static void json_schema_special_names(void) {
  TestPair *pair = pair_parse("{\"a\\\"b\":1,\"c\\\\d\":2}");
  assert(pair && pair->quoted == 1 && pair->slashed == 2);
  test_pair_release(pair);
  pair = pair_parse("{\"c\\\\d\":4,\"a\\u0022b\":3}");
  assert(pair && pair->quoted == 3 && pair->slashed == 4);
  assert(scr_record_source_has(pair)); /* members out of declaration order */
  test_pair_release(pair);
  /* Raw bytes equal to a name are not that name: the key ends at the
   * quote, and a lone backslash starts an escape. */
  assert(pair_parse("{\"a\"b\":1,\"c\\\\d\":2}") == NULL);
  assert(pair_parse("{\"a\\\"b\":1,\"c\\d\":2}") == NULL);
  assert(test_pairs_live == 0);
}

static void json_schema_parse(void) {
#ifdef SCR_RC_AUDIT
  long strings = scr_str_live_count();
#endif
  ScrArr *list = schema_parse(
      " [ {\"sku\":\"a\",\"qty\":1.5,\"ok\":true,\"tags\":[\"x\",\"y\\n\"]} ,"
      "{\"tags\":[],\"ok\":false,\"extra\":{\"n\":[1,\"s\\u00e9\",null,true,-2e-3,{}]},"
      "\"qty\":-0,\"\\u0073ku\":\"\\ud83d\\ude00\"} ] ");
  assert(list && list->len == 2 && test_items_live == 2);
  TestItem *first = scr_arr_get_ref(list, 0);
  assert(first->qty == 1.5 && first->ok == 1 && str_is(first->sku, "a"));
  assert(first->tags->len == 2);
  ScrStr *tag = scr_arr_get_ref(first->tags, 1);
  assert(str_is(tag, "y\n"));
  scr_str_release(tag);
  test_item_release(first);
  TestItem *second = scr_arr_get_ref(list, 1);
  assert(second->qty == 0 && signbit(second->qty) && second->ok == 0 && second->tags->len == 0);
  assert(str_is(second->sku, "\xF0\x9F\x98\x80"));
  /* The undeclared key and the reordered members stay beside the record in
   * source order; the record in declaration order keeps nothing. */
  assert(!scr_record_source_has(first));
  assert(scr_record_source_has(second));
  const ScrDyn *view = scr_record_source_view(second);
  static const char *const order[] = {"tags", "ok", "extra", "qty", "sku"};
  assert(view->kind == SCR_DYN_OBJ && view->v.obj.len == 5);
  for (size_t i = 0; i < 5; i++) {
    size_t key_len;
    const char *key = scr_dyn_obj_key_at(view, i, &key_len);
    assert(key_len == strlen(order[i]));
    assert(memcmp(key, order[i], strlen(order[i])) == 0);
  }
  assert(scr_dyn_obj_get(view, "extra", 5)->kind == SCR_DYN_OBJ);
  test_item_release(second);
  assert(scr_record_source_has(second)); /* the list still holds it */
  scr_arr_release(list);
  assert(test_items_live == 0);
  assert(!scr_record_source_has(second)); /* released with the record */

  list = schema_parse("[]");
  assert(list && list->len == 0);
  scr_arr_release(list);

  /* Inputs the checked-dynamic route might reject or read differently
   * decline without throwing and release every partial value. */
  static const char *const declined[] = {
      "",
      "   ",
      "{}",
      "[null]",
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true}]",                         /* missing */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[],\"qty\":2}]",   /* duplicate */
      "[{\"sku\":\"a\",\"qty\":\"1\",\"ok\":true,\"tags\":[]}]",         /* kind */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[\"t\",7]}]",      /* nested kind */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]},{\"sku\":\"b\"",  /* truncated */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]},]",            /* trailing comma */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]}] x",           /* trailing content */
      "[{\"sku\":\"a\",\"qty\":01,\"ok\":true,\"tags\":[]}]",            /* number syntax */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":tru,\"tags\":[]}]",              /* literal */
      "[{\"sku\":\"a\\q\",\"qty\":1,\"ok\":true,\"tags\":[]}]",          /* escape */
      "[{\"sku\":\"a\",\"x\":\"\\u12\",\"qty\":1,\"ok\":true,\"tags\":[]}]", /* skipped escape */
      "[{\"sku\":\"a\",\"x\":[1,],\"qty\":1,\"ok\":true,\"tags\":[]}]",  /* skipped syntax */
      "[{\"sku\":\"a\",\"x\":{\"k\" 1},\"qty\":1,\"ok\":true,\"tags\":[]}]",
      "[{\"sku\":\"a\nb\",\"qty\":1,\"ok\":true,\"tags\":[]}]",          /* control */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]} {}]",
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]},{\"sku\"",   /* key at the end */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]},{\"sk",       /* cut key */
      "[{\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]},{\"sku",      /* unclosed key */
  };
  for (size_t i = 0; i < sizeof declined / sizeof *declined; i++) {
    assert(!schema_parse(declined[i]));
    assert(test_items_live == 0);
  }

  /* Nesting beyond the checked parser's limit declines (it reports the
   * RangeError); nesting within it is kept beside the record. */
  for (int depth = 999; depth <= 1001; depth++) {
    char text[2200];
    size_t n = 0;
    n += (size_t)snprintf(text + n, sizeof text - n, "[{\"x\":");
    for (int i = 0; i < depth - 2; i++) text[n++] = '[';
    for (int i = 0; i < depth - 2; i++) text[n++] = ']';
    n += (size_t)snprintf(text + n, sizeof text - n, ",\"sku\":\"a\",\"qty\":1,\"ok\":true,\"tags\":[]}]");
    ScrArr *parsed = schema_parse(text);
    assert((parsed != NULL) == (depth <= 1000));
    scr_arr_release(parsed);
  }
  assert(test_items_live == 0);
#ifdef SCR_RC_AUDIT
  assert(scr_str_live_count() == strings);
#endif
}

/* Union members: a nullable string with an undefined arm, an inline
 * number | null | undefined pair, and a boxed number | string. */
typedef struct {
  uint32_t tag;
  uint64_t bits;
} TestInline;
typedef struct {
  size_t rc;
  ScrStr *name;   /* string | undefined: the payload, NULL, or test_absent */
  TestInline age; /* number (0) | null (1) | undefined (2) */
  ScrUnion *key;  /* number (0) | string (1) */
} TestOpt;
static size_t test_absent[4] = {SIZE_MAX, 0, 0, 0};
static int test_opts_live = 0;
static void *test_opt_new(void) {
  TestOpt *opt = calloc(1, sizeof *opt);
  assert(opt);
  opt->rc = 1;
  test_opts_live++;
  return opt;
}
static void test_opt_release(void *ptr) {
  TestOpt *opt = ptr;
  if (!opt || --opt->rc) return;
  if (opt->name && opt->name != (ScrStr *)test_absent) scr_str_release(opt->name);
  scr_union_release(opt->key);
  test_opts_live--;
  scr_weak_dispose(opt);
  free(opt);
}
static void *test_key_box(uint32_t tag, uint64_t bits) {
  if (tag == 0) {
    double d;
    memcpy(&d, &bits, sizeof d);
    return scr_union_new_f64(0, d);
  }
  return scr_union_new_ref(1, (void *)(uintptr_t)bits, scr_str_retain_v, scr_str_release_v, NULL);
}
#define NO_ARM SCR_JSCHEMA_NO_ARM
static const ScrJsonUnion test_name_union = {
    SCR_JUNION_NULLABLE, {NO_ARM, NO_ARM, NO_ARM, 0, NO_ARM, NO_ARM, 1},
    {NULL, NULL, NULL, &test_str, NULL, NULL, NULL}, NULL, test_absent, NULL};
static const ScrJsonUnion test_age_union = {
    SCR_JUNION_INLINE, {1, 0, NO_ARM, NO_ARM, NO_ARM, NO_ARM, 2},
    {NULL, &test_f64, NULL, NULL, NULL, NULL, NULL}, NULL, NULL, NULL};
static const ScrJsonUnion test_key_union = {
    SCR_JUNION_BOXED, {NO_ARM, 0, NO_ARM, 1, NO_ARM, NO_ARM, NO_ARM},
    {NULL, &test_f64, NULL, &test_str, NULL, NULL, NULL}, NULL, NULL, test_key_box};
#undef NO_ARM
static const ScrJsonSchema test_name = {SCR_JSCHEMA_UNION, 0, NULL, NULL, NULL, NULL, NULL, &test_name_union};
static const ScrJsonSchema test_age = {SCR_JSCHEMA_UNION, 0, NULL, NULL, NULL, NULL, NULL, &test_age_union};
static const ScrJsonSchema test_key = {SCR_JSCHEMA_UNION, 0, NULL, NULL, NULL, NULL, NULL, &test_key_union};
static const ScrJsonSchemaField test_opt_fields[] = {
    {"name", 4, offsetof(TestOpt, name), &test_name},
    {"age", 3, offsetof(TestOpt, age), &test_age},
    {"key", 3, offsetof(TestOpt, key), &test_key},
};
static const ScrJsonSchema test_opt = {SCR_JSCHEMA_REC, 3, test_opt_fields, NULL, test_opt_new, NULL, test_opt_release};

static TestOpt *opt_parse(const char *text) {
  ScrStr *input = scr_str_new(text, strlen(text));
  TestOpt *opt = scr_json_parse_schema(input, &test_opt);
  scr_str_release(input);
  assert(!scr_exc_pending());
  return opt;
}

static void json_schema_union_members(void) {
  TestOpt *opt = opt_parse("{\"name\":\"n\",\"age\":2.5,\"key\":\"k\"}");
  assert(opt && str_is(opt->name, "n") && opt->age.tag == 0);
  double age;
  memcpy(&age, &opt->age.bits, sizeof age);
  assert(age == 2.5);
  assert(opt->key->tag == 1 && str_is(scr_union_peek(opt->key), "k"));
  assert(!scr_record_source_has(opt));
  test_opt_release(opt);
  /* Missing undefined-armed members take their ABSENT states; null lands
   * in the null arm with zero bits. */
  opt = opt_parse("{\"key\":-1}");
  assert(opt && opt->name == (ScrStr *)test_absent);
  assert(opt->age.tag == 2 && opt->age.bits == 1);
  assert(opt->key->tag == 0 && scr_union_get_f64(opt->key) == -1);
  test_opt_release(opt);
  opt = opt_parse("{\"age\":null,\"key\":0}");
  assert(opt && opt->name == (ScrStr *)test_absent && opt->age.tag == 1 && opt->age.bits == 0);
  test_opt_release(opt);
  /* A reordered member keeps the source beside the record, absent members
   * included. */
  opt = opt_parse("{\"key\":\"z\",\"name\":\"y\"}");
  assert(opt && str_is(opt->name, "y") && opt->age.tag == 2 && opt->age.bits == 1);
  assert(scr_record_source_has(opt));
  test_opt_release(opt);
  /* No arm of the value's kind, or a missing member without an undefined
   * arm, declines. */
  static const char *const declined[] = {
      "{\"name\":null,\"key\":1}",
      "{\"age\":\"1\",\"key\":1}",
      "{\"key\":true}",
      "{\"key\":null}",
      "{\"name\":\"a\"}",
      "{}",
      "{\"key\":1,\"key\":2}",
      "{\"age\":nul,\"key\":1}",
  };
  for (size_t i = 0; i < sizeof declined / sizeof *declined; i++) {
    assert(!opt_parse(declined[i]));
    assert(test_opts_live == 0);
  }
  assert(test_opts_live == 0);
}

static ScrDyn *class_member_get(void *instance, size_t index) {
  (void)instance;
  return scr_dyn_new_num(index == 0 ? 7 : 3);
}

/* A record keeps the source properties its shape does not declare beside
 * it, so a spread after the conversion reproduces them. A class member the
 * source view answers with its getter is not one of those properties. */
static void record_source_class_member(void) {
  ScrStr *member = scr_str_new("extra", 5);
  ScrDynTypedClassOps ops = {0};
  ops.accessor_count = 1;
  ops.accessor_names = &member;
  ops.accessor_get = class_member_get;
  ScrDyn *instance = scr_dyn_new_obj();
  ScrDyn *source = scr_dyn_new_obj();
  ScrStr *label = scr_str_new("label", 5);
  scr_dyn_obj_set(source, "label", 5, scr_dyn_new_str(label));
  scr_str_release(label);
  scr_dyn_obj_set(source, "count", 5, scr_dyn_new_num(2));
  scr_dyn_class_view_accessors(source, &ops, instance, scr_dyn_retain_v, scr_dyn_release_v, NULL);
  ScrDyn *read = scr_dyn_obj_read(source, "extra", 5);
  assert(read && read->kind == SCR_DYN_NUM && read->v.num == 7);
  scr_dyn_release(read);

  static const char *const names[] = {"label"};
  static const size_t lens[] = {5};
  size_t record[2] = {1, 0};
  scr_record_source_note(record, source, names, lens, 1);
  assert(!scr_exc_pending() && scr_record_source_has(record));
  const ScrDyn *view = scr_record_source_view(record);
  assert(view && view->kind == SCR_DYN_OBJ && view->v.obj.len == 2);
  size_t key_len;
  const char *key = scr_dyn_obj_key_at(view, 0, &key_len);
  assert(key_len == 5 && memcmp(key, "label", 5) == 0);
  key = scr_dyn_obj_key_at(view, 1, &key_len);
  assert(key_len == 5 && memcmp(key, "count", 5) == 0);

  scr_weak_dispose(record);
  assert(!scr_record_source_has(record));
  scr_dyn_release(source);
  scr_dyn_release(instance);
  scr_str_release(member);
}

/* scr_dyn_copy_prop_at stores a plain data property by an ordinary write
 * whichever mode the source object is in: on an array, an index key becomes
 * an element and a name goes to the array's own properties. */
static void copy_prop_modes(void) {
  for (int dictionary = 0; dictionary < 2; dictionary++) {
    ScrDyn *source = scr_dyn_new_obj();
    scr_dyn_obj_set(source, "0", 1, scr_dyn_new_num(7));
    scr_dyn_obj_set(source, "tag", 3, scr_dyn_new_num(3));
    if (dictionary) scr_dyn_to_dictionary(source);
    assert((source->v.obj.layout == NULL) == (dictionary == 1));
    ScrDyn *target = scr_dyn_new_arr();
    for (size_t i = 0; i < scr_dyn_obj_count(source); i++) scr_dyn_copy_prop_at(target, source, i);
    assert(!scr_exc_pending());
    assert(target->v.arr.len == 1);
    assert(target->v.arr.items[0]->kind == SCR_DYN_NUM && target->v.arr.items[0]->v.num == 7);
    const ScrDyn *named = target->v.arr.properties;
    assert(named && scr_dyn_obj_count(named) == 1);
    const ScrDyn *tag = scr_dyn_obj_get(named, "tag", 3);
    assert(tag && tag->kind == SCR_DYN_NUM && tag->v.num == 3);
    scr_dyn_release(target);
    scr_dyn_release(source);
  }
}

static ScrDyn *getter_seven(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  return scr_dyn_new_num(7);
}

/* The read a record→record conversion uses for a field the source type does
 * not declare: a data key answers the kept value (+1), a key the source
 * lacks answers the undefined value, an accessor the kept source carries
 * runs, and a record that keeps no source answers the undefined value too. */
static void record_source_get(void) {
  static const char *const names[] = {"label"};
  static const size_t lens[] = {5};
  size_t record[2] = {1, 0};
  ScrDyn *source = scr_dyn_new_obj();
  scr_dyn_obj_set(source, "label", 5, scr_dyn_new_num(1));
  scr_dyn_obj_set(source, "count", 5, scr_dyn_new_num(2));
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), getter_seven, 0, "", ""));
  scr_dyn_obj_set(descriptor, "enumerable", 10, scr_dyn_new_bool(true));
  ScrStr *name = scr_str_new("computed", 8);
  ScrDyn *name_value = scr_dyn_new_str(name);
  scr_dyn_release(scr_dyn_define_property(source, name_value, descriptor));
  scr_dyn_release(name_value);
  scr_dyn_release(descriptor);
  scr_str_release(name);

  scr_record_source_note(record, source, names, lens, 1);
  assert(!scr_exc_pending() && scr_record_source_has(record));
  ScrDyn *count = scr_record_source_get(record, "count", 5);
  assert(count && count->kind == SCR_DYN_NUM && count->v.num == 2);
  scr_dyn_release(count);
  ScrDyn *computed = scr_record_source_get(record, "computed", 8);
  assert(computed && computed->kind == SCR_DYN_NUM && computed->v.num == 7);
  scr_dyn_release(computed);
  /* A declared key holds a placeholder: the record is its source of truth. */
  ScrDyn *declared = scr_record_source_get(record, "label", 5);
  assert(declared && declared->kind == SCR_DYN_UNDEF);
  scr_dyn_release(declared);
  ScrDyn *missing = scr_record_source_get(record, "absent", 6);
  assert(missing && missing->kind == SCR_DYN_UNDEF);
  scr_dyn_release(missing);

  scr_weak_dispose(record);
  assert(!scr_record_source_has(record));
  ScrDyn *none = scr_record_source_get(record, "count", 5);
  assert(none && none->kind == SCR_DYN_UNDEF);
  scr_dyn_release(none);
  scr_dyn_release(source);
}

/* A declared key the source held as a non-enumerable data property stays
 * non-enumerable: the conversion keeps a view for that alone, the view's
 * entry for the key carries the attribute, and a refresh of the view from
 * the record's values keeps it. An enumerable source in declaration order
 * still keeps nothing. */
static void record_source_hidden_key(void) {
  static const char *const names[] = {"kind", "type"};
  static const size_t lens[] = {4, 4};
  ScrStr *text = scr_str_new("t", 1);

  ScrDyn *plain = scr_dyn_new_obj();
  scr_dyn_obj_set(plain, "kind", 4, scr_dyn_new_str(text));
  scr_dyn_obj_set(plain, "type", 4, scr_dyn_new_str(text));
  size_t ordinary[2] = {1, 0};
  scr_record_source_note(ordinary, plain, names, lens, 2);
  assert(!scr_record_source_has(ordinary));

  ScrDyn *source = scr_dyn_new_obj();
  scr_dyn_obj_set(source, "kind", 4, scr_dyn_new_str(text));
  scr_dyn_obj_set(source, "type", 4, scr_dyn_new_str(text));
  scr_dyn_obj_set_attrs_at(source, scr_dyn_obj_index_of(source, "kind", 4), true, false, true);
  size_t record[2] = {1, 0};
  scr_record_source_note(record, source, names, lens, 2);
  assert(!scr_exc_pending() && scr_record_source_has(record));
  const ScrDyn *view = scr_record_source_view(record);
  assert(view && view->kind == SCR_DYN_OBJ && view->v.obj.len == 2);
  ScrDynProp kind = scr_dyn_obj_prop_at(view, scr_dyn_obj_index_of(view, "kind", 4));
  assert(!kind.enumerable && kind.writable && kind.configurable && !kind.accessor);
  ScrDynProp type = scr_dyn_obj_prop_at(view, scr_dyn_obj_index_of(view, "type", 4));
  assert(type.enumerable && type.writable && type.configurable);

  /* The record's snapshot lists every field as an ordinary property; the
   * merge through the kept view hides the key again. */
  ScrDyn *snapshot = scr_dyn_new_obj();
  scr_dyn_obj_set(snapshot, "kind", 4, scr_dyn_new_str(text));
  scr_dyn_obj_set(snapshot, "type", 4, scr_dyn_new_str(text));
  ScrDyn *merged = scr_record_source_apply(snapshot, record);
  assert(merged && merged->kind == SCR_DYN_OBJ && merged->v.obj.len == 2);
  kind = scr_dyn_obj_prop_at(merged, scr_dyn_obj_index_of(merged, "kind", 4));
  assert(!kind.enumerable && kind.writable && kind.configurable);
  assert(kind.value && kind.value->kind == SCR_DYN_STR);
  type = scr_dyn_obj_prop_at(merged, scr_dyn_obj_index_of(merged, "type", 4));
  assert(type.enumerable);
  scr_dyn_release(merged);

  scr_weak_dispose(record);
  assert(!scr_record_source_has(record));
  scr_dyn_release(source);
  scr_dyn_release(plain);
  scr_str_release(text);
}

/* Freezing a record sets the frozen bit beside its count; an immortal
 * record keeps its word, which does not read as frozen. */
static void record_frozen_bit(void) {
  size_t record[2] = {3, 0};
  assert(!scr_rc_frozen(record));
  scr_record_freeze(record);
  assert(scr_rc_frozen(record) && SCR_RC_REFS(record) == 3);
  size_t immortal[2] = {SIZE_MAX, 0};
  scr_record_freeze(immortal);
  assert(immortal[0] == SIZE_MAX && !scr_rc_frozen(immortal));
}

/* A write under a run-time name as its site makes it: the record's entry
 * for an ordinary object, and the generic write when that entry leaves the
 * assignment alone. `record` (when given) says which of the two took it. */
static void assign_named_by(ScrDyn *object, const char *name, ScrDyn *value, bool *record) {
  ScrStr *key = scr_str_new(name, strlen(name));
  bool assigned = object->kind == SCR_DYN_OBJ && scr_dyn_key_set_record(object, key, value);
  if (!assigned) {
    assert(!scr_exc_pending());
    scr_dyn_key_set(object, key, value);
  }
  if (record) *record = assigned;
  scr_str_release(key);
}

static void assign_named(ScrDyn *object, const char *name, ScrDyn *value) {
  assign_named_by(object, name, value, NULL);
}

static double member_number(const ScrDyn *object, const char *name) {
  const ScrDyn *value = scr_dyn_obj_get(object, name, strlen(name));
  assert(value && value->kind == SCR_DYN_NUM);
  return value->v.num;
}

/* A by-name write site's assignment (scr_dyn_key_set_record, else
 * scr_dyn_key_set) on plain records: members appended along a layout's most
 * recent transition and along another one, members replaced in place, and
 * the receivers and names that keep the general assignment. */
static void named_record_assignment(void) {
  static const char *const names[] = {"id",    "type",  "title", "body",  "href",  "count",
                                      "items", "owner", "state", "flags", "extra", "longer-than-eight"};
  enum { NAMES = 12, RECORDS = 64 };
  ScrDyn *records[RECORDS];
  ScrDyn *shared = scr_dyn_new_obj();
  for (int r = 0; r < RECORDS; r++) {
    records[r] = scr_dyn_new_obj();
    for (int k = 0; k < NAMES; k++) {
      /* Odd records leave one name out: a second transition from the
       * prefix the two shapes share. */
      if ((r & 1) && k == 2) continue;
      ScrDyn *value = k == 6 ? scr_dyn_retain(shared) : scr_dyn_new_num(r * 100 + k);
      assign_named(records[r], names[k], value);
      scr_dyn_release(value);
    }
  }
  assert(!scr_exc_pending());
  assert(shared->rc == 1 + RECORDS);
  for (int r = 0; r < RECORDS; r++) {
    size_t at = 0;
    for (int k = 0; k < NAMES; k++) {
      if ((r & 1) && k == 2) continue;
      size_t length;
      const char *key = scr_dyn_obj_key_at(records[r], at++, &length);
      assert(length == strlen(names[k]) && memcmp(key, names[k], length) == 0);
      if (k == 6) assert(scr_dyn_obj_get(records[r], names[k], length) == shared);
      else assert(member_number(records[r], names[k]) == r * 100 + k);
    }
    assert(records[r]->v.obj.len == at);
  }
  /* Records of one shape share one layout. */
  assert(records[0]->v.obj.layout && records[0]->v.obj.layout == records[2]->v.obj.layout);
  assert(records[1]->v.obj.layout == records[3]->v.obj.layout);
  assert(records[0]->v.obj.layout != records[1]->v.obj.layout);

  /* A member the record holds is replaced where it is: the old value is
   * released, the layout and the other members stay. */
  const ScrLayout *layout = records[0]->v.obj.layout;
  for (int k = NAMES - 1; k >= 0; k--) {
    ScrDyn *value = scr_dyn_new_num(-k);
    assign_named(records[0], names[k], value);
    scr_dyn_release(value);
  }
  assert(shared->rc == RECORDS && records[0]->v.obj.layout == layout);
  assert(records[0]->v.obj.len == NAMES);
  for (int k = 0; k < NAMES; k++) assert(member_number(records[0], names[k]) == -k);
  /* A record written into itself. */
  assign_named(records[0], "id", records[0]);
  assert(scr_dyn_obj_get(records[0], "id", 2) == records[0]);
  ScrDyn *zero = scr_dyn_new_num(0);
  bool record = false;
  assign_named_by(records[0], "id", zero, &record);
  assert(record);

  /* A record that takes no new members refuses one and replaces an old
   * one, both in the general assignment. */
  scr_dyn_release(scr_dyn_prevent_extensions(records[1]));
  assign_named_by(records[1], "added", zero, &record);
  assert(!record);
  assert(scr_exc_pending());
  scr_exc_clear();
  assert(records[1]->v.obj.len == NAMES - 1 && !scr_dyn_obj_get(records[1], "added", 5));
  assign_named(records[1], "id", zero);
  assert(!scr_exc_pending() && member_number(records[1], "id") == 0);

  /* A record with a prototype object gets its own member; the prototype
   * keeps its value. */
  ScrDyn *prototype = scr_dyn_new_obj();
  ScrDyn *seven = scr_dyn_new_num(7);
  assign_named(prototype, "inherited", seven);
  scr_dyn_release(scr_dyn_set_prototype(records[3], prototype));
  assign_named_by(records[3], "inherited", zero, &record);
  assert(!record);
  assign_named(records[3], "added", zero);
  assert(!scr_exc_pending());
  assert(member_number(records[3], "inherited") == 0 && member_number(prototype, "inherited") == 7);
  assert(records[3]->v.obj.len == NAMES + 1);

  /* The names an Error's view syncs are ordinary members of a record. */
  static const char *const synced[] = {"name", "message", "stack", "cause", "code"};
  for (int k = 0; k < 5; k++) assign_named(records[5], synced[k], seven);
  for (int k = 0; k < 5; k++) assert(member_number(records[5], synced[k]) == 7);
  assert(records[5]->v.obj.len == NAMES - 1 + 5 && !scr_exc_pending());

  scr_dyn_release(seven);
  scr_dyn_release(zero);
  scr_dyn_release(prototype);
  for (int r = 0; r < RECORDS; r++) scr_dyn_release(records[r]);
  assert(shared->rc == 1);
  scr_dyn_release(shared);
#ifdef SCR_RC_AUDIT
  scr_layout_reset_idle();
#endif
}

/* A stand-in for the stream unit (ScrStreamRefHooks): `ready` is a data
 * property of the view, `write` a member of its prototype, `native` a name
 * only the view can answer. It counts the views built and the questions
 * the hook was asked. */
typedef struct {
  size_t rc;
  int views, asked;
} TestStream;
static void *test_stream_retain(void *ptr) {
  ((TestStream *)ptr)->rc++;
  return ptr;
}
static void test_stream_release(void *ptr) {
  TestStream *stream = ptr;
  if (stream && !--stream->rc) free(stream);
}
static ScrDyn *test_stream_view(void *ptr) {
  ((TestStream *)ptr)->views++;
  ScrDyn *view = scr_dyn_new_obj();
  ScrDyn *prototype = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "ready", 5, scr_dyn_new_bool(true));
  scr_dyn_obj_set(prototype, "write", 5, scr_dyn_new_num(7));
  scr_dyn_release(scr_dyn_set_prototype(view, prototype));
  scr_dyn_release(prototype);
  return view;
}
static ScrDyn *test_other_view(void *ptr) {
  ((TestStream *)ptr)->views++;
  return scr_dyn_new_obj();
}
static int test_stream_member(void *ptr, const char *key, size_t key_len, ScrDyn **value) {
  ((TestStream *)ptr)->asked++;
  if (key_len == 5 && memcmp(key, "ready", 5) == 0) {
    if (value) *value = scr_dyn_new_bool(true);
    return 1;
  }
  if (key_len == 5 && memcmp(key, "write", 5) == 0) return 2;
  if (key_len == 6 && memcmp(key, "native", 6) == 0) return -1;
  return 0;
}
static ScrDyn *test_stream_capsule(TestStream **stream, ScrDyn *(*view)(void *)) {
  *stream = calloc(1, sizeof **stream);
  assert(*stream);
  (*stream)->rc = 1;
  ScrDyn *capsule = scr_dyn_new_typed_ref(*stream, test_stream_retain, test_stream_release,
                                          "TestStream", 10, view, NULL);
  test_stream_release(*stream);
  return capsule;
}

/* One question to a fresh capsule whose adapter is `view`: the read (NULL
 * when it needs the view), `in` and Reflect.has, with the views each built
 * and the questions the hook was asked in all. */
typedef struct {
  ScrDyn *read;
  bool in, has;
  int read_views, in_views, has_views, asked;
} TestStreamAnswer;
static TestStreamAnswer test_stream_ask(ScrDyn *(*view)(void *), const char *name) {
  ScrStr *key = scr_str_new(name, strlen(name));
  TestStreamAnswer answer = {0};
  TestStream *stream;
  ScrDyn *capsule = test_stream_capsule(&stream, view);
  answer.read = scr_dyn_typed_ref_key_get(capsule, key);
  answer.read_views = stream->views;
  answer.asked = stream->asked;
  scr_dyn_release(capsule);
  capsule = test_stream_capsule(&stream, view);
  answer.in = scr_dyn_in(capsule, key);
  answer.in_views = stream->views;
  answer.asked += stream->asked;
  scr_dyn_release(capsule);
  capsule = test_stream_capsule(&stream, view);
  answer.has = scr_dyn_has_key(capsule, key);
  answer.has_views = stream->views;
  answer.asked += stream->asked;
  scr_dyn_release(capsule);
  scr_str_release(key);
  assert(!scr_exc_pending());
  return answer;
}

static void stream_ref_member_questions(void) {
  /* Before the stream unit's first stream nothing answers but the view. */
  assert(!scr_stream_ref_hooks.view && !scr_stream_ref_hooks.member);
  assert(!scr_stream_ref_hooks.get && !scr_stream_ref_hooks.has);
  TestStreamAnswer answer = test_stream_ask(test_stream_view, "flush");
  assert(!answer.read && !answer.in && !answer.has && answer.asked == 0);
  assert(answer.read_views == 0 && answer.in_views == 1 && answer.has_views == 1);
  /* A capsule with no adapter is no stream while the record is empty: no
   * question reaches the record's functions, which are not there yet. */
  TestStream *stream;
  ScrDyn *capsule = test_stream_capsule(&stream, NULL);
  ScrStr *key = scr_str_new("flush", 5);
  assert(!scr_dyn_typed_ref_key_get(capsule, key) && stream->asked == 0);
  /* Nor while another thread is filling the record in: the questions are
   * set and `view`, which goes in last, is not. */
  scr_stream_ref_hooks.member = test_stream_member;
  scr_stream_ref_hooks.get = scr_typed_ref_stream_get;
  scr_stream_ref_hooks.has = scr_typed_ref_stream_has;
  assert(!scr_dyn_typed_ref_key_get(capsule, key) && stream->asked == 0);
  scr_dyn_release(capsule);

  scr_stream_ref_hooks.view = test_stream_view;

  /* A name the view holds nowhere: answered, and no view is built. */
  answer = test_stream_ask(test_stream_view, "flush");
  assert(answer.read == scr_dyn_undefined() && !answer.in && !answer.has);
  assert(answer.read_views + answer.in_views + answer.has_views == 0 && answer.asked == 3);
  scr_dyn_release(answer.read);
  answer = test_stream_ask(test_stream_view, "");
  assert(answer.read == scr_dyn_undefined() && !answer.in && !answer.has);
  assert(answer.read_views + answer.in_views + answer.has_views == 0 && answer.asked == 3);
  scr_dyn_release(answer.read);

  /* A data property: its value, and no view. */
  answer = test_stream_ask(test_stream_view, "ready");
  assert(answer.read && answer.read->kind == SCR_DYN_BOOL && answer.read->v.b && answer.in && answer.has);
  assert(answer.read_views + answer.in_views + answer.has_views == 0 && answer.asked == 3);
  scr_dyn_release(answer.read);

  /* A method: present without a view; its value is the view's to give. */
  answer = test_stream_ask(test_stream_view, "write");
  assert(!answer.read && answer.in && answer.has);
  assert(answer.read_views + answer.in_views + answer.has_views == 0 && answer.asked == 3);

  /* A name only the view can answer: every question builds it. */
  answer = test_stream_ask(test_stream_view, "native");
  assert(!answer.read && !answer.in && !answer.has);
  assert(answer.read_views == 0 && answer.in_views == 1 && answer.has_views == 1 && answer.asked == 3);

  /* A name of Object.prototype is never the hook's. */
  answer = test_stream_ask(test_stream_view, "hasOwnProperty");
  assert(!answer.read && answer.in && answer.asked == 0);
  assert(answer.read_views == 0 && answer.in_views == 1 && answer.has_views == 1);

  /* A capsule of another kind is never asked. */
  answer = test_stream_ask(test_other_view, "flush");
  assert(!answer.read && !answer.in && !answer.has && answer.asked == 0);
  assert(answer.read_views == 0 && answer.in_views == 1 && answer.has_views == 1);

  /* A capsule that has a view answers from it. */
  capsule = test_stream_capsule(&stream, test_stream_view);
  scr_dyn_release(scr_dyn_typed_ref_materialize(capsule));
  assert(!scr_dyn_typed_ref_key_get(capsule, key) && !scr_dyn_in(capsule, key) && !scr_dyn_has_key(capsule, key));
  assert(stream->asked == 0 && stream->views >= 1);
  scr_str_release(key);
  scr_dyn_release(capsule);

  scr_stream_ref_hooks.view = NULL;
  scr_stream_ref_hooks.get = NULL;
  scr_stream_ref_hooks.has = NULL;
  scr_stream_ref_hooks.member = NULL;
  assert(!scr_exc_pending());
}

/* ── a class capsule's extras fast path ────────────────────────────────
 * A class capsule whose view this unit's alone answers a key no declared
 * field, method or accessor claims from its %dynProperties bag, and touches
 * neither the view nor the native commit. `TestExtras` stands in for the
 * compiled instance: `bag` is the slot the emitted _cbag returns the address
 * of, `views` counts materializations and `commits` counts commits. */
typedef struct {
  size_t rc;
  ScrDyn *bag; /* the %dynProperties slot, owned */
  int views, commits;
} TestExtras;

static void *test_extras_retain(void *ptr) {
  ((TestExtras *)ptr)->rc++;
  return ptr;
}

static void test_extras_release(void *ptr) {
  TestExtras *instance = ptr;
  if (!instance || --instance->rc) return;
  scr_dyn_release(instance->bag);
  free(instance);
}

static ScrDyn **test_extras_bag_slot(void *ptr) { return &((TestExtras *)ptr)->bag; }

/* The instance's view: its declared `label` field from the native slot, then
 * the bag's properties with their descriptors, as the emitted materializer
 * builds it. */
static ScrDyn *test_extras_view(void *ptr) {
  TestExtras *instance = ptr;
  if (instance) instance->views++;
  ScrDyn *view = scr_dyn_new_obj();
  scr_dyn_obj_set(view, "label", 5, scr_dyn_new_num(7));
  if (instance) scr_dyn_release(scr_dyn_copy_property_descriptors(view, instance->bag));
  return view;
}

/* The commit: the bag rebuilt from the view, descriptors included, without
 * the declared field. */
static void test_extras_commit(void *ptr, const ScrDyn *view) {
  TestExtras *instance = ptr;
  if (!instance) return;
  instance->commits++;
  ScrDyn *bag = scr_dyn_new_obj();
  scr_dyn_release(scr_dyn_copy_property_descriptors(bag, view));
  ScrStr *label = scr_str_new("label", 5);
  scr_dyn_key_delete(bag, label, false);
  scr_str_release(label);
  scr_dyn_release(instance->bag);
  instance->bag = bag;
}

/* A tuple instance: its declared fields are the elements of an array view. */
static ScrDyn *test_extras_tuple_view(void *ptr) {
  TestExtras *instance = ptr;
  instance->views++;
  ScrDyn *view = scr_dyn_new_arr();
  scr_dyn_arr_push(view, scr_dyn_new_num(1));
  scr_dyn_arr_push(view, scr_dyn_new_num(2));
  return view;
}

static void test_extras_tuple_commit(void *ptr, const ScrDyn *view) {
  TestExtras *instance = ptr;
  if (!instance) return;
  instance->commits++;
  (void)view;
}

/* The same elements, with the array's own integrity level set, as a frozen
 * tuple's view takes. */
static ScrDyn *test_extras_frozen_tuple_view(void *ptr) {
  ScrDyn *view = test_extras_tuple_view(ptr);
  view->v.arr.sealed = true;
  view->v.arr.frozen = true;
  return view;
}

/* Callbacks for a capsule whose referent is NULL: nothing to own. */
static void *test_null_retain(void *ptr) { return ptr; }
static void test_null_release(void *ptr) { (void)ptr; }

/* An `exact` thunk for a capsule whose referent does not exist: it must not
 * be called for one. */
static const ScrDynTypedClassOps *test_exact_ops;
static int test_extras_exact_calls;
static const ScrDynTypedClassOps *test_extras_exact(void *instance) {
  test_extras_exact_calls++;
  return instance ? test_exact_ops : NULL;
}

static ScrDyn *test_extras_tuple_capsule(TestExtras **instance, ScrDyn *(*view)(void *)) {
  *instance = calloc(1, sizeof **instance);
  assert(*instance);
  (*instance)->rc = 1;
  ScrDyn *capsule = scr_dyn_new_typed_ref(*instance, test_extras_retain, test_extras_release,
                                          "record:TestTuple", 17, view, test_extras_tuple_commit);
  test_extras_release(*instance);
  return capsule;
}

/* Sets one property's attribute bits in place. */
static int test_extras_attributes(ScrDyn *object, const char *key, bool writable,
                                  bool configurable) {
  scr_dyn_to_dictionary(object);
  size_t key_len = strlen(key);
  for (size_t i = 0; i < object->v.obj.len; i++) {
    ScrDynEntry *entry = &object->v.obj.entries[i];
    if (entry->key_len != key_len || memcmp(entry->key, key, key_len) != 0) continue;
    entry->writable = writable;
    entry->configurable = configurable;
    return 1;
  }
  return 0;
}

/* The keys of an object, joined, for order comparisons. */
static void test_extras_keys(const ScrDyn *object, char *out, size_t size) {
  out[0] = '\0';
  for (size_t i = 0; i < scr_dyn_obj_count(object); i++) {
    size_t key_len;
    const char *key = scr_dyn_obj_key_at(object, i, &key_len);
    if (i > 0) strncat(out, ",", size - strlen(out) - 1);
    strncat(out, key, key_len < size - strlen(out) - 1 ? key_len : size - strlen(out) - 1);
  }
}

static ScrDyn *test_extras_capsule(TestExtras **instance, const ScrDynTypedClassOps *ops,
                                   const char *type_key) {
  *instance = calloc(1, sizeof **instance);
  assert(*instance);
  (*instance)->rc = 1;
  ScrDyn *capsule = scr_dyn_new_typed_ref(*instance, test_extras_retain, test_extras_release,
                                          type_key, strlen(type_key), test_extras_view,
                                          test_extras_commit);
  test_extras_release(*instance);
  if (ops) scr_dyn_typed_ref_bind_class(capsule, ops);
  return capsule;
}

static void class_extras_fast_path(void) {
  ScrStr *label = scr_str_new("label", 5);
  ScrStr *run = scr_str_new("run", 3);
  ScrStr *field_names[] = {label};
  ScrStr *member_names[] = {run};
  ScrDynTypedClassOps ops = {0};
  ops.count = 1;
  ops.names = member_names;
  ops.field_count = 1;
  ops.field_names = field_names;
  ops.bag_slot = test_extras_bag_slot;

  TestExtras *instance;
  ScrDyn *capsule = test_extras_capsule(&instance, &ops, "object:TestExtras");
  ScrStr *extra = scr_str_new("extra", 5);
  ScrDyn *value = scr_dyn_new_num(42);

  /* An absent extra reads undefined with no view and no commit. */
  ScrDyn *read = scr_dyn_typed_ref_key_get(capsule, extra);
  assert(read && read->kind == SCR_DYN_UNDEF);
  scr_dyn_release(read);
  assert(!scr_dyn_in(capsule, extra) && !scr_dyn_has_own(capsule, extra));
  assert(instance->views == 0 && instance->commits == 0 && instance->bag == NULL);

  /* A write of one creates the bag. */
  scr_dyn_key_set(capsule, extra, value);
  assert(instance->views == 0 && instance->commits == 0);
  assert(instance->bag && instance->bag->kind == SCR_DYN_OBJ);
  read = scr_dyn_typed_ref_key_get(capsule, extra);
  assert(read && read->kind == SCR_DYN_NUM && read->v.num == 42);
  scr_dyn_release(read);
  assert(scr_dyn_in(capsule, extra) && scr_dyn_has_own(capsule, extra));
  assert(instance->views == 0 && instance->commits == 0);

  /* A delete of it leaves the bag empty, still with no view and no commit. */
  scr_dyn_key_delete(capsule, extra, false);
  assert(instance->views == 0 && instance->commits == 0);
  assert(!scr_dyn_has_own(capsule, extra) && !scr_dyn_in(capsule, extra));
  assert(scr_dyn_obj_count(instance->bag) == 0);
  read = scr_dyn_typed_ref_key_get(capsule, extra);
  assert(read && read->kind == SCR_DYN_UNDEF);
  scr_dyn_release(read);
  assert(instance->views == 0 && instance->commits == 0);

  /* A declared field name is the view's: its read builds one. */
  ScrDyn *field = scr_dyn_typed_ref_own_member(capsule, "label", 5);
  assert(field && field->kind == SCR_DYN_NUM && field->v.num == 7);
  scr_dyn_release(field);
  assert(instance->views == 1 && instance->commits == 0);

  /* A write reaches the cached view as well, so both keep the same keys in
   * the same order and a refresh changes neither. */
  ScrStr *alpha = scr_str_new("alpha", 5);
  ScrStr *beta = scr_str_new("beta", 4);
  scr_dyn_key_set(capsule, alpha, value);
  scr_dyn_key_set(capsule, beta, value);
  assert(instance->views == 1 && instance->commits == 0);
  char bag_keys[64], view_keys[64];
  test_extras_keys(instance->bag, bag_keys, sizeof bag_keys);
  assert(strcmp(bag_keys, "alpha,beta") == 0);
  ScrDyn *view = scr_dyn_typed_ref_materialize(capsule);
  assert(view && view->kind == SCR_DYN_OBJ);
  test_extras_keys(view, view_keys, sizeof view_keys);
  assert(strcmp(view_keys, "label,alpha,beta") == 0);
  scr_dyn_release(view);
  assert(instance->views == 2 && instance->commits == 0);

  /* A bag the cached view does not see the same way answers through the
   * view: the refresh brings the key in. */
  scr_dyn_obj_set(instance->bag, "bagonly", 7, scr_dyn_new_num(9));
  ScrStr *bag_only = scr_str_new("bagonly", 7);
  assert(scr_dyn_has_own(capsule, bag_only));
  assert(instance->views == 3 && instance->commits == 0);

  /* Names the extras path leaves alone need the view: the read answers
   * nothing, and no view is built for it here. */
  static const char *const foreign[] = {"run", "toString", "__proto__", "0", "",
                                        "hasOwnProperty"};
  for (size_t i = 0; i < sizeof foreign / sizeof *foreign; i++) {
    ScrStr *key = scr_str_new(foreign[i], strlen(foreign[i]));
    assert(scr_dyn_typed_ref_key_get(capsule, key) == NULL);
    scr_str_release(key);
  }
  assert(instance->views == 3 && instance->commits == 0);

  /* A capsule with no bag slot, and one whose prototype a store replaced,
   * keep the ordinary path: neither answers an absent key itself. */
  ScrDynTypedClassOps slotted = ops;
  slotted.bag_slot = NULL;
  TestExtras *plain;
  ScrDyn *plain_capsule = test_extras_capsule(&plain, &slotted, "object:TestPlain");
  ScrStr *other = scr_str_new("other", 5);
  assert(scr_dyn_typed_ref_key_get(plain_capsule, other) == NULL);
  assert(plain->views == 0 && plain->commits == 0 && plain->bag == NULL);
  scr_dyn_release(plain_capsule);
  /* A prototype on the capsule turns the extras path off. The field is set
   * directly: the instance-prototype registry is another unit's. */
  capsule->prototype = scr_dyn_new_obj();
  int before = instance->views;
  assert(scr_dyn_typed_ref_key_get(capsule, other) == NULL);
  assert(instance->views == before && instance->commits == 0);
  scr_str_release(other);

  /* A found extra the bag does not take, and an absent one a sealed bag
   * refuses, take the view path. Each case starts from a capsule with no
   * cached view, so the bag alone decides it. The view copies the bag's
   * descriptors, so the attributes the bag holds survive the copy. */
  ScrStr *locked_key = scr_str_new("locked", 6);
  ScrStr *fixed_key = scr_str_new("fixed", 5);
  ScrStr *new_key = scr_str_new("newextra", 8);
  TestExtras *locked;
  ScrDyn *locked_capsule = test_extras_capsule(&locked, &ops, "object:TestLocked");
  locked->bag = scr_dyn_new_obj();
  scr_dyn_obj_set(locked->bag, "locked", 6, scr_dyn_new_num(1));
  assert(test_extras_attributes(locked->bag, "locked", false, true));
  scr_dyn_key_set(locked_capsule, locked_key, value);
  /* The view the fallback builds holds the bag's non-writable descriptor, so
   * the write refuses instead of changing the value, and nothing commits. */
  assert(locked->views == 1 && locked->commits == 0);
  assert(scr_exc_pending());
  scr_exc_clear();
  {
    const ScrDyn *view = locked_capsule->v.typed_ref.materialized;
    assert(view && view->kind == SCR_DYN_OBJ);
    ScrDynProp prop = {0};
    for (size_t i = 0; i < scr_dyn_obj_count(view); i++) {
      size_t key_len;
      const char *key = scr_dyn_obj_key_at(view, i, &key_len);
      if (key_len == 6 && memcmp(key, "locked", 6) == 0) prop = scr_dyn_obj_prop_at(view, i);
    }
    assert(!prop.writable && prop.value && prop.value->kind == SCR_DYN_NUM && prop.value->v.num == 1);
  }
  scr_str_release(locked_key);
  scr_dyn_release(locked_capsule);

  TestExtras *fixed;
  ScrDyn *fixed_capsule = test_extras_capsule(&fixed, &ops, "object:TestFixed");
  fixed->bag = scr_dyn_new_obj();
  scr_dyn_obj_set(fixed->bag, "fixed", 5, scr_dyn_new_num(2));
  assert(test_extras_attributes(fixed->bag, "fixed", true, false));
  /* A strict delete of the copied non-configurable entry refuses, and the
   * commit that would write the native value back never runs. */
  scr_dyn_key_delete(fixed_capsule, fixed_key, true);
  assert(fixed->views == 1 && fixed->commits == 0);
  assert(scr_exc_pending());
  scr_exc_clear();
  scr_dyn_key_delete(fixed_capsule, fixed_key, false);
  assert(fixed->commits == 1);
  scr_str_release(fixed_key);
  scr_dyn_release(fixed_capsule);

  TestExtras *sealed;
  ScrDyn *sealed_capsule = test_extras_capsule(&sealed, &ops, "object:TestSealed");
  sealed->bag = scr_dyn_new_obj();
  sealed->bag->non_extensible = true;
  scr_dyn_key_set(sealed_capsule, new_key, value);
  assert(sealed->views == 1 && sealed->commits == 1);
  assert(!scr_exc_pending());
  scr_str_release(new_key);
  scr_dyn_release(sealed_capsule);

  /* A pending exception leaves the bag and the cached view as they were:
   * the fast mutators decline before they allocate or store. */
  TestExtras *pending;
  ScrDyn *pending_capsule = test_extras_capsule(&pending, &ops, "object:TestPending");
  ScrStr *held = scr_str_new("held", 4);
  scr_dyn_key_set(pending_capsule, held, value);
  assert(pending->bag && scr_dyn_obj_count(pending->bag) == 1);
  static const char raised[] = "raised first";
  scr_throw_error_msg(SCR_ERR_TYPE, raised, sizeof raised - 1);
  assert(scr_exc_pending());
  scr_dyn_key_set(pending_capsule, held, value);
  scr_dyn_key_delete(pending_capsule, held, false);
  ScrStr *unheld = scr_str_new("unheld", 6);
  scr_dyn_key_set(pending_capsule, unheld, value);
  scr_str_release(unheld);
  assert(scr_dyn_obj_count(pending->bag) == 1);
  assert(scr_dyn_obj_get(pending->bag, "held", 4) != NULL);
  assert(scr_exc_pending());
  scr_exc_clear();
  scr_str_release(held);
  scr_dyn_release(pending_capsule);

  /* A referent Node holds is none, and the class table is asked only for a
   * referent that exists: no operation dereferences it or calls `exact`. */
  ScrDynTypedClassOps exact_ops = ops;
  exact_ops.exact = test_extras_exact;
  test_exact_ops = &exact_ops;
  test_extras_exact_calls = 0;
  ScrDyn *null_capsule = scr_dyn_new_typed_ref(NULL, test_null_retain, test_null_release,
                                               "object:TestNull", 14, test_extras_view,
                                               test_extras_commit);
  scr_dyn_typed_ref_bind_class(null_capsule, &exact_ops);
  ScrStr *null_key = scr_str_new("anything", 8);
  assert(scr_dyn_typed_ref_key_get(null_capsule, null_key) == NULL);
  (void)scr_dyn_in(null_capsule, null_key);
  (void)scr_dyn_has_own(null_capsule, null_key);
  assert(test_extras_exact_calls == 0 && !scr_exc_pending());
  scr_str_release(null_key);
  scr_dyn_release(null_capsule);

  /* A record capsule's delete of a key its view does not hold stops before
   * the commit, and leaves a layout-mode view in layout mode; an Error's
   * slot names keep theirs. */
  TestExtras *record;
  ScrDyn *record_capsule = test_extras_capsule(&record, NULL, "record:TestRecord");
  ScrStr *absent = scr_str_new("absent", 6);
  scr_dyn_key_delete(record_capsule, absent, false);
  assert(record->views == 1 && record->commits == 0);
  /* The lookup reads the layout slot, so the view stays in layout mode. */
  assert(record_capsule->v.typed_ref.materialized->v.obj.layout != NULL);
  scr_dyn_release(record_capsule);
  /* The same for a strict delete of a key nothing holds. */
  TestExtras *strict_record;
  ScrDyn *strict_capsule = test_extras_capsule(&strict_record, NULL, "record:TestRecord");
  scr_dyn_key_delete(strict_capsule, absent, true);
  assert(strict_record->views == 1 && strict_record->commits == 0);
  assert(!scr_exc_pending());
  assert(strict_capsule->v.typed_ref.materialized->v.obj.layout != NULL);
  scr_dyn_release(strict_capsule);
  /* An Error's slot names keep their commit. */
  ScrStr *message = scr_str_new("message", 7);
  scr_str_release(absent);
  TestExtras *slot;
  ScrDyn *slot_capsule = test_extras_capsule(&slot, NULL, "record:TestRecord");
  scr_dyn_key_delete(slot_capsule, message, false);
  assert(slot->views == 1 && slot->commits == 1);
  scr_dyn_release(slot_capsule);
  scr_str_release(message);

  /* A live tuple's view is an array: the delete of an index takes the
   * array's own path and commits, and a frozen tuple refuses first. */
  ScrStr *zero = scr_str_new("0", 1);
  TestExtras *tuple;
  ScrDyn *tuple_capsule = test_extras_tuple_capsule(&tuple, test_extras_tuple_view);
  scr_dyn_key_delete(tuple_capsule, zero, false);
  assert(tuple->views == 1 && tuple->commits == 1);
  const ScrDyn *tuple_view = tuple_capsule->v.typed_ref.materialized;
  assert(tuple_view && tuple_view->kind == SCR_DYN_ARR && tuple_view->v.arr.len == 2);
  assert(!scr_dyn_arr_has_index(tuple_view, 0));
  scr_dyn_release(tuple_capsule);

  TestExtras *frozen;
  ScrDyn *frozen_capsule = test_extras_tuple_capsule(&frozen, test_extras_frozen_tuple_view);
  scr_dyn_key_delete(frozen_capsule, zero, true);
  assert(frozen->views == 1 && frozen->commits == 0);
  assert(scr_exc_pending());
  scr_exc_clear();
  assert(scr_dyn_arr_has_index(frozen_capsule->v.typed_ref.materialized, 0));
  scr_str_release(zero);
  scr_dyn_release(frozen_capsule);

  scr_str_release(extra);
  scr_str_release(alpha);
  scr_str_release(beta);
  scr_str_release(bag_only);
  scr_dyn_release(value);
  scr_dyn_release(capsule);
  scr_str_release(label);
  scr_str_release(run);
  assert(!scr_exc_pending());
}

/* scr_dyn_class_value_slot folds a class value's key at 32 bits, as
 * ir/class-key-index.ts classValueSlot does. classval:Foo folds to a word
 * whose length term and tail sum past INT32_MAX, so the arithmetic has to be
 * unsigned. */
static void class_value_slots(void) {
  static const int expected[] = {1,   3,   6,    12,   25,   51,   103,  206,
                                 412, 825, 1651, 3303, 6606, 13212, 26424, 52848};
  ScrStr *name = scr_str_new("Foo", 3);
  ScrClassObj tpl = {0};
  tpl.name = name;
  ScrClassObj *cls = scr_classobj_new(&tpl, 0);
  ScrDyn *value = scr_dyn_new_class(cls, "classval:Foo");
  scr_classobj_release(cls);
  for (int bits = 1; bits <= 16; bits++) {
    int slot = scr_dyn_class_value_slot(value, bits);
    assert(slot == expected[bits - 1]);
  }
  assert(!scr_exc_pending());

  /* A value that is not a class value, and a key shorter than four bytes. */
  ScrDyn *plain = scr_dyn_new_obj();
  assert(scr_dyn_class_value_slot(plain, 9) == -1);
  scr_dyn_release(plain);
  ScrStr *short_name = scr_str_new("Ab", 2);
  ScrClassObj short_tpl = {0};
  short_tpl.name = short_name;
  ScrClassObj *short_cls = scr_classobj_new(&short_tpl, 0);
  ScrDyn *short_value = scr_dyn_new_class(short_cls, "abc");
  scr_classobj_release(short_cls);
  assert(scr_dyn_class_value_slot(short_value, 9) == -1);
  scr_dyn_release(short_value);
  scr_str_release(short_name);
  scr_str_release(name);
  scr_dyn_release(value);
}

/* The leak scan's node record answers by provenance: an allocation the
 * dynamic allocator did not make is not a node whatever its bytes hold, a
 * node is, and a released node's memory is no longer one. */
static void leak_scan_record_names_nodes(void) {
#ifdef SCR_LSAN_IMMORTAL
  extern bool scr_lsan_dyns_has(const void *node);
  void *foreign = calloc(1, 256);
  assert(foreign != NULL);
  assert(!scr_lsan_dyns_has(foreign));
  ScrDyn *node = scr_dyn_new_obj();
  assert(scr_lsan_dyns_has(node));
  scr_dyn_release(node);
#ifdef SCR_RC_AUDIT
  assert(!scr_lsan_dyns_has(node)); /* the memory went back to the allocator */
#endif
  free(foreign);
#endif
}

/* ── @@toStringTag reentrancy in the argument-error tails ───────────────
 * The "Received ..." tail of an argument-type error reads the offending
 * value's Symbol.toStringTag. A getter that deletes the option-bag member
 * holding the only reference to that value frees it while the tail still
 * compares kinds: every one of these renders from a value the formatting
 * held, so the message is built from live memory. */
static ScrDyn *tag_bag;        /* borrowed: the bag the getter empties */
static const char *tag_member; /* the bag's member holding the tagged value */
enum { TAG_UNDEFINED, TAG_STRING, TAG_THROWS };
static int tag_answer;

static ScrDyn *tag_getter(ScrClosure *closure, ScrDyn *const *args, size_t argc) {
  (void)closure;
  (void)args;
  (void)argc;
  ScrStr *member = scr_str_new(tag_member, strlen(tag_member));
  scr_dyn_key_delete(tag_bag, member, false);
  scr_str_release(member);
  if (tag_answer == TAG_THROWS) {
    static const char message[] = "toStringTag getter failed";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return NULL;
  }
  if (tag_answer == TAG_STRING) {
    ScrStr *text = scr_str_new("Level", 5);
    ScrDyn *answer = scr_dyn_new_str(text);
    scr_str_release(text);
    return answer;
  }
  return scr_dyn_retain(scr_dyn_undefined());
}

/* The key's symbol identity. Property tables compare the identity
 * pointer, so the test builds the box here instead of linking the symbol
 * unit; the release is a no-op because the identity is static. */
typedef struct {
  size_t rc;
} TestSym;

static TestSym tag_symbol_identity = {SIZE_MAX};
static void tag_symbol_release(ScrSym *symbol) { (void)symbol; }
static ScrStr *tag_symbol_render(ScrSym *symbol) {
  (void)symbol;
  return scr_str_new("Symbol(Symbol.toStringTag)", 26);
}
static ScrStr *tag_symbol_description(ScrSym *symbol) {
  (void)symbol;
  return scr_str_new("Symbol.toStringTag", 18);
}

/* Symbol.toStringTag as the runtime installed it (borrowed): the install
 * keeps the only reference, released by its atexit cleanup. */
static ScrDyn *tag_symbol_key(void) {
  const ScrDyn *installed = scr_dyn_to_string_tag_symbol();
  if (installed == NULL) {
    ScrDyn *key = scr_dyn_symbol_ref((ScrSym *)&tag_symbol_identity, tag_symbol_release,
                                     tag_symbol_render, tag_symbol_description);
    scr_dyn_install_to_string_tag_symbol(key);
    scr_dyn_release(key);
    installed = scr_dyn_to_string_tag_symbol();
  }
  return (ScrDyn *)installed;
}

/* Stores an object with `tag_getter` as its own @@toStringTag as
 * bag[member], the bag's entry being the only reference to it. */
static void tag_value_into(ScrDyn *bag, const char *member, int answer) {
  ScrDyn *key = tag_symbol_key();
  tag_bag = bag;
  tag_member = member;
  tag_answer = answer;
  ScrDyn *value = scr_dyn_new_obj();
  ScrDyn *descriptor = scr_dyn_new_obj();
  scr_dyn_obj_set(descriptor, "get", 3,
                  scr_dyn_new_func(scr_closure_new(NULL, 0), tag_getter, 0, "",
                                   "get [Symbol.toStringTag]"));
  scr_dyn_obj_set(descriptor, "configurable", 12, scr_dyn_new_bool(true));
  ScrDyn *defined = scr_dyn_define_property(value, key, descriptor);
  assert(defined != NULL && !scr_exc_pending());
  scr_dyn_release(defined);
  scr_dyn_release(descriptor);
  scr_dyn_obj_set(bag, member, strlen(member), value); /* takes the reference */
}

/* The pending exception's text, consumed. */
static void expect_type_error_text(const char *expected) {
  assert(scr_exc_pending());
  ScrCaught *caught = scr_exc_take();
  ScrStr *text = scr_caught_to_string(caught);
  assert(text->len == strlen(expected) && memcmp(text->data, expected, text->len) == 0);
  scr_str_release(text);
  scr_caught_release(caught);
}

static void argument_error_tag_reentrancy(void) {
  (void)tag_symbol_key(); /* the installed key is one live value until exit */
#ifdef SCR_RC_AUDIT
  long dyns = scr_dyn_live_count();
#endif
  /* Undefined tag: the plain-object wording, from a value the getter
   * already freed. */
  ScrDyn *bag = scr_dyn_new_obj();
  tag_value_into(bag, "level", TAG_UNDEFINED);
  const ScrDyn *level = scr_dyn_obj_get(bag, "level", 5);
  assert(level != NULL);
  scr_dyn_prop_type_fail("options.level", "of type number", level);
  assert(scr_dyn_obj_get(bag, "level", 5) == NULL); /* the getter ran */
  expect_type_error_text("TypeError [ERR_INVALID_ARG_TYPE]: The \"options.level\" property must be of type number. Received an instance of Object");

  /* A string tag names the instance. */
  tag_value_into(bag, "level", TAG_STRING);
  level = scr_dyn_obj_get(bag, "level", 5);
  assert(level != NULL);
  scr_dyn_prop_type_fail("options.level", "of type number", level);
  expect_type_error_text("TypeError [ERR_INVALID_ARG_TYPE]: The \"options.level\" property must be of type number. Received an instance of Level");

  /* A throwing getter leaves the argument-type error as the pending
   * exception. */
  tag_value_into(bag, "level", TAG_THROWS);
  level = scr_dyn_obj_get(bag, "level", 5);
  assert(level != NULL);
  scr_dyn_arg_type_fail("level", "of type number", level);
  expect_type_error_text("TypeError [ERR_INVALID_ARG_TYPE]: The \"level\" argument must be of type number. Received an instance of Object");
  scr_dyn_release(bag);

  /* The tag walk itself over a borrowed value its getter frees. */
  bag = scr_dyn_new_obj();
  tag_value_into(bag, "level", TAG_STRING);
  level = scr_dyn_obj_get(bag, "level", 5);
  assert(level != NULL);
  ScrStr *tag = scr_dyn_object_tag(level);
  assert(tag != NULL && tag->len == 14 && memcmp(tag->data, "[object Level]", 14) == 0);
  scr_str_release(tag);
  scr_dyn_release(bag);
#ifdef SCR_RC_AUDIT
  assert(scr_dyn_live_count() == dyns);
#endif
}

/* ── a stack-built numeric renders without taking ownership ─────────────
 * dns's invalid-port error renders the rejected port through a ScrDyn the
 * caller builds on its own stack (scr_dnsq_port_fail). Numeric rendering
 * reads the header alone, so the renderer must borrow that value: a retain
 * of stack storage takes rc 0 → 1 and the matching release runs the cycle
 * bookkeeping and the leaf free list over the stack address, which the next
 * box allocation would then hand out as a node. */
static void specific_type_stack_number(void) {
#ifdef SCR_RC_AUDIT
  long dyns = scr_dyn_live_count();
#endif
  char detail[256];
  ScrDyn value;
  memset(&value, 0, sizeof value);
  value.kind = SCR_DYN_NUM;
  value.v.num = 70000;
  const char *text = scr_dyn_specific_type(&value, detail, sizeof detail);
  assert(strcmp(text, "type number (70000)") == 0);
  size_t len = 0;
  const char *counted = scr_dyn_specific_type_len(&value, detail, sizeof detail, &len);
  assert(strcmp(counted, "type number (70000)") == 0);
  assert(len == strlen("type number (70000)"));
  /* The leaf free list still serves fresh boxes: a render that pooled the
   * stack header would answer that address here. */
  ScrDyn *box = scr_dyn_new_num(70001);
  assert(box != &value && box->kind == SCR_DYN_NUM && box->v.num == 70001);
  scr_dyn_release(box);
#ifdef SCR_RC_AUDIT
  assert(scr_dyn_live_count() == dyns);
#endif
}

/* determineSpecificType also serves error paths that describe a value with
 * a zero-initialised stack ScrDyn (net's port validators, dns setServers).
 * Its hold must leave such a value alone: retaining and releasing it would
 * write through or free stack memory. */
static void stack_value_is_not_held_as_heap(void) {
  ScrDyn value;
  memset(&value, 0, sizeof value);
  value.kind = SCR_DYN_NUM;
  value.v.num = -1;
  char detail[64];
  const char *text = scr_dyn_specific_type(&value, detail, sizeof detail);
  assert(strcmp(text, "type number (-1)") == 0);
  assert(value.rc == 0);
}

/* JSON.stringify reads a string's bytes by length: a raw-byte string whose
 * last byte is a truncated UTF-8 lead must be copied through unchanged,
 * with no decode walking past the allocation (ASan lane). */
static void raw_string_stringify(void) {
  char bytes[4] = {'a', (char)0xF0, (char)0x9F, (char)0xE2};
  ScrStr *raw = scr_str_new(bytes, 4);
  ScrDyn *value = scr_dyn_new_str(raw);
  scr_str_release(raw);
  ScrDyn *text = scr_json_stringify_value(value, scr_dyn_undefined(), scr_dyn_undefined());
  assert(text && text->kind == SCR_DYN_STR && !scr_exc_pending());
  const ScrStr *out = text->v.str;
  assert(out->len == 6 && out->data[0] == '"' && out->data[5] == '"');
  assert(memcmp(out->data + 1, bytes, 4) == 0);
  scr_dyn_release(text);
  scr_dyn_release(value);
}

int main(void) {
  json_string_boundaries();
  record_frozen_bit();
  json_indent_ownership();
  scr_init();
  raw_string_stringify();
  argument_error_tag_reentrancy();
  specific_type_stack_number();
  stack_value_is_not_held_as_heap();
  class_value_slots();
  leak_scan_record_names_nodes();
  checked_storage();
  wide_layout_snapshot_growth();
  shared_property_keys();
  layout_key_strings_bounded();
  named_record_assignment();
  checked_leaf_cycles();
  error_payload_cycles();
  checked_number_storage();
  checked_number_nan_payload();
  dyn_typeof_name_strings();
  buffered_leaf_release();
  json_intact_regions();
  parked_capsules();
  candidate_window_after_deaths();
  json_schema_parse();
  json_schema_special_names();
  json_schema_union_members();
  record_source_class_member();
  copy_prop_modes();
  record_source_get();
  record_source_hidden_key();
  stream_ref_member_questions();
  class_extras_fast_path();
  /* Native Set boxes may own headerless scalar/string maps. Collecting an
   * enclosing cycle must neither trace those leaves nor skip their release. */
  for (int i = 0; i < 2000; i++) {
#ifdef SCR_RC_AUDIT
    long before_maps = scr_map_live_count();
    long before_dyns = scr_dyn_live_count();
#endif
    ScrMap *numbers = scr_map_new(SCR_MAP_KEY_F64, SCR_MAP_VAL_F64, NULL);
    ScrMap *strings = scr_map_new(SCR_MAP_KEY_STR, SCR_MAP_VAL_F64, NULL);
    scr_map_set_f64_f64(numbers, 42, 1);
    ScrStr *text = scr_str_new("kept", 4);
    scr_map_set_str_f64(strings, text, 1);
    scr_str_release(text);
    ScrDyn *object = scr_dyn_new_obj();
    scr_dyn_obj_set(object, "numbers", 7, scr_dyn_native_set(numbers));
    scr_dyn_obj_set(object, "strings", 7, scr_dyn_native_set(strings));
    scr_dyn_obj_set(object, "self", 4, scr_dyn_retain(object));
    scr_map_release(strings); /* only the box owns this leaf */
    scr_dyn_release(object);
    scr_collect_cycles();
    assert(numbers->rc == 1 && scr_map_has_f64(numbers, 42));
    scr_map_release(numbers);
#ifdef SCR_RC_AUDIT
    assert(scr_map_live_count() == before_maps);
    assert(scr_dyn_live_count() == before_dyns);
#endif
  }
  /* A live alias survives collection; dropping it releases the entire
   * object/closure/capture cycle, including its acyclic string leaf. */
  for (int i = 0; i < 2000; i++) {
#ifdef SCR_RC_AUDIT
    long before = scr_dyn_live_count();
#endif
    ScrDyn *object = scr_dyn_new_obj();
    ScrClosure *closure = scr_closure_new(NULL, 1);
    closure->caps[0] = scr_box_new_obj(scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
    scr_box_set_ref(closure->caps[0], scr_dyn_retain(object));
    ScrDyn *callback = scr_dyn_new_func(closure, nothing, 0, "func()=>dyn", "read");
    scr_dyn_obj_set(object, "read", 4, callback);
    ScrStr *text = scr_str_new("alive", 5);
    scr_dyn_obj_set(object, "text", 4, scr_dyn_new_str(text));
    scr_str_release(text);
    ScrDyn *alias = scr_dyn_retain(object);
    scr_dyn_release(object);
    scr_collect_cycles();
    assert(scr_dyn_obj_get(alias, "text", 4)->v.str->len == 5);
    scr_dyn_release(alias);
    scr_collect_cycles();
#ifdef SCR_RC_AUDIT
    assert(scr_dyn_live_count() == before);
#endif
  }
  /* A checked bigint owns its payload independently of the producing slot. */
  for (int i = 0; i < 2000; i++) {
    ScrStr *decimal = scr_str_new("18446744073709551615", 20);
    ScrBigInt *integer = scr_bigint_parse(decimal);
    ScrDyn *boxed = scr_dyn_new_bigint(integer);
    scr_bigint_release(integer);
    ScrDyn *copy = scr_dyn_new_bigint(boxed->v.bigint);
    assert(scr_dyn_strict_eq(boxed, copy) && scr_dyn_truthy(copy));
    scr_dyn_release(boxed);
    ScrStr *rendered = scr_dyn_to_string(copy, NULL);
    assert(scr_str_eq(decimal, rendered));
    scr_str_release(decimal);
    scr_str_release(rendered);
    scr_dyn_release(copy);
  }
  ScrDyn *snapshot = scr_dyn_mark_snapshot(scr_dyn_new_obj());
  scr_dyn_release(snapshot);
  ScrDyn *fresh = scr_dyn_new_obj();
  assert(!fresh->copied_from_native);
  scr_dyn_release(fresh);
  ScrDyn *map = scr_weak_map_new(scr_dyn_undefined());
  ScrDyn *key = scr_dyn_new_obj();
  ScrDyn *first = scr_dyn_new_obj(), *second = scr_dyn_new_obj();
  put(map, key, first);
  assert(key->rc == 1 && first->rc == 2);
  put(map, key, second);
  assert(first->rc == 1 && second->rc == 2);
  erase(map, key);
  assert(second->rc == 1);
  put(map, key, first);
  put(map, second, first);
  scr_dyn_release(key);
  assert(first->rc == 2); /* first key died; second is still alive */
  scr_dyn_release(second);
  assert(first->rc == 1);

  /* Releasing a value can dispose a second key and its value. */
  key = scr_dyn_new_obj();
  ScrDyn *inner = scr_dyn_new_obj();
  put(map, key, inner);
  put(map, inner, first);
  scr_dyn_release(inner);
  scr_dyn_release(key);
  assert(first->rc == 1);

  /* Multiple maps observe the same key without retaining it. */
  ScrDyn *other_map = scr_weak_map_new(scr_dyn_undefined());
  key = scr_dyn_new_arr();
  put(map, key, first);
  put(other_map, key, first);
  assert(key->rc == 1 && first->rc == 3);
  scr_dyn_release(other_map);
  assert(key->rc == 1 && first->rc == 2);
  scr_dyn_release(key);
  assert(first->rc == 1);

  /* View and backing buffer are distinct keys, including a root view.
   * Dropping a box cannot remove metadata while native storage survives. */
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 8);
  key = scr_dyn_new_bytes(bytes);
  ScrDyn *buffer = scr_array_buffer_from_bytes(bytes);
  put(map, key, first);
  put(map, buffer, first);
  assert(first->rc == 3 && bytes->rc == 3);
  scr_dyn_release(key);
  scr_dyn_release(buffer);
  assert(first->rc == 3 && bytes->rc == 1);
  buffer = scr_array_buffer_from_bytes(bytes);
  erase(map, buffer);
  assert(first->rc == 2);
  scr_dyn_release(buffer);
  scr_bytes_release(bytes);
  assert(first->rc == 1);

  ScrClosure *closure = scr_closure_new(NULL, 0);
  key = scr_dyn_new_func(scr_closure_retain(closure), nothing, 0, "", "key");
  put(map, key, first);
  scr_dyn_release(key);
  assert(closure->rc == 1 && first->rc == 2);
  scr_closure_release(closure);
  assert(first->rc == 1);

  /* A WeakMap can itself be a weak key. */
  other_map = scr_weak_map_new(scr_dyn_undefined());
  put(map, other_map, first);
  scr_dyn_release(other_map);
  assert(first->rc == 1);

  ScrDyn *weak_set = scr_weak_set_new(scr_dyn_undefined());
  key = scr_dyn_new_obj();
  ScrDyn *added = scr_dyn_handle_ops_of(weak_set)->invoke(weak_set->v.handle.ptr, weak_set, "add", &key, 1, "set.add");
  assert(added == weak_set && key->rc == 1);
  scr_dyn_release(added);
  scr_dyn_release(key);
  scr_dyn_release(weak_set);

  key = scr_dyn_new_obj();
  put(map, key, first);
  scr_dyn_release(map);
  assert(key->rc == 1 && first->rc == 1);
  scr_dyn_release(key);
  weak_entries_held_by_their_values(first);
  weak_collection_freed_by_drain(first);
  scr_dyn_release(first);
  assert(!scr_exc_pending());
  puts("checked storage and weak metadata lifetime checks passed");
  return 0;
}
