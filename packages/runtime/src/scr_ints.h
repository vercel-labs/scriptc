/* scriptc runtime — native fixed-width integers (scr_ints.c). Included by
 * scr_runtime.h, which says where new declarations go.
 *
 * The IR kinds `i64` and `u64` are scalars: they live in registers and in
 * the existing 8-byte payload slots of ScrBox, ScrUnion, ScrArr and
 * ScrMap. These declarations are the entry points a program built from a
 * module with the `ints` capability can link; every other program links
 * none of them and keeps the default runtime objects byte for byte. */
#ifndef SCR_INTS_H
#define SCR_INTS_H

#include "scr_array.h"
#include "scr_closure.h"
#include "scr_string.h"
#include "scr_union.h"

/* Raw 64-bit payload access. `value` is the pattern itself (signed and
 * unsigned integers share it); nothing passes through a double. */
uint64_t scr_box_get_i64(ScrBox *box);
void scr_box_set_i64(ScrBox *box, uint64_t value);
ScrUnion *scr_union_new_i64(uint32_t tag, uint64_t value);
uint64_t scr_union_get_i64(const ScrUnion *union_value);
uint64_t scr_arr_get_i64(ScrArr *array, double index);
void scr_arr_set_i64(ScrArr *array, double index, uint64_t value);
double scr_arr_push_i64(ScrArr *array, uint64_t value);
uint64_t scr_arr_pop_i64(ScrArr *array);
ScrArr *scr_arr_slice_i64(ScrArr *array, double start, double end);

/* int.i64ToString / int.u64ToString: lowercase digits in radix 2..36,
 * a leading '-' for a negative i64. A radix outside 2..36 traps (the
 * producer validates it; reaching the runtime with another value is an
 * emitter bug). Results are +1. */
ScrStr *scr_i64_to_str(int64_t value, int64_t radix);
ScrStr *scr_u64_to_str(uint64_t value, int64_t radix);

#endif
