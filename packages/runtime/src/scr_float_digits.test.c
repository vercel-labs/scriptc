/* Float digit forms (scr_float_digits.c): shortest canonical digits for
 * f64/f32, and fixed/scientific forms rounded half-to-even on the EXACT
 * binary value. The expectations are CPython's format() output for the
 * same values (Python rounds the exact value with half-even ties). Prints
 * one line per check; the runner compares the output. */
#include "scr_runtime.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

static int failures;

static void check(const char *what, ScrStr *got, const char *want) {
  size_t len = strlen(want);
  bool ok = got != NULL && got->len == len && memcmp(got->data, want, len) == 0;
  printf("%s: %s\n", what, ok ? "ok" : "FAILED");
  if (!ok) {
    printf("  wanted %s, got %.*s\n", want, (int)(got ? got->len : 0),
           got ? got->data : "");
    failures++;
  }
  scr_str_release(got);
}

int main(void) {
  /* ── shortest round-trip digits (canonical d0.d1...e exp) ── */
  check("f64 0.1", scr_f64_shortest_digits(0.1), "1e-1");
  check("f64 12.34", scr_f64_shortest_digits(12.34), "1234e1");
  check("f64 100", scr_f64_shortest_digits(100.0), "1e2");
  check("f64 1.5", scr_f64_shortest_digits(1.5), "15e0");
  check("f64 -0", scr_f64_shortest_digits(-0.0), "-0");
  check("f64 inf", scr_f64_shortest_digits(INFINITY), "Inf");
  check("f64 -inf", scr_f64_shortest_digits(-INFINITY), "-Inf");
  check("f64 nan", scr_f64_shortest_digits(NAN), "NaN");
  check("f32 0.1", scr_f32_shortest_digits(0.1), "1e-1");
  check("f32 1/3", scr_f32_shortest_digits(1.0 / 3.0), "33333334e-1");
  check("f32 1.0", scr_f32_shortest_digits(1.0), "1e0");
  /* A finite double beyond FLT_MAX converts to infinity, not "e0". */
  check("f32 overflow 1e39", scr_f32_shortest_digits(1e39), "Inf");
  check("f32 overflow -1e39", scr_f32_shortest_digits(-1e39), "-Inf");
  check("f32 overflow 3.5e38", scr_f32_shortest_digits(3.5e38), "Inf");
  check("f32 overflow -3.5e38", scr_f32_shortest_digits(-3.5e38), "-Inf");
  check("f32 1e38", scr_f32_shortest_digits(1e38), "1e38");
  check("f32 3.4e38", scr_f32_shortest_digits(3.4e38), "34e38");
  check("f32 FLT_MAX", scr_f32_shortest_digits(3.4028234e38), "34028235e38");

  /* ── fixed, half-to-even on the exact value ── */
  check("fixed 2.5 .0", scr_f64_fixed_even(2.5, 0), "2");
  check("fixed 3.5 .0", scr_f64_fixed_even(3.5, 0), "4");
  check("fixed 1.25 .1", scr_f64_fixed_even(1.25, 1), "1.2");
  check("fixed 1.35 .1", scr_f64_fixed_even(1.35, 1), "1.4");
  check("fixed 1.005 .2", scr_f64_fixed_even(1.005, 2), "1.00");
  check("fixed 2.675 .2", scr_f64_fixed_even(2.675, 2), "2.67");
  check("fixed 0.1 .20", scr_f64_fixed_even(0.1, 20), "0.10000000000000000555");
  check("fixed 1234.5678 .2", scr_f64_fixed_even(1234.5678, 2), "1234.57");
  check("fixed -0.0 .2", scr_f64_fixed_even(-0.0, 2), "-0.00");
  check("fixed 0 .3", scr_f64_fixed_even(0.0, 3), "0.000");
  check("fixed nan", scr_f64_fixed_even(NAN, 2), "NaN");

  /* ── scientific, half-to-even on the exact value ── */
  check("exp 1234.5678 .2", scr_f64_exp_even(1234.5678, 2), "1.23e+03");
  check("exp 0.0001234 .2", scr_f64_exp_even(0.0001234, 2), "1.23e-04");
  check("exp 2.5 .0", scr_f64_exp_even(2.5, 0), "2e+00");
  check("exp 3.5 .0", scr_f64_exp_even(3.5, 0), "4e+00");
  check("exp 9.99 .1", scr_f64_exp_even(9.99, 1), "1.0e+01");
  check("exp 5e-324 .0", scr_f64_exp_even(5e-324, 0), "5e-324");
  check("exp 1e308 .2", scr_f64_exp_even(1e308, 2), "1.00e+308");
  check("exp -0.0 .2", scr_f64_exp_even(-0.0, 2), "-0.00e+00");
  check("exp 0 .2", scr_f64_exp_even(0.0, 2), "0.00e+00");
  /* Rounding across a power of ten recomputes the exponent from the
   * rounded value; the shortest form is only an anchor. */
  check("exp 9.9999e-5 .0", scr_f64_exp_even(9.9999e-5, 0), "1e-04");
  check("exp 9.9999e-5 .1", scr_f64_exp_even(9.9999e-5, 1), "1.0e-04");
  check("exp 9.9999e-5 .2", scr_f64_exp_even(9.9999e-5, 2), "1.00e-04");
  check("exp 9.999999e20 .2", scr_f64_exp_even(9.999999e20, 2), "1.00e+21");
  check("exp 1e21 .2", scr_f64_exp_even(1e21, 2), "1.00e+21");
  check("exp 1e38 .2", scr_f64_exp_even(1e38, 2), "1.00e+38");
  check("exp 1e-5 .3", scr_f64_exp_even(1e-5, 3), "1.000e-05");
  check("exp 1e-4 .0", scr_f64_exp_even(1e-4, 0), "1e-04");
  /* Subnormals: the shortest decimal can sit a decade above the exact
   * value's power of ten; the exponent comes from the exact value. */
  check("exp 1e-323 .0", scr_f64_exp_even(1e-323, 0), "1e-323");
  check("exp 1e-323 .1", scr_f64_exp_even(1e-323, 1), "9.9e-324");
  check("exp 1e-323 .2", scr_f64_exp_even(1e-323, 2), "9.88e-324");
  check("exp 5e-324 .1", scr_f64_exp_even(5e-324, 1), "4.9e-324");
  check("exp 1e-320 .1", scr_f64_exp_even(1e-320, 1), "1.0e-320");

  printf(failures == 0 ? "float digits checks passed\n" : "float digits checks FAILED\n");
  return failures == 0 ? 0 : 1;
}
