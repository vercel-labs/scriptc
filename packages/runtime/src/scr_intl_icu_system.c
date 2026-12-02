/* ICU for the Intl unit on macOS: the system library, not the pack.

 Apple ships ICU as /usr/lib/libicucore.A.dylib, built with symbol renaming
 off, so its C API keeps the plain names. The pack links no ICU object: this
 unit opens the library once, resolves every entry point scr_intl.c calls
 (the list in scr_intl_icu.h is the `nm -u` set of that unit) and reports
 what is missing when it cannot.

 The library is ICU 78.1 on macOS 26 and 27, and its own data is CLDR 48.0.
 The pack ships icudt78l.dat (ICU 78.3, CLDR 48.2 -- the same file the Linux
 pack ships) and installs it with udata_setCommonData, so a darwin binary
 prints what the Linux one prints. ICU data is a binary format for one ICU
 major version, hence the major check: a macOS carrying a different ICU major
 gets a named refusal, never a format from another release's data. */
#include "scr_intl_icu.h"

#if defined(__APPLE__)

#include <dlfcn.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#include "scr_intl_icu_package.h"

#define SCR_INTL_ICU_LIBRARY "/usr/lib/libicucore.A.dylib"
#define SCR_INTL_ICU_MAJOR 78

/* Loader-only entry points: the version read and the refusal's reason, plus
 * the call that installs the data. */
static void (*scr_icu_get_version)(uint8_t *);
static const char *(*scr_icu_error_name)(UErrorCode);
static void (*scr_icu_set_common_data)(const void *, UErrorCode *);

/* Why the last scr_intl_icu_* call failed, for the refusal. */
static char scr_intl_icu_why[256];

/* The pointers scr_intl_icu.h declares. */
__typeof__(&u_charsToUChars) scr_icu_u_charsToUChars;
__typeof__(&u_memcpy) scr_icu_u_memcpy;
__typeof__(&u_setDataDirectory) scr_icu_u_setDataDirectory;
__typeof__(&u_strFromUTF8) scr_icu_u_strFromUTF8;
__typeof__(&ubrk_close) scr_icu_ubrk_close;
__typeof__(&ubrk_first) scr_icu_ubrk_first;
__typeof__(&ubrk_getRuleStatus) scr_icu_ubrk_getRuleStatus;
__typeof__(&ubrk_next) scr_icu_ubrk_next;
__typeof__(&ubrk_open) scr_icu_ubrk_open;
__typeof__(&ucal_clone) scr_icu_ucal_clone;
__typeof__(&ucal_close) scr_icu_ucal_close;
__typeof__(&ucal_openTimeZones) scr_icu_ucal_openTimeZones;
__typeof__(&ucal_setGregorianChange) scr_icu_ucal_setGregorianChange;
__typeof__(&ucfpos_close) scr_icu_ucfpos_close;
__typeof__(&ucfpos_constrainCategory) scr_icu_ucfpos_constrainCategory;
__typeof__(&ucfpos_getCategory) scr_icu_ucfpos_getCategory;
__typeof__(&ucfpos_getField) scr_icu_ucfpos_getField;
__typeof__(&ucfpos_getIndexes) scr_icu_ucfpos_getIndexes;
__typeof__(&ucfpos_open) scr_icu_ucfpos_open;
__typeof__(&ucal_setMillis) scr_icu_ucal_setMillis;
__typeof__(&ucol_close) scr_icu_ucol_close;
__typeof__(&ucol_open) scr_icu_ucol_open;
__typeof__(&ucol_setAttribute) scr_icu_ucol_setAttribute;
__typeof__(&ucol_strcollUTF8) scr_icu_ucol_strcollUTF8;
__typeof__(&ucurr_getDefaultFractionDigits) scr_icu_ucurr_getDefaultFractionDigits;
__typeof__(&udat_close) scr_icu_udat_close;
__typeof__(&udat_format) scr_icu_udat_format;
__typeof__(&udat_formatForFields) scr_icu_udat_formatForFields;
__typeof__(&udat_getCalendar) scr_icu_udat_getCalendar;
__typeof__(&udat_open) scr_icu_udat_open;
__typeof__(&udat_setCalendar) scr_icu_udat_setCalendar;
__typeof__(&udat_toPattern) scr_icu_udat_toPattern;
__typeof__(&udatpg_close) scr_icu_udatpg_close;
__typeof__(&udatpg_getBestPattern) scr_icu_udatpg_getBestPattern;
__typeof__(&udatpg_getBestPatternWithOptions) scr_icu_udatpg_getBestPatternWithOptions;
__typeof__(&udatpg_getDefaultHourCycle) scr_icu_udatpg_getDefaultHourCycle;
__typeof__(&udatpg_getSkeleton) scr_icu_udatpg_getSkeleton;
__typeof__(&udatpg_open) scr_icu_udatpg_open;
__typeof__(&udtitvfmt_close) scr_icu_udtitvfmt_close;
__typeof__(&udtitvfmt_closeResult) scr_icu_udtitvfmt_closeResult;
__typeof__(&udtitvfmt_formatToResult) scr_icu_udtitvfmt_formatToResult;
__typeof__(&udtitvfmt_open) scr_icu_udtitvfmt_open;
__typeof__(&udtitvfmt_openResult) scr_icu_udtitvfmt_openResult;
__typeof__(&udtitvfmt_resultAsValue) scr_icu_udtitvfmt_resultAsValue;
__typeof__(&uenum_close) scr_icu_uenum_close;
__typeof__(&uenum_next) scr_icu_uenum_next;
__typeof__(&uenum_reset) scr_icu_uenum_reset;
__typeof__(&uenum_unext) scr_icu_uenum_unext;
__typeof__(&ufieldpositer_close) scr_icu_ufieldpositer_close;
__typeof__(&ufieldpositer_next) scr_icu_ufieldpositer_next;
__typeof__(&ufieldpositer_open) scr_icu_ufieldpositer_open;
__typeof__(&ufmtval_getString) scr_icu_ufmtval_getString;
__typeof__(&ufmtval_nextPosition) scr_icu_ufmtval_nextPosition;
__typeof__(&ulistfmt_close) scr_icu_ulistfmt_close;
__typeof__(&ulistfmt_format) scr_icu_ulistfmt_format;
__typeof__(&ulistfmt_openForType) scr_icu_ulistfmt_openForType;
__typeof__(&uloc_addLikelySubtags) scr_icu_uloc_addLikelySubtags;
__typeof__(&uloc_forLanguageTag) scr_icu_uloc_forLanguageTag;
__typeof__(&uloc_getCountry) scr_icu_uloc_getCountry;
__typeof__(&uloc_getDefault) scr_icu_uloc_getDefault;
__typeof__(&uloc_getISO3Country) scr_icu_uloc_getISO3Country;
__typeof__(&uloc_getLanguage) scr_icu_uloc_getLanguage;
__typeof__(&uloc_getScript) scr_icu_uloc_getScript;
__typeof__(&uloc_getVariant) scr_icu_uloc_getVariant;
__typeof__(&uloc_openAvailableByType) scr_icu_uloc_openAvailableByType;
__typeof__(&uloc_toLanguageTag) scr_icu_uloc_toLanguageTag;
__typeof__(&unum_close) scr_icu_unum_close;
__typeof__(&unum_open) scr_icu_unum_open;
__typeof__(&unumf_close) scr_icu_unumf_close;
__typeof__(&unumf_closeResult) scr_icu_unumf_closeResult;
__typeof__(&unumf_formatDouble) scr_icu_unumf_formatDouble;
__typeof__(&unumf_openForSkeletonAndLocale) scr_icu_unumf_openForSkeletonAndLocale;
__typeof__(&unumf_openResult) scr_icu_unumf_openResult;
__typeof__(&unumf_resultAsValue) scr_icu_unumf_resultAsValue;
__typeof__(&unumf_resultGetAllFieldPositions) scr_icu_unumf_resultGetAllFieldPositions;
__typeof__(&unumrf_close) scr_icu_unumrf_close;
__typeof__(&unumrf_closeResult) scr_icu_unumrf_closeResult;
__typeof__(&unumrf_formatDoubleRange) scr_icu_unumrf_formatDoubleRange;
__typeof__(&unumrf_openForSkeletonWithCollapseAndIdentityFallback) scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback;
__typeof__(&unumrf_openResult) scr_icu_unumrf_openResult;
__typeof__(&unumrf_resultAsValue) scr_icu_unumrf_resultAsValue;
__typeof__(&unumsys_close) scr_icu_unumsys_close;
__typeof__(&unumsys_isAlgorithmic) scr_icu_unumsys_isAlgorithmic;
__typeof__(&unumsys_openByName) scr_icu_unumsys_openByName;
__typeof__(&ures_close) scr_icu_ures_close;
__typeof__(&ures_getByKey) scr_icu_ures_getByKey;
__typeof__(&ures_getUTF8String) scr_icu_ures_getUTF8String;
__typeof__(&ures_openDirect) scr_icu_ures_openDirect;
__typeof__(&ucfpos_close) scr_icu_ucfpos_close;
__typeof__(&ucfpos_constrainCategory) scr_icu_ucfpos_constrainCategory;
__typeof__(&ucfpos_getCategory) scr_icu_ucfpos_getCategory;
__typeof__(&ucfpos_getField) scr_icu_ucfpos_getField;
__typeof__(&ucfpos_getIndexes) scr_icu_ucfpos_getIndexes;
__typeof__(&ucfpos_open) scr_icu_ucfpos_open;
__typeof__(&udat_formatForFields) scr_icu_udat_formatForFields;
__typeof__(&udtitvfmt_close) scr_icu_udtitvfmt_close;
__typeof__(&udtitvfmt_closeResult) scr_icu_udtitvfmt_closeResult;
__typeof__(&udtitvfmt_formatCalendarToResult) scr_icu_udtitvfmt_formatCalendarToResult;
__typeof__(&udtitvfmt_formatToResult) scr_icu_udtitvfmt_formatToResult;
__typeof__(&udtitvfmt_open) scr_icu_udtitvfmt_open;
__typeof__(&udtitvfmt_openResult) scr_icu_udtitvfmt_openResult;
__typeof__(&udtitvfmt_resultAsValue) scr_icu_udtitvfmt_resultAsValue;
__typeof__(&ufieldpositer_close) scr_icu_ufieldpositer_close;
__typeof__(&ufieldpositer_next) scr_icu_ufieldpositer_next;
__typeof__(&ufieldpositer_open) scr_icu_ufieldpositer_open;
__typeof__(&ufmtval_nextPosition) scr_icu_ufmtval_nextPosition;
__typeof__(&unumf_resultGetAllFieldPositions) scr_icu_unumf_resultGetAllFieldPositions;
__typeof__(&unumrf_close) scr_icu_unumrf_close;
__typeof__(&unumrf_closeResult) scr_icu_unumrf_closeResult;
__typeof__(&unumrf_formatDoubleRange) scr_icu_unumrf_formatDoubleRange;
__typeof__(&unumrf_openForSkeletonWithCollapseAndIdentityFallback) scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback;
__typeof__(&unumrf_openResult) scr_icu_unumrf_openResult;
__typeof__(&unumrf_resultAsValue) scr_icu_unumrf_resultAsValue;
__typeof__(&unumsys_getName) scr_icu_unumsys_getName;
__typeof__(&unumsys_open) scr_icu_unumsys_open;

const char *scr_intl_icu_detail(void) { return scr_intl_icu_why; }

/** dlopen + dlsym one entry point; fills scr_intl_icu_why and returns false
 * when the library does not have it. */
static bool scr_intl_icu_resolve(void *library, const char *name, void **slot) {
  void *symbol = dlsym(library, name);
  if (symbol == NULL) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why, "%s exports no %s", SCR_INTL_ICU_LIBRARY,
             name);
    return false;
  }
  *slot = symbol;
  return true;
}

bool scr_intl_icu_open(void) {
  void *library = dlopen(SCR_INTL_ICU_LIBRARY, RTLD_NOW | RTLD_LOCAL);
  if (library == NULL) {
    const char *why = dlerror();
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why, "%s did not open: %s", SCR_INTL_ICU_LIBRARY,
             why == NULL ? "unknown error" : why);
    return false;
  }
  if (!scr_intl_icu_resolve(library, "u_getVersion", (void **)&scr_icu_get_version)) return false;
  uint8_t version[4] = { 0, 0, 0, 0 };
  scr_icu_get_version(version);
  if (version[0] != SCR_INTL_ICU_MAJOR) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why,
             "%s is ICU %u.%u, and the runtime pack's data is ICU %d", SCR_INTL_ICU_LIBRARY,
             (unsigned)version[0], (unsigned)version[1], SCR_INTL_ICU_MAJOR);
    return false;
  }
  if (!scr_intl_icu_resolve(library, "u_errorName", (void **)&scr_icu_error_name)) return false;
  if (!scr_intl_icu_resolve(library, "udata_setCommonData", (void **)&scr_icu_set_common_data))
    return false;
  static const struct {
    const char *name;
    void **slot;
  } entries[] = {
    { "u_charsToUChars", (void **)&scr_icu_u_charsToUChars },
    { "u_memcpy", (void **)&scr_icu_u_memcpy },
    { "u_setDataDirectory", (void **)&scr_icu_u_setDataDirectory },
    { "u_strFromUTF8", (void **)&scr_icu_u_strFromUTF8 },
    { "ubrk_close", (void **)&scr_icu_ubrk_close },
    { "ubrk_first", (void **)&scr_icu_ubrk_first },
    { "ubrk_getRuleStatus", (void **)&scr_icu_ubrk_getRuleStatus },
    { "ubrk_next", (void **)&scr_icu_ubrk_next },
    { "ubrk_open", (void **)&scr_icu_ubrk_open },
    { "ucal_clone", (void **)&scr_icu_ucal_clone },
    { "ucal_close", (void **)&scr_icu_ucal_close },
    { "ucal_openTimeZones", (void **)&scr_icu_ucal_openTimeZones },
    { "ucal_setGregorianChange", (void **)&scr_icu_ucal_setGregorianChange },
    { "ucfpos_close", (void **)&scr_icu_ucfpos_close },
    { "ucfpos_constrainCategory", (void **)&scr_icu_ucfpos_constrainCategory },
    { "ucfpos_getCategory", (void **)&scr_icu_ucfpos_getCategory },
    { "ucfpos_getField", (void **)&scr_icu_ucfpos_getField },
    { "ucfpos_getIndexes", (void **)&scr_icu_ucfpos_getIndexes },
    { "ucfpos_open", (void **)&scr_icu_ucfpos_open },
    { "ucal_setMillis", (void **)&scr_icu_ucal_setMillis },
    { "ucol_close", (void **)&scr_icu_ucol_close },
  { "ucol_open", (void **)&scr_icu_ucol_open },
  { "ucol_setAttribute", (void **)&scr_icu_ucol_setAttribute },
  { "ucol_strcollUTF8", (void **)&scr_icu_ucol_strcollUTF8 },
  { "ucurr_getDefaultFractionDigits", (void **)&scr_icu_ucurr_getDefaultFractionDigits },
    { "udat_close", (void **)&scr_icu_udat_close },
    { "udat_format", (void **)&scr_icu_udat_format },
    { "udat_formatForFields", (void **)&scr_icu_udat_formatForFields },
    { "udat_getCalendar", (void **)&scr_icu_udat_getCalendar },
    { "udat_open", (void **)&scr_icu_udat_open },
    { "udat_setCalendar", (void **)&scr_icu_udat_setCalendar },
    { "udat_toPattern", (void **)&scr_icu_udat_toPattern },
    { "udatpg_close", (void **)&scr_icu_udatpg_close },
    { "udatpg_getBestPattern", (void **)&scr_icu_udatpg_getBestPattern },
    { "udatpg_getBestPatternWithOptions", (void **)&scr_icu_udatpg_getBestPatternWithOptions },
    { "udatpg_getDefaultHourCycle", (void **)&scr_icu_udatpg_getDefaultHourCycle },
    { "udatpg_getSkeleton", (void **)&scr_icu_udatpg_getSkeleton },
    { "udatpg_open", (void **)&scr_icu_udatpg_open },
    { "udtitvfmt_close", (void **)&scr_icu_udtitvfmt_close },
    { "udtitvfmt_closeResult", (void **)&scr_icu_udtitvfmt_closeResult },
    { "udtitvfmt_formatToResult", (void **)&scr_icu_udtitvfmt_formatToResult },
    { "udtitvfmt_open", (void **)&scr_icu_udtitvfmt_open },
    { "udtitvfmt_openResult", (void **)&scr_icu_udtitvfmt_openResult },
    { "udtitvfmt_resultAsValue", (void **)&scr_icu_udtitvfmt_resultAsValue },
    { "uenum_close", (void **)&scr_icu_uenum_close },
    { "uenum_next", (void **)&scr_icu_uenum_next },
    { "uenum_reset", (void **)&scr_icu_uenum_reset },
    { "uenum_unext", (void **)&scr_icu_uenum_unext },
    { "ufieldpositer_close", (void **)&scr_icu_ufieldpositer_close },
    { "ufieldpositer_next", (void **)&scr_icu_ufieldpositer_next },
    { "ufieldpositer_open", (void **)&scr_icu_ufieldpositer_open },
    { "ufmtval_getString", (void **)&scr_icu_ufmtval_getString },
    { "ufmtval_nextPosition", (void **)&scr_icu_ufmtval_nextPosition },
    { "ulistfmt_close", (void **)&scr_icu_ulistfmt_close },
    { "ulistfmt_format", (void **)&scr_icu_ulistfmt_format },
    { "ulistfmt_openForType", (void **)&scr_icu_ulistfmt_openForType },
    { "uloc_addLikelySubtags", (void **)&scr_icu_uloc_addLikelySubtags },
    { "uloc_forLanguageTag", (void **)&scr_icu_uloc_forLanguageTag },
    { "uloc_getCountry", (void **)&scr_icu_uloc_getCountry },
    { "uloc_getDefault", (void **)&scr_icu_uloc_getDefault },
    { "uloc_getISO3Country", (void **)&scr_icu_uloc_getISO3Country },
    { "uloc_getLanguage", (void **)&scr_icu_uloc_getLanguage },
    { "uloc_getScript", (void **)&scr_icu_uloc_getScript },
    { "uloc_getVariant", (void **)&scr_icu_uloc_getVariant },
    { "uloc_openAvailableByType", (void **)&scr_icu_uloc_openAvailableByType },
    { "uloc_toLanguageTag", (void **)&scr_icu_uloc_toLanguageTag },
    { "unum_close", (void **)&scr_icu_unum_close },
    { "unum_open", (void **)&scr_icu_unum_open },
    { "unumf_close", (void **)&scr_icu_unumf_close },
    { "unumf_closeResult", (void **)&scr_icu_unumf_closeResult },
    { "unumf_formatDouble", (void **)&scr_icu_unumf_formatDouble },
    { "unumf_openForSkeletonAndLocale", (void **)&scr_icu_unumf_openForSkeletonAndLocale },
    { "unumf_openResult", (void **)&scr_icu_unumf_openResult },
    { "unumf_resultAsValue", (void **)&scr_icu_unumf_resultAsValue },
    { "unumf_resultGetAllFieldPositions", (void **)&scr_icu_unumf_resultGetAllFieldPositions },
    { "unumrf_close", (void **)&scr_icu_unumrf_close },
    { "unumrf_closeResult", (void **)&scr_icu_unumrf_closeResult },
    { "unumrf_formatDoubleRange", (void **)&scr_icu_unumrf_formatDoubleRange },
    { "unumrf_openForSkeletonWithCollapseAndIdentityFallback", (void **)&scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback },
    { "unumrf_openResult", (void **)&scr_icu_unumrf_openResult },
    { "unumrf_resultAsValue", (void **)&scr_icu_unumrf_resultAsValue },
    { "unumsys_close", (void **)&scr_icu_unumsys_close },
    { "unumsys_isAlgorithmic", (void **)&scr_icu_unumsys_isAlgorithmic },
    { "unumsys_openByName", (void **)&scr_icu_unumsys_openByName },
    { "ures_close", (void **)&scr_icu_ures_close },
    { "ures_getByKey", (void **)&scr_icu_ures_getByKey },
    { "ures_getUTF8String", (void **)&scr_icu_ures_getUTF8String },
    { "ures_openDirect", (void **)&scr_icu_ures_openDirect },
    { "ucfpos_close", (void **)&scr_icu_ucfpos_close },
    { "ucfpos_constrainCategory", (void **)&scr_icu_ucfpos_constrainCategory },
    { "ucfpos_getCategory", (void **)&scr_icu_ucfpos_getCategory },
    { "ucfpos_getField", (void **)&scr_icu_ucfpos_getField },
    { "ucfpos_getIndexes", (void **)&scr_icu_ucfpos_getIndexes },
    { "ucfpos_open", (void **)&scr_icu_ucfpos_open },
    { "udat_formatForFields", (void **)&scr_icu_udat_formatForFields },
    { "udtitvfmt_close", (void **)&scr_icu_udtitvfmt_close },
    { "udtitvfmt_closeResult", (void **)&scr_icu_udtitvfmt_closeResult },
    { "udtitvfmt_formatCalendarToResult", (void **)&scr_icu_udtitvfmt_formatCalendarToResult },
    { "udtitvfmt_formatToResult", (void **)&scr_icu_udtitvfmt_formatToResult },
    { "udtitvfmt_open", (void **)&scr_icu_udtitvfmt_open },
    { "udtitvfmt_openResult", (void **)&scr_icu_udtitvfmt_openResult },
    { "udtitvfmt_resultAsValue", (void **)&scr_icu_udtitvfmt_resultAsValue },
    { "ufieldpositer_close", (void **)&scr_icu_ufieldpositer_close },
    { "ufieldpositer_next", (void **)&scr_icu_ufieldpositer_next },
    { "ufieldpositer_open", (void **)&scr_icu_ufieldpositer_open },
    { "ufmtval_nextPosition", (void **)&scr_icu_ufmtval_nextPosition },
    { "unumf_resultGetAllFieldPositions", (void **)&scr_icu_unumf_resultGetAllFieldPositions },
    { "unumrf_close", (void **)&scr_icu_unumrf_close },
    { "unumrf_closeResult", (void **)&scr_icu_unumrf_closeResult },
    { "unumrf_formatDoubleRange", (void **)&scr_icu_unumrf_formatDoubleRange },
    { "unumrf_openForSkeletonWithCollapseAndIdentityFallback", (void **)&scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback },
    { "unumrf_openResult", (void **)&scr_icu_unumrf_openResult },
    { "unumrf_resultAsValue", (void **)&scr_icu_unumrf_resultAsValue },
    { "unumsys_getName", (void **)&scr_icu_unumsys_getName },
    { "unumsys_open", (void **)&scr_icu_unumsys_open },
  };
  for (size_t i = 0; i < sizeof entries / sizeof *entries; i++)
    if (!scr_intl_icu_resolve(library, entries[i].name, entries[i].slot)) return false;
  return true;
}

bool scr_intl_icu_data(const char *path) {
  int fd = open(path, O_RDONLY);
  if (fd < 0) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why, "%s did not open", path);
    return false;
  }
  struct stat info;
  if (fstat(fd, &info) != 0 || info.st_size <= 0) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why, "%s is not a readable file", path);
    close(fd);
    return false;
  }
  /* ICU holds the mapping for the process lifetime: it is never unmapped. */
  void *data = mmap(NULL, (size_t)info.st_size, PROT_READ, MAP_PRIVATE, fd, 0);
  close(fd);
  if (data == MAP_FAILED) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why, "%s did not map", path);
    return false;
  }
  if (!scr_intl_icu_package_sane((const unsigned char *)data, (size_t)info.st_size)) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why,
             "%s is not a whole ICU package (%lld bytes)", path, (long long)info.st_size);
    munmap(data, (size_t)info.st_size);
    return false;
  }
  UErrorCode status = U_ZERO_ERROR;
  scr_icu_set_common_data(data, &status);
  if (U_FAILURE(status)) {
    snprintf(scr_intl_icu_why, sizeof scr_intl_icu_why, "ICU rejected %s: %s", path,
             scr_icu_error_name(status));
    return false;
  }
  return true;
}

#else

/* Nothing to load: a pack that links ICU carries it, and Windows refuses
 * Intl instead of reaching for its system icu.dll. */
typedef int scr_intl_icu_system_unused;

#endif /* __APPLE__ */
