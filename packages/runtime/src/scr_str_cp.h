/* scriptc runtime — code-point and raw-byte string operations
 * (scr_str_cp.c). Included by scr_runtime.h, which says where new
 * declarations go.
 *
 * These entry points serve producers whose string semantics are UTF-8
 * code-point based (Go, Python) rather than JavaScript's UTF-16 units. They
 * are an optional unit: a program that calls none of them links none of it.
 * Indices are f64 (exact well past SCR_STR_MAX_CAP). String results are +1;
 * out-of-range reads answer the sentinel each function documents, never a
 * trap. */
#ifndef SCR_STR_CP_H
#define SCR_STR_CP_H

#include "scr_bytes.h"
#include "scr_string.h"

/* Unsigned byte lexicographic compare (the existing scr_str_cmp): -1, 0, 1. */
double scr_str_cmp_bytes(ScrStr *a, ScrStr *b);

/* Unicode code-point length; O(1) for a known-ASCII string. */
double scr_str_cp_len(const ScrStr *s);
/* The one-code-point substring at 0-based code-point index i, or "". */
ScrStr *scr_str_cp_at_index(const ScrStr *s, double i);
/* The Unicode scalar value at 0-based code-point index i, or -1. */
double scr_str_cp_code_at_index(const ScrStr *s, double i);
/* Code-point slice [start, end), clamped to [0, cpLen]. */
ScrStr *scr_str_cp_slice(const ScrStr *s, double start, double end);
/* First code-point index of `needle` at or after `from`, or -1. */
double scr_str_cp_index_of(const ScrStr *s, const ScrStr *needle, double from);
/* One scalar as UTF-8; "" outside [0, 0x10FFFF] minus the surrogates. */
ScrStr *scr_str_from_code_point_one(double code);

/* Unsigned byte at offset i, or -1. */
double scr_str_byte_at(const ScrStr *s, double i);
/* Raw byte slice [start, end), clamped; never substitutes U+FFFD. */
ScrStr *scr_str_byte_slice(const ScrStr *s, double start, double end);
/* Go utf8.DecodeRuneInString at byte b: (rune << 3) | width, invalid bytes as
 * (0xFFFD << 3) | 1, out of range 0. */
double scr_str_rune_at_byte(const ScrStr *s, double b);
/* Raw byte copies between the UTF-8 string and a u8 byte buffer. */
ScrStr *scr_str_from_bytes_raw(const ScrBytes *bytes);
ScrBytes *scr_str_to_bytes_raw(const ScrStr *s);

#endif
