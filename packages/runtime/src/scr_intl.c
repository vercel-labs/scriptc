/* Intl over ICU4C (packages/runtime/vendor/icu, version-pinned to the ICU
 * Node 24.22.1 bundles). Linked only into programs whose IR selects the
 * `icu` runtime feature, so an Intl-free binary carries none of it.
 *
 * What lowers here:
 *   - Intl.Segmenter({ granularity: "word" })
 *   - Number.prototype.toLocaleString() at the default locale
 *   - Date.prototype.toLocaleString() / toLocaleTimeString() at the default
 *     locale
 *   - Intl.NumberFormat and Intl.DateTimeFormat objects with their options
 *     (read at run time, by ECMA-402's steps) and `format`, and the
 *     toLocaleString / toLocaleDateString / toLocaleTimeString forms with a
 *     locale and options, which construct the same formatters
 *
 * The engine-free forms keep their own units: scr_grapheme.c segments
 * default grapheme clusters without ICU, and scr_lib.c formats numbers at
 * the embedded en-US locale.
 *
 * ICU needs its data, 31.6 MiB of icudt78l.dat, which scriptc ships BESIDE
 * the executable rather than inside it: the runtime looks for it in the
 * executable's own directory first, and leaves every other location to
 * ICU's own search (ICU_DATA, the configured default directory). A program
 * built without the data file throws rather than formatting from nothing.
 *
 * Symbols: ICU builds with symbol renaming on (the default), so every ICU
 * entry point carries the version suffix (_78, _u_strFromUTF8_78, ...).
 * That is what lets the zero-cost gate assert that a non-Intl binary links
 * no ICU symbol at all.
 *
 * Every pack that answers Intl builds the pinned ICU itself (the macOS packs
 * do too, so their output is Node's on any macOS release, not only one whose
 * system ICU happens to be the same major). A pack that usually takes ICU
 * from the host instead defines SCR_INTL_ICU_SYSTEM_LIBRARY: then
 * scr_intl_icu_system.c opens it once, scr_intl_icu.h sends each call below
 * through a resolved pointer, and the pack's data file is installed over the
 * library's own release with udata_setCommonData. */
#include "scr_runtime.h"
#include "scr_intl_keyword.h"
#include "scr_intl_utf16.h"
#include "scr_number.h"

/* ICU's headers, or the macOS seam that calls the system library through
 * resolved pointers (scr_intl_icu.h explains which pack does what). */
#include "scr_intl_icu.h"

#include <limits.h>
#include <math.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(__linux__)
#include <unistd.h>
#elif defined(_WIN32)
#include <windows.h>
#endif

/* The data file of the pinned ICU release (vendor-inputs.ts ICU_VERSION). */
#define SCR_INTL_DATA_FILE "icudt78l.dat"

/* ── data ─────────────────────────────────────────────────────────────
 * ICU keeps the mapped data alive for the process lifetime, so the load
 * happens exactly once and never unmaps. Worker threads can make the first
 * ICU call at the same time: pthread_once runs the load on one of them and
 * holds the others until it has finished, so none reads a partial result. */

static pthread_once_t scr_intl_data_once = PTHREAD_ONCE_INIT;
static bool scr_intl_data_ready;
#if defined(SCR_INTL_ICU_SYSTEM_LIBRARY)
/* Set when the host's ICU could not be opened at all, so every caller
 * reports that (with the loader's reason) instead of the missing-data
 * message. */
static bool scr_intl_library_failed;
#endif

/* The default locale every formatter and the default word segmenter use,
 * resolved with the data (scr_intl_default_locale). */
static char scr_intl_locale[ULOC_FULLNAME_CAPACITY];

/** The running executable's directory, without a trailing separator. */
static bool scr_intl_exe_dir(char *out, size_t size) {
#if defined(__linux__)
  ssize_t got = readlink("/proc/self/exe", out, size - 1);
  if (got <= 0 || (size_t)got >= size - 1) return false;
  out[got] = '\0';
#elif defined(__APPLE__)
  uint32_t rawSize = (uint32_t)size;
  extern int _NSGetExecutablePath(char *buf, uint32_t *bufsize);
  if (_NSGetExecutablePath(out, &rawSize) != 0) return false;
#elif defined(_WIN32)
  DWORD got = GetModuleFileNameA(NULL, out, (DWORD)size - 1);
  if (got == 0 || got >= size - 1) return false;
  out[got] = '\0';
#else
  (void)out;
  (void)size;
  return false;
#endif
  char *slash = strrchr(out, '/');
#if defined(_WIN32)
  char *backslash = strrchr(out, '\\');
  if (backslash != NULL && (slash == NULL || backslash > slash)) slash = backslash;
#endif
  if (slash == NULL) return false;
  *slash = '\0';
  return out[0] != '\0';
}

static bool scr_intl_file_exists(const char *path) {
  FILE *file = fopen(path, "rb");
  if (file == NULL) return false;
  fclose(file);
  return true;
}

/** V8's default locale (Intl::DefaultLocale): ICU's default, which ICU
 * derives from the host environment, as a BCP 47 tag. ICU answers
 * "en_US_POSIX" for LC_ALL=C, C.UTF-8 and POSIX, and V8 replaces that
 * locale (and "c") with "en-US", so the POSIX tailoring's ungrouped
 * numbers never reach a formatter. Every other default round-trips through
 * its language tag, as V8's formatters receive it. */
static void scr_intl_default_locale(void) {
  const char *name = uloc_getDefault();
  if (strcmp(name, "en_US_POSIX") == 0 || strcmp(name, "c") == 0) {
    strcpy(scr_intl_locale, "en_US");
    return;
  }
  char tag[ULOC_FULLNAME_CAPACITY];
  UErrorCode status = U_ZERO_ERROR;
  int32_t tagLen = uloc_toLanguageTag(name, tag, (int32_t)sizeof tag, false, &status);
  if (U_SUCCESS(status) && tagLen > 0 && tagLen < (int32_t)sizeof tag) {
    uloc_forLanguageTag(tag, scr_intl_locale, (int32_t)sizeof scr_intl_locale, NULL, &status);
    if (U_SUCCESS(status) && status != U_STRING_NOT_TERMINATED_WARNING) return;
  }
  snprintf(scr_intl_locale, sizeof scr_intl_locale, "%s", name);
}

/** The system-ICU refusal: that pack links no ICU, so a host whose library
 * the runtime cannot use is a named error, never a format from the library's
 * own data. */
#if defined(SCR_INTL_ICU_SYSTEM_LIBRARY)
static void scr_intl_no_library(void) {
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, "scriptc: this macOS cannot provide the ICU the Intl runtime needs: ");
  scr_jb_puts(&message, scr_intl_icu_detail());
  ScrStr *text = scr_jb_finish(&message);
  scr_throw_error_msg_code(SCR_ERR_ERROR, text->data, text->len, "SC2020");
  scr_str_release(text);
}
#endif

/** Points ICU at its data (the file beside the executable, else whatever
 * ICU's own search finds, ICU_DATA), probes it and resolves the default
 * locale. Runs once per process (scr_intl_data). */
static void scr_intl_data_load(void) {
  char dir[PATH_MAX];
  char path[PATH_MAX] = "";
  bool found = false;
  if (scr_intl_exe_dir(dir, sizeof dir))
    found = snprintf(path, sizeof path, "%s/%s", dir, SCR_INTL_DATA_FILE) < (int)sizeof path &&
            scr_intl_file_exists(path);
#if defined(SCR_INTL_ICU_SYSTEM_LIBRARY)
  /* A pack that takes ICU from the host carries its own data (the release
   * the pinned archive was built from). Open the library, then put the pack's
   * data in place of the host's before any ICU call, so the binary prints
   * what a pack that builds ICU prints; one with no data file beside it
   * refuses rather than print the host's release. */
  if (!scr_intl_icu_open()) {
    /* The once-initializer records the failure and the callers throw it, so
     * every thread's first Intl call reports the same reason. */
    scr_intl_library_failed = true;
    return;
  }
#if defined(SCR_INTL_SYSTEM_DATA)
  /* The pack ships no data file (the opt-in system-only build): the
   * library's own data is what the program formats with. There is nothing
   * to find beside the executable, and finding nothing is not a refusal. */
  (void)found;
#else
  if (!found || !scr_intl_icu_data(path)) return;
#endif
#else
  if (found) {
    /* ICU opens <dir>/icudt78l.dat itself from here on. */
    u_setDataDirectory(dir);
  }
#endif
  /* Probe one ordinary resource: the default locale's decimal format.
   * Everything else this unit formats resolves through the same data. */
  UErrorCode status = U_ZERO_ERROR;
  UNumberFormat *probe = unum_open(UNUM_DECIMAL, NULL, 0, NULL, NULL, &status);
  if (U_FAILURE(status) || probe == NULL) return;
  unum_close(probe);
  scr_intl_default_locale();
  scr_intl_data_ready = true;
}

/** True once ICU can resolve data. Never throws; the callers do, with the
 * same message. */
static bool scr_intl_data(void) {
  (void)pthread_once(&scr_intl_data_once, scr_intl_data_load);
  return scr_intl_data_ready;
}

/** Throw the missing-data Error (Node cannot reach this: its ICU data is
 * inside the binary). Callers return NULL with the exception pending. */
static void scr_intl_no_data(void) {
#if defined(SCR_INTL_ICU_SYSTEM_LIBRARY)
  if (scr_intl_library_failed) {
    scr_intl_no_library();
    return;
  }
#endif
  static const char message[] =
    "scriptc: ICU data (icudt78l.dat) was not found next to the executable; this program uses "
    "Intl, so ship the runtime pack's icudt78l.dat beside the binary or point ICU_DATA at it";
  scr_throw_error_msg(SCR_ERR_ERROR, message, sizeof message - 1);
}

/* ── WTF-8 ↔ UTF-16 ───────────────────────────────────────────────────
 * ScrStr storage is canonical WTF-8 (a lone surrogate is its 3-byte
 * generalized form), so both directions preserve lone surrogates and
 * every public offset stays a UTF-16 unit count. Bytes that are not WTF-8
 * decode to U+FFFD (scr_intl_utf16.h), so the UTF-16 copy holds exactly the
 * units it reports. */

/** A UTF-16 copy of `s`, NUL-terminated; *units receives the number of
 * units written. Never NULL for a successful call (an empty string
 * allocates one unit). */
static UChar *scr_intl_to_utf16(const ScrStr *s, int32_t *units) {
  const unsigned char *data = (const unsigned char *)s->data;
  size_t count = scr_intl_utf16_units(data, s->len);
  if (count > INT32_MAX - 1) scr_trap("scriptc: string too long for Intl\n");
  UChar *text = malloc((count + 1) * sizeof *text);
  if (text == NULL) scr_trap("scriptc: out of memory\n");
  size_t written = scr_intl_utf16_fill(data, s->len, (uint16_t *)text);
  text[written] = 0;
  *units = (int32_t)written;
  return text;
}

/** A ScrStr (+1) holding the WTF-8 of `count` UTF-16 units, canonical:
 * an adjacent high/low pair fuses into its 4-byte form. */
static ScrStr *scr_intl_from_utf16(const UChar *text, int32_t count) {
  size_t capacity = ((size_t)count + 1) * 3;
  char *bytes = malloc(capacity);
  if (bytes == NULL) scr_trap("scriptc: out of memory\n");
  size_t len = 0;
  for (int32_t at = 0; at < count; at++) {
    uint32_t cp = text[at];
    if (cp >= 0xd800 && cp <= 0xdbff && at + 1 < count && text[at + 1] >= 0xdc00 &&
        text[at + 1] <= 0xdfff) {
      cp = 0x10000 + ((cp - 0xd800) << 10) + ((uint32_t)text[at + 1] - 0xdc00);
      at++;
    }
    len += scr_wtf8_put(bytes + len, cp);
  }
  ScrStr *result = scr_str_new(bytes, len);
  free(bytes);
  return result;
}

/* ── numbers ──────────────────────────────────────────────────────────── */

/** "rounding-mode-half-up .###" — V8's default number format: CLDR's
 * pattern for the locale (its group sizes and minimumGroupingDigits), at
 * most three fraction digits, half-up rounding. Skeleton text is ASCII. */
static const char SCR_INTL_NUMBER_SKELETON[] = "rounding-mode-half-up .###";

static int32_t scr_intl_skeleton(const char *utf8, UChar *out, int32_t capacity) {
  UErrorCode status = U_ZERO_ERROR;
  int32_t len = 0;
  u_strFromUTF8(out, capacity, &len, utf8, -1, &status);
  return U_FAILURE(status) ? -1 : len;
}

ScrStr *scr_intl_num_format_default(double x) {
  if (!scr_intl_data()) {
    scr_intl_no_data();
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UChar skeleton[64];
  int32_t skeletonLen =
    scr_intl_skeleton(SCR_INTL_NUMBER_SKELETON, skeleton, (int32_t)(sizeof skeleton / sizeof *skeleton));
  if (skeletonLen < 0) {
    scr_intl_no_data();
    return NULL;
  }
  UNumberFormatter *formatter =
    unumf_openForSkeletonAndLocale(skeleton, skeletonLen, scr_intl_locale, &status);
  if (U_FAILURE(status) || formatter == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  UFormattedNumber *formatted = unumf_openResult(&status);
  if (U_FAILURE(status) || formatted == NULL) {
    unumf_close(formatter);
    scr_intl_no_data();
    return NULL;
  }
  unumf_formatDouble(formatter, x, formatted, &status);
  int32_t len = 0;
  const UChar *text = NULL;
  if (U_SUCCESS(status)) {
    const UFormattedValue *value = unumf_resultAsValue(formatted, &status);
    if (U_SUCCESS(status) && value != NULL) text = ufmtval_getString(value, &len, &status);
  }
  ScrStr *result = NULL;
  if (U_SUCCESS(status) && text != NULL) result = scr_intl_from_utf16(text, len);
  unumf_closeResult(formatted);
  unumf_close(formatter);
  if (result == NULL) scr_intl_no_data();
  return result;
}

/* ── capability ───────────────────────────────────────────────────────── */

__attribute__((constructor)) static void scr_intl_i18n_install(void) {
  scr_intl_i18n_support_fn = &scr_intl_i18n_support;
}

double scr_intl_i18n_support(void) {
  /* Node's process.config.variables.v8_enable_i18n_support is the number 1;
   * so is this binary's, because this unit (and the ICU archive behind it)
   * is what answers the read. Nothing here consults ICU itself: the value
   * describes the build, not the data file a run happens to find. */
  return 1.0;
}

/* ── dates ────────────────────────────────────────────────────────────── */

/** V8's FormatDateTime replaces U+202F NARROW NO-BREAK SPACE with an
 * ordinary space before AM/PM ("Revert ICU 72 change, Part II —
 * crbug.com/1414292"), so ICU versions past 72 keep printing what Node
 * prints. Applied to the UTF-16 result before the WTF-8 conversion. */
static void scr_intl_undo_narrow_space(UChar *text, int32_t len) {
  for (int32_t at = 0; at < len; at++) {
    if (text[at] == 0x202f) text[at] = 0x20;
  }
}

static ScrStr *scr_intl_format_date(double ms, const char *skeletonText) {
  /* TimeClip's invalid date: Node's formatters answer the string rather
   * than throwing. */
  if (!isfinite(ms)) return scr_str_new("Invalid Date", 12);
  if (!scr_intl_data()) {
    scr_intl_no_data();
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UChar skeleton[32];
  int32_t skeletonLen =
    scr_intl_skeleton(skeletonText, skeleton, (int32_t)(sizeof skeleton / sizeof *skeleton));
  if (skeletonLen < 0) {
    scr_intl_no_data();
    return NULL;
  }
  UDateTimePatternGenerator *generator = udatpg_open(scr_intl_locale, &status);
  if (U_FAILURE(status) || generator == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  UChar pattern[128];
  int32_t patternLen = udatpg_getBestPattern(
    generator, skeleton, skeletonLen, pattern, (int32_t)(sizeof pattern / sizeof *pattern), &status);
  udatpg_close(generator);
  if (U_FAILURE(status) || patternLen <= 0) {
    scr_intl_no_data();
    return NULL;
  }
  /* A NULL time zone is ICU's default zone, which is the host's (TZ, else
   * /etc/localtime) — the same zone V8's default formatter uses. */
  UDateFormat *format =
    udat_open(UDAT_PATTERN, UDAT_PATTERN, scr_intl_locale, NULL, 0, pattern, patternLen, &status);
  if (U_FAILURE(status) || format == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  /* ECMAScript time is proleptic Gregorian: V8 moves a Gregorian
   * calendar's Julian cutover to the start of ECMAScript time, -2^53 ms
   * (JSDateTimeFormat), so dates before October 1582 keep their Gregorian
   * fields. A non-Gregorian calendar answers U_UNSUPPORTED_ERROR and keeps
   * its own rules, as in V8. */
  UErrorCode calendarStatus = U_ZERO_ERROR;
  UCalendar *calendar = ucal_clone(udat_getCalendar(format), &calendarStatus);
  if (U_SUCCESS(calendarStatus) && calendar != NULL) {
    ucal_setGregorianChange(calendar, -9007199254740992.0, &calendarStatus);
    if (U_SUCCESS(calendarStatus)) udat_setCalendar(format, calendar);
    ucal_close(calendar);
  }
  UChar text[256];
  int32_t len = udat_format(format, ms, text, (int32_t)(sizeof text / sizeof *text), NULL, &status);
  udat_close(format);
  if (U_FAILURE(status) || len < 0) {
    scr_intl_no_data();
    return NULL;
  }
  scr_intl_undo_narrow_space(text, len);
  return scr_intl_from_utf16(text, len);
}

ScrStr *scr_intl_date_locale_string(double ms) {
  return scr_intl_format_date(ms, "yMdjms");
}

ScrStr *scr_intl_date_locale_time_string(double ms) {
  return scr_intl_format_date(ms, "jms");
}

/* ── ECMA-402 option bags ─────────────────────────────────────────────
 * Intl.NumberFormat, Intl.DateTimeFormat and the toLocale*String methods
 * read their options object the way ECMA-402 does, at run time: each
 * property once, in the specification's order (a getter or a proxy sees the
 * same reads as in Node), converted and validated with V8's error texts.
 * The options arrive as a checked-dynamic value. */

typedef struct {
  ScrDyn *object;      /* borrowed; NULL: undefined, or a primitive (no such properties) */
  const char *service; /* the constructor or method an out-of-range value names */
} ScrIntlOptions;

/** CoerceOptionsToObject: undefined reads as no options, null throws V8's
 * TypeError naming the method (`method`), and any other primitive is an
 * object with none of the properties. False with the exception pending. */
static bool scr_intl_options(ScrDyn *value, const char *method, ScrIntlOptions *out) {
  out->object = NULL;
  out->service = method;
  if (value == NULL || value->kind == SCR_DYN_UNDEF) return true;
  if (value->kind == SCR_DYN_NULL) {
    ScrJsonBuf message;
    scr_jb_init(&message);
    scr_jb_puts(&message, method);
    scr_jb_puts(&message, " called on null or undefined");
    scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
    return false;
  }
  if (value->kind == SCR_DYN_BOOL || value->kind == SCR_DYN_NUM || value->kind == SCR_DYN_STR ||
      value->kind == SCR_DYN_BIGINT || value->kind == SCR_DYN_SYMBOL)
    return true;
  out->object = value;
  return true;
}

/** Get(options, name): +1, the undefined singleton when there are no
 * options or no such property; NULL with the exception pending. */
static ScrDyn *scr_intl_option(const ScrIntlOptions *options, const char *name) {
  if (options->object == NULL) return scr_dyn_retain(scr_dyn_undefined());
  ScrStr *key = scr_str_new(name, strlen(name));
  ScrDyn *boxed = scr_dyn_new_str(key);
  scr_str_release(key);
  ScrDyn *value = scr_dyn_reflect_get(options->object, boxed, options->object);
  scr_dyn_release(boxed);
  if (value == NULL && !scr_exc_pending()) value = scr_dyn_retain(scr_dyn_undefined());
  return value;
}

/** "Value <value> out of range for <service> options property <name>". */
static void scr_intl_value_out_of_range(const ScrIntlOptions *options, const char *name,
                                        const ScrStr *value) {
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, "Value ");
  scr_jb_put_str(&message, value);
  scr_jb_puts(&message, " out of range for ");
  scr_jb_puts(&message, options->service);
  scr_jb_puts(&message, " options property ");
  scr_jb_puts(&message, name);
  scr_throw_error(SCR_ERR_RANGE, scr_jb_finish(&message));
}

/** "<name> value is out of range." */
static void scr_intl_property_out_of_range(const char *name) {
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, name);
  scr_jb_puts(&message, " value is out of range.");
  scr_throw_error(SCR_ERR_RANGE, scr_jb_finish(&message));
}

/** GetOption(options, name, string, values, undefined): 1 with *out the
 * ToString of the value (+1), 0 when the property is undefined (*out NULL),
 * -1 with the exception pending. `allowed` NULL admits every string. */
static int scr_intl_string_option(const ScrIntlOptions *options, const char *name,
                                  const char *const *allowed, size_t count, ScrStr **out) {
  *out = NULL;
  ScrDyn *value = scr_intl_option(options, name);
  if (value == NULL) return -1;
  if (value->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(value);
    return 0;
  }
  ScrStr *text = scr_dyn_string_coerce_js(value);
  scr_dyn_release(value);
  if (text == NULL) return -1;
  if (allowed != NULL) {
    bool found = false;
    for (size_t i = 0; i < count && !found; i++) {
      size_t len = strlen(allowed[i]);
      found = text->len == len && memcmp(text->data, allowed[i], len) == 0;
    }
    if (!found) {
      scr_intl_value_out_of_range(options, name, text);
      scr_str_release(text);
      return -1;
    }
  }
  *out = text;
  return 1;
}

/** scr_intl_string_option for a closed set of values: the index of the
 * value in `allowed`, `fallback` when the property is undefined, -1 with
 * the exception pending. */
static int scr_intl_choice_option(const ScrIntlOptions *options, const char *name,
                                  const char *const *allowed, size_t count, int fallback) {
  ScrStr *text;
  int got = scr_intl_string_option(options, name, allowed, count, &text);
  if (got < 0) return -1;
  if (got == 0) return fallback;
  int index = fallback;
  for (size_t i = 0; i < count; i++) {
    size_t len = strlen(allowed[i]);
    if (text->len == len && memcmp(text->data, allowed[i], len) == 0) index = (int)i;
  }
  scr_str_release(text);
  return index;
}

/** DefaultNumberOption over a value already read: 1 with *out the floor of
 * ToNumber(value), 0 when it is undefined, -1 with the exception pending (a
 * NaN or a value outside [min, max] is V8's RangeError for `name`).
 * Releases `value`. */
static int scr_intl_default_number(ScrDyn *value, const char *name, double min, double max,
                                   double *out) {
  if (value == NULL) return -1;
  if (value->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(value);
    return 0;
  }
  double number;
  bool ok = scr_dyn_number_coerce_js(value, &number);
  scr_dyn_release(value);
  if (!ok) return -1;
  if (isnan(number) || number < min || number > max) {
    scr_intl_property_out_of_range(name);
    return -1;
  }
  *out = floor(number);
  return 1;
}

/** GetNumberOption(options, name, min, max, undefined). */
static int scr_intl_number_option(const ScrIntlOptions *options, const char *name, double min,
                                  double max, double *out) {
  return scr_intl_default_number(scr_intl_option(options, name), name, min, max, out);
}

/** GetOption(options, name, boolean, empty, undefined): 1 with *out
 * ToBoolean(value), 0 when undefined, -1 with the exception pending. */
static int scr_intl_boolean_option(const ScrIntlOptions *options, const char *name, bool *out) {
  ScrDyn *value = scr_intl_option(options, name);
  if (value == NULL) return -1;
  if (value->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(value);
    return 0;
  }
  *out = scr_dyn_truthy(value);
  scr_dyn_release(value);
  return 1;
}

/** A `type` of the Unicode locale extension grammar: (3*8alphanum)
 * *("-" (3*8alphanum)), what a numberingSystem or calendar option must
 * be. */
static bool scr_intl_is_unicode_type(const ScrStr *text) {
  size_t run = 0;
  for (size_t i = 0; i < text->len; i++) {
    unsigned char c = (unsigned char)text->data[i];
    if (c == '-') {
      if (run < 3 || run > 8) return false;
      run = 0;
    } else if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
      run++;
    } else {
      return false;
    }
  }
  return run >= 3 && run <= 8;
}

/** A feature of the service this runtime does not implement: the coded
 * refusal, never a formatter that answers something else. */
/* Node's RangeError for a locales argument that is not a structurally
 * valid language tag ("Incorrect locale information provided"). */
static void scr_intl_bad_locale(void) {
  static const char message[] = "Incorrect locale information provided";
  scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
}

static void scr_intl_refuse(const char *what) {
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, what);
  scr_jb_puts(&message, " is not supported yet");
  ScrStr *text = scr_jb_finish(&message);
  scr_throw_error_msg_code(SCR_ERR_ERROR, text->data, text->len, "SC2020");
  scr_str_release(text);
}

/** The ICU locale a formatter runs at: the default locale for the empty
 * tag (an absent or undefined locales argument), else the tag's. The
 * compiler passes only tags it accepts. False with the missing-data Error
 * pending. */
/* The tag the frontend passes for the default locale: an absent or
 * undefined locales argument. Any tag the program supplies is validated,
 * so an empty string is the RangeError like any other invalid tag. */
#define SCR_INTL_DEFAULT_TAG "\x01scriptc-default-locale"
static bool scr_intl_is_default_tag(const ScrStr *tag) {
  size_t len = strlen(SCR_INTL_DEFAULT_TAG);
  return tag->len == len && memcmp(tag->data, SCR_INTL_DEFAULT_TAG, len) == 0;
}

static bool scr_intl_tag_alpha(unsigned char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

static bool scr_intl_tag_digit(unsigned char c) { return c >= '0' && c <= '9'; }

static bool scr_intl_tag_alnum(unsigned char c) {
  return scr_intl_tag_alpha(c) || scr_intl_tag_digit(c);
}

static bool scr_intl_tag_run(const char *s, size_t n, bool (*pred)(unsigned char)) {
  for (size_t i = 0; i < n; i++)
    if (!pred((unsigned char)s[i])) return false;
  return true;
}

/** Two same-length subtags equal under ECMA-402's canonical casing (variants
 * compare case-insensitively). */
static bool scr_intl_tag_same(const char *a, const char *b, size_t n) {
  for (size_t i = 0; i < n; i++) {
    unsigned char x = (unsigned char)a[i];
    unsigned char y = (unsigned char)b[i];
    if (x >= 'A' && x <= 'Z') x = (unsigned char)(x - 'A' + 'a');
    if (y >= 'A' && y <= 'Z') y = (unsigned char)(y - 'A' + 'a');
    if (x != y) return false;
  }
  return true;
}

static void scr_intl_tag_lower(const char *s, char *out, size_t size) {
  size_t i = 0;
  for (; s[i] != '\0' && i + 1 < size; i++)
    out[i] = s[i] >= 'A' && s[i] <= 'Z' ? (char)(s[i] - 'A' + 'a') : s[i];
  out[i] = '\0';
}

/** ECMA-402's IsStructurallyValidLanguageTag: the Unicode locale identifier
 * grammar (language (script)? (region)? (variant)* (extension)* (privateuse)?),
 * with grandfathered and private-use-only tags invalid, a language of four
 * letters invalid, and no singleton or variant repeated. A tag the runtime
 * rejects is Node's RangeError, never a formatter that quietly picks another
 * locale. */
static bool scr_intl_language_tag_valid(const char *s, size_t n) {
  if (n == 0 || n > 255) return false;
  size_t i = 0;
  size_t len = 0;
  while (i < n && s[i] != '-') {
    len++;
    i++;
  }
  if (!((len >= 2 && len <= 3) || (len >= 5 && len <= 8))) return false;
  if (!scr_intl_tag_run(s, len, scr_intl_tag_alpha)) return false;
  bool script = false;
  bool region = false;
  bool variant = false;
  bool extension = false;
  bool extension_needs_subtag = false;
  bool private_use = false;
  bool private_use_needs_subtag = false;
  char singletons[36];
  size_t nsing = 0;
  /* Variant subtags already seen, by offset into `s`: ECMA-402 rejects a
   * tag that repeats one ("de-1901-1901"), which ICU would otherwise parse
   * only part of and format as if it were valid. */
  size_t variant_at[64];
  size_t variant_len[64];
  size_t nvariants = 0;
  while (i < n) {
    if (s[i] != '-') return false;
    i++;
    const size_t start = i;
    while (i < n && s[i] != '-') i++;
    len = i - start;
    if (len == 0) return false;
    const char *t = s + start;
    if (private_use) {
      if (len > 8 || !scr_intl_tag_run(t, len, scr_intl_tag_alnum)) return false;
      private_use_needs_subtag = false;
      continue;
    }
    if (len == 1) {
      const unsigned char c = (unsigned char)t[0];
      if (!scr_intl_tag_alnum(c)) return false;
      if (extension_needs_subtag) return false; /* "en-a-b": a needs a subtag */
      if (c == 'x' || c == 'X') {
        private_use = true;
        private_use_needs_subtag = true;
        continue;
      }
      const unsigned char lower =
          c >= 'A' && c <= 'Z' ? (unsigned char)(c - 'A' + 'a') : c;
      for (size_t k = 0; k < nsing; k++)
        if ((unsigned char)singletons[k] == lower) return false;
      if (nsing < sizeof singletons) singletons[nsing++] = (char)lower;
      extension = true;
      extension_needs_subtag = true;
      continue;
    }
    if (extension) {
      if (len < 2 || len > 8 || !scr_intl_tag_run(t, len, scr_intl_tag_alnum)) return false;
      extension_needs_subtag = false;
      continue;
    }
    if (!script && !region && !variant && len == 4 &&
        scr_intl_tag_run(t, len, scr_intl_tag_alpha)) {
      script = true;
      continue;
    }
    if (!region && !variant &&
        ((len == 2 && scr_intl_tag_run(t, 2, scr_intl_tag_alpha)) ||
         (len == 3 && scr_intl_tag_run(t, 3, scr_intl_tag_digit)))) {
      region = true;
      continue;
    }
    if (((len >= 5 && len <= 8) || (len == 4 && scr_intl_tag_digit((unsigned char)t[0]))) &&
        scr_intl_tag_run(t, len, scr_intl_tag_alnum)) {
      for (size_t k = 0; k < nvariants; k++)
        if (variant_len[k] == len && scr_intl_tag_same(s + variant_at[k], t, len)) return false;
      if (nvariants < sizeof variant_at / sizeof *variant_at) {
        variant_at[nvariants] = start;
        variant_len[nvariants] = len;
        nvariants++;
      }
      variant = true;
      continue;
    }
    return false;
  }
  return !extension_needs_subtag && !private_use_needs_subtag;
}

/* ── CLDR language aliases ────────────────────────────────────────────
 * Node canonicalizes a requested tag before it negotiates it: V8's
 * CanonicalizeLanguageTag runs ICU's Locale::canonicalize, which applies
 * CLDR's alias data. The matcher below does not, so a deprecated or
 * overlong language code would reach it unchanged: "cnr" falls back to the
 * default locale where Node formats at sr-ME, and "sh-RS" matches Serbian
 * Cyrillic where Node keeps the canonical sr-Latn-RS. Apply ICU's own
 * language alias table (the metadata bundle's alias/language entries)
 * first, with ICU's AliasReplacer field rules: an explicit script or region
 * wins, the replacement fills in a field the tag leaves empty, and a region
 * or variant the matched key names and the replacement drops is removed.
 * Script, territory and variant aliases are not applied here. */

#define SCR_INTL_ALIAS_ROUNDS 5

/** The likely region of `language` and `script`, which chooses a
 * multi-territory alias's alternative. */
static bool scr_intl_likely_region(const char *language, const char *script, char *out,
                                   size_t size) {
  char base[ULOC_FULLNAME_CAPACITY];
  const int written =
      snprintf(base, sizeof base, "%s%s%s", language, script[0] != '\0' ? "_" : "", script);
  if (written <= 0 || (size_t)written >= sizeof base) return false;
  char maximized[ULOC_FULLNAME_CAPACITY];
  UErrorCode status = U_ZERO_ERROR;
  const int32_t n = uloc_addLikelySubtags(base, maximized, (int32_t)sizeof maximized, &status);
  if (U_FAILURE(status) || n <= 0 || (size_t)n >= sizeof maximized) return false;
  UErrorCode countryStatus = U_ZERO_ERROR;
  uloc_getCountry(maximized, out, (int32_t)size, &countryStatus);
  return U_SUCCESS(countryStatus) && out[0] != '\0';
}

/** The replacement of the language alias `key` in ICU's locale-id form, or
 * false when the alias table has no such key. */
static bool scr_intl_alias_lookup(const UResourceBundle *languages, const char *key, char *out,
                                  size_t size) {
  UErrorCode status = U_ZERO_ERROR;
  UResourceBundle *entry = ures_getByKey(languages, key, NULL, &status);
  if (U_FAILURE(status) || entry == NULL) {
    if (entry != NULL) ures_close(entry);
    return false;
  }
  UResourceBundle *replacement = ures_getByKey(entry, "replacement", NULL, &status);
  ures_close(entry);
  if (U_FAILURE(status) || replacement == NULL) {
    if (replacement != NULL) ures_close(replacement);
    return false;
  }
  int32_t length = (int32_t)size;
  status = U_ZERO_ERROR;
  ures_getUTF8String(replacement, out, &length, true, &status);
  ures_close(replacement);
  return U_SUCCESS(status) && (size_t)length < size;
}

/** `variants` without the subtag `drop` (case-insensitive), so a matched
 * variant key removes the variant its replacement does not carry. */
static void scr_intl_variants_without(const char *variants, const char *drop, char *out,
                                      size_t size) {
  size_t written = 0;
  const char *at = variants;
  while (*at != '\0') {
    const char *end = strchr(at, '_');
    const size_t len = end == NULL ? strlen(at) : (size_t)(end - at);
    if (!(len == strlen(drop) && scr_intl_tag_same(at, drop, len))) {
      if (written != 0 && written + 1 < size) out[written++] = '_';
      if (written + len >= size) break;
      memcpy(out + written, at, len);
      written += len;
    }
    at = end == NULL ? at + len : end + 1;
  }
  out[written] = '\0';
}

/** Rewrites the tag's ICU locale id with the CLDR language aliases its
 * language, region and variants name, or copies it unchanged. */
static void scr_intl_canonicalize_language(const char *icu, char *out, size_t size) {
  char language[ULOC_LANG_CAPACITY] = "";
  char script[ULOC_SCRIPT_CAPACITY] = "";
  char region[ULOC_COUNTRY_CAPACITY] = "";
  char variant[ULOC_FULLNAME_CAPACITY] = "";
  UErrorCode status = U_ZERO_ERROR;
  uloc_getLanguage(icu, language, sizeof language, &status);
  UErrorCode scriptStatus = U_ZERO_ERROR;
  uloc_getScript(icu, script, sizeof script, &scriptStatus);
  UErrorCode regionStatus = U_ZERO_ERROR;
  uloc_getCountry(icu, region, sizeof region, &regionStatus);
  UErrorCode variantStatus = U_ZERO_ERROR;
  uloc_getVariant(icu, variant, sizeof variant, &variantStatus);
  const char *keywords = strchr(icu, '@');
  snprintf(out, size, "%s", icu);
  if (U_FAILURE(status) || U_FAILURE(scriptStatus) || U_FAILURE(regionStatus) ||
      U_FAILURE(variantStatus) || language[0] == '\0')
    return;

  status = U_ZERO_ERROR;
  UResourceBundle *metadata = ures_openDirect(NULL, "metadata", &status);
  UResourceBundle *alias = NULL;
  UResourceBundle *languages = NULL;
  if (U_SUCCESS(status) && metadata != NULL)
    alias = ures_getByKey(metadata, "alias", NULL, &status);
  if (U_SUCCESS(status) && alias != NULL)
    languages = ures_getByKey(alias, "language", NULL, &status);
  if (U_FAILURE(status) || languages == NULL) {
    if (languages != NULL) ures_close(languages);
    if (alias != NULL) ures_close(alias);
    if (metadata != NULL) ures_close(metadata);
    return;
  }

  char lower_variant[ULOC_FULLNAME_CAPACITY];
  scr_intl_tag_lower(variant, lower_variant, sizeof lower_variant);

  for (int round = 0; round < SCR_INTL_ALIAS_ROUNDS; round++) {
    char replacement[ULOC_FULLNAME_CAPACITY];
    char key[ULOC_FULLNAME_CAPACITY];
    char matched[ULOC_FULLNAME_CAPACITY] = "";
    bool named_region = false;
    bool named_variant = false;
    bool found = false;
    /* AliasReplacer's key order: language_region_variant, language_region,
     * language_variant, language. */
    const char *at = lower_variant;
    while (!found && region[0] != '\0' && *at != '\0') {
      const char *end = strchr(at, '_');
      const size_t len = end == NULL ? strlen(at) : (size_t)(end - at);
      if (len >= 4) {
        snprintf(key, sizeof key, "%s_%s_%.*s", language, region, (int)len, at);
        if (scr_intl_alias_lookup(languages, key, replacement, sizeof replacement)) {
          found = true;
          named_region = true;
          named_variant = true;
          memcpy(matched, at, len);
          matched[len] = '\0';
        }
      }
      at = end == NULL ? at + len : end + 1;
    }
    if (!found && region[0] != '\0') {
      snprintf(key, sizeof key, "%s_%s", language, region);
      if (scr_intl_alias_lookup(languages, key, replacement, sizeof replacement)) {
        found = true;
        named_region = true;
      }
    }
    at = lower_variant;
    while (!found && *at != '\0') {
      const char *end = strchr(at, '_');
      const size_t len = end == NULL ? strlen(at) : (size_t)(end - at);
      if (len >= 4) {
        snprintf(key, sizeof key, "%s_%.*s", language, (int)len, at);
        if (scr_intl_alias_lookup(languages, key, replacement, sizeof replacement)) {
          found = true;
          named_variant = true;
          memcpy(matched, at, len);
          matched[len] = '\0';
        }
      }
      at = end == NULL ? at + len : end + 1;
    }
    if (!found) {
      snprintf(key, sizeof key, "%s", language);
      found = scr_intl_alias_lookup(languages, key, replacement, sizeof replacement);
    }
    if (!found) break;

    char replaced_language[ULOC_LANG_CAPACITY] = "";
    char replaced_script[ULOC_SCRIPT_CAPACITY] = "";
    char replaced_region[ULOC_COUNTRY_CAPACITY] = "";
    status = U_ZERO_ERROR;
    uloc_getLanguage(replacement, replaced_language, sizeof replaced_language, &status);
    status = U_ZERO_ERROR;
    uloc_getScript(replacement, replaced_script, sizeof replaced_script, &status);
    status = U_ZERO_ERROR;
    uloc_getCountry(replacement, replaced_region, sizeof replaced_region, &status);
    if (U_FAILURE(status)) break;

    char next_language[ULOC_LANG_CAPACITY];
    char next_script[ULOC_SCRIPT_CAPACITY];
    char next_region[ULOC_COUNTRY_CAPACITY];
    char next_variant[ULOC_FULLNAME_CAPACITY];
    snprintf(next_language, sizeof next_language, "%s", language);
    snprintf(next_script, sizeof next_script, "%s", script);
    snprintf(next_region, sizeof next_region, "%s", region);
    if (replaced_language[0] != '\0' && strcmp(replaced_language, "und") != 0)
      snprintf(next_language, sizeof next_language, "%s", replaced_language);
    if (next_script[0] == '\0' && replaced_script[0] != '\0')
      snprintf(next_script, sizeof next_script, "%s", replaced_script);
    if (named_region) {
      /* The key names the tag's region; a replacement without one drops it. */
      if (replaced_region[0] == '\0') next_region[0] = '\0';
    } else if (next_region[0] == '\0' && replaced_region[0] != '\0') {
      snprintf(next_region, sizeof next_region, "%s", replaced_region);
    }
    if (named_variant)
      scr_intl_variants_without(variant, matched, next_variant, sizeof next_variant);
    else
      snprintf(next_variant, sizeof next_variant, "%s", variant);
    /* A replacement that changes nothing ends the search, as AliasReplacer's
     * does. */
    if (strcmp(next_language, language) == 0 && strcmp(next_script, script) == 0 &&
        strcmp(next_region, region) == 0 && strcmp(next_variant, variant) == 0)
      break;
    snprintf(language, sizeof language, "%s", next_language);
    snprintf(script, sizeof script, "%s", next_script);
    snprintf(region, sizeof region, "%s", next_region);
    snprintf(variant, sizeof variant, "%s", next_variant);
    scr_intl_tag_lower(variant, lower_variant, sizeof lower_variant);
  }

  /* CLDR's other alias tables canonicalize the subtags before matching, as
   * Node's CanonicalizeUnicodeLocaleId does: a territory alias (UK -> GB),
   * a script alias (Qaai -> Zinh) and a variant alias (heploc -> alalc97).
   * Without the territory table en-UK is not an available locale and the
   * lookup matcher drops it to en instead of selecting Node's en-GB. */
  for (int round = 0; round < SCR_INTL_ALIAS_ROUNDS; round++) {
    bool changed = false;
    char replacement[ULOC_FULLNAME_CAPACITY];
    if (script[0] != '\0') {
      UErrorCode scriptsStatus = U_ZERO_ERROR;
      UResourceBundle *scripts = ures_getByKey(alias, "script", NULL, &scriptsStatus);
      if (U_SUCCESS(scriptsStatus) && scripts != NULL) {
        if (scr_intl_alias_lookup(scripts, script, replacement, sizeof replacement) &&
            strcmp(replacement, script) != 0) {
          snprintf(script, sizeof script, "%s", replacement);
          changed = true;
        }
        ures_close(scripts);
      }
    }
    if (region[0] != '\0') {
      UErrorCode regionStatus = U_ZERO_ERROR;
      UResourceBundle *territories = ures_getByKey(alias, "territory", NULL, &regionStatus);
      if (U_SUCCESS(regionStatus) && territories != NULL) {
        if (scr_intl_alias_lookup(territories, region, replacement, sizeof replacement)) {
          char likely[ULOC_COUNTRY_CAPACITY];
          const char *chosen = replacement;
          if (strchr(replacement, ' ') != NULL &&
              scr_intl_likely_region(language, script, likely, sizeof likely)) {
            for (const char *at = replacement; at != NULL;) {
              const char *end = strchr(at, ' ');
              const size_t len = end == NULL ? strlen(at) : (size_t)(end - at);
              if (len == strlen(likely) && memcmp(at, likely, len) == 0) {
                chosen = at;
                break;
              }
              at = end == NULL ? NULL : end + 1;
            }
          }
          char *cut = strchr(replacement + (chosen - replacement), ' ');
          if (cut != NULL) *cut = '\0';
          if (strcmp(chosen, region) != 0) {
            snprintf(region, sizeof region, "%s", chosen);
            changed = true;
          }
        }
        ures_close(territories);
      }
    }
    if (variant[0] != '\0') {
      UErrorCode variantStatus = U_ZERO_ERROR;
      UResourceBundle *variants = ures_getByKey(alias, "variant", NULL, &variantStatus);
      if (U_SUCCESS(variantStatus) && variants != NULL) {
        char rebuilt[ULOC_FULLNAME_CAPACITY];
        size_t used = 0;
        bool replaced_any = false;
        const char *at = variant;
        while (*at != '\0') {
          const char *end = strchr(at, '_');
          const size_t len = end == NULL ? strlen(at) : (size_t)(end - at);
          char piece[ULOC_FULLNAME_CAPACITY];
          char lower_piece[ULOC_FULLNAME_CAPACITY];
          if (len >= sizeof piece) break;
          memcpy(piece, at, len);
          piece[len] = '\0';
          scr_intl_tag_lower(piece, lower_piece, sizeof lower_piece);
          char aliased[ULOC_FULLNAME_CAPACITY];
          if (scr_intl_alias_lookup(variants, lower_piece, aliased, sizeof aliased) &&
              strcmp(aliased, piece) != 0) {
            snprintf(piece, sizeof piece, "%s", aliased);
            replaced_any = true;
          }
          const int written =
              snprintf(rebuilt + used, sizeof rebuilt - used, "%s%s", used > 0 ? "_" : "", piece);
          if (written <= 0 || (size_t)written >= sizeof rebuilt - used) break;
          used += (size_t)written;
          at = end == NULL ? at + len : end + 1;
        }
        if (replaced_any) {
          snprintf(variant, sizeof variant, "%s", rebuilt);
          changed = true;
        }
        ures_close(variants);
      }
    }
    if (!changed) break;
  }

  ures_close(languages);
  ures_close(alias);
  ures_close(metadata);

  char rebuilt[ULOC_FULLNAME_CAPACITY * 2];
  const int written = snprintf(rebuilt, sizeof rebuilt, "%s%s%s%s%s%s%s%s", language,
                               script[0] != '\0' ? "_" : "", script,
                               region[0] != '\0' ? "_" : "", region,
                               variant[0] != '\0' ? "_" : "", variant,
                               keywords != NULL ? keywords : "");
  if (written > 0 && (size_t)written < sizeof rebuilt && (size_t)written < size)
    snprintf(out, size, "%s", rebuilt);
}

/** Whether the available enumeration holds `id`, an ICU locale id, compared
 * case-insensitively in Node's spelling. */
static bool scr_intl_locale_listed(UEnumeration *available, const char *id) {
  const size_t want = strlen(id);
  UErrorCode status = U_ZERO_ERROR;
  uenum_reset(available, &status);
  if (U_FAILURE(status)) return false;
  int32_t len = 0;
  const char *entry;
  while ((entry = uenum_next(available, &len, &status)) != NULL && U_SUCCESS(status)) {
    if ((size_t)len != want) continue;
    size_t i = 0;
    for (; i < want; i++) {
      char a = entry[i], b = id[i];
      if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
      if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
      if (a != b) break;
    }
    if (i == want) return true;
  }
  return false;
}

/** V8's ValidateResource: whether ICU has `key` for `id`; `nb` asks `no`. */
static bool scr_intl_locale_data(const char *id, const char *key) {
  if (strcmp(id, "nb") == 0) id = "no";
  UErrorCode status = U_ZERO_ERROR;
  UResourceBundle *bundle = ures_open(NULL, id, &status);
  bool found = false;
  if (bundle != NULL && status == U_ZERO_ERROR) {
    UResourceBundle *entry = ures_getByKey(bundle, key, NULL, &status);
    found = entry != NULL && status == U_ZERO_ERROR;
    ures_close(entry);
  }
  ures_close(bundle);
  if (found) return true;
  char language[ULOC_LANG_CAPACITY];
  char script[ULOC_SCRIPT_CAPACITY];
  char region[ULOC_COUNTRY_CAPACITY];
  UErrorCode languageStatus = U_ZERO_ERROR;
  UErrorCode scriptStatus = U_ZERO_ERROR;
  UErrorCode countryStatus = U_ZERO_ERROR;
  uloc_getLanguage(id, language, sizeof language, &languageStatus);
  uloc_getScript(id, script, sizeof script, &scriptStatus);
  uloc_getCountry(id, region, sizeof region, &countryStatus);
  if (U_FAILURE(languageStatus) || U_FAILURE(scriptStatus) || U_FAILURE(countryStatus) ||
      language[0] == '\0')
    return false;
  if (region[0] == '\0' && script[0] == '\0') return false;
  char candidate[ULOC_FULLNAME_CAPACITY];
  if (region[0] != '\0' && script[0] != '\0')
    snprintf(candidate, sizeof candidate, "%s_%s", language, script);
  else
    snprintf(candidate, sizeof candidate, "%s", language);
  return scr_intl_locale_data(candidate, key);
}

/** Whether ICU lists `id` itself or a prefix of it reached by dropping its
 * last subtag, once the extension keywords are cut, and has the service's
 * data for it: ECMA-402's BestAvailableLocale over V8's per-service set,
 * which supportedLocalesOf asks of each requested tag. */
static bool scr_intl_locale_available(UEnumeration *available, const char *id, const char *key) {
  const char *keywords = strchr(id, '@');
  const size_t base_len = keywords != NULL ? (size_t)(keywords - id) : strlen(id);
  char candidate[ULOC_FULLNAME_CAPACITY];
  if (base_len >= sizeof candidate) return false;
  memcpy(candidate, id, base_len);
  candidate[base_len] = '\0';
  while (candidate[0] != '\0') {
    if (scr_intl_locale_listed(available, candidate) && scr_intl_locale_data(candidate, key))
      return true;
    char *cut = strrchr(candidate, '_');
    if (cut == NULL) break;
    *cut = '\0';
  }
  return false;
}

/** Replaces `tag` with the available locale its likely subtags name when one
 * exists: sr_ME maximizes to sr_Latn_ME, so a region without its own data
 * keeps the language's likely script instead of dropping to plain sr (which
 * would format in Cyrillic). The variant is cut after language, script and
 * region, since a variant-only suffix never names available data. */
static bool scr_intl_locale_likely(UEnumeration *available, char *tag, size_t size) {
  char maximized[ULOC_FULLNAME_CAPACITY];
  UErrorCode status = U_ZERO_ERROR;
  const int32_t n = uloc_addLikelySubtags(tag, maximized, (int32_t)sizeof maximized, &status);
  if (U_FAILURE(status) || n <= 0 || (size_t)n >= sizeof maximized) return false;
  size_t underscores = 0;
  for (size_t i = 0; maximized[i] != '\0'; i++) {
    if (maximized[i] == '_' && ++underscores == 3) {
      maximized[i] = '\0';
      break;
    }
  }
  if (!scr_intl_locale_listed(available, maximized)) return false;
  snprintf(tag, size, "%s", maximized);
  return true;
}

/** The locale a valid tag resolves to: Node's matcher over ICU's available
 * locales is ECMA-402's LookupMatcher, not a best-fit distance search. It
 * tries the tag itself, then drops its last subtag in turn (variant, then
 * region, then script) until an available locale matches, and falls back to
 * the default locale when even the language has none. ICU's
 * uloc_acceptLanguage instead picks the closest locale by distance, which
 * resolves en-RU to en-GB and hak to zh-Hant where Node answers en and its
 * default locale. The requested locale's own extension keywords ride onto
 * the matched locale so an explicit calendar or numbering system still
 * reaches ICU. `icu` is the tag's ICU locale id. */
static void scr_intl_resolve_locale(const char *icu, char *out, size_t size) {
  UErrorCode status = U_ZERO_ERROR;
  UEnumeration *available = uloc_openAvailableByType(ULOC_AVAILABLE_DEFAULT, &status);
  if (U_SUCCESS(status) && available != NULL) {
    const char *keywords = strchr(icu, '@');
    const size_t base_len = keywords != NULL ? (size_t)(keywords - icu) : strlen(icu);
    char candidate[ULOC_FULLNAME_CAPACITY];
    if (base_len < sizeof candidate) {
      memcpy(candidate, icu, base_len);
      candidate[base_len] = '\0';
      bool matched = false;
      while (candidate[0] != '\0') {
        if (scr_intl_locale_listed(available, candidate) ||
            scr_intl_locale_likely(available, candidate, sizeof candidate)) {
          matched = true;
          break;
        }
        /* en_US_POSIX -> en_US -> en; sr_Latn_RS -> sr_Latn -> sr. */
        char *cut = strrchr(candidate, '_');
        if (cut == NULL) break;
        *cut = '\0';
      }
      uenum_close(available);
      if (matched) {
        if (keywords != NULL) snprintf(out, size, "%s%s", candidate, keywords);
        else snprintf(out, size, "%s", candidate);
        return;
      }
      snprintf(out, size, "%s", scr_intl_locale);
      return;
    }
    uenum_close(available);
  } else if (available != NULL) {
    uenum_close(available);
  }
  snprintf(out, size, "%s", scr_intl_locale);
}

/** The ICU locale a formatter runs at: the default locale for the empty
 * tag (an absent or undefined locales argument), else the tag's, validated
 * and negotiated. False with the missing-data or RangeError pending. */

static bool scr_intl_locale_of(const ScrStr *tag, char *out, size_t size) {
  if (!scr_intl_data()) {
    scr_intl_no_data();
    return false;
  }
  if (tag == NULL || scr_intl_is_default_tag(tag)) {
    snprintf(out, size, "%s", scr_intl_locale);
    return true;
  }
  char text[ULOC_FULLNAME_CAPACITY];
  if (tag->len >= sizeof text) {
    scr_intl_bad_locale();
    return false;
  }
  memcpy(text, tag->data, tag->len);
  text[tag->len] = '\0';
  /* ECMA-402's IsStructurallyValidLanguageTag (scr_intl_language_tag_valid):
   * the locale identifier grammar. Node refuses a tag outside it — a
   * private-use-only tag ("x-private"), a four-letter language ("abcd",
   * "root"), a repeated variant, a grandfathered tag — with the RangeError
   * below, before any negotiation. (ICU's parser is not the grammar: it
   * accepts several of these, so it cannot stand in here.) */
  if (!scr_intl_language_tag_valid(text, tag->len)) {
    scr_intl_bad_locale();
    return false;
  }
  char icu[ULOC_FULLNAME_CAPACITY];
  UErrorCode status = U_ZERO_ERROR;
  int32_t parsed = 0;
  uloc_forLanguageTag(text, icu, (int32_t)sizeof icu, &parsed, &status);
  if (U_FAILURE(status) || status == U_STRING_NOT_TERMINATED_WARNING || parsed != (int32_t)tag->len) {
    scr_intl_bad_locale();
    return false;
  }
  /* Canonicalize CLDR aliases (a territory like UK becomes GB, a language
   * like sh becomes sr) and resolve the tag against ICU's available locales
   * the way Node's matcher does, so a program's tag names the same locale
   * the pinned Node would format at. */
  char canonical[ULOC_FULLNAME_CAPACITY];
  scr_intl_canonicalize_language(icu, canonical, sizeof canonical);
  scr_intl_resolve_locale(canonical, out, size);
  return true;
}


/* The tag a locales argument the program computed stands for: ECMA-402's
 * CanonicalizeLocaleList, as far as this runtime models it. Undefined and
 * a value whose locale-list length is absent or zero (a number, a boolean,
 * a plain object, an empty array) name the empty list, which selects the
 * default locale, as Node does; a string is its own tag, validated by the
 * formatter's own locale step; null is not an object, which Node refuses
 * with the TypeError below; a non-empty list is locale negotiation, which
 * is not modelled and is refused by name rather than answered with another
 * locale. +1 string; NULL with the exception pending. */
ScrStr *scr_intl_locale_value(ScrDyn *value) {
  if (value != NULL && value->kind == SCR_DYN_NULL) {
    static const char message[] = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return NULL;
  }
  if (value != NULL && value->kind == SCR_DYN_STR) return scr_str_retain(value->v.str);
  double length = 0;
  if (value != NULL && value->kind == SCR_DYN_ARR) {
    length = scr_dyn_arr_len(value);
  } else if (value != NULL && (value->kind == SCR_DYN_OBJ || value->kind == SCR_DYN_PROXY)) {
    /* ToObject(locales).length is an ordinary property read: a getter or a
     * proxy trap runs (its side effects happen there), and its exception
     * propagates. The raw slot read would bypass both. */
    ScrDyn *entry = scr_dyn_obj_read(value, "length", sizeof "length" - 1);
    if (entry == NULL) return NULL;
    if (entry->kind == SCR_DYN_NUM) length = entry->v.num;
    scr_dyn_release(entry);
  }
  if (length > 0) {
    scr_intl_refuse("a locales list computed at run time");
    return NULL;
  }
  return scr_str_new(SCR_INTL_DEFAULT_TAG, strlen(SCR_INTL_DEFAULT_TAG));
}

static const char *const SCR_INTL_GRANULARITIES[] = { "grapheme", "word", "sentence" };

typedef struct {
  size_t rc;
  char locale[ULOC_FULLNAME_CAPACITY];
  char tag[ULOC_FULLNAME_CAPACITY];
  int granularity;
} ScrIntlSegmenter;

typedef struct {
  size_t rc;
  ScrStr *input;
  UChar *text;
  int32_t units;
  char locale[ULOC_FULLNAME_CAPACITY];
  int granularity;
} ScrIntlSegments;

static void *scr_intl_segmenter_retain(void *ptr) {
  ScrIntlSegmenter *value = ptr;
  value->rc++;
  return value;
}

static void scr_intl_segmenter_release(void *ptr) {
  ScrIntlSegmenter *value = ptr;
  if (--value->rc) return;
  free(value);
}

static void *scr_intl_segments_retain(void *ptr) {
  ScrIntlSegments *value = ptr;
  value->rc++;
  return value;
}

static void scr_intl_segments_release(void *ptr) {
  ScrIntlSegments *value = ptr;
  if (--value->rc) return;
  scr_str_release(value->input);
  free(value->text);
  free(value);
}

static UBreakIteratorType scr_intl_break_type(int granularity) {
  if (granularity == 0) return UBRK_CHARACTER;
  if (granularity == 1) return UBRK_WORD;
  return UBRK_SENTENCE;
}

static UBreakIterator *scr_intl_segment_iterator(const ScrIntlSegments *segments) {
  if (!scr_intl_data()) {
    scr_intl_no_data();
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UBreakIterator *iter = ubrk_open(scr_intl_break_type(segments->granularity), segments->locale,
                                   segments->text, segments->units, &status);
  if (U_FAILURE(status) || iter == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  return iter;
}

/* One segment record: { segment, index, input } in Node's property order,
 * with isWordLike only for word granularity. */
static ScrDyn *scr_intl_segment_record(
  const ScrIntlSegments *segments, int32_t start, int32_t end, bool wordLike) {
  ScrDyn *record = scr_dyn_new_obj();
  ScrStr *segment = scr_intl_from_utf16(segments->text + start, end - start);
  scr_dyn_obj_set(record, "segment", 7, scr_dyn_new_str(segment));
  scr_str_release(segment);
  scr_dyn_obj_set(record, "index", 5, scr_dyn_new_num((double)start));
  scr_dyn_obj_set(record, "input", 5, scr_dyn_new_str(segments->input));
  if (segments->granularity == 1)
    scr_dyn_obj_set(record, "isWordLike", 10, scr_dyn_new_bool(wordLike));
  return record;
}

static ScrDyn *scr_intl_segments_iter_pack(void *ptr) {
  ScrIntlSegments *segments = ptr;
  ScrDyn *result = scr_dyn_new_arr();
  UBreakIterator *iter = scr_intl_segment_iterator(segments);
  if (iter == NULL) {
    scr_dyn_release(result);
    return NULL;
  }
  int32_t start = ubrk_first(iter);
  for (int32_t end = start < 0 ? -1 : ubrk_next(iter); start >= 0 && end >= 0;
       start = end, end = ubrk_next(iter)) {
    bool wordLike = segments->granularity == 1 && ubrk_getRuleStatus(iter) != UBRK_WORD_NONE;
    scr_dyn_arr_push(result, scr_intl_segment_record(segments, start, end, wordLike));
  }
  ubrk_close(iter);
  return result;
}

static ScrDyn *scr_intl_segments_containing(ScrIntlSegments *segments, double index) {
  index = isnan(index) ? 0 : trunc(index);
  if (!(index >= 0) || !isfinite(index) || index >= (double)segments->units)
    return scr_dyn_retain(scr_dyn_undefined());
  UBreakIterator *iter = scr_intl_segment_iterator(segments);
  if (iter == NULL) return NULL;
  int32_t start = ubrk_first(iter);
  ScrDyn *record = NULL;
  for (int32_t end = start < 0 ? -1 : ubrk_next(iter); start >= 0 && end >= 0;
       start = end, end = ubrk_next(iter)) {
    if (index < (double)end) {
      bool wordLike = segments->granularity == 1 && ubrk_getRuleStatus(iter) != UBRK_WORD_NONE;
      record = scr_intl_segment_record(segments, start, end, wordLike);
      break;
    }
  }
  ubrk_close(iter);
  return record != NULL ? record : scr_dyn_retain(scr_dyn_undefined());
}

static ScrDyn *scr_intl_segments_box(ScrStr *input, const char *locale, int granularity) {
  ScrIntlSegments *value = calloc(1, sizeof *value);
  if (value == NULL) scr_trap("scriptc: out of memory\n");
  value->rc = 1;
  value->input = scr_str_retain(input);
  value->text = scr_intl_to_utf16(input, &value->units);
  snprintf(value->locale, sizeof value->locale, "%s", locale);
  value->granularity = granularity;
  ScrDyn *boxed = scr_dyn_new_handle(value, SCR_DYNH_SEGMENTS_WORD);
  scr_intl_segments_release(value);
  return boxed;
}

/** `resolvedOptions()`: { locale, granularity }, in Node's property order. */
static ScrDyn *scr_intl_segmenter_resolved(const ScrIntlSegmenter *value) {
  ScrStr *locale = scr_str_new(value->tag, strlen(value->tag));
  ScrStr *granularity = scr_str_new(SCR_INTL_GRANULARITIES[value->granularity],
                                    strlen(SCR_INTL_GRANULARITIES[value->granularity]));
  ScrDyn *mine = scr_dyn_new_str(locale);
  ScrDyn *level = scr_dyn_new_str(granularity);
  scr_str_release(locale);
  scr_str_release(granularity);
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "locale", 6, mine);
  scr_dyn_obj_set(result, "granularity", 11, level);
  return result;
}

static ScrDyn *scr_intl_segmenter_invoke(void *ptr, ScrDyn *self, const char *method,
    ScrDyn *const *args, size_t argc, const char *what) {
  (void)self;
  ScrIntlSegmenter *value = ptr;
  if (strcmp(method, "segment") == 0) {
    ScrStr *input = scr_dyn_string_coerce_js(argc ? args[0] : scr_dyn_undefined());
    if (input == NULL) return NULL;
    ScrDyn *boxed = scr_intl_segments_box(input, value->locale, value->granularity);
    scr_str_release(input);
    return boxed;
  }
  if (strcmp(method, "resolvedOptions") == 0) return scr_intl_segmenter_resolved(value);
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, what);
  scr_jb_puts(&message, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
  return NULL;
}

static ScrDyn *scr_intl_segments_invoke(void *ptr, ScrDyn *self, const char *method,
    ScrDyn *const *args, size_t argc, const char *what) {
  (void)self;
  ScrIntlSegments *value = ptr;
  if (strcmp(method, "containing") == 0) {
    double index;
    if (!scr_dyn_number_coerce_js(argc ? args[0] : scr_dyn_undefined(), &index)) return NULL;
    return scr_intl_segments_containing(value, index);
  }
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, what);
  scr_jb_puts(&message, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
  return NULL;
}

/* A member read answers the class's method value: calling it on a receiver
 * of the class runs it, and any other receiver throws Node's TypeError. */
static ScrDyn *scr_intl_segmenter_get(void *ptr, const char *key, size_t len) {
  (void)ptr;
  if (len == 7 && memcmp(key, "segment", len) == 0)
    return scr_dyn_handle_class_brand_method(
      SCR_DYNH_SEGMENTER_WORD, "Intl.Segmenter.prototype", key, len, 1);
  if (len == 15 && memcmp(key, "resolvedOptions", len) == 0)
    return scr_dyn_handle_class_brand_method(
      SCR_DYNH_SEGMENTER_WORD, "Intl.Segmenter.prototype", key, len, 0);
  return NULL;
}

static ScrDyn *scr_intl_segments_get(void *ptr, const char *key, size_t len) {
  (void)ptr;
  if (len == 10 && memcmp(key, "containing", len) == 0)
    return scr_dyn_handle_class_brand_method(
      SCR_DYNH_SEGMENTS_WORD, "%Segments.prototype%", key, len, 1);
  return NULL;
}

static bool scr_intl_segmenter_set(void *ptr, const char *key, size_t len, const ScrDyn *value) {
  (void)ptr;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

/** Appends `text` to `list` unless an equal string is already there: the
 * dedupe CanonicalizeLocaleList and supportedLocalesOf's own result take. */
static void scr_intl_list_add_unique(ScrDyn *list, ScrStr *text) {
  for (size_t j = 0; j < (size_t)scr_dyn_arr_len(list); j++) {
    ScrDyn *prior = scr_dyn_arr_at(list, (double)j);
    if (prior == NULL) return;
    const bool same = prior->kind == SCR_DYN_STR && prior->v.str->len == text->len &&
                      memcmp(prior->v.str->data, text->data, text->len) == 0;
    scr_dyn_release(prior);
    if (same) return;
  }
  scr_dyn_arr_push(list, scr_dyn_new_str(text));
}

/** CanonicalizeLocaleList over a locales argument the program computed: the
 * tags it names, canonicalized and deduplicated, in order. Undefined and a
 * value without a locale-list length name the empty list; null is Node's
 * TypeError; a string is its own tag; an element that is no string is
 * ToString'd, and a structurally invalid tag is the RangeError, both before
 * any negotiation. +1 array of ScrStr tags. */
static ScrDyn *scr_intl_locale_list(ScrDyn *locales) {
  if (locales != NULL && locales->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *view = scr_dyn_typed_ref_materialize(locales);
    if (view == NULL) return NULL;
    ScrDyn *list = scr_intl_locale_list(view);
    scr_dyn_release(view);
    return list;
  }
  ScrDyn *list = scr_dyn_new_arr();
  if (locales == NULL || locales->kind == SCR_DYN_UNDEF) return list;
  if (locales->kind == SCR_DYN_NULL) {
    static const char message[] = "Cannot convert undefined or null to object";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    scr_dyn_release(list);
    return NULL;
  }
  size_t count = 0;
  if (locales->kind == SCR_DYN_STR) count = 1;
  else if (locales->kind == SCR_DYN_ARR || locales->kind == SCR_DYN_OBJ ||
           locales->kind == SCR_DYN_PROXY) {
    /* The list's length is the object's own `length` member, read through the
     * ordinary property get: an array's length counts the elements it holds
     * past its dense prefix, in the runtime pack's build as in this one. */
    ScrDyn *length = scr_dyn_obj_read(locales, "length", sizeof "length" - 1);
    /* A read that fails with no exception pending (the runtime's own
     * failure, not a program's getter or trap) still ends the construction
     * with an error the program can catch, never a silent NULL. */
    if (length == NULL) {
      static const char message[] = "Cannot read the locales list length";
      if (!scr_exc_pending()) scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      scr_dyn_release(list);
      return NULL;
    }
    /* ToLength(Get(locales, "length")): the length is converted as a number,
     * so a numeric string counts, a negative or NaN length is zero, and the
     * count is bounded at 2^53 - 1 before it indexes an array. */
    double n = 0;
    bool numeric = scr_dyn_number_coerce_js(length, &n);
    scr_dyn_release(length);
    if (!numeric) {
      static const char message[] = "Cannot convert the locales list length to a number";
      if (!scr_exc_pending()) scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      scr_dyn_release(list);
      return NULL;
    }
    if (!isnan(n) && n > 0) {
      /* ToLength's 2^53 - 1, and no more than the size_t counting the list
       * can hold on a 32-bit target. */
      double length_limit = 9007199254740991.0;
      if ((double)SIZE_MAX < length_limit) length_limit = (double)SIZE_MAX;
      count = (size_t)(n < length_limit ? trunc(n) : length_limit);
    }
  }
  for (size_t i = 0; i < count; i++) {
#ifdef SCR_WORKERS
    /* A locale list is the program's own loop bound; a stop request (a
     * worker terminated mid-construction) ends the construction, not just
     * this loop: the caller sees no list and the pending termination. */
    if (scr_context_checkpoint()) {
      scr_dyn_release(list);
      return NULL;
    }
#endif
    char key[32];
    int key_len = snprintf(key, sizeof key, "%zu", i);
    /* CanonicalizeLocaleList asks HasProperty before it reads an element, so
     * an absent name is skipped without a Get: a Proxy's has trap runs, an
     * index the object does not have is no element, and a getter on a name
     * the object lacks never runs. */
    if (locales->kind != SCR_DYN_STR) {
      ScrStr *name = scr_str_new(key, (size_t)key_len);
      bool present = scr_dyn_has_key(locales, name);
      scr_str_release(name);
      if (scr_exc_pending()) {
        scr_dyn_release(list);
        return NULL;
      }
      if (!present) continue;
    }
    ScrDyn *element = NULL;
    if (locales->kind == SCR_DYN_STR) element = scr_dyn_retain(locales);
    else if (locales->kind == SCR_DYN_ARR) element = scr_dyn_arr_at(locales, (double)i);
    else {
      /* An array-like object answers its elements through the ordinary
       * property get, so a getter or proxy trap runs and its exception
       * propagates; an index-only helper would answer NULL instead. */
      element = scr_dyn_obj_read(locales, key, (size_t)key_len);
    }
    if (element == NULL) {
      static const char message[] = "Cannot read a locales list element";
      if (!scr_exc_pending()) scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      scr_dyn_release(list);
      return NULL;
    }
    if (element->kind != SCR_DYN_STR && (element->kind == SCR_DYN_UNDEF ||
        element->kind == SCR_DYN_NULL || element->kind == SCR_DYN_BOOL ||
        element->kind == SCR_DYN_NUM || element->kind == SCR_DYN_BIGINT ||
        element->kind == SCR_DYN_SYMBOL)) {
      static const char message[] = "Language ID should be string or object.";
      scr_dyn_release(element);
      scr_dyn_release(list);
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    ScrStr *text = scr_dyn_string_coerce_js(element);
    scr_dyn_release(element);
    if (text == NULL) {
      scr_dyn_release(list);
      return NULL;
    }
    if (!scr_intl_language_tag_valid(text->data, text->len)) {
      scr_str_release(text);
      scr_dyn_release(list);
      scr_intl_bad_locale();
      return NULL;
    }
    scr_intl_list_add_unique(list, text);
    scr_str_release(text);
  }
  return list;
}

/** `Intl.NumberFormat.supportedLocalesOf` and
 * `Intl.DateTimeFormat.supportedLocalesOf`: the tags of CanonicalizeLocaleList
 * that ICU's available locales answer for, canonicalized and deduplicated as
 * Node reports them. `service` names the static method in the localeMatcher
 * RangeError, and `data` the ICU resource a locale needs for that service
 * (NumberElements, or a calendar). +1 array; NULL with the exception pending. */
static ScrDyn *scr_intl_supported_locales(ScrDyn *locales, ScrDyn *optionsValue,
                                          const char *service, const char *data) {
  ScrDyn *list = scr_intl_locale_list(locales);
  if (list == NULL) return NULL;
  ScrIntlOptions options;
  if (!scr_intl_options(optionsValue, service, &options)) {
    scr_dyn_release(list);
    return NULL;
  }
  static const char *const MATCHERS[] = { "lookup", "best fit" };
  if (scr_intl_choice_option(&options, "localeMatcher", MATCHERS, 2, 1) < 0) {
    scr_dyn_release(list);
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UEnumeration *available =
      scr_intl_data() ? uloc_openAvailableByType(ULOC_AVAILABLE_DEFAULT, &status) : NULL;
  if (available == NULL || U_FAILURE(status)) {
    if (available != NULL) uenum_close(available);
    scr_dyn_release(list);
    scr_intl_no_data();
    return NULL;
  }
  ScrDyn *result = scr_dyn_new_arr();
  for (size_t i = 0; i < (size_t)scr_dyn_arr_len(list); i++) {
    ScrDyn *entry = scr_dyn_arr_at(list, (double)i);
    if (entry == NULL) {
      uenum_close(available);
      scr_dyn_release(result);
      scr_dyn_release(list);
      return NULL;
    }
    char text[ULOC_FULLNAME_CAPACITY];
    char icu[ULOC_FULLNAME_CAPACITY];
    char canonical[ULOC_FULLNAME_CAPACITY];
    char tag[ULOC_FULLNAME_CAPACITY];
    bool usable = entry->v.str->len < sizeof text;
    if (usable) memcpy(text, entry->v.str->data, entry->v.str->len);
    if (usable) text[entry->v.str->len] = '\0';
    scr_dyn_release(entry);
    UErrorCode parse = U_ZERO_ERROR;
    int32_t parsed = 0;
    if (usable) {
      uloc_forLanguageTag(text, icu, (int32_t)sizeof icu, &parsed, &parse);
      usable = U_SUCCESS(parse) && parse != U_STRING_NOT_TERMINATED_WARNING &&
               parsed == (int32_t)strlen(text);
    }
    if (usable) {
      scr_intl_canonicalize_language(icu, canonical, sizeof canonical);
      usable = scr_intl_locale_available(available, canonical, data);
    }
    if (!usable) continue;
    UErrorCode tagStatus = U_ZERO_ERROR;
    const int32_t written =
        uloc_toLanguageTag(canonical, tag, (int32_t)sizeof tag, false, &tagStatus);
    if (U_FAILURE(tagStatus) || written <= 0 || (size_t)written >= sizeof tag) continue;
    ScrStr *canonicalTag = scr_str_new(tag, (size_t)written);
    scr_intl_list_add_unique(result, canonicalTag);
    scr_str_release(canonicalTag);
  }
  uenum_close(available);
  scr_dyn_release(list);
  return result;
}

ScrDyn *scr_intl_number_format_supported_locales_of(ScrDyn *locales, ScrDyn *options) {
  return scr_intl_supported_locales(locales, options, "Intl.NumberFormat.supportedLocalesOf",
                                    "NumberElements");
}

ScrDyn *scr_intl_date_time_format_supported_locales_of(ScrDyn *locales, ScrDyn *options) {
  return scr_intl_supported_locales(locales, options, "Intl.DateTimeFormat.supportedLocalesOf",
                                    "calendar");
}

/** The requested tag itself, or the prefix of it that ICU lists: Node
 * reports the truncation it matched, never a maximized tag. A likely-subtag
 * match counts, but leaves the candidate as the requested subtags spell it. */
static bool scr_intl_segmenter_lookup(const char *icu, char *out, size_t size) {
  UErrorCode status = U_ZERO_ERROR;
  UEnumeration *available = uloc_openAvailableByType(ULOC_AVAILABLE_DEFAULT, &status);
  if (U_FAILURE(status) || available == NULL) {
    if (available != NULL) uenum_close(available);
    return false;
  }
  const char *keywords = strchr(icu, '@');
  const size_t base_len = keywords != NULL ? (size_t)(keywords - icu) : strlen(icu);
  char candidate[ULOC_FULLNAME_CAPACITY];
  bool matched = false;
  if (base_len < sizeof candidate) {
    memcpy(candidate, icu, base_len);
    candidate[base_len] = '\0';
    while (candidate[0] != '\0') {
      char maximized[ULOC_FULLNAME_CAPACITY];
      bool likely = false;
      UErrorCode likelyStatus = U_ZERO_ERROR;
      int32_t n = uloc_addLikelySubtags(candidate, maximized, (int32_t)sizeof maximized, &likelyStatus);
      if (U_SUCCESS(likelyStatus) && n > 0 && (size_t)n < sizeof maximized) {
        size_t underscores = 0;
        for (size_t i = 0; maximized[i] != '\0'; i++)
          if (maximized[i] == '_' && ++underscores == 3) maximized[i] = '\0';
        likely = scr_intl_locale_listed(available, maximized);
      }
      if (likely || scr_intl_locale_listed(available, candidate)) {
        matched = true;
        break;
      }
      char *cut = strrchr(candidate, '_');
      if (cut == NULL) break;
      *cut = '\0';
    }
  }
  uenum_close(available);
  if (!matched) return false;
  snprintf(out, size, "%s", candidate);
  return true;
}

/** The BCP 47 tag of an ICU locale id, extensions dropped, as
 * resolvedOptions reports it. False with the refusal pending. */
static bool scr_intl_segmenter_tag(const char *icu, char *tag, size_t size) {
  UErrorCode status = U_ZERO_ERROR;
  char full[ULOC_FULLNAME_CAPACITY];
  int32_t len = uloc_toLanguageTag(icu, full, (int32_t)sizeof full, false, &status);
  if (U_FAILURE(status) || len <= 0 || len >= (int32_t)sizeof full) {
    scr_intl_refuse("Intl.Segmenter with a resolved locale tag");
    return false;
  }
  full[len] = '\0';
  for (char *extension = full; (extension = strstr(extension, "-x-")) != NULL; extension++)
    if (extension == full || extension[-2] == 'u') extension[0] = '\0';
  char *unicode = strstr(full, "-u-");
  if (unicode != NULL) unicode[0] = '\0';
  snprintf(tag, size, "%s", full);
  return true;
}

/** Resolves the segmenter's locale: the first requested tag ICU has,
 * else the default locale, as V8's ResolveLocale answers for this
 * service. */
static bool scr_intl_segmenter_locale(ScrDyn *list, char *icu_out, char *tag_out,
                                      size_t size) {
  bool resolved = false;
  for (size_t i = 0; !resolved && i < (size_t)scr_dyn_arr_len(list); i++) {
    ScrDyn *tag = scr_dyn_arr_at(list, (double)i);
    if (tag == NULL) return false;
    char text[ULOC_FULLNAME_CAPACITY];
    char parsed_icu[ULOC_FULLNAME_CAPACITY];
    char canonical[ULOC_FULLNAME_CAPACITY];
    if (tag->v.str->len < sizeof text) {
      memcpy(text, tag->v.str->data, tag->v.str->len);
      text[tag->v.str->len] = '\0';
      UErrorCode status = U_ZERO_ERROR;
      int32_t parsed = 0;
      uloc_forLanguageTag(text, parsed_icu, (int32_t)sizeof parsed_icu, &parsed, &status);
      if (U_SUCCESS(status) && status != U_STRING_NOT_TERMINATED_WARNING &&
          parsed == (int32_t)tag->v.str->len) {
        scr_intl_canonicalize_language(parsed_icu, canonical, sizeof canonical);
        resolved = scr_intl_segmenter_lookup(canonical, icu_out, size);
      }
    }
    scr_dyn_release(tag);
  }
  if (!resolved) snprintf(icu_out, size, "%s", scr_intl_locale);
  return scr_intl_segmenter_tag(icu_out, tag_out, size);
}

ScrDyn *scr_intl_segmenter_locales_new(ScrDyn *locales, ScrDyn *optionsValue) {
  static const ScrDynHandleOps segmenter = {
    .cls = "Segmenter",
    .retain = scr_intl_segmenter_retain,
    .release = scr_intl_segmenter_release,
    .invoke = scr_intl_segmenter_invoke,
    .get = scr_intl_segmenter_get,
    .set = scr_intl_segmenter_set,
  };
  static const ScrDynHandleOps segments = {
    .cls = "Segments",
    .retain = scr_intl_segments_retain,
    .release = scr_intl_segments_release,
    .invoke = scr_intl_segments_invoke,
    .get = scr_intl_segments_get,
    .set = scr_intl_segmenter_set,
    .iter_pack = scr_intl_segments_iter_pack,
  };
  scr_dyn_handle_install(SCR_DYNH_SEGMENTER_WORD, &segmenter);
  scr_dyn_handle_install(SCR_DYNH_SEGMENTS_WORD, &segments);
  if (!scr_intl_data()) {
    scr_intl_no_data();
    return NULL;
  }
  ScrDyn *list = scr_intl_locale_list(locales);
  if (list == NULL) return NULL;
  ScrIntlOptions options;
  if (!scr_intl_options(optionsValue, "Intl.Segmenter", &options)) {
    scr_dyn_release(list);
    return NULL;
  }
  static const char *const MATCHERS[] = { "lookup", "best fit" };
  if (scr_intl_choice_option(&options, "localeMatcher", MATCHERS, 2, 1) < 0) {
    scr_dyn_release(list);
    return NULL;
  }
  int granularity = scr_intl_choice_option(
    &options, "granularity", SCR_INTL_GRANULARITIES, 3, 0);
  if (granularity < 0) {
    scr_dyn_release(list);
    return NULL;
  }
  ScrIntlSegmenter *value = calloc(1, sizeof *value);
  if (value == NULL) scr_trap("scriptc: out of memory\n");
  value->rc = 1;
  value->granularity = granularity;
  if (!scr_intl_segmenter_locale(list, value->locale, value->tag, sizeof value->tag)) {
    scr_intl_segmenter_release(value);
    scr_dyn_release(list);
    return NULL;
  }
  scr_dyn_release(list);
  ScrDyn *boxed = scr_dyn_new_handle(value, SCR_DYNH_SEGMENTER_WORD);
  scr_intl_segmenter_release(value);
  return boxed;
}

/* ── Intl.NumberFormat ────────────────────────────────────────────────
 * The constructor's options resolve by ECMA-402's steps into the settings
 * V8 hands ICU's number formatter, spelled as a number skeleton (the
 * serialized form of the same settings): the rounding mode first, as V8
 * always sets it, then unit, notation, sign, grouping, integer width and
 * precision. */

typedef struct {
  size_t rc;
  UNumberFormatter *formatter;
  /* formatRange's formatter, built from the same skeleton on first use. */
  UNumberRangeFormatter *range;
  UChar skeleton[192];
  int32_t skeletonLength;
  /* The settings the constructor resolved, kept for resolvedOptions():
   * the same values serialized into the ICU skeleton above. */
  char locale[ULOC_FULLNAME_CAPACITY];
  char numbering[16];
  char currency[4];
  char unit[80];
  unsigned char style, currencyDisplay, currencySign, unitDisplay, notation, compactDisplay;
  unsigned char signDisplay, grouping, roundingMode, roundingPriority, trailingZero, rounding;
  int mnid, mnfd, mxfd, mnsd, mxsd, increment;
} ScrIntlNumberFormat;

static void *scr_intl_number_format_retain(void *ptr) {
  ScrIntlNumberFormat *value = ptr;
  value->rc++;
  return value;
}

/** Closes the ICU formatter(s) and frees the node. The collector's free and
 * the reference-counted path both end here; scr_cyc_free reports the free to
 * weak collections keyed by this formatter. */
static void scr_intl_number_format_gcfree(void *ptr) {
  ScrIntlNumberFormat *value = ptr;
  if (value->formatter != NULL) unumf_close(value->formatter);
  if (value->range != NULL) unumrf_close(value->range);
  scr_cyc_free(value);
}

/** The formatter is a collector node with no ScrDyn children: a pass never
 * frees it, but a WeakMap entry whose value names its formatter key can only
 * be judged and reclaimed when the key carries a header the analysis can
 * color. */
static ScrCycType scr_intl_number_format_cyc_type = {
    &scr_cyc_no_children, &scr_intl_number_format_gcfree, SCR_CYC_KIND_NONE, 0};

static void scr_intl_number_format_release(void *ptr) {
  ScrIntlNumberFormat *value = ptr;
  if (--value->rc != 0) {
    scr_cyc_released(value);
    return;
  }
  scr_cyc_dead(value);
  scr_rc_destroy(value, scr_intl_number_format_gcfree);
}

/* The units ECMA-402 sanctions (IsSanctionedSingleUnitIdentifier), sorted. */
static const char *const SCR_INTL_UNITS[] = {
  "acre",       "bit",        "byte",        "celsius",    "centimeter",        "day",
  "degree",     "fahrenheit", "fluid-ounce", "foot",       "gallon",            "gigabit",
  "gigabyte",   "gram",       "hectare",     "hour",       "inch",              "kilobit",
  "kilobyte",   "kilogram",   "kilometer",   "liter",      "megabit",           "megabyte",
  "meter",      "microsecond", "mile",       "mile-scandinavian", "milliliter", "millimeter",
  "millisecond", "minute",    "month",       "nanosecond", "ounce",             "percent",
  "petabyte",   "pound",      "second",      "stone",      "terabit",           "terabyte",
  "week",       "yard",       "year",
};

static bool scr_intl_is_single_unit(const char *text, size_t len) {
  for (size_t i = 0; i < sizeof SCR_INTL_UNITS / sizeof *SCR_INTL_UNITS; i++) {
    if (strlen(SCR_INTL_UNITS[i]) == len && memcmp(SCR_INTL_UNITS[i], text, len) == 0) return true;
  }
  return false;
}

/** IsWellFormedUnitIdentifier: a sanctioned unit, or two joined by one
 * "-per-". */
static bool scr_intl_is_unit(const ScrStr *unit) {
  if (scr_intl_is_single_unit(unit->data, unit->len)) return true;
  for (size_t at = 0; at + 5 <= unit->len; at++) {
    if (memcmp(unit->data + at, "-per-", 5) != 0) continue;
    if (scr_intl_is_single_unit(unit->data, at) &&
        scr_intl_is_single_unit(unit->data + at + 5, unit->len - at - 5))
      return true;
  }
  return false;
}

/** V8 prints an invalid currency code's or unit's UTF-8 bytes one character
 * each (its message formatter reads them as Latin-1): the same text, so
 * the message is Node's byte for byte. */
static void scr_intl_put_latin1(ScrJsonBuf *message, const ScrStr *text) {
  for (size_t i = 0; i < text->len; i++) {
    unsigned char byte = (unsigned char)text->data[i];
    if (byte < 0x80) {
      scr_jb_write(message, (const char *)&byte, 1);
    } else {
      char pair[2] = { (char)(0xc0 | (byte >> 6)), (char)(0x80 | (byte & 0x3f)) };
      scr_jb_write(message, pair, 2);
    }
  }
}

typedef struct {
  char text[512];
  size_t len;
  bool overflow;
} ScrIntlSkeleton;

static void scr_intl_skeleton_put(ScrIntlSkeleton *skeleton, const char *text) {
  size_t len = strlen(text);
  if (skeleton->len + len + 1 >= sizeof skeleton->text) {
    skeleton->overflow = true;
    return;
  }
  memcpy(skeleton->text + skeleton->len, text, len);
  skeleton->len += len;
  skeleton->text[skeleton->len] = '\0';
}

static void scr_intl_skeleton_repeat(ScrIntlSkeleton *skeleton, char c, int count) {
  char one[2] = { c, '\0' };
  for (int i = 0; i < count; i++) scr_intl_skeleton_put(skeleton, one);
}

/** The digits of a precision: "0"*min then "#"*(max - min). */
static void scr_intl_skeleton_digits(ScrIntlSkeleton *skeleton, char required, int min, int max) {
  scr_intl_skeleton_repeat(skeleton, required, min);
  scr_intl_skeleton_repeat(skeleton, '#', max - min);
}

enum { SCR_NF_DECIMAL, SCR_NF_PERCENT, SCR_NF_CURRENCY, SCR_NF_UNIT };
enum { SCR_NF_STANDARD, SCR_NF_SCIENTIFIC, SCR_NF_ENGINEERING, SCR_NF_COMPACT };
enum { SCR_NF_ROUND_SIGNIFICANT, SCR_NF_ROUND_FRACTION, SCR_NF_ROUND_MORE, SCR_NF_ROUND_LESS };

/** Whether ICU has the named numbering system and it is not algorithmic:
 * the values V8 honours from the numberingSystem option and from a tag's
 * `-u-nu-`. */
static bool scr_intl_numbering_known(const char *name) {
  UErrorCode status = U_ZERO_ERROR;
  UNumberingSystem *system = unumsys_openByName(name, &status);
  bool known = U_SUCCESS(status) && system != NULL && !unumsys_isAlgorithmic(system);
  if (system != NULL) unumsys_close(system);
  return known;
}

/** The formatter of `new Intl.NumberFormat(locale, options)`, read from the
 * options in ECMA-402's order. `method` names the caller in error
 * messages: "Intl.NumberFormat", or "Number.prototype.toLocaleString",
 * which constructs the same formatter. NULL with the exception pending. */
static ScrIntlNumberFormat *scr_intl_number_format_resolve(const ScrStr *locale, ScrDyn *optionsValue,
                                                           const char *method) {
  char icuLocale[ULOC_FULLNAME_CAPACITY];
  if (!scr_intl_locale_of(locale, icuLocale, sizeof icuLocale)) return NULL;
  ScrIntlOptions options;
  if (!scr_intl_options(optionsValue, method, &options)) return NULL;

  static const char *const MATCHERS[] = { "lookup", "best fit" };
  if (scr_intl_choice_option(&options, "localeMatcher", MATCHERS, 2, 1) < 0) return NULL;

  /* A numbering system ICU does not have, or an algorithmic one, is
   * ignored, as in V8; a malformed one is the RangeError. */
  char numbering[16] = "";
  bool numberingOptionPresent = false;
  {
    ScrStr *text;
    int got = scr_intl_string_option(&options, "numberingSystem", NULL, 0, &text);
    if (got < 0) return NULL;
    numberingOptionPresent = got > 0;
    if (got > 0) {
      if (!scr_intl_is_unicode_type(text)) {
        ScrJsonBuf message;
        scr_jb_init(&message);
        scr_jb_puts(&message, "Invalid numberingSystem : ");
        scr_jb_put_str(&message, text);
        scr_str_release(text);
        scr_throw_error(SCR_ERR_RANGE, scr_jb_finish(&message));
        return NULL;
      }
      bool named = text->len < sizeof numbering;
      if (named) {
        for (size_t i = 0; i < text->len; i++) {
          char c = text->data[i];
          numbering[i] = (char)(c >= 'A' && c <= 'Z' ? c + 32 : c);
        }
        numbering[text->len] = '\0';
        named = strcmp(numbering, "native") != 0 && strcmp(numbering, "traditio") != 0 &&
                strcmp(numbering, "finance") != 0;
      }
      scr_str_release(text);
      if (named) {
        UErrorCode status = U_ZERO_ERROR;
        UNumberingSystem *system = unumsys_openByName(numbering, &status);
        named = U_SUCCESS(status) && system != NULL && !unumsys_isAlgorithmic(system);
        if (system != NULL) unumsys_close(system);
      }
      if (!named) numbering[0] = '\0';
    }
  }
  /* The tag's own numbering system, and the one the formatter actually
   * uses. A numberingSystem option replaces it (the skeleton carries the
   * value when ICU knows it); a tag value ICU does not know falls back to
   * the base locale's digits. Either way the locale loses the keyword, so
   * ICU formats, and resolvedOptions() reports, what Node does. */
  char tagNumbering[16] = "";
  bool tagNumberingPresent = false;
  {
    UErrorCode keywordStatus = U_ZERO_ERROR;
    int32_t keywordLength = uloc_getKeywordValue(icuLocale, "numbers", tagNumbering,
                                                  (int32_t)sizeof tagNumbering, &keywordStatus);
    /* The reported length is not bounded by the buffer: a value that fills
     * it comes back unterminated, a longer one comes back with the full
     * needed length. scr_intl_keyword_value terminates only a complete value
     * that fits and never indexes past the buffer. */
    int keywordState =
      scr_intl_keyword_value(keywordLength, keywordStatus == U_ZERO_ERROR,
                             keywordStatus == U_STRING_NOT_TERMINATED_WARNING ||
                               keywordStatus == U_BUFFER_OVERFLOW_ERROR,
                             tagNumbering, sizeof tagNumbering);
    if (keywordState != 1) tagNumbering[0] = '\0';
    tagNumberingPresent = keywordState != 0;
  }
  bool tagNumberingKnown =
    tagNumberingPresent && tagNumbering[0] != '\0' && scr_intl_numbering_known(tagNumbering);
  if (numberingOptionPresent || (tagNumberingPresent && !tagNumberingKnown)) {
    UErrorCode stripStatus = U_ZERO_ERROR;
    int32_t stripped = uloc_setKeywordValue("numbers", "", icuLocale, (int32_t)sizeof icuLocale,
                                            &stripStatus);
    if (U_FAILURE(stripStatus) || stripped < 0 || stripped >= (int32_t)sizeof icuLocale) {
      scr_intl_refuse("Intl.NumberFormat with this locale");
      return NULL;
    }
  }

  static const char *const STYLES[] = { "decimal", "percent", "currency", "unit" };
  int style = scr_intl_choice_option(&options, "style", STYLES, 4, SCR_NF_DECIMAL);
  if (style < 0) return NULL;

  char currency[4] = "";
  {
    ScrStr *text;
    int got = scr_intl_string_option(&options, "currency", NULL, 0, &text);
    if (got < 0) return NULL;
    if (got == 0) {
      if (style == SCR_NF_CURRENCY) {
        static const char message[] = "Currency code is required with currency style.";
        scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
        return NULL;
      }
    } else {
      bool wellFormed = text->len == 3;
      for (size_t i = 0; wellFormed && i < 3; i++) {
        char c = text->data[i];
        wellFormed = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
        currency[i] = (char)(c >= 'a' && c <= 'z' ? c - 32 : c);
      }
      if (!wellFormed) {
        ScrJsonBuf message;
        scr_jb_init(&message);
        scr_jb_puts(&message, "Invalid currency code : ");
        scr_intl_put_latin1(&message, text);
        scr_str_release(text);
        scr_throw_error(SCR_ERR_RANGE, scr_jb_finish(&message));
        return NULL;
      }
      scr_str_release(text);
    }
  }
  static const char *const CURRENCY_DISPLAYS[] = { "code", "symbol", "narrowSymbol", "name" };
  int currencyDisplay = scr_intl_choice_option(&options, "currencyDisplay", CURRENCY_DISPLAYS, 4, 1);
  if (currencyDisplay < 0) return NULL;
  static const char *const CURRENCY_SIGNS[] = { "standard", "accounting" };
  int currencySign = scr_intl_choice_option(&options, "currencySign", CURRENCY_SIGNS, 2, 0);
  if (currencySign < 0) return NULL;

  char unit[64] = "";
  {
    ScrStr *text;
    int got = scr_intl_string_option(&options, "unit", NULL, 0, &text);
    if (got < 0) return NULL;
    bool valid = got == 0 ? style != SCR_NF_UNIT : scr_intl_is_unit(text) && text->len < sizeof unit;
    if (!valid) {
      ScrJsonBuf message;
      scr_jb_init(&message);
      scr_jb_puts(&message, "Invalid unit argument for Intl.NumberFormat() '");
      if (text != NULL) scr_intl_put_latin1(&message, text);
      scr_jb_puts(&message, "'");
      if (text != NULL) scr_str_release(text);
      /* An absent unit under the unit style is V8's TypeError; an unknown
       * unit its RangeError. */
      scr_throw_error(got == 0 ? SCR_ERR_TYPE : SCR_ERR_RANGE, scr_jb_finish(&message));
      return NULL;
    }
    if (text != NULL) {
      memcpy(unit, text->data, text->len);
      unit[text->len] = '\0';
      scr_str_release(text);
    }
  }
  static const char *const UNIT_DISPLAYS[] = { "short", "narrow", "long" };
  int unitDisplay = scr_intl_choice_option(&options, "unitDisplay", UNIT_DISPLAYS, 3, 0);
  if (unitDisplay < 0) return NULL;

  static const char *const NOTATIONS[] = { "standard", "scientific", "engineering", "compact" };
  int notation = scr_intl_choice_option(&options, "notation", NOTATIONS, 4, SCR_NF_STANDARD);
  if (notation < 0) return NULL;

  /* The default fraction digits: a currency's own under the standard
   * notation, else none to three (none for a percentage). */
  int mnfdDefault = 0;
  int mxfdDefault = style == SCR_NF_PERCENT ? 0 : 3;
  if (style == SCR_NF_CURRENCY && notation == SCR_NF_STANDARD) {
    UChar code[4] = { (UChar)currency[0], (UChar)currency[1], (UChar)currency[2], 0 };
    UErrorCode status = U_ZERO_ERROR;
    int32_t digits = ucurr_getDefaultFractionDigits(code, &status);
    if (U_FAILURE(status) || digits < 0) digits = 2;
    mnfdDefault = digits;
    mxfdDefault = digits;
  }

  /* SetNumberFormatDigitOptions. */
  double mnid = 1;
  if (scr_intl_number_option(&options, "minimumIntegerDigits", 1, 21, &mnid) < 0) return NULL;
  ScrDyn *mnfdValue = scr_intl_option(&options, "minimumFractionDigits");
  ScrDyn *mxfdValue = mnfdValue ? scr_intl_option(&options, "maximumFractionDigits") : NULL;
  ScrDyn *mnsdValue = mxfdValue ? scr_intl_option(&options, "minimumSignificantDigits") : NULL;
  ScrDyn *mxsdValue = mnsdValue ? scr_intl_option(&options, "maximumSignificantDigits") : NULL;
  if (mxsdValue == NULL) {
    scr_dyn_release(mnfdValue);
    scr_dyn_release(mxfdValue);
    scr_dyn_release(mnsdValue);
    return NULL;
  }
  bool hasSd = mnsdValue->kind != SCR_DYN_UNDEF || mxsdValue->kind != SCR_DYN_UNDEF;
  bool hasFd = mnfdValue->kind != SCR_DYN_UNDEF || mxfdValue->kind != SCR_DYN_UNDEF;
  /* The remaining reads come first, in the specification's order; the
   * four digit values convert after them. */
  double increment = 1;
  static const char *const ROUNDING_MODES[] = { "ceil",     "floor",     "expand",     "trunc",   "halfCeil",
                                                "halfFloor", "halfExpand", "halfTrunc", "halfEven" };
  static const char *const ROUNDING_PRIORITIES[] = { "auto", "morePrecision", "lessPrecision" };
  static const char *const TRAILING_ZEROS[] = { "auto", "stripIfInteger" };
  int roundingMode = -1;
  int roundingPriority = -1;
  int trailingZero = -1;
  bool read = scr_intl_number_option(&options, "roundingIncrement", 1, 5000, &increment) >= 0;
  if (read) {
    static const int INCREMENTS[] = { 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000 };
    bool known = false;
    for (size_t i = 0; i < sizeof INCREMENTS / sizeof *INCREMENTS; i++)
      known = known || (double)INCREMENTS[i] == increment;
    if (!known) {
      scr_intl_property_out_of_range("roundingIncrement");
      read = false;
    }
  }
  if (read) {
    roundingMode = scr_intl_choice_option(&options, "roundingMode", ROUNDING_MODES, 9, 6);
    read = roundingMode >= 0;
  }
  if (read) {
    roundingPriority = scr_intl_choice_option(&options, "roundingPriority", ROUNDING_PRIORITIES, 3, 0);
    read = roundingPriority >= 0;
  }
  if (read) {
    trailingZero = scr_intl_choice_option(&options, "trailingZeroDisplay", TRAILING_ZEROS, 2, 0);
    read = trailingZero >= 0;
  }
  if (!read) {
    scr_dyn_release(mnfdValue);
    scr_dyn_release(mxfdValue);
    scr_dyn_release(mnsdValue);
    scr_dyn_release(mxsdValue);
    return NULL;
  }
  bool needSd = true;
  bool needFd = true;
  if (roundingPriority == 0) {
    needSd = hasSd;
    if (needSd || (!hasFd && notation == SCR_NF_COMPACT)) needFd = false;
  }
  double mnsd = 1, mxsd = 21, mnfd = mnfdDefault, mxfd = mxfdDefault;
  bool digitsOk = true;
  if (needSd && hasSd) {
    int got = scr_intl_default_number(mnsdValue, "minimumSignificantDigits", 1, 21, &mnsd);
    mnsdValue = NULL;
    digitsOk = got >= 0;
    if (digitsOk) {
      mxsd = 21;
      got = scr_intl_default_number(mxsdValue, "maximumSignificantDigits", mnsd, 21, &mxsd);
      mxsdValue = NULL;
      digitsOk = got >= 0;
    }
  }
  if (digitsOk && needFd && hasFd) {
    double low = 0, high = 0;
    int gotLow = scr_intl_default_number(mnfdValue, "minimumFractionDigits", 0, 100, &low);
    mnfdValue = NULL;
    digitsOk = gotLow >= 0;
    int gotHigh = 0;
    if (digitsOk) {
      gotHigh = scr_intl_default_number(mxfdValue, "maximumFractionDigits", 0, 100, &high);
      mxfdValue = NULL;
      digitsOk = gotHigh >= 0;
    }
    if (digitsOk) {
      if (gotLow == 0) {
        mxfd = high;
        mnfd = mnfdDefault < high ? mnfdDefault : high;
      } else if (gotHigh == 0) {
        mnfd = low;
        mxfd = mxfdDefault > low ? mxfdDefault : low;
      } else if (low > high) {
        scr_intl_property_out_of_range("maximumFractionDigits");
        digitsOk = false;
      } else {
        mnfd = low;
        mxfd = high;
      }
    }
  }
  scr_dyn_release(mnfdValue);
  scr_dyn_release(mxfdValue);
  scr_dyn_release(mnsdValue);
  scr_dyn_release(mxsdValue);
  if (!digitsOk) return NULL;
  int rounding;
  if (!needSd && !needFd) {
    /* The compact notation's default. */
    mnfd = 0;
    mxfd = 0;
    mnsd = 1;
    mxsd = 2;
    rounding = SCR_NF_ROUND_MORE;
  } else if (roundingPriority == 1) {
    rounding = SCR_NF_ROUND_MORE;
  } else if (roundingPriority == 2) {
    rounding = SCR_NF_ROUND_LESS;
  } else {
    rounding = hasSd ? SCR_NF_ROUND_SIGNIFICANT : SCR_NF_ROUND_FRACTION;
  }
  if (increment != 1) {
    if (rounding != SCR_NF_ROUND_FRACTION) {
      static const char message[] = "RoundingType is not fractionDigits";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    if (mxfd != mnfd) {
      scr_intl_property_out_of_range("maximumFractionDigits");
      return NULL;
    }
  }

  static const char *const COMPACT_DISPLAYS[] = { "short", "long" };
  int compactDisplay = scr_intl_choice_option(&options, "compactDisplay", COMPACT_DISPLAYS, 2, 0);
  if (compactDisplay < 0) return NULL;

  /* useGrouping: "auto" (0), "min2" (1), "always" (2), off (3). A boolean
   * true is "always" and any other falsy value is off; the strings "true"
   * and "false" mean the default. */
  int groupingDefault = notation == SCR_NF_COMPACT ? 1 : 0;
  int grouping = groupingDefault;
  {
    ScrDyn *value = scr_intl_option(&options, "useGrouping");
    if (value == NULL) return NULL;
    if (value->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(value);
    } else if (value->kind == SCR_DYN_BOOL && scr_dyn_truthy(value)) {
      scr_dyn_release(value);
      grouping = 2;
    } else if (!scr_dyn_truthy(value)) {
      scr_dyn_release(value);
      grouping = 3;
    } else {
      ScrStr *text = scr_dyn_string_coerce_js(value);
      scr_dyn_release(value);
      if (text == NULL) return NULL;
      static const char *const GROUPINGS[] = { "auto", "min2", "always", "true", "false" };
      int index = -1;
      for (int i = 0; i < 5; i++) {
        size_t len = strlen(GROUPINGS[i]);
        if (text->len == len && memcmp(text->data, GROUPINGS[i], len) == 0) index = i;
      }
      if (index < 0) {
        scr_intl_value_out_of_range(&options, "useGrouping", text);
        scr_str_release(text);
        return NULL;
      }
      scr_str_release(text);
      grouping = index >= 3 ? groupingDefault : index;
    }
  }

  static const char *const SIGN_DISPLAYS[] = { "auto", "never", "always", "exceptZero", "negative" };
  int signDisplay = scr_intl_choice_option(&options, "signDisplay", SIGN_DISPLAYS, 5, 0);
  if (signDisplay < 0) return NULL;

  /* The skeleton. */
  ScrIntlSkeleton skeleton = { .len = 0, .overflow = false };
  static const char *const MODE_STEMS[] = {
    "rounding-mode-ceiling",      "rounding-mode-floor",    "rounding-mode-up",
    "rounding-mode-down",         "rounding-mode-half-ceiling", "rounding-mode-half-floor",
    "rounding-mode-half-up",      "rounding-mode-half-down", "rounding-mode-half-even",
  };
  scr_intl_skeleton_put(&skeleton, MODE_STEMS[roundingMode]);
  if (numbering[0] != '\0') {
    scr_intl_skeleton_put(&skeleton, " numbering-system/");
    scr_intl_skeleton_put(&skeleton, numbering);
  }
  if (style == SCR_NF_PERCENT) {
    scr_intl_skeleton_put(&skeleton, " percent scale/100");
  } else if (style == SCR_NF_CURRENCY) {
    scr_intl_skeleton_put(&skeleton, " currency/");
    scr_intl_skeleton_put(&skeleton, currency);
    if (currencyDisplay == 0) scr_intl_skeleton_put(&skeleton, " unit-width-iso-code");
    if (currencyDisplay == 2) scr_intl_skeleton_put(&skeleton, " unit-width-narrow");
    if (currencyDisplay == 3) scr_intl_skeleton_put(&skeleton, " unit-width-full-name");
  } else if (style == SCR_NF_UNIT) {
    scr_intl_skeleton_put(&skeleton, " unit/");
    scr_intl_skeleton_put(&skeleton, unit);
    if (unitDisplay == 1) scr_intl_skeleton_put(&skeleton, " unit-width-narrow");
    if (unitDisplay == 2) scr_intl_skeleton_put(&skeleton, " unit-width-full-name");
  }
  if (notation == SCR_NF_SCIENTIFIC) scr_intl_skeleton_put(&skeleton, " scientific");
  if (notation == SCR_NF_ENGINEERING) scr_intl_skeleton_put(&skeleton, " engineering");
  if (notation == SCR_NF_COMPACT)
    scr_intl_skeleton_put(&skeleton, compactDisplay == 0 ? " compact-short" : " compact-long");
  {
    /* The accounting sign only applies to the currency style. */
    bool accounting = style == SCR_NF_CURRENCY && currencySign == 1;
    static const char *const STANDARD[] = { NULL, " sign-never", " sign-always", " sign-except-zero",
                                            " sign-negative" };
    static const char *const ACCOUNTING[] = { " sign-accounting", " sign-never", " sign-accounting-always",
                                              " sign-accounting-except-zero", " sign-accounting-negative" };
    const char *stem = accounting ? ACCOUNTING[signDisplay] : STANDARD[signDisplay];
    if (stem != NULL) scr_intl_skeleton_put(&skeleton, stem);
  }
  if (grouping == 1) scr_intl_skeleton_put(&skeleton, " group-min2");
  if (grouping == 2) scr_intl_skeleton_put(&skeleton, " group-on-aligned");
  if (grouping == 3) scr_intl_skeleton_put(&skeleton, " group-off");
  if (mnid > 1) {
    scr_intl_skeleton_put(&skeleton, " integer-width/*");
    scr_intl_skeleton_repeat(&skeleton, '0', (int)mnid);
  }
  scr_intl_skeleton_put(&skeleton, " ");
  if (increment != 1) {
    /* The increment times ten to the minus mxfd, with mxfd fraction digits. */
    char digits[32];
    int len = snprintf(digits, sizeof digits, "%d", (int)increment);
    int fraction = (int)mxfd;
    char value[160];
    int at = 0;
    if (fraction == 0) {
      at = snprintf(value, sizeof value, "%s", digits);
    } else if (len > fraction) {
      at = snprintf(value, sizeof value, "%.*s.%s", len - fraction, digits, digits + len - fraction);
    } else {
      at = snprintf(value, sizeof value, "0.");
      for (int i = 0; i < fraction - len && at < (int)sizeof value - 1; i++) value[at++] = '0';
      at += snprintf(value + at, sizeof value - (size_t)at, "%s", digits);
    }
    (void)at;
    scr_intl_skeleton_put(&skeleton, "precision-increment/");
    scr_intl_skeleton_put(&skeleton, value);
  } else if (rounding == SCR_NF_ROUND_SIGNIFICANT) {
    scr_intl_skeleton_digits(&skeleton, '@', (int)mnsd, (int)mxsd);
  } else {
    scr_intl_skeleton_put(&skeleton, ".");
    scr_intl_skeleton_digits(&skeleton, '0', (int)mnfd, (int)mxfd);
    if (rounding != SCR_NF_ROUND_FRACTION) {
      scr_intl_skeleton_put(&skeleton, "/");
      scr_intl_skeleton_digits(&skeleton, '@', (int)mnsd, (int)mxsd);
      scr_intl_skeleton_put(&skeleton, rounding == SCR_NF_ROUND_MORE ? "r" : "s");
    }
  }
  if (trailingZero == 1) scr_intl_skeleton_put(&skeleton, "/w");

  UChar wide[sizeof skeleton.text];
  int32_t wideLen = skeleton.overflow ? -1 : scr_intl_skeleton(skeleton.text, wide, (int32_t)(sizeof wide / sizeof *wide));
  UErrorCode status = U_ZERO_ERROR;
  UNumberFormatter *formatter =
    wideLen < 0 ? NULL : unumf_openForSkeletonAndLocale(wide, wideLen, icuLocale, &status);
  if (wideLen < 0 || U_FAILURE(status) || formatter == NULL) {
    if (formatter != NULL) unumf_close(formatter);
    scr_intl_refuse("Intl.NumberFormat with this combination of options");
    return NULL;
  }
  ScrIntlNumberFormat *result =
    scr_cyc_alloc(sizeof *result, &scr_intl_number_format_cyc_type);
  if (result == NULL) scr_trap("scriptc: out of memory\n");
  result->rc = 1;
  result->formatter = formatter;
  if (wideLen > 0 && wideLen <= (int32_t)(sizeof result->skeleton / sizeof *result->skeleton)) {
    memcpy(result->skeleton, wide, (size_t)wideLen * sizeof *wide);
    result->skeletonLength = wideLen;
  }
  result->style = (unsigned char)style;
  result->currencyDisplay = (unsigned char)currencyDisplay;
  result->currencySign = (unsigned char)currencySign;
  result->unitDisplay = (unsigned char)unitDisplay;
  result->notation = (unsigned char)notation;
  result->compactDisplay = (unsigned char)compactDisplay;
  result->signDisplay = (unsigned char)signDisplay;
  result->grouping = (unsigned char)grouping;
  result->roundingMode = (unsigned char)roundingMode;
  result->roundingPriority = (unsigned char)roundingPriority;
  result->trailingZero = (unsigned char)trailingZero;
  result->rounding = (unsigned char)rounding;
  result->mnid = (int)mnid;
  result->mnfd = (int)mnfd;
  result->mxfd = (int)mxfd;
  result->mnsd = (int)mnsd;
  result->mxsd = (int)mxsd;
  result->increment = (int)increment;
  memcpy(result->currency, currency, sizeof result->currency);
  memcpy(result->unit, unit, strlen(unit) + 1);
  if (numbering[0] != '\0') {
    memcpy(result->numbering, numbering, strlen(numbering) + 1);
  } else {
    /* No explicit numberingSystem: the locale's own, which is what ICU
     * formats with (en-US answers latn). */
    UErrorCode nsStatus = U_ZERO_ERROR;
    UNumberingSystem *system = unumsys_open(icuLocale, &nsStatus);
    const char *defaultName = U_SUCCESS(nsStatus) && system != NULL ? unumsys_getName(system) : NULL;
    if (defaultName != NULL && strlen(defaultName) < sizeof result->numbering)
      memcpy(result->numbering, defaultName, strlen(defaultName) + 1);
    else
      memcpy(result->numbering, "latn", sizeof "latn");
    if (system != NULL) unumsys_close(system);
  }
  {
    /* The resolved locale: the canonical tag without the extensions the
     * formatter ignores, and with `-u-nu-` only while the tag's own value
     * survived (no option replaced it) and ICU knows it. A
     * numberingSystem option therefore never appears here, as in Node. */
    char fullTag[ULOC_FULLNAME_CAPACITY];
    UErrorCode tagStatus = U_ZERO_ERROR;
    int32_t tagLen =
      uloc_toLanguageTag(icuLocale, fullTag, (int32_t)sizeof fullTag, false, &tagStatus);
    if (U_FAILURE(tagStatus) || tagLen <= 0 || tagLen >= (int32_t)sizeof fullTag) {
      scr_intl_number_format_release(result);
      scr_intl_refuse("Intl.NumberFormat with a resolved locale tag");
      return NULL;
    }
    fullTag[tagLen] = '\0';
    size_t base = (size_t)tagLen;
    const char *unicodeExtension = strstr(fullTag, "-u-");
    const char *privateExtension = strstr(fullTag, "-x-");
    if (unicodeExtension != NULL && (size_t)(unicodeExtension - fullTag) < base)
      base = (size_t)(unicodeExtension - fullTag);
    if (privateExtension != NULL && (size_t)(privateExtension - fullTag) < base)
      base = (size_t)(privateExtension - fullTag);
    bool includeNumbering =
      tagNumberingKnown && tagNumbering[0] != '\0' &&
      (!numberingOptionPresent || (numbering[0] != '\0' && strcmp(numbering, tagNumbering) == 0));
    const char *extension = includeNumbering ? "-u-nu-" : "";
    size_t need = base + strlen(extension) + (includeNumbering ? strlen(tagNumbering) : 0) + 1;
    if (need > sizeof result->locale) {
      scr_intl_number_format_release(result);
      scr_intl_refuse("Intl.NumberFormat with a resolved locale tag");
      return NULL;
    }
    memcpy(result->locale, fullTag, base);
    result->locale[base] = '\0';
    if (includeNumbering) {
      strcat(result->locale, extension);
      strcat(result->locale, tagNumbering);
    }
  }
  return result;
}

/** Format one number: +1, or NULL with the exception pending. */
static ScrStr *scr_intl_number_format_run(const ScrIntlNumberFormat *format, double x) {
  UErrorCode status = U_ZERO_ERROR;
  UFormattedNumber *formatted = unumf_openResult(&status);
  if (U_FAILURE(status) || formatted == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  unumf_formatDouble(format->formatter, isnan(x) ? fabs(x) : x, formatted, &status);
  int32_t len = 0;
  const UChar *text = NULL;
  if (U_SUCCESS(status)) {
    const UFormattedValue *value = unumf_resultAsValue(formatted, &status);
    if (U_SUCCESS(status) && value != NULL) text = ufmtval_getString(value, &len, &status);
  }
  ScrStr *result = U_SUCCESS(status) && text != NULL ? scr_intl_from_utf16(text, len) : NULL;
  unumf_closeResult(formatted);
  if (result == NULL) scr_intl_no_data();
  return result;
}

static ScrIntlNumberFormat *scr_intl_number_format_of(ScrDyn *value) {
  if (value != NULL && value->kind == SCR_DYN_HANDLE && value->v.handle.tag == SCR_DYNH_INTL_NUMBER_FORMAT)
    return value->v.handle.ptr;
  static const char message[] =
    "Method Intl.NumberFormat.prototype.format called on incompatible receiver";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

/** `format(value)` over a checked-dynamic value: a number, or undefined
 * (NaN). The mathematical-value inputs (a BigInt, a numeric string, an
 * object) are refused. +1, or NULL with the exception pending. */
static ScrStr *scr_intl_number_format_value(const ScrIntlNumberFormat *format, const ScrDyn *arg) {
  if (arg->kind != SCR_DYN_NUM && arg->kind != SCR_DYN_UNDEF) {
    scr_intl_refuse("Intl.NumberFormat.prototype.format of a value that is not a number");
    return NULL;
  }
  double x = NAN;
  if (arg->kind == SCR_DYN_NUM && !scr_dyn_number_coerce_js(arg, &x)) return NULL;
  return scr_intl_number_format_run(format, x);
}

#define SCR_INTL_SET_TEXT(options, key, text) \
  do { \
    ScrStr *scr_intl_text = scr_str_new((text), strlen(text)); \
    scr_dyn_obj_set((options), (key), sizeof(key) - 1, scr_dyn_new_str(scr_intl_text)); \
    scr_str_release(scr_intl_text); \
  } while (0)

/** `resolvedOptions()`: the settings the formatter was built with, in the
 * order ECMA-402 reports them. Every value is one the constructor resolved
 * (the same value serialized into the ICU skeleton), so nothing is guessed
 * from the formatter's output. */
static ScrDyn *scr_intl_number_format_resolved(const ScrIntlNumberFormat *format) {
  static const char *const STYLES[] = { "decimal", "percent", "currency", "unit" };
  static const char *const CURRENCY_DISPLAYS[] = { "code", "symbol", "narrowSymbol", "name" };
  static const char *const CURRENCY_SIGNS[] = { "standard", "accounting" };
  static const char *const UNIT_DISPLAYS[] = { "short", "narrow", "long" };
  static const char *const NOTATIONS[] = { "standard", "scientific", "engineering", "compact" };
  static const char *const COMPACT_DISPLAYS[] = { "short", "long" };
  static const char *const SIGN_DISPLAYS[] = { "auto", "never", "always", "exceptZero", "negative" };
  static const char *const ROUNDING_MODES[] = { "ceil",      "floor",     "expand",    "trunc",   "halfCeil",
                                                "halfFloor", "halfExpand", "halfTrunc", "halfEven" };
  static const char *const ROUNDING_PRIORITIES[] = { "auto", "morePrecision", "lessPrecision" };
  static const char *const TRAILING_ZEROS[] = { "auto", "stripIfInteger" };
  ScrDyn *options = scr_dyn_new_obj();
  SCR_INTL_SET_TEXT(options, "locale", format->locale);
  SCR_INTL_SET_TEXT(options, "numberingSystem", format->numbering);
  SCR_INTL_SET_TEXT(options, "style", STYLES[format->style]);
  if (format->style == SCR_NF_CURRENCY) {
    ScrStr *code = scr_str_new(format->currency, 3);
    scr_dyn_obj_set(options, "currency", sizeof "currency" - 1, scr_dyn_new_str(code));
    scr_str_release(code);
    SCR_INTL_SET_TEXT(options, "currencyDisplay", CURRENCY_DISPLAYS[format->currencyDisplay]);
    SCR_INTL_SET_TEXT(options, "currencySign", CURRENCY_SIGNS[format->currencySign]);
  }
  if (format->style == SCR_NF_UNIT) {
    SCR_INTL_SET_TEXT(options, "unit", format->unit);
    SCR_INTL_SET_TEXT(options, "unitDisplay", UNIT_DISPLAYS[format->unitDisplay]);
  }
  scr_dyn_obj_set(options, "minimumIntegerDigits", sizeof "minimumIntegerDigits" - 1,
                  scr_dyn_new_num(format->mnid));
  if (format->rounding == SCR_NF_ROUND_FRACTION || format->rounding == SCR_NF_ROUND_MORE ||
      format->rounding == SCR_NF_ROUND_LESS) {
    scr_dyn_obj_set(options, "minimumFractionDigits", sizeof "minimumFractionDigits" - 1,
                    scr_dyn_new_num(format->mnfd));
    scr_dyn_obj_set(options, "maximumFractionDigits", sizeof "maximumFractionDigits" - 1,
                    scr_dyn_new_num(format->mxfd));
  }
  if (format->rounding != SCR_NF_ROUND_FRACTION) {
    scr_dyn_obj_set(options, "minimumSignificantDigits", sizeof "minimumSignificantDigits" - 1,
                    scr_dyn_new_num(format->mnsd));
    scr_dyn_obj_set(options, "maximumSignificantDigits", sizeof "maximumSignificantDigits" - 1,
                    scr_dyn_new_num(format->mxsd));
  }
  if (format->grouping == 3) {
    scr_dyn_obj_set(options, "useGrouping", sizeof "useGrouping" - 1, scr_dyn_new_bool(false));
  } else {
    SCR_INTL_SET_TEXT(options, "useGrouping",
                      format->grouping == 1 ? "min2" : format->grouping == 2 ? "always" : "auto");
  }
  SCR_INTL_SET_TEXT(options, "notation", NOTATIONS[format->notation]);
  if (format->notation == SCR_NF_COMPACT)
    SCR_INTL_SET_TEXT(options, "compactDisplay", COMPACT_DISPLAYS[format->compactDisplay]);
  SCR_INTL_SET_TEXT(options, "signDisplay", SIGN_DISPLAYS[format->signDisplay]);
  scr_dyn_obj_set(options, "roundingIncrement", sizeof "roundingIncrement" - 1,
                  scr_dyn_new_num(format->increment));
  SCR_INTL_SET_TEXT(options, "roundingMode", ROUNDING_MODES[format->roundingMode]);
  /* The compact notation's default multi-rounding is morePrecision, which
   * ECMA-402 reports even though no option named it. */
  SCR_INTL_SET_TEXT(options, "roundingPriority",
                    format->roundingPriority == 0 && format->rounding == SCR_NF_ROUND_MORE
                      ? "morePrecision"
                      : ROUNDING_PRIORITIES[format->roundingPriority]);
  SCR_INTL_SET_TEXT(options, "trailingZeroDisplay", TRAILING_ZEROS[format->trailingZero]);
  return options;
}

/** One ECMA-402 formatToParts part: `{ type, value }`, the value being the
 * formatted text from `start` to `end` (UTF-16 code units). */
static ScrDyn *scr_intl_part_object(const char *type, const UChar *text, int32_t start, int32_t end) {
  ScrDyn *part = scr_dyn_new_obj();
  ScrStr *name = scr_str_new(type, strlen(type));
  scr_dyn_obj_set(part, "type", 4, scr_dyn_new_str(name));
  scr_str_release(name);
  ScrStr *value = scr_intl_from_utf16(text + start, end - start);
  if (value != NULL) {
    scr_dyn_obj_set(part, "value", 5, scr_dyn_new_str(value));
    scr_str_release(value);
  }
  return part;
}

/** The ECMA-402 part type of an ICU number field. NULL for a field whose
 * text the caller answers as a literal. */
static const char *scr_intl_number_part_type(int32_t field, const UChar *text, int32_t begin,
                                             int32_t end, bool unitStyle) {
  switch (field) {
  case UNUM_INTEGER_FIELD: return "integer";
  case UNUM_FRACTION_FIELD: return "fraction";
  case UNUM_DECIMAL_SEPARATOR_FIELD: return "decimal";
  case UNUM_GROUPING_SEPARATOR_FIELD: return "group";
  case UNUM_CURRENCY_FIELD: return "currency";
  /* Node's unit style reports the percent sign as the unit it is; the
   * percent style reports a percentSign. */
  case UNUM_PERCENT_FIELD: return unitStyle ? "unit" : "percentSign";
  case UNUM_PERMILL_FIELD: return "permille";
  case UNUM_SIGN_FIELD: return end > begin && text[begin] == '+' ? "plusSign" : "minusSign";
  case UNUM_EXPONENT_SYMBOL_FIELD: return "exponentSeparator";
  case UNUM_EXPONENT_FIELD: return "exponentInteger";
  case UNUM_EXPONENT_SIGN_FIELD:
    return end > begin && text[begin] == '+' ? "exponentPlusSign" : "exponentMinusSign";
  case UNUM_MEASURE_UNIT_FIELD: return "unit";
  case UNUM_COMPACT_FIELD: return "compact";
  case UNUM_APPROXIMATELY_SIGN_FIELD: return "approximatelySign";
  default: return NULL;
  }
}

/* --- ranges: NumberFormat.formatRange and DateTimeFormat.formatRange --- */

/** One field position of a formatted range. */
typedef struct {
  int32_t category, field, start, limit;
} ScrIntlRangeField;

/** A formatted range's field positions and the two ranges they may sit in
 * (the span markers ICU reports: field 0 for the start value, field 1 for
 * the end value). Positions inside a span are startRange/endRange; the rest
 * are shared. */
typedef struct {
  ScrIntlRangeField fields[64];
  int32_t count;
  bool truncated;
  int32_t spanStart[2], spanEnd[2];
  bool hasSpan[2];
} ScrIntlRangeFields;

static const char *scr_intl_date_part_type(int32_t field);

static void scr_intl_range_fields_collect(const UFormattedValue *value, int32_t spanCategory,
                                          ScrIntlRangeFields *out) {
  UErrorCode status = U_ZERO_ERROR;
  out->count = 0;
  out->truncated = false;
  out->hasSpan[0] = out->hasSpan[1] = false;
  out->spanStart[0] = out->spanEnd[0] = out->spanStart[1] = out->spanEnd[1] = 0;
  UConstrainedFieldPosition *marker = ucfpos_open(&status);
  if (U_SUCCESS(status) && marker != NULL) {
    ucfpos_constrainCategory(marker, spanCategory, &status);
    while (U_SUCCESS(status) && ufmtval_nextPosition(value, marker, &status)) {
      int32_t field = ucfpos_getField(marker, &status);
      int32_t start = 0, limit = 0;
      ucfpos_getIndexes(marker, &start, &limit, &status);
      if (U_FAILURE(status)) break;
      if (field == 0 || field == 1) {
        out->spanStart[field] = start;
        out->spanEnd[field] = limit;
        out->hasSpan[field] = true;
      }
    }
    ucfpos_close(marker);
  }
  status = U_ZERO_ERROR;
  UConstrainedFieldPosition *pos = ucfpos_open(&status);
  if (U_FAILURE(status) || pos == NULL) return;
  while (ufmtval_nextPosition(value, pos, &status)) {
    int32_t category = ucfpos_getCategory(pos, &status);
    int32_t field = ucfpos_getField(pos, &status);
    int32_t start = 0, limit = 0;
    ucfpos_getIndexes(pos, &start, &limit, &status);
    if (U_FAILURE(status)) break;
    // The span markers themselves are not parts.
    if (category == spanCategory && (field == 0 || field == 1) && out->hasSpan[field] &&
        start == out->spanStart[field] && limit == out->spanEnd[field])
      continue;
    if (out->count >= (int32_t)(sizeof out->fields / sizeof *out->fields)) {
      out->truncated = true;
      break;
    }
    out->fields[out->count].category = category;
    out->fields[out->count].field = field;
    out->fields[out->count].start = start;
    out->fields[out->count].limit = limit;
    out->count++;
  }
  ucfpos_close(pos);
}

static const char *scr_intl_range_source(const ScrIntlRangeFields *fields, int32_t start, int32_t limit) {
  if (fields->hasSpan[0] && start >= fields->spanStart[0] && limit <= fields->spanEnd[0])
    return "startRange";
  if (fields->hasSpan[1] && start >= fields->spanStart[1] && limit <= fields->spanEnd[1])
    return "endRange";
  return "shared";
}

/** A `{ type, value, source }` part. */
static ScrDyn *scr_intl_range_part(const char *type, const char *source, const UChar *text,
                                   int32_t start, int32_t end) {
  ScrDyn *part = scr_intl_part_object(type, text, start, end);
  ScrStr *name = scr_str_new(source, strlen(source));
  scr_dyn_obj_set(part, "source", 6, scr_dyn_new_str(name));
  scr_str_release(name);
  return part;
}

/** Emits the text between fields: an integer inside a number span's integer
 * region (the digits ICU reports only as one field over the whole value),
 * a literal elsewhere. */
static void scr_intl_range_emit(ScrDyn *parts, const UChar *text, const ScrIntlRangeFields *fields,
                                bool numbers, const int32_t *regionStart, const int32_t *regionEnd,
                                const bool *hasRegion, int32_t from, int32_t to) {
  int32_t at = from;
  while (at < to) {
    bool inRegion = false;
    int32_t next = to;
    for (int32_t s = 0; s < 6; s++) {
      if (!hasRegion[s]) continue;
      if (at >= regionStart[s] && at < regionEnd[s]) {
        inRegion = true;
        if (regionEnd[s] < next) next = regionEnd[s];
      } else if (at < regionStart[s] && regionStart[s] < next) {
        next = regionStart[s];
      }
    }
    if (next <= at) next = at + 1;
    const char *type = numbers && inRegion ? "integer" : "literal";
    scr_dyn_arr_push(parts,
                     scr_intl_range_part(type, scr_intl_range_source(fields, at, next), text, at, next));
    at = next;
  }
}

/** The parts of a formatted range: each field with its span source, and the
 * literal/integer runs between them. */
static ScrDyn *scr_intl_range_parts(const ScrIntlRangeFields *fields, const UChar *text, int32_t len,
                                    bool numbers, bool unitStyle) {
  /* ICU reports a number's digits as one integer field over the whole value,
   * with the grouping separators nested inside it. The digits are emitted
   * from the text around those nested fields instead, so each run of digits
   * is its own integer part (Node's order). */
  int32_t regionStart[6] = { 0, 0, 0, 0, 0, 0 };
  int32_t regionEnd[6] = { 0, 0, 0, 0, 0, 0 };
  bool hasRegion[6] = { false, false, false, false, false, false };
  int32_t regions = 0;
  bool dropped[64] = { false };
  if (numbers) {
    for (int32_t i = 0; i < fields->count; i++) {
      if (fields->fields[i].field != UNUM_INTEGER_FIELD) continue;
      bool contains = false;
      for (int32_t j = 0; j < fields->count; j++) {
        if (j == i) continue;
        if (fields->fields[j].start >= fields->fields[i].start &&
            fields->fields[j].limit <= fields->fields[i].limit && fields->fields[j].start > fields->fields[i].start)
          contains = true;
      }
      if (!contains) continue;
      dropped[i] = true;
      if (regions < (int32_t)(sizeof regionStart / sizeof *regionStart)) {
        regionStart[regions] = fields->fields[i].start;
        regionEnd[regions] = fields->fields[i].limit;
        hasRegion[regions] = true;
        regions++;
      }
    }
  }
  /* The parts follow the text: sort the fields by start. */
  int32_t order[64];
  for (int32_t i = 0; i < fields->count; i++) order[i] = i;
  for (int32_t i = 1; i < fields->count; i++) {
    int32_t at = i;
    while (at > 0 && fields->fields[order[at - 1]].start > fields->fields[order[at]].start) {
      int32_t swap = order[at - 1];
      order[at - 1] = order[at];
      order[at] = swap;
      at--;
    }
  }
  ScrDyn *parts = scr_dyn_new_arr();
  int32_t position = 0;
  for (int32_t k = 0; k < fields->count; k++) {
    int32_t i = order[k];
    if (dropped[i]) continue;
    const ScrIntlRangeField *field = &fields->fields[i];
    if (field->start > position)
      scr_intl_range_emit(parts, text, fields, numbers, regionStart, regionEnd, hasRegion, position,
                          field->start);
    const char *type =
      numbers ? scr_intl_number_part_type(field->field, text, field->start, field->limit, unitStyle)
              : scr_intl_date_part_type(field->field);
    scr_dyn_arr_push(parts, scr_intl_range_part(type != NULL ? type : "literal",
                                                scr_intl_range_source(fields, field->start,
                                                                      field->limit),
                                                text, field->start, field->limit));
    if (field->limit > position) position = field->limit;
  }
  if (position < len)
    scr_intl_range_emit(parts, text, fields, numbers, regionStart, regionEnd, hasRegion, position, len);
  return parts;
}

/** `nf.formatToParts(x)`: the formatted text split at the field positions
 * ICU reports, with the literal runs between them. NaN is one `nan` part
 * and an infinity its sign/currency fields plus an `infinity` part, as
 * Node answers them. */
static ScrDyn *scr_intl_number_format_parts(ScrIntlNumberFormat *format, const ScrDyn *arg) {
  if (arg->kind != SCR_DYN_NUM && arg->kind != SCR_DYN_UNDEF) {
    scr_intl_refuse("Intl.NumberFormat.prototype.formatToParts of a value that is not a number");
    return NULL;
  }
  double x = arg->kind == SCR_DYN_NUM ? arg->v.num : NAN;
  UErrorCode status = U_ZERO_ERROR;
  UFormattedNumber *formatted = unumf_openResult(&status);
  if (U_FAILURE(status) || formatted == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  unumf_formatDouble(format->formatter, isnan(x) ? fabs(x) : x, formatted, &status);
  const UFormattedValue *value = NULL;
  int32_t len = 0;
  const UChar *text = NULL;
  if (U_SUCCESS(status)) value = unumf_resultAsValue(formatted, &status);
  if (U_SUCCESS(status) && value != NULL) text = ufmtval_getString(value, &len, &status);
  if (U_FAILURE(status) || text == NULL) {
    unumf_closeResult(formatted);
    scr_intl_no_data();
    return NULL;
  }
  UFieldPositionIterator *iter = ufieldpositer_open(&status);
  if (U_FAILURE(status) || iter == NULL) {
    unumf_closeResult(formatted);
    scr_intl_no_data();
    return NULL;
  }
  unumf_resultGetAllFieldPositions(formatted, iter, &status);
  int32_t capacity = 16, count = 0;
  int32_t *fields = malloc((size_t)capacity * sizeof *fields);
  int32_t *begins = malloc((size_t)capacity * sizeof *begins);
  int32_t *ends = malloc((size_t)capacity * sizeof *ends);
  if (fields == NULL || begins == NULL || ends == NULL) {
    free(fields);
    free(begins);
    free(ends);
    ufieldpositer_close(iter);
    unumf_closeResult(formatted);
    scr_trap("scriptc: out of memory\n");
  }
  for (;;) {
    int32_t begin = 0, end = 0;
    int32_t field = ufieldpositer_next(iter, &begin, &end);
    if (field < 0) break;
    if (count == capacity) {
      capacity *= 2;
      fields = realloc(fields, (size_t)capacity * sizeof *fields);
      begins = realloc(begins, (size_t)capacity * sizeof *begins);
      ends = realloc(ends, (size_t)capacity * sizeof *ends);
      if (fields == NULL || begins == NULL || ends == NULL) scr_trap("scriptc: out of memory\n");
    }
    // Insertion sort by start so the parts follow the text order.
    int32_t at = count++;
    while (at > 0 && begins[at - 1] > begin) {
      fields[at] = fields[at - 1];
      begins[at] = begins[at - 1];
      ends[at] = ends[at - 1];
      at--;
    }
    fields[at] = field;
    begins[at] = begin;
    ends[at] = end;
  }
  ufieldpositer_close(iter);
  // The result owns the formatted text the parts slice; it stays open until
  // every part has copied its range.
  ScrDyn *parts = scr_dyn_new_arr();
  bool infinite = isinf(x);
  int32_t position = 0;
  for (int32_t i = 0; i < count; i++) {
    if (begins[i] < 0 || begins[i] < position) continue;  // nested, already emitted
    // NaN and the infinities: the digit field IS the nan/infinity part and
    // everything else (currency, percent, sign) keeps its own type.
    if (isnan(x) || infinite) {
      if (begins[i] > position)
        scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, begins[i]));
      const char *type = fields[i] == UNUM_INTEGER_FIELD
                           ? (isnan(x) ? "nan" : "infinity")
                           : scr_intl_number_part_type(fields[i], text, begins[i], ends[i],
                                                       format->style == SCR_NF_UNIT);
      scr_dyn_arr_push(parts,
                       scr_intl_part_object(type != NULL ? type : "literal", text, begins[i], ends[i]));
      if (ends[i] > position) position = ends[i];
      continue;
    }
    // ICU's integer field spans the grouping separators inside it; ECMA-402
    // (and Node) split it at each of them, so the group parts stand alone.
    if (fields[i] == UNUM_INTEGER_FIELD) {
      if (begins[i] > position)
        scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, begins[i]));
      int32_t at = begins[i];
      for (int32_t j = i + 1; j < count; j++) {
        if (begins[j] < at || begins[j] >= ends[i]) continue;
        if (fields[j] != UNUM_GROUPING_SEPARATOR_FIELD) continue;
        if (begins[j] > at)
          scr_dyn_arr_push(parts, scr_intl_part_object("integer", text, at, begins[j]));
        scr_dyn_arr_push(parts, scr_intl_part_object("group", text, begins[j], ends[j]));
        at = ends[j];
        begins[j] = -1;
      }
      if (at < ends[i]) scr_dyn_arr_push(parts, scr_intl_part_object("integer", text, at, ends[i]));
      position = ends[i];
      continue;
    }
    if (begins[i] > position)
      scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, begins[i]));
    const char *type =
      scr_intl_number_part_type(fields[i], text, begins[i], ends[i], format->style == SCR_NF_UNIT);
    scr_dyn_arr_push(parts,
                     scr_intl_part_object(type != NULL ? type : "literal", text, begins[i], ends[i]));
    if (ends[i] > position) position = ends[i];
  }
  if (position < len)
    scr_dyn_arr_push(parts,
                     scr_intl_part_object(infinite ? "infinity" : "literal", text, position, len));
  unumf_closeResult(formatted);
  free(fields);
  free(begins);
  free(ends);
  return parts;
}

/** One formatRange argument as a number: ToNumber (strings convert), with
 * Node's RangeError for NaN and TypeError for undefined. */
static bool scr_intl_range_number(const ScrDyn *arg, const char *which, double *out) {
  if (arg->kind == SCR_DYN_NUM) {
    *out = arg->v.num;
    if (isnan(*out)) {
      char message[64];
      int length = snprintf(message, sizeof message, "Invalid %s : NaN", which);
      scr_throw_error(SCR_ERR_RANGE, scr_str_new(message, (size_t)length));
      return false;
    }
    return true;
  }
  if (arg->kind == SCR_DYN_UNDEF) {
    char message[64];
    int length = snprintf(message, sizeof message, "Invalid %s : undefined", which);
    scr_throw_error(SCR_ERR_TYPE, scr_str_new(message, (size_t)length));
    return false;
  }
  if (!scr_dyn_number_coerce_js(arg, out)) return false;
  if (isnan(*out)) {
    char message[64];
    int length = snprintf(message, sizeof message, "Invalid %s : NaN", which);
    scr_throw_error(SCR_ERR_RANGE, scr_str_new(message, (size_t)length));
    return false;
  }
  return true;
}

static UNumberRangeFormatter *scr_intl_number_format_range_formatter(ScrIntlNumberFormat *format) {
  if (format->range != NULL) return format->range;
  UErrorCode status = U_ZERO_ERROR;
  if (format->skeletonLength > 0) {
    format->range = unumrf_openForSkeletonWithCollapseAndIdentityFallback(
      format->skeleton, format->skeletonLength, UNUM_RANGE_COLLAPSE_AUTO,
      UNUM_IDENTITY_FALLBACK_APPROXIMATELY, format->locale, NULL, &status);
  }
  if (U_FAILURE(status) || format->range == NULL) {
    format->range = NULL;
    scr_intl_no_data();
    return NULL;
  }
  return format->range;
}

/** Formats the range; NULL with the exception pending on failure. */
static UFormattedNumberRange *scr_intl_number_format_range_run(ScrIntlNumberFormat *format, double a,
                                                               double b) {
  UNumberRangeFormatter *range = scr_intl_number_format_range_formatter(format);
  if (range == NULL) return NULL;
  UErrorCode status = U_ZERO_ERROR;
  UFormattedNumberRange *result = unumrf_openResult(&status);
  if (U_FAILURE(status) || result == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  unumrf_formatDoubleRange(range, a, b, result, &status);
  if (U_FAILURE(status)) {
    unumrf_closeResult(result);
    scr_intl_no_data();
    return NULL;
  }
  return result;
}

/** `nf.formatRange(a, b)`: the range text, boxed. */
static ScrDyn *scr_intl_number_format_range_text(ScrIntlNumberFormat *format, const ScrDyn *first,
                                                  const ScrDyn *second) {
  double a, b;
  if (!scr_intl_range_number(first, "start", &a)) return NULL;
  if (!scr_intl_range_number(second, "end", &b)) return NULL;
  UFormattedNumberRange *result = scr_intl_number_format_range_run(format, a, b);
  if (result == NULL) return NULL;
  UErrorCode status = U_ZERO_ERROR;
  const UFormattedValue *value = unumrf_resultAsValue(result, &status);
  int32_t len = 0;
  const UChar *text = value == NULL ? NULL : ufmtval_getString(value, &len, &status);
  ScrStr *answer = text == NULL ? NULL : scr_intl_from_utf16(text, len);
  unumrf_closeResult(result);
  if (answer == NULL) return NULL;
  ScrDyn *boxed = scr_dyn_new_str(answer);
  scr_str_release(answer);
  return boxed;
}

/** `nf.formatRangeToParts(a, b)`: the range's parts. */
static ScrDyn *scr_intl_number_format_range_to_parts(ScrIntlNumberFormat *format,
                                                      const ScrDyn *first, const ScrDyn *second) {
  double a, b;
  if (!scr_intl_range_number(first, "start", &a)) return NULL;
  if (!scr_intl_range_number(second, "end", &b)) return NULL;
  UFormattedNumberRange *result = scr_intl_number_format_range_run(format, a, b);
  if (result == NULL) return NULL;
  UErrorCode status = U_ZERO_ERROR;
  const UFormattedValue *value = unumrf_resultAsValue(result, &status);
  int32_t len = 0;
  const UChar *text = value == NULL ? NULL : ufmtval_getString(value, &len, &status);
  if (text == NULL) {
    unumrf_closeResult(result);
    scr_intl_no_data();
    return NULL;
  }
  ScrIntlRangeFields fields;
  scr_intl_range_fields_collect(value, UFIELD_CATEGORY_NUMBER_RANGE_SPAN, &fields);
  ScrDyn *parts = scr_intl_range_parts(&fields, text, len, true, format->style == SCR_NF_UNIT);
  unumrf_closeResult(result);
  return parts;
}

/** The members a checked-dynamic use of a formatter reaches: `format`; the
 * other methods are refused. */
static ScrDyn *scr_intl_number_format_invoke(void *ptr, ScrDyn *self, const char *method,
                                             ScrDyn *const *args, size_t argc, const char *what) {
  (void)self;
  ScrIntlNumberFormat *format = ptr;
  if (strcmp(method, "format") == 0) {
    ScrStr *text = scr_intl_number_format_value(format, argc ? args[0] : scr_dyn_undefined());
    if (text == NULL) return NULL;
    ScrDyn *boxed = scr_dyn_new_str(text);
    scr_str_release(text);
    return boxed;
  }
  if (strcmp(method, "resolvedOptions") == 0) return scr_intl_number_format_resolved(format);
  if (strcmp(method, "formatToParts") == 0)
    return scr_intl_number_format_parts(format, argc ? args[0] : scr_dyn_undefined());
  if (strcmp(method, "formatRange") == 0)
    return scr_intl_number_format_range_text(format, argc ? args[0] : scr_dyn_undefined(),
                                              argc > 1 ? args[1] : scr_dyn_undefined());
  if (strcmp(method, "formatRangeToParts") == 0)
    return scr_intl_number_format_range_to_parts(format, argc ? args[0] : scr_dyn_undefined(),
                                                  argc > 1 ? args[1] : scr_dyn_undefined());
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, what);
  scr_jb_puts(&message, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
  return NULL;
}

/** A formatter's methods as values (`const f = nf.format`) have no
 * representation: reading one is refused rather than answered undefined. */
static ScrDyn *scr_intl_format_get(void *ptr, const char *key, size_t len) {
  (void)ptr;
  static const char *const METHODS[] = { "format", "formatToParts", "formatRange",
                                         "formatRangeToParts", "resolvedOptions" };
  for (size_t i = 0; i < sizeof METHODS / sizeof *METHODS; i++) {
    if (strlen(METHODS[i]) == len && memcmp(key, METHODS[i], len) == 0) {
      scr_intl_refuse("a stored Intl formatter method");
      return NULL;
    }
  }
  return NULL;
}

static bool scr_intl_format_set(void *ptr, const char *key, size_t len, const ScrDyn *value) {
  (void)ptr;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

static void scr_intl_number_format_ops_install(void) {
  static const ScrDynHandleOps ops = {
    .cls = "NumberFormat",
    .retain = scr_intl_number_format_retain,
    .release = scr_intl_number_format_release,
    .invoke = scr_intl_number_format_invoke,
    .get = scr_intl_format_get,
    .set = scr_intl_format_set,
  };
  scr_dyn_handle_install(SCR_DYNH_INTL_NUMBER_FORMAT, &ops);
}

ScrDyn *scr_intl_number_format_new(ScrStr *locale, ScrDyn *options) {
  ScrIntlNumberFormat *format = scr_intl_number_format_resolve(locale, options, "Intl.NumberFormat");
  if (format == NULL) return NULL;
  scr_intl_number_format_ops_install();
  ScrDyn *boxed = scr_dyn_new_handle(format, SCR_DYNH_INTL_NUMBER_FORMAT);
  scr_intl_number_format_release(format);
  return boxed;
}

ScrStr *scr_intl_number_format_format(ScrDyn *format, double x) {
  ScrIntlNumberFormat *value = scr_intl_number_format_of(format);
  return value == NULL ? NULL : scr_intl_number_format_run(value, x);
}

ScrStr *scr_intl_number_format_format_dyn(ScrDyn *format, ScrDyn *value) {
  ScrIntlNumberFormat *formatter = scr_intl_number_format_of(format);
  return formatter == NULL ? NULL : scr_intl_number_format_value(formatter, value);
}

ScrStr *scr_intl_number_to_locale_string(double x, ScrStr *locale, ScrDyn *options) {
  ScrIntlNumberFormat *format =
    scr_intl_number_format_resolve(locale, options, "Number.prototype.toLocaleString");
  if (format == NULL) return NULL;
  ScrStr *text = scr_intl_number_format_run(format, x);
  scr_intl_number_format_release(format);
  return text;
}

/* ── Intl.DateTimeFormat ──────────────────────────────────────────────
 * The options resolve by ECMA-402's steps into what V8 hands ICU: a
 * skeleton of the requested components (the defaults when none of the
 * required kind is given), the locale's best pattern for it with the hour
 * field's length kept, the hour letters replaced by the resolved hour
 * cycle's, and the time zone. */

typedef struct {
  size_t rc;
  UDateFormat *format;
  /* formatRange's interval formatter, built from the pattern's skeleton on
   * first use, and the locale and zone it needs. */
  UDateIntervalFormat *range;
  char locale[ULOC_FULLNAME_CAPACITY];
  UChar zone[64];
  int32_t zoneLength;
} ScrIntlDateTimeFormat;

static void *scr_intl_date_time_format_retain(void *ptr) {
  ScrIntlDateTimeFormat *value = ptr;
  value->rc++;
  return value;
}

/** Closes the ICU formatter(s) and frees the node. The collector's free and
 * the reference-counted path both end here; scr_cyc_free reports the free to
 * weak collections keyed by this formatter. */
static void scr_intl_date_time_format_gcfree(void *ptr) {
  ScrIntlDateTimeFormat *value = ptr;
  if (value->range != NULL) udtitvfmt_close(value->range);
  if (value->format != NULL) udat_close(value->format);
  scr_cyc_free(value);
}

/** The formatter is a collector node with no ScrDyn children: a pass never
 * frees it, but a WeakMap entry whose value names its formatter key can only
 * be judged and reclaimed when the key carries a header the analysis can
 * color. */
static ScrCycType scr_intl_date_time_format_cyc_type = {
    &scr_cyc_no_children, &scr_intl_date_time_format_gcfree, SCR_CYC_KIND_NONE, 0};

static void scr_intl_date_time_format_release(void *ptr) {
  ScrIntlDateTimeFormat *value = ptr;
  if (--value->rc != 0) {
    scr_cyc_released(value);
    return;
  }
  scr_cyc_dead(value);
  scr_rc_destroy(value, scr_intl_date_time_format_gcfree);
}

static char scr_intl_ascii_upper(char c) {
  return (char)(c >= 'a' && c <= 'z' ? c - 32 : c);
}

static bool scr_intl_ascii_equal_fold(const char *a, size_t alen, const UChar *b, int32_t blen) {
  if ((size_t)blen != alen) return false;
  for (size_t i = 0; i < alen; i++) {
    if (b[i] > 0x7f || scr_intl_ascii_upper(a[i]) != scr_intl_ascii_upper((char)b[i])) return false;
  }
  return true;
}

/** Whether a timeZone identifier is one of the tzdata POSIX zone ids that
 * Node formats with a localized GMT offset instead of a name, compared
 * without regard to ASCII case when asked. */
static bool scr_intl_posix_zone_id(const UChar *id, int32_t len, bool fold) {
  static const char *const IDS[] = { "CST6CDT", "EST5EDT", "MST7MDT", "PST8PDT" };
  for (size_t i = 0; i < 4; i++) {
    size_t n = strlen(IDS[i]);
    bool same = (size_t)len == n;
    for (size_t k = 0; same && k < n; k++) {
      UChar c = id[k];
      if (fold && c < 0x80) c = (UChar)scr_intl_ascii_upper((char)c);
      same = c == (UChar)IDS[i][k];
    }
    if (same) return true;
  }
  return false;
}

/** The ICU time zone for a timeZone option: a zone identifier ICU knows,
 * matched without regard to ASCII case (IANA names are case-insensitive),
 * with the UTC names as V8 folds them, or an offset ("+05:30", "-0800",
 * "+03"). False for anything else, which is the RangeError. */
static bool scr_intl_time_zone(const ScrStr *text, UChar *out, int32_t capacity, int32_t *outLen) {
  const char *data = text->data;
  size_t len = text->len;
  static const char *const UTC[] = { "UTC", "GMT", "ETC/UTC", "ETC/GMT" };
  for (size_t i = 0; i < 4; i++) {
    size_t n = strlen(UTC[i]);
    bool same = len == n;
    for (size_t at = 0; same && at < n; at++) same = scr_intl_ascii_upper(data[at]) == UTC[i][at];
    if (same) {
      u_charsToUChars("UTC", out, 4);
      *outLen = 3;
      return true;
    }
  }
  if ((len == 3 || len == 5 || len == 6) && (data[0] == '+' || data[0] == '-')) {
    const char *minutes = len == 6 ? data + 4 : data + 3;
    bool digits = data[1] >= '0' && data[1] <= '9' && data[2] >= '0' && data[2] <= '9' &&
                  (len != 6 || data[3] == ':') &&
                  (len == 3 ||
                   (minutes[0] >= '0' && minutes[0] <= '9' && minutes[1] >= '0' && minutes[1] <= '9'));
    if (digits) {
      int hour = (data[1] - '0') * 10 + (data[2] - '0');
      int minute = len == 3 ? 0 : (minutes[0] - '0') * 10 + (minutes[1] - '0');
      if (hour > 23 || minute > 59) return false;
      char id[16];
      int n = snprintf(id, sizeof id, "GMT%c%02d:%02d", data[0], hour, minute);
      u_charsToUChars(id, out, n + 1);
      *outLen = n;
      return true;
    }
    return false;
  }
  UErrorCode status = U_ZERO_ERROR;
  UEnumeration *zones = ucal_openTimeZones(&status);
  if (U_FAILURE(status) || zones == NULL) return false;
  bool found = false;
  for (;;) {
    int32_t idLen = 0;
    const UChar *id = uenum_unext(zones, &idLen, &status);
    if (U_FAILURE(status) || id == NULL) break;
    if (scr_intl_ascii_equal_fold(data, len, id, idLen) && idLen < capacity) {
      u_memcpy(out, id, idLen);
      out[idLen] = 0;
      *outLen = idLen;
      found = true;
      break;
    }
  }
  uenum_close(zones);
  return found;
}

enum { SCR_HC_H11, SCR_HC_H12, SCR_HC_H23, SCR_HC_H24, SCR_HC_NONE };

/** The pattern with its hour letters replaced by the cycle's, outside
 * quoted text; an hour that follows a day directly gets a space, as in V8.
 * Rewrites `pattern` (capacity `capacity`) and returns its new length. */
static int32_t scr_intl_replace_hour_letters(UChar *pattern, int32_t len, int32_t capacity, int hc) {
  static const UChar LETTER[] = { 'K', 'h', 'H', 'k' };
  UChar replaced[256];
  int32_t at = 0;
  bool quoted = false;
  UChar last = 0;
  for (int32_t i = 0; i < len && at < (int32_t)(sizeof replaced / sizeof *replaced) - 2; i++) {
    UChar c = pattern[i];
    if (c == '\'') {
      quoted = !quoted;
      replaced[at++] = c;
    } else if (c == 'H' || c == 'h' || c == 'K' || c == 'k') {
      if (!quoted && last == 'd') replaced[at++] = ' ';
      replaced[at++] = quoted ? c : LETTER[hc];
    } else {
      replaced[at++] = c;
    }
    last = c;
  }
  if (at > capacity) at = capacity;
  u_memcpy(pattern, replaced, at);
  return at;
}

enum { SCR_DTF_REQUIRE_DATE, SCR_DTF_REQUIRE_TIME, SCR_DTF_REQUIRE_ANY };
enum { SCR_DTF_DEFAULT_DATE, SCR_DTF_DEFAULT_TIME, SCR_DTF_DEFAULT_ALL };

/** One row of the components table: the option, its values, and the
 * skeleton letters of each value. */
typedef struct {
  const char *name;
  const char *const *values;
  const char *const *letters;
  size_t count;
} ScrIntlDateComponent;

/** The formatter of `new Intl.DateTimeFormat(locale, options)`, and of the
 * toLocale*String methods with their required and default components.
 * `method` names the caller in error messages. NULL with the exception
 * pending. */
static ScrIntlDateTimeFormat *scr_intl_date_time_format_resolve(const ScrStr *locale, ScrDyn *optionsValue,
                                                                int required, int defaults,
                                                                const char *method) {
  char icuLocale[ULOC_FULLNAME_CAPACITY];
  if (!scr_intl_locale_of(locale, icuLocale, sizeof icuLocale)) return NULL;
  ScrIntlOptions options;
  if (!scr_intl_options(optionsValue, method, &options)) return NULL;

  static const char *const MATCHERS[] = { "lookup", "best fit" };
  if (scr_intl_choice_option(&options, "localeMatcher", MATCHERS, 2, 1) < 0) return NULL;
  /* A calendar or a numbering system other than the locale's own selects
   * data this formatter does not model: malformed is V8's RangeError,
   * anything else is refused. */
  static const char *const EXTENSIONS[] = { "calendar", "numberingSystem" };
  for (size_t i = 0; i < 2; i++) {
    ScrStr *text;
    int got = scr_intl_string_option(&options, EXTENSIONS[i], NULL, 0, &text);
    if (got < 0) return NULL;
    if (got == 0) continue;
    bool wellFormed = scr_intl_is_unicode_type(text);
    if (!wellFormed) {
      ScrJsonBuf message;
      scr_jb_init(&message);
      scr_jb_puts(&message, "Invalid ");
      scr_jb_puts(&message, EXTENSIONS[i]);
      scr_jb_puts(&message, " : ");
      scr_jb_put_str(&message, text);
      scr_str_release(text);
      scr_throw_error(SCR_ERR_RANGE, scr_jb_finish(&message));
      return NULL;
    }
    scr_str_release(text);
    scr_intl_refuse(i == 0 ? "the Intl.DateTimeFormat option 'calendar'"
                           : "the Intl.DateTimeFormat option 'numberingSystem'");
    return NULL;
  }
  bool hour12 = false;
  int hasHour12 = scr_intl_boolean_option(&options, "hour12", &hour12);
  if (hasHour12 < 0) return NULL;
  static const char *const HOUR_CYCLES[] = { "h11", "h12", "h23", "h24" };
  int hourCycle = scr_intl_choice_option(&options, "hourCycle", HOUR_CYCLES, 4, SCR_HC_NONE);
  if (hourCycle < 0) return NULL;

  /* The zone: the host's when the option is undefined. */
  UChar zone[64];
  int32_t zoneLen = -1;
  bool offsetOnly = false;
  {
    ScrStr *text;
    int got = scr_intl_string_option(&options, "timeZone", NULL, 0, &text);
    if (got < 0) return NULL;
    if (got > 0) {
      UChar optionId[64];
      int32_t optionLen = text->len < 64 ? (int32_t)text->len : 63;
      u_charsToUChars(text->data, optionId, optionLen);
      offsetOnly = scr_intl_posix_zone_id(optionId, optionLen, true);
      if (!scr_intl_time_zone(text, zone, (int32_t)(sizeof zone / sizeof *zone), &zoneLen)) {
        ScrJsonBuf message;
        scr_jb_init(&message);
        scr_jb_puts(&message, "Invalid time zone specified: ");
        scr_jb_put_str(&message, text);
        scr_str_release(text);
        scr_throw_error(SCR_ERR_RANGE, scr_jb_finish(&message));
        return NULL;
      }
      scr_str_release(text);
    } else {
      UChar defaultZone[64];
      UErrorCode zoneStatus = U_ZERO_ERROR;
      int32_t defaultLen = ucal_getDefaultTimeZone(
        defaultZone, (int32_t)(sizeof defaultZone / sizeof *defaultZone), &zoneStatus);
      if (U_SUCCESS(zoneStatus) && defaultLen > 0)
        offsetOnly = scr_intl_posix_zone_id(defaultZone, defaultLen, false);
    }
  }

  /* The hour cycle the skeleton's hour letters and the pattern take: the
   * option's, else the locale's; hour12 picks the locale's 12-hour or
   * 24-hour cycle instead. */
  UErrorCode status = U_ZERO_ERROR;
  UDateTimePatternGenerator *generator = udatpg_open(icuLocale, &status);
  if (U_FAILURE(status) || generator == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  int hcDefault = SCR_HC_H23;
  switch (udatpg_getDefaultHourCycle(generator, &status)) {
  case UDAT_HOUR_CYCLE_11: hcDefault = SCR_HC_H11; break;
  case UDAT_HOUR_CYCLE_12: hcDefault = SCR_HC_H12; break;
  case UDAT_HOUR_CYCLE_23: hcDefault = SCR_HC_H23; break;
  case UDAT_HOUR_CYCLE_24: hcDefault = SCR_HC_H24; break;
  }
  if (U_FAILURE(status)) {
    status = U_ZERO_ERROR;
    hcDefault = SCR_HC_H23;
  }
  int hc = hasHour12 > 0 ? SCR_HC_NONE : hourCycle;
  if (hc == SCR_HC_NONE) hc = hcDefault;
  if (hasHour12 > 0) {
    bool japan = strcmp(uloc_getISO3Country(icuLocale), "JPN") == 0;
    if (hour12)
      hc = hcDefault == SCR_HC_H11 || hcDefault == SCR_HC_H12 ? hcDefault : japan ? SCR_HC_H11 : SCR_HC_H12;
    else
      hc = hcDefault == SCR_HC_H23 || hcDefault == SCR_HC_H24 ? hcDefault : SCR_HC_H23;
  }

  static const char *const WIDTHS[] = { "narrow", "long", "short" };
  static const char *const NUMERIC[] = { "2-digit", "numeric" };
  static const char *const MONTHS[] = { "2-digit", "numeric", "narrow", "long", "short" };
  static const char *const ZONE_NAMES[] = { "long",       "short",       "longOffset",
                                            "shortOffset", "longGeneric", "shortGeneric" };
  static const char *const WEEKDAY_LETTERS[] = { "EEEEE", "EEEE", "EEE" };
  static const char *const ERA_LETTERS[] = { "GGGGG", "GGGG", "GGG" };
  static const char *const YEAR_LETTERS[] = { "yy", "y" };
  static const char *const MONTH_LETTERS[] = { "MM", "M", "MMMMM", "MMMM", "MMM" };
  static const char *const DAY_LETTERS[] = { "dd", "d" };
  static const char *const PERIOD_LETTERS[] = { "BBBBB", "BBBB", "B" };
  static const char *const HOUR_LETTERS[4][2] = { { "KK", "K" }, { "hh", "h" }, { "HH", "H" }, { "kk", "k" } };
  static const char *const MINUTE_LETTERS[] = { "mm", "m" };
  static const char *const SECOND_LETTERS[] = { "ss", "s" };
  static const char *const ZONE_LETTERS[] = { "zzzz", "z", "OOOO", "O", "vvvv", "v" };
  static const char *const ZONE_OFFSET_LETTERS[] = { "OOOO", "O", "OOOO", "O", "OOOO", "O" };
  const ScrIntlDateComponent components[] = {
    { "weekday", WIDTHS, WEEKDAY_LETTERS, 3 },
    { "era", WIDTHS, ERA_LETTERS, 3 },
    { "year", NUMERIC, YEAR_LETTERS, 2 },
    { "month", MONTHS, MONTH_LETTERS, 5 },
    { "day", NUMERIC, DAY_LETTERS, 2 },
    { "dayPeriod", WIDTHS, PERIOD_LETTERS, 3 },
    { "hour", NUMERIC, HOUR_LETTERS[hc], 2 },
    { "minute", NUMERIC, MINUTE_LETTERS, 2 },
    { "second", NUMERIC, SECOND_LETTERS, 2 },
    { "timeZoneName", ZONE_NAMES, offsetOnly ? ZONE_OFFSET_LETTERS : ZONE_LETTERS, 6 },
  };
  char skeleton[96] = "";
  size_t skeletonLen = 0;
  bool anyDate = false; /* weekday, year, month, day */
  bool anyTime = false; /* dayPeriod, hour, minute, second, fractionalSecondDigits */
  bool explicitOption = false;
  bool explicitHour = false;
  for (size_t i = 0; i < sizeof components / sizeof *components; i++) {
    const ScrIntlDateComponent *component = &components[i];
    if (strcmp(component->name, "timeZoneName") == 0) {
      /* fractionalSecondDigits is read before timeZoneName. */
      double digits = 0;
      int got = scr_intl_number_option(&options, "fractionalSecondDigits", 1, 3, &digits);
      if (got < 0) {
        udatpg_close(generator);
        return NULL;
      }
      if (got > 0) {
        for (int d = 0; d < (int)digits; d++) skeleton[skeletonLen++] = 'S';
        skeleton[skeletonLen] = '\0';
        anyTime = true;
        explicitOption = true;
      }
    }
    int choice = scr_intl_choice_option(&options, component->name, component->values, component->count, -1);
    if (choice == -1 && scr_exc_pending()) {
      udatpg_close(generator);
      return NULL;
    }
    if (choice < 0) continue;
    explicitOption = true;
    if (i == 0 || i == 2 || i == 3 || i == 4) anyDate = true;
    if (i >= 5 && i <= 8) anyTime = true;
    if (i == 6) explicitHour = true;
    size_t n = strlen(component->letters[choice]);
    memcpy(skeleton + skeletonLen, component->letters[choice], n + 1);
    skeletonLen += n;
  }
  static const char *const FORMAT_MATCHERS[] = { "basic", "best fit" };
  static const char *const STYLES[] = { "full", "long", "medium", "short" };
  int formatMatcher = scr_intl_choice_option(&options, "formatMatcher", FORMAT_MATCHERS, 2, 1);
  int dateStyle = formatMatcher < 0 ? -2 : scr_intl_choice_option(&options, "dateStyle", STYLES, 4, -1);
  bool failed = formatMatcher < 0 || (dateStyle == -1 && scr_exc_pending()) || dateStyle == -2;
  int timeStyle = failed ? -1 : scr_intl_choice_option(&options, "timeStyle", STYLES, 4, -1);
  failed = failed || (timeStyle == -1 && scr_exc_pending());
  if (failed) {
    udatpg_close(generator);
    return NULL;
  }
  const UChar *zoneId = zoneLen < 0 ? NULL : zone;
  UDateFormat *format = NULL;
  if (dateStyle >= 0 || timeStyle >= 0) {
    /* V8's TypeErrors for a style beside a component, and for a style the
     * method does not format. */
    const char *invalid = explicitOption ? "option"
                          : required == SCR_DTF_REQUIRE_DATE && timeStyle >= 0 ? "timeStyle"
                          : required == SCR_DTF_REQUIRE_TIME && dateStyle >= 0 ? "dateStyle"
                          : NULL;
    if (invalid != NULL) {
      udatpg_close(generator);
      ScrJsonBuf message;
      scr_jb_init(&message);
      scr_jb_puts(&message, "Invalid option : ");
      scr_jb_puts(&message, invalid);
      scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
      return NULL;
    }
    /* The locale's own pattern for the styles. When its hour letters are
     * not the resolved cycle's, the pattern is generated again from its
     * skeleton with the cycle's letter and without the day period, as in
     * V8. */
    static const UDateFormatStyle ICU_STYLES[] = { UDAT_FULL, UDAT_LONG, UDAT_MEDIUM, UDAT_SHORT };
    format = udat_open(timeStyle >= 0 ? ICU_STYLES[timeStyle] : UDAT_NONE,
                       dateStyle >= 0 ? ICU_STYLES[dateStyle] : UDAT_NONE, icuLocale, zoneId, zoneLen, NULL,
                       0, &status);
    if (U_SUCCESS(status) && format != NULL && timeStyle >= 0) {
      UChar pattern[256];
      int32_t patternLen =
        udat_toPattern(format, false, pattern, (int32_t)(sizeof pattern / sizeof *pattern), &status);
      int patternCycle = SCR_HC_NONE;
      bool quoted = false;
      for (int32_t i = 0; U_SUCCESS(status) && i < patternLen && patternCycle == SCR_HC_NONE; i++) {
        UChar c = pattern[i];
        if (c == '\'') quoted = !quoted;
        else if (quoted) continue;
        else if (c == 'K') patternCycle = SCR_HC_H11;
        else if (c == 'h') patternCycle = SCR_HC_H12;
        else if (c == 'H') patternCycle = SCR_HC_H23;
        else if (c == 'k') patternCycle = SCR_HC_H24;
      }
      if (U_SUCCESS(status) && patternCycle != hc) {
        static const UChar LETTER[] = { 'K', 'h', 'H', 'k' };
        UChar skeleton16[128];
        int32_t skeleton16Len = udatpg_getSkeleton(
          generator, pattern, patternLen, skeleton16, (int32_t)(sizeof skeleton16 / sizeof *skeleton16), &status);
        UChar replaced[128];
        int32_t replacedLen = 0;
        for (int32_t i = 0; U_SUCCESS(status) && i < skeleton16Len; i++) {
          UChar c = skeleton16[i];
          if (c == 'a' || c == 'b' || c == 'B') continue;
          replaced[replacedLen++] = c == 'h' || c == 'H' || c == 'K' || c == 'k' ? LETTER[hc] : c;
        }
        UChar best[256];
        int32_t bestLen = U_FAILURE(status)
                            ? -1
                            : udatpg_getBestPatternWithOptions(
                                generator, replaced, replacedLen, UDATPG_MATCH_HOUR_FIELD_LENGTH, best,
                                (int32_t)(sizeof best / sizeof *best) - 32, &status);
        if (U_SUCCESS(status) && bestLen > 0) {
          bestLen = scr_intl_replace_hour_letters(best, bestLen, (int32_t)(sizeof best / sizeof *best), hc);
          udat_close(format);
          format = udat_open(UDAT_PATTERN, UDAT_PATTERN, icuLocale, zoneId, zoneLen, best, bestLen, &status);
        }
      }
    }
    udatpg_close(generator);
  } else {
    /* The defaults, when no component of the required kind was asked for.
     * A default hour takes the 12-hour or the 24-hour letter of the
     * resolved cycle and is not replaced afterwards: the cycle applies to
     * an hour the options ask for. */
    bool needDefaults = true;
    if ((required == SCR_DTF_REQUIRE_DATE || required == SCR_DTF_REQUIRE_ANY) && anyDate) needDefaults = false;
    if ((required == SCR_DTF_REQUIRE_TIME || required == SCR_DTF_REQUIRE_ANY) && anyTime) needDefaults = false;
    if (needDefaults && (defaults == SCR_DTF_DEFAULT_DATE || defaults == SCR_DTF_DEFAULT_ALL)) {
      memcpy(skeleton + skeletonLen, "yMd", 4);
      skeletonLen += 3;
    }
    if (needDefaults && (defaults == SCR_DTF_DEFAULT_TIME || defaults == SCR_DTF_DEFAULT_ALL)) {
      skeleton[skeletonLen++] = hc == SCR_HC_H11 || hc == SCR_HC_H12 ? 'h' : 'H';
      skeleton[skeletonLen++] = 'm';
      skeleton[skeletonLen++] = 's';
      skeleton[skeletonLen] = '\0';
    }
    UChar wide[96];
    int32_t wideLen = scr_intl_skeleton(skeleton, wide, (int32_t)(sizeof wide / sizeof *wide));
    UChar pattern[256];
    int32_t patternLen = wideLen < 0 ? -1
                                     : udatpg_getBestPatternWithOptions(
                                         generator, wide, wideLen, UDATPG_MATCH_HOUR_FIELD_LENGTH, pattern,
                                         (int32_t)(sizeof pattern / sizeof *pattern) - 32, &status);
    udatpg_close(generator);
    if (wideLen < 0 || U_FAILURE(status) || patternLen <= 0) {
      scr_intl_no_data();
      return NULL;
    }
    if (explicitHour)
      patternLen =
        scr_intl_replace_hour_letters(pattern, patternLen, (int32_t)(sizeof pattern / sizeof *pattern), hc);
    format = udat_open(UDAT_PATTERN, UDAT_PATTERN, icuLocale, zoneId, zoneLen, pattern, patternLen, &status);
  }
  if (U_FAILURE(status) || format == NULL) {
    if (format != NULL) udat_close(format);
    scr_intl_no_data();
    return NULL;
  }
  /* ECMAScript time is proleptic Gregorian (see scr_intl_format_date). */
  UErrorCode calendarStatus = U_ZERO_ERROR;
  UCalendar *calendar = ucal_clone(udat_getCalendar(format), &calendarStatus);
  if (U_SUCCESS(calendarStatus) && calendar != NULL) {
    ucal_setGregorianChange(calendar, -9007199254740992.0, &calendarStatus);
    if (U_SUCCESS(calendarStatus)) udat_setCalendar(format, calendar);
    ucal_close(calendar);
  }
  ScrIntlDateTimeFormat *result =
    scr_cyc_alloc(sizeof *result, &scr_intl_date_time_format_cyc_type);
  if (result == NULL) scr_trap("scriptc: out of memory\n");
  result->rc = 1;
  result->format = format;
  snprintf(result->locale, sizeof result->locale, "%s", icuLocale);
  if (zoneId != NULL && zoneLen > 0 &&
      zoneLen <= (int32_t)(sizeof result->zone / sizeof *result->zone)) {
    memcpy(result->zone, zoneId, (size_t)zoneLen * sizeof *zoneId);
    result->zoneLength = zoneLen;
  }
  return result;
}

/** Format a time value already known to be a valid date: +1, or NULL with
 * the exception pending. */
static ScrStr *scr_intl_date_time_format_run(const ScrIntlDateTimeFormat *format, double ms) {
  UErrorCode status = U_ZERO_ERROR;
  UChar text[512];
  int32_t len =
    udat_format(format->format, ms, text, (int32_t)(sizeof text / sizeof *text), NULL, &status);
  if (U_FAILURE(status) || len < 0) {
    scr_intl_no_data();
    return NULL;
  }
  scr_intl_undo_narrow_space(text, len);
  return scr_intl_from_utf16(text, len);
}

/** TimeClip: the integral time value, or NaN outside the 8.64e15 ms range. */
static double scr_intl_time_clip(double ms) {
  if (!isfinite(ms) || fabs(ms) > 8.64e15) return NAN;
  return trunc(ms) + 0.0;
}

static ScrStr *scr_intl_date_time_format_value(const ScrIntlDateTimeFormat *format, double ms) {
  double clipped = scr_intl_time_clip(ms);
  if (isnan(clipped)) {
    static const char message[] = "Invalid time value";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return NULL;
  }
  return scr_intl_date_time_format_run(format, clipped);
}

/** The ECMA-402 part type of an ICU date field; NULL keeps the text as a
 * literal run. */
static const char *scr_intl_date_part_type(int32_t field) {
  switch (field) {
  case UDAT_ERA_FIELD: return "era";
  case UDAT_YEAR_FIELD: return "year";
  case UDAT_YEAR_NAME_FIELD: return "yearName";
  case UDAT_RELATED_YEAR_FIELD: return "relatedYear";
  case UDAT_MONTH_FIELD:
  case UDAT_STANDALONE_MONTH_FIELD: return "month";
  case UDAT_DATE_FIELD: return "day";
  case UDAT_HOUR_OF_DAY1_FIELD:
  case UDAT_HOUR_OF_DAY0_FIELD:
  case UDAT_HOUR1_FIELD:
  case UDAT_HOUR0_FIELD: return "hour";
  case UDAT_MINUTE_FIELD: return "minute";
  case UDAT_SECOND_FIELD: return "second";
  case UDAT_FRACTIONAL_SECOND_FIELD: return "fractionalSecond";
  case UDAT_DAY_OF_WEEK_FIELD:
  case UDAT_DOW_LOCAL_FIELD:
  case UDAT_STANDALONE_DAY_FIELD: return "weekday";
  case UDAT_AM_PM_FIELD:
  case UDAT_AM_PM_MIDNIGHT_NOON_FIELD:
  case UDAT_FLEXIBLE_DAY_PERIOD_FIELD: return "dayPeriod";
  case UDAT_TIMEZONE_FIELD:
  case UDAT_TIMEZONE_RFC_FIELD:
  case UDAT_TIMEZONE_GENERIC_FIELD:
  case UDAT_TIMEZONE_SPECIAL_FIELD:
  case UDAT_TIMEZONE_LOCALIZED_GMT_OFFSET_FIELD:
  case UDAT_TIMEZONE_ISO_FIELD:
  case UDAT_TIMEZONE_ISO_LOCAL_FIELD: return "timeZoneName";
  default: return NULL;
  }
}

/** `dtf.formatToParts(x)`: the formatted text split at the date fields ICU
 * reports, with the literal runs between them. */
static ScrDyn *scr_intl_date_time_format_parts(ScrIntlDateTimeFormat *format, const ScrDyn *arg) {
  double ms;
  if (arg->kind == SCR_DYN_UNDEF) {
    ms = scr_date_now();
  } else if (!scr_dyn_date_class_time(arg, &ms)) {
    if (!scr_dyn_number_coerce_js(arg, &ms)) return NULL;
  }
  double clipped = scr_intl_time_clip(ms);
  if (isnan(clipped)) {
    static const char message[] = "Invalid time value";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UFieldPositionIterator *iter = ufieldpositer_open(&status);
  if (U_FAILURE(status) || iter == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  UChar text[512];
  int32_t len = udat_formatForFields(format->format, clipped, text,
                                     (int32_t)(sizeof text / sizeof *text), iter, &status);
  if (U_FAILURE(status) || len < 0 || len > (int32_t)(sizeof text / sizeof *text)) {
    ufieldpositer_close(iter);
    scr_intl_no_data();
    return NULL;
  }
  // Parts keep ICU's narrow no-break space (Node's formatToParts does too;
  // only format() maps it to a plain space).
  ScrDyn *parts = scr_dyn_new_arr();
  int32_t position = 0;
  for (;;) {
    int32_t begin = 0, end = 0;
    int32_t field = ufieldpositer_next(iter, &begin, &end);
    if (field < 0) break;
    if (begin < position) continue;
    if (begin > position)
      scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, begin));
    const char *type = scr_intl_date_part_type(field);
    scr_dyn_arr_push(parts, scr_intl_part_object(type != NULL ? type : "literal", text, begin, end));
    if (end > position) position = end;
  }
  ufieldpositer_close(iter);
  if (position < len) scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, len));
  return parts;
}

/** One formatRange argument as a time value: a Date's time value, anything
 * else ToNumber, then TimeClip. An undefined bound is Node's TypeError;
 * anything else whose time value is NaN is its RangeError. */
static bool scr_intl_range_time(const ScrDyn *arg, double *out) {
  if (arg->kind == SCR_DYN_UNDEF) {
    static const char message[] = "Invalid time value";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
    return false;
  }
  if (!scr_dyn_date_class_time(arg, out)) {
    if (!scr_dyn_number_coerce_js(arg, out)) return false;
  }
  *out = scr_intl_time_clip(*out);
  if (isnan(*out)) {
    static const char message[] = "Invalid time value";
    scr_throw_error_msg(SCR_ERR_RANGE, message, sizeof message - 1);
    return false;
  }
  return true;
}

static UDateIntervalFormat *scr_intl_date_time_format_range_formatter(ScrIntlDateTimeFormat *format) {
  if (format->range != NULL) return format->range;
  UErrorCode status = U_ZERO_ERROR;
  UChar pattern[256];
  int32_t patternLen = udat_toPattern(format->format, true, pattern,
                                      (int32_t)(sizeof pattern / sizeof *pattern), &status);
  if (U_FAILURE(status) || patternLen <= 0) {
    scr_intl_no_data();
    return NULL;
  }
  UChar skeleton[256];
  int32_t skeletonLen = 0;
  UDateTimePatternGenerator *generator = udatpg_open(format->locale, &status);
  if (U_SUCCESS(status) && generator != NULL) {
    skeletonLen = udatpg_getSkeleton(generator, pattern, patternLen, skeleton,
                                     (int32_t)(sizeof skeleton / sizeof *skeleton), &status);
    udatpg_close(generator);
  }
  if (U_FAILURE(status) || skeletonLen <= 0) {
    scr_intl_no_data();
    return NULL;
  }
  format->range = udtitvfmt_open(format->locale, skeleton, skeletonLen, format->zone,
                                 format->zoneLength, &status);
  if (U_FAILURE(status) || format->range == NULL) {
    format->range = NULL;
    scr_intl_no_data();
    return NULL;
  }
  return format->range;
}

/** A calendar cloned from the formatter's own, at `ms`: the range formats
 * through the same calendar its single-date format does (the proleptic
 * Gregorian cutover included), as V8's formatRange does. NULL with the
 * exception pending. */
static UCalendar *scr_intl_range_calendar(ScrIntlDateTimeFormat *format, double ms) {
  UErrorCode status = U_ZERO_ERROR;
  UCalendar *calendar = ucal_clone(udat_getCalendar(format->format), &status);
  if (U_FAILURE(status) || calendar == NULL) {
    scr_intl_no_data();
    return NULL;
  }
  ucal_setMillis(calendar, ms, &status);
  if (U_FAILURE(status)) {
    ucal_close(calendar);
    scr_intl_no_data();
    return NULL;
  }
  return calendar;
}

/** `dtf.formatRange(a, b)`: the range text, boxed. */
static ScrDyn *scr_intl_date_time_format_range_text(ScrIntlDateTimeFormat *format, const ScrDyn *first,
                                                     const ScrDyn *second) {
  double a, b;
  if (!scr_intl_range_time(first, &a)) return NULL;
  if (!scr_intl_range_time(second, &b)) return NULL;
  UDateIntervalFormat *range = scr_intl_date_time_format_range_formatter(format);
  if (range == NULL) return NULL;
  UCalendar *from = scr_intl_range_calendar(format, a);
  if (from == NULL) return NULL;
  UCalendar *to = scr_intl_range_calendar(format, b);
  if (to == NULL) {
    ucal_close(from);
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UFormattedDateInterval *result = udtitvfmt_openResult(&status);
  if (U_FAILURE(status) || result == NULL) {
    ucal_close(from);
    ucal_close(to);
    scr_intl_no_data();
    return NULL;
  }
  udtitvfmt_formatCalendarToResult(range, from, to, result, &status);
  ucal_close(from);
  ucal_close(to);
  const UFormattedValue *value = U_SUCCESS(status) ? udtitvfmt_resultAsValue(result, &status) : NULL;
  int32_t len = 0;
  const UChar *text = value == NULL ? NULL : ufmtval_getString(value, &len, &status);
  UChar buffer[512];
  ScrStr *answer = NULL;
  if (text != NULL && len <= (int32_t)(sizeof buffer / sizeof *buffer)) {
    memcpy(buffer, text, (size_t)len * sizeof *text);
    // Node's formatRange keeps ICU's narrow no-break space (its format()
    // maps it to a plain space; the parts keep it too).
    answer = scr_intl_from_utf16(buffer, len);
  }
  udtitvfmt_closeResult(result);
  if (answer == NULL) {
    if (text == NULL) scr_intl_no_data();
    return NULL;
  }
  ScrDyn *boxed = scr_dyn_new_str(answer);
  scr_str_release(answer);
  return boxed;
}

/** `dtf.formatRangeToParts(a, b)`: the range's parts. */
static ScrDyn *scr_intl_date_time_format_range_to_parts(ScrIntlDateTimeFormat *format,
                                                         const ScrDyn *first, const ScrDyn *second) {
  double a, b;
  if (!scr_intl_range_time(first, &a)) return NULL;
  if (!scr_intl_range_time(second, &b)) return NULL;
  UDateIntervalFormat *range = scr_intl_date_time_format_range_formatter(format);
  if (range == NULL) return NULL;
  UCalendar *from = scr_intl_range_calendar(format, a);
  if (from == NULL) return NULL;
  UCalendar *to = scr_intl_range_calendar(format, b);
  if (to == NULL) {
    ucal_close(from);
    return NULL;
  }
  UErrorCode status = U_ZERO_ERROR;
  UFormattedDateInterval *result = udtitvfmt_openResult(&status);
  if (U_FAILURE(status) || result == NULL) {
    ucal_close(from);
    ucal_close(to);
    scr_intl_no_data();
    return NULL;
  }
  udtitvfmt_formatCalendarToResult(range, from, to, result, &status);
  ucal_close(from);
  ucal_close(to);
  const UFormattedValue *value = U_SUCCESS(status) ? udtitvfmt_resultAsValue(result, &status) : NULL;
  int32_t len = 0;
  const UChar *text = value == NULL ? NULL : ufmtval_getString(value, &len, &status);
  if (text == NULL) {
    udtitvfmt_closeResult(result);
    scr_intl_no_data();
    return NULL;
  }
  ScrIntlRangeFields fields;
  scr_intl_range_fields_collect(value, UFIELD_CATEGORY_DATE_INTERVAL_SPAN, &fields);
  ScrDyn *parts = scr_intl_range_parts(&fields, text, len, false, false);
  udtitvfmt_closeResult(result);
  return parts;
}

/** `format(value)` over a checked-dynamic value: undefined is the current
 * time, a Date its time value, anything else ToNumber. */
static ScrStr *scr_intl_date_time_format_dyn_value(const ScrIntlDateTimeFormat *format, const ScrDyn *arg) {
  double ms;
  if (arg->kind == SCR_DYN_UNDEF) {
    ms = scr_date_now();
  } else if (!scr_dyn_date_class_time(arg, &ms)) {
    if (!scr_dyn_number_coerce_js(arg, &ms)) return NULL;
  }
  return scr_intl_date_time_format_value(format, ms);
}

static ScrDyn *scr_intl_date_time_format_invoke(void *ptr, ScrDyn *self, const char *method,
                                                ScrDyn *const *args, size_t argc, const char *what) {
  (void)self;
  ScrIntlDateTimeFormat *format = ptr;
  if (strcmp(method, "format") == 0) {
    ScrStr *text = scr_intl_date_time_format_dyn_value(format, argc ? args[0] : scr_dyn_undefined());
    if (text == NULL) return NULL;
    ScrDyn *boxed = scr_dyn_new_str(text);
    scr_str_release(text);
    return boxed;
  }
  if (strcmp(method, "formatToParts") == 0)
    return scr_intl_date_time_format_parts(format, argc ? args[0] : scr_dyn_undefined());
  if (strcmp(method, "formatRange") == 0)
    return scr_intl_date_time_format_range_text(format, argc ? args[0] : scr_dyn_undefined(),
                                                 argc > 1 ? args[1] : scr_dyn_undefined());
  if (strcmp(method, "formatRangeToParts") == 0)
    return scr_intl_date_time_format_range_to_parts(format, argc ? args[0] : scr_dyn_undefined(),
                                                     argc > 1 ? args[1] : scr_dyn_undefined());
  if (strcmp(method, "resolvedOptions") == 0) {
    char buffer[96];
    snprintf(buffer, sizeof buffer, "Intl.DateTimeFormat.prototype.%s", method);
    scr_intl_refuse(buffer);
    return NULL;
  }
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, what);
  scr_jb_puts(&message, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
  return NULL;
}

static void scr_intl_date_time_format_ops_install(void) {
  static const ScrDynHandleOps ops = {
    .cls = "DateTimeFormat",
    .retain = scr_intl_date_time_format_retain,
    .release = scr_intl_date_time_format_release,
    .invoke = scr_intl_date_time_format_invoke,
    .get = scr_intl_format_get,
    .set = scr_intl_format_set,
  };
  scr_dyn_handle_install(SCR_DYNH_INTL_DATE_TIME_FORMAT, &ops);
}

ScrDyn *scr_intl_date_time_format_new(ScrStr *locale, ScrDyn *options) {
  ScrIntlDateTimeFormat *format = scr_intl_date_time_format_resolve(
    locale, options, SCR_DTF_REQUIRE_ANY, SCR_DTF_DEFAULT_DATE, "Intl.DateTimeFormat");
  if (format == NULL) return NULL;
  scr_intl_date_time_format_ops_install();
  ScrDyn *boxed = scr_dyn_new_handle(format, SCR_DYNH_INTL_DATE_TIME_FORMAT);
  scr_intl_date_time_format_release(format);
  return boxed;
}

static ScrIntlDateTimeFormat *scr_intl_date_time_format_of(ScrDyn *format) {
  if (format != NULL && format->kind == SCR_DYN_HANDLE &&
      format->v.handle.tag == SCR_DYNH_INTL_DATE_TIME_FORMAT)
    return format->v.handle.ptr;
  static const char message[] =
    "Method Intl.DateTimeFormat.prototype.format called on incompatible receiver";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

ScrStr *scr_intl_date_time_format_format(ScrDyn *format, double ms) {
  ScrIntlDateTimeFormat *formatter = scr_intl_date_time_format_of(format);
  return formatter == NULL ? NULL : scr_intl_date_time_format_value(formatter, ms);
}

ScrStr *scr_intl_date_time_format_format_dyn(ScrDyn *format, ScrDyn *value) {
  ScrIntlDateTimeFormat *formatter = scr_intl_date_time_format_of(format);
  return formatter == NULL ? NULL : scr_intl_date_time_format_dyn_value(formatter, value);
}

ScrStr *scr_intl_date_to_locale(double ms, double kind, ScrStr *locale, ScrDyn *options) {
  /* An invalid date answers the string before any option is read. */
  if (!isfinite(ms)) return scr_str_new("Invalid Date", 12);
  int required = kind == 1 ? SCR_DTF_REQUIRE_DATE : kind == 2 ? SCR_DTF_REQUIRE_TIME : SCR_DTF_REQUIRE_ANY;
  int defaults = kind == 1 ? SCR_DTF_DEFAULT_DATE : kind == 2 ? SCR_DTF_DEFAULT_TIME : SCR_DTF_DEFAULT_ALL;
  const char *method = kind == 1   ? "Date.prototype.toLocaleDateString"
                       : kind == 2 ? "Date.prototype.toLocaleTimeString"
                                   : "Date.prototype.toLocaleString";
  ScrIntlDateTimeFormat *format =
    scr_intl_date_time_format_resolve(locale, options, required, defaults, method);
  if (format == NULL) return NULL;
  ScrStr *text = scr_intl_date_time_format_run(format, ms);
  scr_intl_date_time_format_release(format);
  return text;
}

/* Date.prototype.toLocale* with a computed locales argument: ECMA-402 checks
 * the time value before canonicalizing the locales argument, so an invalid
 * Date answers "Invalid Date" without reading the value (or the options),
 * as Node does. */
ScrStr *scr_intl_date_to_locale_dyn(double ms, double kind, ScrDyn *locale, ScrDyn *options) {
  if (!isfinite(ms)) return scr_str_new("Invalid Date", 12);
  ScrStr *tag = scr_intl_locale_value(locale);
  if (tag == NULL) return NULL;
  ScrStr *text = scr_intl_date_to_locale(ms, kind, tag, options);
  scr_str_release(tag);
  return text;
}

/* ── Intl.ListFormat ──────────────────────────────────────────────────
 * format(list) and formatToParts(list) take an ITERABLE whose elements must
 * already be strings (Node 24 / ECMA-402): the runtime steps the iterator
 * and throws the TypeError "Iterable yielded <text> which is not a string"
 * for any other element, quoting V8's side-effect-free text for the value.
 * type and style map to ICU's list formatter. */

typedef struct {
  size_t rc;
  UListFormatter *formatter;
} ScrIntlListFormat;

static void *scr_intl_list_format_retain(void *ptr) {
  ScrIntlListFormat *value = ptr;
  value->rc++;
  return value;
}

/** Closes the ICU formatter(s) and frees the node. The collector's free and
 * the reference-counted path both end here; scr_cyc_free reports the free to
 * weak collections keyed by this formatter. */
static void scr_intl_list_format_gcfree(void *ptr) {
  ScrIntlListFormat *value = ptr;
  if (value->formatter != NULL) ulistfmt_close(value->formatter);
  scr_cyc_free(value);
}

/** The formatter is a collector node with no ScrDyn children: a pass never
 * frees it, but a WeakMap entry whose value names its formatter key can only
 * be judged and reclaimed when the key carries a header the analysis can
 * color. */
static ScrCycType scr_intl_list_format_cyc_type = {
    &scr_cyc_no_children, &scr_intl_list_format_gcfree, SCR_CYC_KIND_NONE, 0};

static void scr_intl_list_format_release(void *ptr) {
  ScrIntlListFormat *value = ptr;
  if (--value->rc != 0) {
    scr_cyc_released(value);
    return;
  }
  scr_cyc_dead(value);
  scr_rc_destroy(value, scr_intl_list_format_gcfree);
}

static ScrIntlListFormat *scr_intl_list_format_resolve(const ScrStr *locale, ScrDyn *optionsValue,
                                                       const char *method) {
  char icuLocale[ULOC_FULLNAME_CAPACITY];
  if (!scr_intl_locale_of(locale, icuLocale, sizeof icuLocale)) return NULL;
  // Node's ListFormat takes only an object (or undefined) for its options:
  // null and every primitive are V8's invalid_argument TypeError, unlike the
  // sibling formatters, which read a primitive as no options.
  if (optionsValue != NULL && optionsValue->kind != SCR_DYN_UNDEF) {
    switch (optionsValue->kind) {
    case SCR_DYN_NULL:
    case SCR_DYN_BOOL:
    case SCR_DYN_NUM:
    case SCR_DYN_STR:
    case SCR_DYN_BIGINT:
    case SCR_DYN_SYMBOL: {
      static const char message[] = "invalid_argument";
      scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
      return NULL;
    }
    default: break;
    }
  }
  ScrIntlOptions options;
  if (!scr_intl_options(optionsValue, method, &options)) return NULL;
  static const char *const MATCHERS[] = { "lookup", "best fit" };
  if (scr_intl_choice_option(&options, "localeMatcher", MATCHERS, 2, 1) < 0) return NULL;
  static const char *const TYPES[] = { "conjunction", "disjunction", "unit" };
  int type = scr_intl_choice_option(&options, "type", TYPES, 3, 0);
  if (type < 0) return NULL;
  static const char *const STYLES[] = { "long", "short", "narrow" };
  int style = scr_intl_choice_option(&options, "style", STYLES, 3, 0);
  if (style < 0) return NULL;
  UErrorCode status = U_ZERO_ERROR;
  UListFormatter *formatter = ulistfmt_openForType(
    icuLocale,
    type == 1 ? ULISTFMT_TYPE_OR : type == 2 ? ULISTFMT_TYPE_UNITS : ULISTFMT_TYPE_AND,
    style == 1 ? ULISTFMT_WIDTH_SHORT : style == 2 ? ULISTFMT_WIDTH_NARROW : ULISTFMT_WIDTH_WIDE,
    &status);
  if (U_FAILURE(status) || formatter == NULL) {
    if (formatter != NULL) ulistfmt_close(formatter);
    scr_intl_refuse("Intl.ListFormat with these options");
    return NULL;
  }
  ScrIntlListFormat *result =
    scr_cyc_alloc(sizeof *result, &scr_intl_list_format_cyc_type);
  if (result == NULL) scr_trap("scriptc: out of memory\n");
  result->rc = 1;
  result->formatter = formatter;
  return result;
}

/** The TypeError Node throws for an element that is not a string, quoting
 * V8's side-effect-free text for the value it yielded. */
static void scr_intl_list_format_element_error(const ScrDyn *element) {
  ScrStr *text = scr_dyn_side_effect_free_string(element);
  if (text == NULL) return;
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, "Iterable yielded ");
  scr_jb_put_str(&message, text);
  scr_str_release(text);
  scr_jb_puts(&message, " which is not a string");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
}

/* IteratorStepValue over (iterator, next): true with *done and the owned
 * value, or false with the exception pending. The native fast path serves a
 * real native iterator; every other iterator (a program's, a generator)
 * steps through its own next method, as the collection iterables do. */
static bool scr_intl_list_format_step(ScrDyn *iterator, ScrDyn *next, bool *done,
                                      ScrDyn **value) {
  *done = false;
  *value = NULL;
  if (scr_dyn_iterator_can_step(iterator, next)) {
    ScrDyn *item = scr_dyn_iterator_step(iterator);
    if (item == NULL) return false;
    *done = scr_dyn_iterator_step_done(iterator);
    *value = item;
    return true;
  }
  scr_dyn_this_push_dyn(iterator);
  ScrDyn *raw = scr_dyn_call(next, NULL, 0, "next");
  scr_dyn_this_pop();
  if (raw == NULL) return false;
  ScrDyn *finished = scr_dyn_iterator_result_get(raw, "done", 4);
  if (finished == NULL) {
    scr_dyn_release(raw);
    return false;
  }
  *done = scr_dyn_truthy(finished);
  scr_dyn_release(finished);
  if (*done) {
    scr_dyn_release(raw);
    *value = scr_dyn_retain(scr_dyn_undefined());
    return true;
  }
  *value = scr_dyn_iterator_result_get(raw, "value", 5);
  scr_dyn_release(raw);
  return *value != NULL;
}

/* IteratorClose(iterator, throw completion): the pending error stays and
 * everything return() raises is dropped, so the element's TypeError is the
 * one the program sees. */
static void scr_intl_list_format_close(ScrDyn *iterator) {
  ScrCaught *first = scr_exc_take();
  ScrDyn *method = scr_dyn_iterator_member(iterator, "return");
  if (method != NULL) {
    if (method->kind != SCR_DYN_UNDEF && method->kind != SCR_DYN_NULL) {
      scr_dyn_this_push_dyn(iterator);
      ScrDyn *result = scr_dyn_call(method, NULL, 0, "return");
      scr_dyn_this_pop();
      if (result == NULL) {
        ScrCaught *dropped = scr_exc_take();
        scr_caught_release(dropped);
      } else {
        scr_dyn_release(result);
      }
    }
    scr_dyn_release(method);
  }
  if (first != NULL) {
    scr_rethrow(first);
    scr_caught_release(first);
  }
}

static bool scr_intl_list_format_collect(ScrDyn *list, UChar ***outStrings, int32_t **outLengths,
                                         int32_t *outCount) {
  *outStrings = NULL;
  *outLengths = NULL;
  *outCount = 0;
  if (list == NULL || list->kind == SCR_DYN_UNDEF) return true;
  /* Intl.ListFormat takes a SYNCHRONOUS iterable: Symbol.iterator, never a
   * dual-protocol object's async iterator. */
  ScrDyn *iterator = scr_dyn_iterator(list, NULL);
  if (iterator == NULL) {
    if (!scr_exc_pending()) scr_dyn_throw_not_iterable(list);
    return false;
  }
  ScrDyn *next = scr_dyn_iterator_member(iterator, "next");
  if (next == NULL) {
    scr_dyn_release(iterator);
    return false;
  }
  UChar **strings = NULL;
  int32_t *lengths = NULL;
  int32_t count = 0;
  int32_t cap = 0;
  for (;;) {
    bool done = false;
    ScrDyn *item = NULL;
    if (!scr_intl_list_format_step(iterator, next, &done, &item)) {
      scr_dyn_release(next);
      scr_dyn_release(iterator);
      for (int32_t i = 0; i < count; i++) free(strings[i]);
      free(strings);
      free(lengths);
      return false;
    }
    if (done) {
      scr_dyn_release(item);
      break;
    }
    if (item->kind != SCR_DYN_STR) {
      scr_intl_list_format_element_error(item);
      scr_dyn_release(item);
      scr_intl_list_format_close(iterator);
      scr_dyn_release(next);
      scr_dyn_release(iterator);
      for (int32_t i = 0; i < count; i++) free(strings[i]);
      free(strings);
      free(lengths);
      return false;
    }
    if (count == cap) {
      int32_t grown_cap = cap != 0 ? cap * 2 : 4;
      UChar **grown_strings = realloc(strings, (size_t)grown_cap * sizeof *strings);
      if (grown_strings == NULL) scr_trap("scriptc: out of memory\n");
      strings = grown_strings;
      int32_t *grown_lengths = realloc(lengths, (size_t)grown_cap * sizeof *lengths);
      if (grown_lengths == NULL) scr_trap("scriptc: out of memory\n");
      lengths = grown_lengths;
      cap = grown_cap;
    }
    strings[count] = scr_intl_to_utf16(item->v.str, &lengths[count]);
    count++;
    scr_dyn_release(item);
  }
  scr_dyn_release(next);
  scr_dyn_release(iterator);
  *outStrings = strings;
  *outLengths = lengths;
  *outCount = count;
  return true;
}

static ScrStr *scr_intl_list_format_run(const ScrIntlListFormat *format, ScrDyn *list) {
  UChar **strings;
  int32_t *lengths;
  int32_t count;
  if (!scr_intl_list_format_collect(list, &strings, &lengths, &count)) return NULL;
  if (count == 0) {
    free(strings);
    free(lengths);
    return scr_str_new("", 0);
  }
  UErrorCode status = U_ZERO_ERROR;
  int32_t capacity = 64;
  UChar *text = malloc((size_t)capacity * sizeof(UChar));
  if (text == NULL) scr_trap("scriptc: out of memory\n");
  int32_t length = ulistfmt_format(format->formatter, (const UChar *const *)strings, lengths, count,
                                   text, capacity, &status);
  if (status == U_BUFFER_OVERFLOW_ERROR) {
    status = U_ZERO_ERROR;
    capacity = length + 1;
    UChar *grown = realloc(text, (size_t)capacity * sizeof(UChar));
    if (grown == NULL) scr_trap("scriptc: out of memory\n");
    text = grown;
    length = ulistfmt_format(format->formatter, (const UChar *const *)strings, lengths, count, text,
                             capacity, &status);
  }
  for (int32_t i = 0; i < count; i++) free(strings[i]);
  free(strings);
  free(lengths);
  ScrStr *result = U_SUCCESS(status) ? scr_intl_from_utf16(text, length) : NULL;
  free(text);
  if (result == NULL) scr_intl_no_data();
  return result;
}

static ScrDyn *scr_intl_list_format_parts(const ScrIntlListFormat *format, ScrDyn *list) {
  UChar **strings;
  int32_t *lengths;
  int32_t count;
  if (!scr_intl_list_format_collect(list, &strings, &lengths, &count)) return NULL;
  if (count == 0) {
    free(strings);
    free(lengths);
    return scr_dyn_new_arr();
  }
  UErrorCode status = U_ZERO_ERROR;
  UFormattedList *formatted = ulistfmt_openResult(&status);
  if (U_SUCCESS(status) && formatted != NULL) {
    ulistfmt_formatStringsToResult(format->formatter, (const UChar *const *)strings, lengths, count,
                                   formatted, &status);
  }
  const UFormattedValue *value =
    U_SUCCESS(status) && formatted != NULL ? ulistfmt_resultAsValue(formatted, &status) : NULL;
  const UChar *text = NULL;
  int32_t len = 0;
  if (U_SUCCESS(status) && value != NULL) text = ufmtval_getString(value, &len, &status);
  UConstrainedFieldPosition *pos = NULL;
  if (U_SUCCESS(status) && text != NULL) {
    pos = ucfpos_open(&status);
    if (U_SUCCESS(status) && pos != NULL)
      ucfpos_constrainCategory(pos, UFIELD_CATEGORY_LIST, &status);
  }
  for (int32_t i = 0; i < count; i++) free(strings[i]);
  free(strings);
  free(lengths);
  if (U_FAILURE(status) || text == NULL || pos == NULL) {
    if (pos != NULL) ucfpos_close(pos);
    if (formatted != NULL) ulistfmt_closeResult(formatted);
    scr_intl_no_data();
    return NULL;
  }
  ScrDyn *parts = scr_dyn_new_arr();
  int32_t position = 0;
  while (ufmtval_nextPosition(value, pos, &status)) {
    int32_t field = ucfpos_getField(pos, &status);
    int32_t begin = 0;
    int32_t end = 0;
    ucfpos_getIndexes(pos, &begin, &end, &status);
    if (U_FAILURE(status)) break;
    if (begin < position) continue;
    if (begin > position)
      scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, begin));
    scr_dyn_arr_push(
      parts,
      scr_intl_part_object(field == ULISTFMT_ELEMENT_FIELD ? "element" : "literal", text, begin, end));
    if (end > position) position = end;
  }
  ucfpos_close(pos);
  if (position < len) scr_dyn_arr_push(parts, scr_intl_part_object("literal", text, position, len));
  ulistfmt_closeResult(formatted);
  return parts;
}

static ScrIntlListFormat *scr_intl_list_format_of(ScrDyn *value) {
  if (value != NULL && value->kind == SCR_DYN_HANDLE &&
      value->v.handle.tag == SCR_DYNH_INTL_LIST_FORMAT)
    return value->v.handle.ptr;
  static const char message[] =
    "Method Intl.ListFormat.prototype.format called on incompatible receiver";
  scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  return NULL;
}

static ScrDyn *scr_intl_list_format_invoke(void *ptr, ScrDyn *self, const char *method,
                                           ScrDyn *const *args, size_t argc, const char *what) {
  (void)self;
  ScrIntlListFormat *format = ptr;
  if (strcmp(method, "format") == 0) {
    ScrStr *text = scr_intl_list_format_run(format, argc ? args[0] : NULL);
    if (text == NULL) return NULL;
    ScrDyn *boxed = scr_dyn_new_str(text);
    scr_str_release(text);
    return boxed;
  }
  if (strcmp(method, "formatToParts") == 0)
    return scr_intl_list_format_parts(format, argc ? args[0] : NULL);
  if (strcmp(method, "resolvedOptions") == 0) {
    scr_intl_refuse("Intl.ListFormat.prototype.resolvedOptions");
    return NULL;
  }
  ScrJsonBuf message;
  scr_jb_init(&message);
  scr_jb_puts(&message, what);
  scr_jb_puts(&message, " is not a function");
  scr_throw_error(SCR_ERR_TYPE, scr_jb_finish(&message));
  return NULL;
}

static ScrDyn *scr_intl_list_format_get(void *ptr, const char *key, size_t len) {
  (void)ptr;
  static const char *const METHODS[] = { "format", "formatToParts", "resolvedOptions" };
  for (size_t i = 0; i < sizeof METHODS / sizeof *METHODS; i++) {
    if (strlen(METHODS[i]) == len && memcmp(key, METHODS[i], len) == 0) {
      scr_intl_refuse("a stored Intl formatter method");
      return NULL;
    }
  }
  return NULL;
}

static bool scr_intl_list_format_set(void *ptr, const char *key, size_t len, const ScrDyn *value) {
  (void)ptr;
  (void)key;
  (void)len;
  (void)value;
  return false;
}

static void scr_intl_list_format_ops_install(void) {
  static const ScrDynHandleOps ops = {
    .cls = "ListFormat",
    .retain = scr_intl_list_format_retain,
    .release = scr_intl_list_format_release,
    .invoke = scr_intl_list_format_invoke,
    .get = scr_intl_list_format_get,
    .set = scr_intl_list_format_set,
  };
  scr_dyn_handle_install(SCR_DYNH_INTL_LIST_FORMAT, &ops);
}

ScrDyn *scr_intl_list_format_new(ScrStr *locale, ScrDyn *options) {
  ScrIntlListFormat *format = scr_intl_list_format_resolve(locale, options, "Intl.ListFormat");
  if (format == NULL) return NULL;
  scr_intl_list_format_ops_install();
  ScrDyn *boxed = scr_dyn_new_handle(format, SCR_DYNH_INTL_LIST_FORMAT);
  scr_intl_list_format_release(format);
  return boxed;
}

ScrStr *scr_intl_list_format_format(ScrDyn *format, ScrDyn *list) {
  ScrIntlListFormat *value = scr_intl_list_format_of(format);
  return value == NULL ? NULL : scr_intl_list_format_run(value, list);
}
