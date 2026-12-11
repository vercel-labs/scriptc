/* Unit tests for scr_js_compare (scr_js_value.c). Built with ASan + the RC
 * audit by js-compare.test.ts. Each case also checks that the comparison
 * allocated no checked-dynamic node: strings, BigInts and numbers are
 * compared unboxed, so no ScrDyn is created and freed per operator.
 *
 * Prints "N/N cases passed"; every failure is named on stderr.
 */
#include "../src/scr_js.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

static long total = 0, failed = 0;

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrStr *text_op(const char *text) { return scr_str_new(text, strlen(text)); }

static ScrJsVal js_text(const char *bytes, size_t len) {
  ScrStr *s = scr_str_new(bytes, len);
  ScrJsVal v = scr_js_from_str(s);
  scr_str_release(s);
  return v;
}

static ScrJsVal js_bigint(int64_t value) {
  ScrBigInt *b = scr_bigint_from_i64(value);
  ScrJsVal v = scr_js_from_bigint(b);
  scr_bigint_release(b);
  return v;
}

/* One relation, with the allocation count it made besides the answer. */
static void expect_compare(ScrJsVal left, ScrJsVal right, const char *op, bool want, const char *what) {
  ScrStr *operation = text_op(op);
  long before = scr_dyn_alloc_count();
  bool got = scr_js_compare(left, right, operation);
  long allocated = scr_dyn_alloc_count() - before;
  scr_str_release(operation);
  check(got == want, what);
  if (got != want) fprintf(stderr, "  %s: got %s want %s\n", what, got ? "true" : "false", want ? "true" : "false");
  check(allocated == 0, "the comparison allocated no checked-dynamic node");
  if (allocated != 0) fprintf(stderr, "  %s: allocated %ld nodes\n", what, allocated);
}

static void test_strings(void) {
  ScrJsVal alpha = js_text("alpha", 5);
  ScrJsVal beta = js_text("beta", 4);
  ScrJsVal same = js_text("same", 4);
  expect_compare(alpha, beta, "<", true, "string <");
  expect_compare(alpha, beta, "<=", true, "string <=");
  expect_compare(alpha, beta, ">", false, "string >");
  expect_compare(alpha, beta, ">=", false, "string >=");
  expect_compare(same, same, "<=", true, "equal strings <=");
  expect_compare(same, same, ">=", true, "equal strings >=");
  expect_compare(same, same, "<", false, "equal strings <");
  expect_compare(same, same, ">", false, "equal strings >");

  /* ECMAScript orders strings by UTF-16 code unit: U+1F600 is the surrogate
   * pair D83D DE00, so it sorts before U+FF00 even though its code point is
   * larger. */
  ScrJsVal astral = js_text("\xF0\x9F\x98\x80", 4);
  ScrJsVal bmp_high = js_text("\xEF\xBC\x80", 3);
  expect_compare(astral, bmp_high, "<", true, "astral string sorts by UTF-16 code unit");
  expect_compare(bmp_high, astral, ">", true, "BMP string sorts after the surrogate pair");

  scr_js_release(alpha);
  scr_js_release(beta);
  scr_js_release(same);
  scr_js_release(astral);
  scr_js_release(bmp_high);
}

static void test_bigints(void) {
  ScrJsVal nine = js_bigint(9);
  ScrJsVal ten = js_bigint(10);
  ScrJsVal neg_three = js_bigint(-3);
  ScrJsVal neg_four = js_bigint(-4);
  expect_compare(nine, ten, "<", true, "BigInt <");
  expect_compare(ten, nine, ">", true, "BigInt >");
  expect_compare(ten, ten, "<=", true, "equal BigInts <=");
  expect_compare(ten, ten, ">=", true, "equal BigInts >=");
  expect_compare(neg_three, neg_four, ">", true, "negative BigInt >");

  ScrJsVal text_nine = js_text("9", 1);
  ScrJsVal text_ten = js_text("10", 2);
  ScrJsVal text_invalid = js_text("abc", 3);
  expect_compare(ten, text_nine, ">", true, "BigInt > decimal string");
  expect_compare(ten, text_nine, "<", false, "BigInt < smaller decimal string");
  expect_compare(ten, text_ten, "<=", true, "BigInt <= equal decimal string");
  expect_compare(text_nine, ten, "<", true, "decimal string < BigInt");
  expect_compare(text_nine, ten, ">", false, "decimal string > larger BigInt");
  /* A string that is not a BigInt literal makes the comparison undefined,
   * so every relational operator answers false rather than throwing. */
  expect_compare(ten, text_invalid, "<", false, "BigInt < invalid decimal string");
  expect_compare(ten, text_invalid, "<=", false, "BigInt <= invalid decimal string");
  expect_compare(ten, text_invalid, ">", false, "BigInt > invalid decimal string");
  expect_compare(ten, text_invalid, ">=", false, "BigInt >= invalid decimal string");
  expect_compare(text_invalid, ten, "<", false, "invalid decimal string < BigInt");
  expect_compare(text_invalid, ten, ">=", false, "invalid decimal string >= BigInt");

  scr_js_release(nine);
  scr_js_release(ten);
  scr_js_release(neg_three);
  scr_js_release(neg_four);
  scr_js_release(text_nine);
  scr_js_release(text_ten);
  scr_js_release(text_invalid);
}

static void test_numbers(void) {
  ScrJsVal small = scr_js_from_double(1000.5);
  ScrJsVal large = scr_js_from_double(2000.25);
  expect_compare(small, large, "<", true, "number <");
  expect_compare(small, large, "<=", true, "number <=");
  expect_compare(small, large, ">", false, "number >");
  expect_compare(large, small, ">=", true, "number >=");
  expect_compare(small, small, "<=", true, "equal numbers <=");

  ScrJsVal nan = scr_js_from_double(NAN);
  expect_compare(nan, small, "<", false, "NaN < number");
  expect_compare(nan, small, "<=", false, "NaN <= number");
  expect_compare(small, nan, ">", false, "number > NaN");
  expect_compare(small, nan, ">=", false, "number >= NaN");
  expect_compare(nan, nan, "<", false, "NaN < NaN");
  expect_compare(nan, nan, ">=", false, "NaN >= NaN");
}

/* Pairs the fast paths do not answer keep the dyn operator's semantics. */
static void test_fallback(void) {
  ScrJsVal text_ten = js_text("10", 2);
  ScrJsVal nine = scr_js_from_double(9);
  ScrJsVal bool_true = scr_js_bool(true);
  ScrJsVal bool_false = scr_js_bool(false);

  ScrStr *operation = text_op(">");
  check(scr_js_compare(text_ten, nine, operation), "decimal string > number");
  scr_str_release(operation);
  operation = text_op("<");
  check(scr_js_compare(bool_false, bool_true, operation), "false < true");
  scr_str_release(operation);

  scr_js_release(text_ten);
  scr_js_release(nine);
  scr_js_release(bool_true);
  scr_js_release(bool_false);
}

int main(void) {
  test_strings();
  test_bigints();
  test_numbers();
  test_fallback();
  if (failed != 0) {
    fprintf(stderr, "%ld/%ld cases failed\n", failed, total);
    return 1;
  }
  printf("%ld/%ld cases passed\n", total, total);
  return 0;
}
