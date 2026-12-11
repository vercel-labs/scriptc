/* scriptc runtime — decimal digit forms for float formatting
 * (scr_float_digits.c).
 *
 * The shortest forms wrap the Ryū d2s/f2s cores the runtime already carries
 * (scr_number.c, vendor/ryu). The fixed and scientific forms round on the
 * EXACT binary value with half-to-even ties, which no double-precision
 * arithmetic can do: a value such as 2.5 at zero fraction digits ties
 * exactly, and 0.1 is not the decimal 0.1. Those two compute the quotient
 * of the exact value and a power of ten as small integers (a value is
 * m × 2^e with m < 2^53; scaling by 10^p is m × 2^(e-p) / 5^p), then round
 * with the exact remainder, so the digit string is the one Go's fmt and
 * Python's format produce.
 *
 * Every result is +1. The unit is optional (runtime-pack-matrix,
 * feature floatDigits): a program that formats no float this way links
 * none of it. */
#include "scr_float_digits.h"

#include "scr_core.h"
#include "scr_number.h"

#include <math.h>
#include <string.h>

/* The f32 shortest-digit core, textually included like scr_number.c's d2s.c
 * so the build's runtime source list stays one unit per feature. */
#include "../vendor/ryu/f2s.c"

/* ── small fixed-capacity big integers ────────────────────────────────
 * 40 32-bit limbs hold every intermediate: m * 10^325 is below 2^1133 and
 * 2^k with k <= 1074 below 2^1074. Only addition, small multiplication,
 * shifts, comparison and shift-subtract division are needed. */
#define BIG_LIMBS 72

typedef struct {
  uint32_t w[BIG_LIMBS];
  int n; /* limbs in use; 0 is zero */
} Big;

static _Noreturn void trap_big(void) {
  scr_trap("scriptc: float digit expansion overflow\n");
}

static void big_set(Big *a, uint64_t value) {
  memset(a->w, 0, sizeof a->w);
  a->n = 0;
  while (value != 0) {
    a->w[a->n++] = (uint32_t)value;
    value >>= 32;
  }
}

static bool big_zero(const Big *a) { return a->n == 0; }

static int big_bitlen(const Big *a) {
  if (a->n == 0) return 0;
  uint32_t top = a->w[a->n - 1];
  int bits = 0;
  while (top != 0) {
    bits++;
    top >>= 1;
  }
  return (a->n - 1) * 32 + bits;
}

static void big_normalize(Big *a) {
  while (a->n > 0 && a->w[a->n - 1] == 0) a->n--;
  if (a->n == 0) a->w[0] = 0;
}

static void big_mul_small(Big *a, uint32_t factor) {
  uint64_t carry = 0;
  for (int i = 0; i < a->n; i++) {
    uint64_t v = (uint64_t)a->w[i] * factor + carry;
    a->w[i] = (uint32_t)v;
    carry = v >> 32;
  }
  while (carry != 0 && a->n < BIG_LIMBS) {
    a->w[a->n++] = (uint32_t)carry;
    carry >>= 32;
  }
}

static void big_shl(Big *a, int bits) {
  if (a->n == 0) return;
  int whole = bits / 32;
  int part = bits % 32;
  if (a->n + whole + 1 > BIG_LIMBS) trap_big();
  Big out;
  memset(out.w, 0, sizeof out.w);
  out.n = 0;
  for (int i = 0; i < a->n; i++) {
    uint64_t v = (uint64_t)a->w[i] << part;
    out.w[i + whole] |= (uint32_t)v;
    if (i + whole + 1 < BIG_LIMBS) out.w[i + whole + 1] |= (uint32_t)(v >> 32);
  }
  out.n = a->n + whole + 1;
  big_normalize(&out);
  *a = out;
}


static void big_shr1(Big *a) {
  for (int i = 0; i < a->n; i++) {
    uint32_t hi = i + 1 < a->n ? a->w[i + 1] & 1u : 0;
    a->w[i] = (a->w[i] >> 1) | (hi << 31);
  }
  big_normalize(a);
}

static int big_cmp(const Big *a, const Big *b) {
  if (a->n != b->n) return a->n < b->n ? -1 : 1;
  for (int i = a->n - 1; i >= 0; i--)
    if (a->w[i] != b->w[i]) return a->w[i] < b->w[i] ? -1 : 1;
  return 0;
}

static void big_sub(Big *a, const Big *b) {
  int64_t borrow = 0;
  for (int i = 0; i < a->n; i++) {
    int64_t v = (int64_t)a->w[i] - (i < b->n ? b->w[i] : 0) - borrow;
    borrow = v < 0 ? 1 : 0;
    a->w[i] = (uint32_t)(v + (borrow ? (int64_t)1 << 32 : 0));
  }
  big_normalize(a);
}

static void big_add_small(Big *a, uint32_t value) {
  uint64_t carry = value;
  int i = 0;
  while (carry != 0 && i < BIG_LIMBS) {
    if (i >= a->n) a->n = i + 1;
    uint64_t v = (uint64_t)a->w[i] + carry;
    a->w[i] = (uint32_t)v;
    carry = v >> 32;
    i++;
  }
}

static bool big_odd(const Big *a) { return a->n > 0 && (a->w[0] & 1u) != 0; }


static void big_set_bit(Big *a, int bit) {
  int limb = bit / 32;
  while (a->n <= limb) a->w[a->n++] = 0;
  a->w[limb] |= (uint32_t)1 << (bit % 32);
}

/* Whether any bit in [0, bit) is set. */

/* ── powers and exact rounding ─────────────────────────────────────── */

static void big_pow5(Big *a, int exponent) {
  for (int i = 0; i < exponent; i++) big_mul_small(a, 5);
}

/* q = round_half_even(num / den), den > 0. The remainder is kept exact, so
 * the decision is the mathematical one, not a floating approximation. */
static void round_division(const Big *num, const Big *den, Big *q) {
  Big r;
  memcpy(&r, num, sizeof r);
  big_set(q, 0);
  if (big_cmp(&r, den) >= 0) {
    int shift = big_bitlen(&r) - big_bitlen(den);
    Big d;
    memcpy(&d, den, sizeof d);
    big_shl(&d, shift);
    for (int bit = shift; bit >= 0; bit--) {
      if (big_cmp(&r, &d) >= 0) {
        big_sub(&r, &d);
        big_set_bit(q, bit);
      }
      big_shr1(&d);
    }
  }
  /* Compare 2*remainder with the divisor: above rounds up, below rounds
   * down, an exact half rounds to the even neighbour. */
  Big twice;
  memcpy(&twice, &r, sizeof twice);
  big_shl(&twice, 1);
  int order = big_cmp(&twice, den);
  if (order > 0 || (order == 0 && big_odd(q))) big_add_small(q, 1);
}

/* q = round_half_even(|x| / 10^p) for a positive finite x = m * 2^e. */
static void round_scaled(uint64_t m, int e, int p, Big *q) {
  Big num;
  Big den;
  big_set(&num, m);
  big_set(&den, 1);
  if (p >= 0)
    big_pow5(&den, p);
  else
    big_pow5(&num, -p);
  if (e - p >= 0)
    big_shl(&num, e - p);
  else
    big_shl(&den, p - e);
  round_division(&num, &den, q);
}

/* Compare the exact positive value m * 2^e with 10^k: -1, 0, or 1. */
static int compare_value_pow10(uint64_t m, int e, int k) {
  Big num;
  Big den;
  big_set(&num, m);
  big_set(&den, 1);
  if (e >= 0)
    big_shl(&num, e);
  else
    big_shl(&den, -e);
  if (k >= 0) {
    Big right;
    memcpy(&right, &den, sizeof right);
    for (int i = 0; i < k; i++) big_mul_small(&right, 10);
    return big_cmp(&num, &right);
  }
  Big left;
  memcpy(&left, &num, sizeof left);
  for (int i = 0; i < -k; i++) big_mul_small(&left, 10);
  return big_cmp(&left, &den);
}

/* ── formatting ────────────────────────────────────────────────────── */

/* The decimal digits of a (>= 0), most significant first. Returns the
 * length. `out` holds at least 400 bytes. */
static size_t big_decimal(const Big *a, char *out) {
  Big work;
  memcpy(&work, a, sizeof work);
  if (big_zero(&work)) {
    out[0] = '0';
    return 1;
  }
  char reversed[800];
  size_t count = 0;
  while (!big_zero(&work)) {
    uint64_t carry = 0;
    for (int i = work.n - 1; i >= 0; i--) {
      uint64_t v = (carry << 32) | work.w[i];
      work.w[i] = (uint32_t)(v / 10);
      carry = v % 10;
    }
    big_normalize(&work);
    reversed[count++] = (char)('0' + carry);
  }
  for (size_t i = 0; i < count; i++) out[i] = reversed[count - 1 - i];
  return count;
}

/* The exact binary value of a positive finite x: x = m * 2^e. */
static void decompose(double x, uint64_t *m, int *e) {
  uint64_t bits;
  memcpy(&bits, &x, sizeof bits);
  uint64_t fraction = bits & ((UINT64_C(1) << 52) - 1);
  int biased = (int)((bits >> 52) & 0x7ffu);
  if (biased == 0) {
    *m = fraction;
    *e = -1074;
  } else {
    *m = fraction | (UINT64_C(1) << 52);
    *e = biased - 1075;
  }
}

static ScrStr *new_str(const char *bytes, size_t len) { return scr_str_new(bytes, len); }

static ScrStr *nonfinite(double x) {
  if (isnan(x)) return new_str("NaN", 3);
  return new_str(signbit(x) ? "-Inf" : "Inf", signbit(x) ? 4 : 3);
}

/* `digits` fraction digits of positive-or-negative x, rounded half-even on
 * the exact value. */
static ScrStr *fixed_even(double x, int digits) {
  char text[900];
  size_t used = 0;
  bool negative = signbit(x) != 0;
  double a = fabs(x);
  if (negative) text[used++] = '-';
  uint64_t m;
  int e;
  decompose(a, &m, &e);
  if (m == 0) {
    text[used++] = '0';
    if (digits > 0) {
      text[used++] = '.';
      for (int i = 0; i < digits; i++) text[used++] = '0';
    }
    return new_str(text, used);
  }
  /* q = round(a * 10^digits) = round(a / 10^-digits). */
  Big q;
  round_scaled(m, e, -digits, &q);
  char whole[800];
  size_t length = big_decimal(&q, whole);
  if (digits == 0) {
    memcpy(text + used, whole, length);
    return new_str(text, used + length);
  }
  /* Place the point `digits` from the right, padding with zeros. */
  size_t total = length < (size_t)digits + 1 ? (size_t)digits + 1 : length;
  size_t pad = total - length;
  for (size_t i = 0; i < pad; i++) text[used++] = '0';
  for (size_t i = 0; i < length; i++) text[used++] = whole[i];
  size_t point = used - (size_t)digits;
  memmove(text + point + 1, text + point, (size_t)digits);
  text[point] = '.';
  used += 1;
  return new_str(text, used);
}

/* `digits` fraction digits in scientific form, half-even on the exact
 * value. */
static ScrStr *exp_even(double x, int digits) {
  char text[400];
  size_t used = 0;
  bool negative = signbit(x) != 0;
  double a = fabs(x);
  if (negative) text[used++] = '-';
  if (a == 0.0) {
    text[used++] = '0';
    if (digits > 0) {
      text[used++] = '.';
      for (int i = 0; i < digits; i++) text[used++] = '0';
    }
    text[used++] = 'e';
    text[used++] = '+';
    text[used++] = '0';
    text[used++] = '0';
    return new_str(text, used);
  }
  uint64_t m;
  int e;
  decompose(a, &m, &e);
  char qdigits[800];
  size_t length = 0;
  /* The scientific exponent is floor(log10(a)) of the EXACT value: a
   * shortest decimal can be one decade above it (9.88e-324 has the
   * shortest form "1e-323"), and anchoring on that prints the wrong
   * power. log10 gives the starting estimate; exact comparison against
   * 10^e and 10^(e+1) corrects it at a power boundary. */
  int e10 = (int)floor(log10(a));
  while (e10 > -400 && compare_value_pow10(m, e, e10) < 0) e10--;
  while (e10 < 400 && compare_value_pow10(m, e, e10 + 1) >= 0) e10++;
  int p = e10 - digits;
  for (int guard = 0; guard < 8; guard++) {
    Big q;
    round_scaled(m, e, p, &q);
    length = big_decimal(&q, qdigits);
    int delta = (int)length - (digits + 1);
    if (delta == 0) break;
    /* The rounding carried into a new leading digit: move the exponent up
     * and round again. */
    e10 += delta;
    p = e10 - digits;
    if (guard == 7) {
      round_scaled(m, e, p, &q);
      length = big_decimal(&q, qdigits);
      e10 = (int)length - 1 + p;
    }
  }
  if (length < (size_t)digits + 1) {
    /* Keep the promised digit count for a value that rounded down past
     * its leading power (only reachable through the carry loop above). */
    char padded[800];
    size_t pad = (size_t)digits + 1 - length;
    memset(padded, '0', pad);
    memcpy(padded + pad, qdigits, length);
    memcpy(qdigits, padded, pad + length);
    length = pad + length;
  }
  text[used++] = qdigits[0];
  if (digits > 0) {
    text[used++] = '.';
    memcpy(text + used, qdigits + 1, (size_t)digits);
    used += (size_t)digits;
  }
  text[used++] = 'e';
  text[used++] = e10 < 0 ? '-' : '+';
  int exponent = e10 < 0 ? -e10 : e10;
  char edigits[8];
  size_t elen = 0;
  do {
    edigits[elen++] = (char)('0' + exponent % 10);
    exponent /= 10;
  } while (exponent != 0);
  if (elen < 2) edigits[elen++] = '0';
  while (elen > 0) text[used++] = edigits[--elen];
  return new_str(text, used);
}

/* The canonical digits of a shortest Ryū decimal:
 * "[-]<digits>e<exp>", value == ±d0.d1... × 10^exp. */
static ScrStr *canonical_shortest(bool negative, const char *digits, int count, int n) {
  char text[48];
  size_t used = 0;
  if (negative) text[used++] = '-';
  memcpy(text + used, digits, (size_t)count);
  used += (size_t)count;
  text[used++] = 'e';
  int exponent = n - 1;
  if (exponent < 0) {
    text[used++] = '-';
    exponent = -exponent;
  }
  char edigits[8];
  size_t elen = 0;
  do {
    edigits[elen++] = (char)('0' + exponent % 10);
    exponent /= 10;
  } while (exponent != 0);
  while (elen > 0) text[used++] = edigits[--elen];
  return new_str(text, used);
}

/* ── public entry points ───────────────────────────────────────────── */

ScrStr *scr_f64_shortest_digits(double x) {
  if (!isfinite(x)) return nonfinite(x);
  bool negative = signbit(x) != 0;
  double a = fabs(x);
  if (a == 0.0) return new_str(negative ? "-0" : "0", negative ? 2 : 1);
  char digits[18];
  int n = 0;
  int count = scr_f64_digits(a, digits, &n);
  return canonical_shortest(negative, digits, count, n);
}

/* Parse Ryū's f2s text ("[-]d[.ddd]E[+-]e") into canonical digits. */
static ScrStr *from_f2s(bool negative, const char *text) {
  char digits[16];
  int count = 0;
  int exponent = 0;
  const char *at = text;
  for (; *at != '\0' && *at != 'E'; at++) {
    if (*at == '.') continue;
    if (*at >= '0' && *at <= '9' && count < (int)sizeof digits) digits[count++] = *at;
  }
  if (*at == 'E') {
    bool exp_negative = false;
    at++;
    if (*at == '-') {
      exp_negative = true;
      at++;
    } else if (*at == '+') {
      at++;
    }
    while (*at >= '0' && *at <= '9') {
      exponent = exponent * 10 + (*at - '0');
      at++;
    }
    if (exp_negative) exponent = -exponent;
  }
  while (count > 1 && digits[count - 1] == '0') count--;
  int n = exponent + 1;
  return canonical_shortest(negative, digits, count, n);
}

ScrStr *scr_f32_shortest_digits(double x) {
  if (!isfinite(x)) return nonfinite(x);
  bool negative = signbit(x) != 0;
  float f = (float)fabs(x);
  /* A finite double beyond FLT_MAX converts to infinity: answer Inf/-Inf
   * rather than asking f2s for digits it does not have. */
  if (isinf(f)) return new_str(negative ? "-Inf" : "Inf", negative ? 4 : 3);
  if (isnan(f)) return new_str("NaN", 3);
  if (f == 0.0f) return new_str(negative ? "-0" : "0", negative ? 2 : 1);
  char text[32];
  int length = f2s_buffered_n(f, text);
  text[length] = '\0';
  return from_f2s(negative, text);
}

ScrStr *scr_f64_fixed_even(double x, double digits) {
  int places = (int)digits;
  if (places < 0 || places > 325 || (double)places != digits)
    scr_trap("scriptc: float digits outside 0..325\n");
  if (!isfinite(x)) return nonfinite(x);
  return fixed_even(x, places);
}

ScrStr *scr_f64_exp_even(double x, double digits) {
  int places = (int)digits;
  if (places < 0 || places > 325 || (double)places != digits)
    scr_trap("scriptc: float digits outside 0..325\n");
  if (!isfinite(x)) return nonfinite(x);
  return exp_even(x, places);
}
