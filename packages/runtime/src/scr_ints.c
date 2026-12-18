/* scriptc runtime — native fixed-width integers (scr_ints.c).
 *
 * The IR kinds `i64` and `u64` exist for non-TypeScript producers (the Go
 * and typed-Python frontends, and the documented external IR entry). They
 * are scalars with no heap representation of their own: locals, parameters,
 * returns, record fields and union slots hold the raw 64-bit pattern. This
 * unit carries only the entry points a program genuinely needs as calls:
 *
 *   - the raw accessors the backend uses at the few places the existing
 *     arms of ScrBox, ScrUnion, ScrArr and ScrMap store their payload in a
 *     uint64_t slot, so a value whose bits happen to look like a signaling
 *     NaN never crosses a double register on the way in or out;
 *   - radix formatting for int.i64ToString / int.u64ToString.
 *
 * Every TypeScript program leaves the `ints` feature off, so none of these
 * symbols is linked and no runtime object changes: the unit is an optional
 * source in runtime-pack-matrix (OPTIONAL_RUNTIME_SOURCES) and the compiler
 * activates it only for a module that declares the `ints` capability. */
#include "scr_ints.h"

#include <string.h>

/* ── raw slot punning ──────────────────────────────────────────────────
 * The existing ScrArr accessors are typed by the value they carry; the
 * native-integer arms reuse the 8-byte slot and read/write the pattern as
 * uint64_t. memcpy is the pun (the runtime's own convention for slots),
 * never an arithmetic conversion: NaN payloads and sign bits survive. */
static uint64_t bits_of_double(double value) {
  uint64_t bits;
  memcpy(&bits, &value, sizeof bits);
  return bits;
}

static double double_of_bits(uint64_t bits) {
  double value;
  memcpy(&value, &bits, sizeof value);
  return value;
}

uint64_t scr_box_get_i64(ScrBox *box) {
  uint64_t bits;
  memcpy(&bits, &box->slot, sizeof bits);
  return bits;
}

void scr_box_set_i64(ScrBox *box, uint64_t value) {
  memcpy(&box->slot, &value, sizeof value);
}

ScrUnion *scr_union_new_i64(uint32_t tag, uint64_t value) {
  /* The f64 constructor allocates the box with the scalar arms' NULL RC
   * entry points; only the slot's bits are replaced. */
  ScrUnion *union_value = scr_union_new_f64(tag, 0.0);
  memcpy(&union_value->slot, &value, sizeof value);
  return union_value;
}

uint64_t scr_union_get_i64(const ScrUnion *union_value) {
  uint64_t bits;
  memcpy(&bits, &union_value->slot, sizeof bits);
  return bits;
}

uint64_t scr_arr_get_i64(ScrArr *array, double index) {
  return bits_of_double(scr_arr_get_f64(array, index));
}

void scr_arr_set_i64(ScrArr *array, double index, uint64_t value) {
  scr_arr_set_f64(array, index, double_of_bits(value));
}

double scr_arr_push_i64(ScrArr *array, uint64_t value) {
  return scr_arr_push_f64(array, double_of_bits(value));
}

uint64_t scr_arr_pop_i64(ScrArr *array) {
  return bits_of_double(scr_arr_pop_f64(array));
}

ScrArr *scr_arr_slice_i64(ScrArr *array, double start, double end) {
  return scr_arr_slice(array, start, end);
}

/* ── radix formatting ──────────────────────────────────────────────────
 * Lowercase digits, sign first for a negative i64, radix 2..36. The
 * producer validates the radix; a value outside that range is an emitter
 * bug and traps rather than returning a made-up answer. A 64-bit value in
 * base 2 is 64 digits plus a sign, so a 66-byte buffer covers every case. */
static ScrStr *format_u64(uint64_t magnitude, int64_t radix, bool negative) {
  static const char digits[] = "0123456789abcdefghijklmnopqrstuvwxyz";
  if (radix < 2 || radix > 36)
    scr_trap("scriptc: intToString radix outside 2..36\n");
  char buffer[66];
  char *at = buffer + sizeof buffer;
  if (magnitude == 0) {
    *--at = '0';
  } else {
    const uint64_t base = (uint64_t)radix;
    while (magnitude != 0) {
      *--at = digits[magnitude % base];
      magnitude /= base;
    }
  }
  if (negative) *--at = '-';
  return scr_str_new(at, (size_t)(buffer + sizeof buffer - at));
}

ScrStr *scr_i64_to_str(int64_t value, int64_t radix) {
  /* The magnitude of INT64_MIN does not fit a positive int64_t; take it in
   * unsigned arithmetic, which is exact by definition. */
  const bool negative = value < 0;
  const uint64_t magnitude = negative ? (uint64_t)0 - (uint64_t)value : (uint64_t)value;
  return format_u64(magnitude, radix, negative);
}

ScrStr *scr_u64_to_str(uint64_t value, int64_t radix) {
  return format_u64(value, radix, false);
}
