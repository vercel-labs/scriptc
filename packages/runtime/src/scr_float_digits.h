/* scriptc runtime — decimal digit forms for float formatting
 * (scr_float_digits.c). Included by scr_runtime.h, which says where new
 * declarations go.
 *
 * These entry points serve producers whose source languages format floats
 * with shortest round-trip digits and half-to-even rounding (Go's fmt,
 * Python's format/repr). They are an optional unit: a program that calls
 * none of them links none of it. Every result is a +1 ScrStr. */
#ifndef SCR_FLOAT_DIGITS_H
#define SCR_FLOAT_DIGITS_H

#include "scr_string.h"

/* The shortest decimal digits of x (binary64) that round-trip, in the
 * canonical form `[-]d0[e]` used by the IR: "NaN", "Inf", "-Inf", "0",
 * "-0", or "[-]<digits>e<exp>" with 1..17 significant digits, no trailing
 * zeros, and value = ±d0.d1... × 10^exp. */
ScrStr *scr_f64_shortest_digits(double x);

/* The same form for x rounded to IEEE-754 binary32 first (Go's float32
 * %v/%g): the shortest decimal that round-trips to that float. */
ScrStr *scr_f32_shortest_digits(double x);

/* `digits` fraction digits of x, rounded half-to-even on the EXACT binary
 * value (Go %.Nf, Python f"{x:.Nf}"). `digits` is 0..325; the producer
 * validates it, any other value traps. Non-finite values answer
 * "NaN"/"Inf"/"-Inf"; a negative zero keeps its sign. */
ScrStr *scr_f64_fixed_even(double x, double digits);

/* `digits` fraction digits of x in scientific form
 * "[-]<d0>[.<d1...>]e[+-]<exp>" with a minimum two-digit exponent, rounded
 * half-to-even on the exact binary value (Go %.Ne/%.Ng, Python
 * f"{x:.Ne}"). `digits` is 0..325; the producer validates it. */
ScrStr *scr_f64_exp_even(double x, double digits);

#endif
