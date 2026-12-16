/* `for (const v of value)` over a checked-dynamic array without an iterator
 * object (the compiler's lowerForOfDyn). When the value is an array whose
 * Symbol.iterator is still the builtin values() and whose iterator next is
 * still the builtin, opening the loop through
 * scr_dyn_iterator would allocate the native array iterator only for the loop
 * to step it by index. The loop then steps the array itself, reading its
 * length at every step and each element as the array iterator's next() does.
 * Every other value keeps the iterator protocol. Linked only by programs with
 * such a loop. */
#include "scr_runtime.h"

#include <string.h>

/* Completion of the last scr_dyn_array_iter_at, published after any getter
 * it ran has returned: no program code runs between the step and the
 * compiler's read of it. */
static SCR_TL bool scr_array_iter_done;

/* Whether `object`'s own symbol table holds Symbol.iterator as the builtin
 * values() data property: true, false for any other own answer (an
 * accessor, another function), and `absent` when the object has no symbol
 * table at all. Runs no code. */
static bool scr_array_iter_own_values(const ScrDyn *object, bool absent) {
  if (!object->symbol_properties) return absent;
  const ScrDyn *keys = object->symbol_keys;
  if (!keys || keys->kind != SCR_DYN_ARR) return false;
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    const ScrDyn *key = keys->v.arr.items[i];
    if (!key || !scr_dyn_is_iterator_symbol(key)) continue;
    const ScrDynEntry *entry = scr_dyn_own_symbol_entry(object, key);
    if (!entry || entry->accessor) return false;
    ScrDyn *values = scr_dyn_array_values_function();
    bool same = entry->value == values;
    scr_dyn_release(values);
    return same;
  }
  /* A symbol table without Symbol.iterator: before the symbol unit installs
   * it nothing can name it, and after, its absence from the table it was
   * defined on means the program deleted it. Only the first answers the
   * builtin, and the two cannot be told apart here: keep the protocol. */
  return false;
}

/* The value's Symbol.iterator lookup answers the builtin values() without
 * running program code: what scr_dyn_iterator tests after the read
 * (`method == values`), decided without the read. An own symbol table, a
 * replaced prototype, a native array with a prototype override, or a class
 * instance answers false, and the loop opens through the protocol. */
bool scr_dyn_array_iter_fast(const ScrDyn *value) {
  if (value->kind == SCR_DYN_ARR) {
    if (value->prototype || value->null_proto || value->symbol_properties) return false;
  } else if (value->kind == SCR_DYN_TYPED_REF) {
    /* A plain native array (`array<…>`), never a class instance, a record
     * or a generator. Its checked view, when it has one, holds the symbol
     * properties and prototype the program gave it. */
    if (!value->v.typed_ref.array || value->v.typed_ref.record || value->v.typed_ref.klass ||
        value->v.typed_ref.bag_class)
      return false;
    if (value->v.typed_ref.type_key_len < 6 || memcmp(value->v.typed_ref.type_key, "array<", 6) != 0)
      return false;
    bool present = false;
    ScrDyn *override = scr_arr_prototype_override((ScrArr *)value->v.typed_ref.ptr, &present);
    if (override) scr_dyn_release(override);
    if (present) return false;
    const ScrDyn *view = value->v.typed_ref.materialized;
    if (view && (view->prototype || view->null_proto || view->symbol_properties)) return false;
  } else {
    return false;
  }
  /* The array inherits from Array.prototype, whose own Symbol.iterator is
   * the answer. Without a symbol table the symbol unit never defined it,
   * and the builtin method answers. */
  ScrDyn *prototype = scr_dyn_array_prototype_base();
  bool fast = scr_array_iter_own_values(prototype, true);
  scr_dyn_release(prototype);
  return fast && scr_dyn_array_iterator_has_builtin_next();
}

/* Step `index` of an array scr_dyn_array_iter_fast admitted, as the array
 * iterator's next() reads it: past the live length the loop is done;
 * otherwise the element, through the prototype chain for a hole. The
 * admission is not trusted across steps: a capsule that is no longer a live
 * native array steps through the native array iterator instead. +1, or NULL
 * with the exception pending (a throwing indexed getter). */
ScrDyn *scr_dyn_array_iter_at(const ScrDyn *array, double index) {
  ScrDyn *value;
  if (array->kind == SCR_DYN_ARR) {
    if (index >= (double)scr_dyn_arr_length(array)) {
      scr_array_iter_done = true;
      return scr_dyn_retain(scr_dyn_undefined());
    }
    /* An own element needs no lookup; a hole reads through the prototype,
     * where a getter can run. The loop's local keeps the array alive. */
    value = scr_dyn_arr_has_index(array, (size_t)index) ? scr_dyn_retain(array->v.arr.items[(size_t)index])
                                                         : scr_dyn_arr_at(array, index);
    if (!value) return NULL;
    scr_array_iter_done = false;
    return value;
  }
  /* The admission held when the loop opened, but the body runs between
   * steps and can change the source in place: a checked tuple conversion
   * adopts an untyped array as a record-backed capsule, and boxing the same
   * native value under another type rebinds an interned capsule to record or
   * class hooks. Recheck that it is still a live native array before
   * touching its ScrArr or element hooks, and otherwise take this and every
   * later step as the builtin array iterator would, from this index. */
  if (array->kind != SCR_DYN_TYPED_REF || !scr_dyn_typed_ref_array_ops(array)) {
    bool done = false;
    value = scr_dyn_array_iterator_step_at(array, index, &done);
    if (!value) return NULL;
    scr_array_iter_done = done;
    return value;
  }
  /* A live native array: an in-range element directly, completion by its
   * live length, and a hole through its refreshed checked view. */
  size_t length = ((const ScrArr *)array->v.typed_ref.ptr)->len;
  if (index >= (double)length) {
    scr_array_iter_done = true;
    return scr_dyn_retain(scr_dyn_undefined());
  }
  value = scr_dyn_typed_ref_element(array, (size_t)index);
  if (value) {
    scr_array_iter_done = false;
    return value;
  }
  ScrDyn *view = scr_dyn_typed_ref_materialize(array);
  if (scr_exc_pending()) {
    scr_dyn_release(view);
    return NULL;
  }
  bool done = view->kind != SCR_DYN_ARR || index >= (double)scr_dyn_arr_length(view);
  value = done ? scr_dyn_retain(scr_dyn_undefined()) : scr_dyn_arr_at(view, index);
  scr_dyn_release(view);
  if (!value) return NULL;
  scr_array_iter_done = done;
  return value;
}

bool scr_dyn_array_iter_done(void) {
  return scr_array_iter_done;
}
