/* ICU entry points for the Intl unit, per platform.

 Linux and every other pack that builds ICU link the pack's own copy (built
 from the pinned release with symbol renaming ON, so every entry point is
 `unum_open_78`): the headers below, as before.

 macOS ships no ICU objects. The system /usr/lib/libicucore.A.dylib is the
 same C API with renaming OFF, so the pack resolves the entry points it calls
 once per process (dlopen + dlsym, scr_intl_icu_system.c) and calls through
 the pointers. Types, constants and prototypes still come from the pinned
 ICU headers, so a call site reads exactly as on Linux. The function-like
 macros below are what send each call through its pointer; the list is the
 `nm -u` set of the compiled unit, so it is exactly what that unit uses.

 Windows keeps its read: Intl there is a named refusal (its system icu.dll
 is ICU 72), so this header is unchanged there. */
#ifndef SCR_INTL_ICU_H
#define SCR_INTL_ICU_H

#if defined(__APPLE__)
/* libicucore is built with symbol renaming off, so its C API keeps the plain
 * names (`unum_open`, not `unum_open_78`) and the headers must declare plain
 * names to match. uconfig.h takes this before it sets a default. */
#ifndef U_DISABLE_RENAMING
#define U_DISABLE_RENAMING 1
#endif
#endif

#include <unicode/ubrk.h>
#include <unicode/ucal.h>
#include <unicode/ucol.h>
#include <unicode/ucurr.h>
#include <unicode/udat.h>
#include <unicode/udatpg.h>
#include <unicode/udata.h>
#include <unicode/uenum.h>
#include <unicode/uloc.h>
#include <unicode/ulistformatter.h>
#include <unicode/unum.h>
#include <unicode/ures.h>
#include <unicode/unumberformatter.h>
#include <unicode/udateintervalformat.h>
#include <unicode/ufieldpositer.h>
#include <unicode/uformattednumber.h>
#include <unicode/uformattedvalue.h>
#include <unicode/unumberrangeformatter.h>
#include <unicode/unumsys.h>
#include <unicode/ustring.h>

#if defined(__APPLE__)

#include <stdbool.h>

/* Resolved from the system library by scr_intl_icu_system.c. */
extern __typeof__(&u_charsToUChars) scr_icu_u_charsToUChars;
extern __typeof__(&u_memcpy) scr_icu_u_memcpy;
extern __typeof__(&u_setDataDirectory) scr_icu_u_setDataDirectory;
extern __typeof__(&u_strFromUTF8) scr_icu_u_strFromUTF8;
extern __typeof__(&ubrk_close) scr_icu_ubrk_close;
extern __typeof__(&ubrk_first) scr_icu_ubrk_first;
extern __typeof__(&ubrk_getRuleStatus) scr_icu_ubrk_getRuleStatus;
extern __typeof__(&ubrk_next) scr_icu_ubrk_next;
extern __typeof__(&ubrk_open) scr_icu_ubrk_open;
extern __typeof__(&ucal_clone) scr_icu_ucal_clone;
extern __typeof__(&ucal_close) scr_icu_ucal_close;
extern __typeof__(&ucal_openTimeZones) scr_icu_ucal_openTimeZones;
extern __typeof__(&ucal_setGregorianChange) scr_icu_ucal_setGregorianChange;
extern __typeof__(&ucfpos_close) scr_icu_ucfpos_close;
extern __typeof__(&ucfpos_constrainCategory) scr_icu_ucfpos_constrainCategory;
extern __typeof__(&ucfpos_getCategory) scr_icu_ucfpos_getCategory;
extern __typeof__(&ucfpos_getField) scr_icu_ucfpos_getField;
extern __typeof__(&ucfpos_getIndexes) scr_icu_ucfpos_getIndexes;
extern __typeof__(&ucfpos_open) scr_icu_ucfpos_open;
extern __typeof__(&ucal_setMillis) scr_icu_ucal_setMillis;
extern __typeof__(&ucol_close) scr_icu_ucol_close;
extern __typeof__(&ucol_open) scr_icu_ucol_open;
extern __typeof__(&ucol_setAttribute) scr_icu_ucol_setAttribute;
extern __typeof__(&ucol_strcollUTF8) scr_icu_ucol_strcollUTF8;
extern __typeof__(&ucurr_getDefaultFractionDigits) scr_icu_ucurr_getDefaultFractionDigits;
extern __typeof__(&udat_close) scr_icu_udat_close;
extern __typeof__(&udat_format) scr_icu_udat_format;
extern __typeof__(&udat_formatForFields) scr_icu_udat_formatForFields;
extern __typeof__(&udat_getCalendar) scr_icu_udat_getCalendar;
extern __typeof__(&udat_open) scr_icu_udat_open;
extern __typeof__(&udat_setCalendar) scr_icu_udat_setCalendar;
extern __typeof__(&udat_toPattern) scr_icu_udat_toPattern;
extern __typeof__(&udatpg_close) scr_icu_udatpg_close;
extern __typeof__(&udatpg_getBestPattern) scr_icu_udatpg_getBestPattern;
extern __typeof__(&udatpg_getBestPatternWithOptions) scr_icu_udatpg_getBestPatternWithOptions;
extern __typeof__(&udatpg_getDefaultHourCycle) scr_icu_udatpg_getDefaultHourCycle;
extern __typeof__(&udatpg_getSkeleton) scr_icu_udatpg_getSkeleton;
extern __typeof__(&udatpg_open) scr_icu_udatpg_open;
extern __typeof__(&udtitvfmt_close) scr_icu_udtitvfmt_close;
extern __typeof__(&udtitvfmt_closeResult) scr_icu_udtitvfmt_closeResult;
extern __typeof__(&udtitvfmt_formatToResult) scr_icu_udtitvfmt_formatToResult;
extern __typeof__(&udtitvfmt_open) scr_icu_udtitvfmt_open;
extern __typeof__(&udtitvfmt_openResult) scr_icu_udtitvfmt_openResult;
extern __typeof__(&udtitvfmt_resultAsValue) scr_icu_udtitvfmt_resultAsValue;
extern __typeof__(&uenum_close) scr_icu_uenum_close;
extern __typeof__(&uenum_next) scr_icu_uenum_next;
extern __typeof__(&uenum_reset) scr_icu_uenum_reset;
extern __typeof__(&uenum_unext) scr_icu_uenum_unext;
extern __typeof__(&ufieldpositer_close) scr_icu_ufieldpositer_close;
extern __typeof__(&ufieldpositer_next) scr_icu_ufieldpositer_next;
extern __typeof__(&ufieldpositer_open) scr_icu_ufieldpositer_open;
extern __typeof__(&ufmtval_getString) scr_icu_ufmtval_getString;
extern __typeof__(&ufmtval_nextPosition) scr_icu_ufmtval_nextPosition;
extern __typeof__(&ulistfmt_close) scr_icu_ulistfmt_close;
extern __typeof__(&ulistfmt_format) scr_icu_ulistfmt_format;
extern __typeof__(&ulistfmt_openForType) scr_icu_ulistfmt_openForType;
extern __typeof__(&uloc_addLikelySubtags) scr_icu_uloc_addLikelySubtags;
extern __typeof__(&uloc_forLanguageTag) scr_icu_uloc_forLanguageTag;
extern __typeof__(&uloc_getCountry) scr_icu_uloc_getCountry;
extern __typeof__(&uloc_getDefault) scr_icu_uloc_getDefault;
extern __typeof__(&uloc_getISO3Country) scr_icu_uloc_getISO3Country;
extern __typeof__(&uloc_getLanguage) scr_icu_uloc_getLanguage;
extern __typeof__(&uloc_getScript) scr_icu_uloc_getScript;
extern __typeof__(&uloc_getVariant) scr_icu_uloc_getVariant;
extern __typeof__(&uloc_openAvailableByType) scr_icu_uloc_openAvailableByType;
extern __typeof__(&uloc_toLanguageTag) scr_icu_uloc_toLanguageTag;
extern __typeof__(&unum_close) scr_icu_unum_close;
extern __typeof__(&unum_open) scr_icu_unum_open;
extern __typeof__(&unumf_close) scr_icu_unumf_close;
extern __typeof__(&unumf_closeResult) scr_icu_unumf_closeResult;
extern __typeof__(&unumf_formatDouble) scr_icu_unumf_formatDouble;
extern __typeof__(&unumf_openForSkeletonAndLocale) scr_icu_unumf_openForSkeletonAndLocale;
extern __typeof__(&unumf_openResult) scr_icu_unumf_openResult;
extern __typeof__(&unumf_resultAsValue) scr_icu_unumf_resultAsValue;
extern __typeof__(&unumf_resultGetAllFieldPositions) scr_icu_unumf_resultGetAllFieldPositions;
extern __typeof__(&unumrf_close) scr_icu_unumrf_close;
extern __typeof__(&unumrf_closeResult) scr_icu_unumrf_closeResult;
extern __typeof__(&unumrf_formatDoubleRange) scr_icu_unumrf_formatDoubleRange;
extern __typeof__(&unumrf_openForSkeletonWithCollapseAndIdentityFallback) scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback;
extern __typeof__(&unumrf_openResult) scr_icu_unumrf_openResult;
extern __typeof__(&unumrf_resultAsValue) scr_icu_unumrf_resultAsValue;
extern __typeof__(&unumsys_close) scr_icu_unumsys_close;
extern __typeof__(&unumsys_isAlgorithmic) scr_icu_unumsys_isAlgorithmic;
extern __typeof__(&unumsys_openByName) scr_icu_unumsys_openByName;
extern __typeof__(&ures_close) scr_icu_ures_close;
extern __typeof__(&ures_getByKey) scr_icu_ures_getByKey;
extern __typeof__(&ures_getUTF8String) scr_icu_ures_getUTF8String;
extern __typeof__(&ures_openDirect) scr_icu_ures_openDirect;
extern __typeof__(&ucfpos_close) scr_icu_ucfpos_close;
extern __typeof__(&ucfpos_constrainCategory) scr_icu_ucfpos_constrainCategory;
extern __typeof__(&ucfpos_getCategory) scr_icu_ucfpos_getCategory;
extern __typeof__(&ucfpos_getField) scr_icu_ucfpos_getField;
extern __typeof__(&ucfpos_getIndexes) scr_icu_ucfpos_getIndexes;
extern __typeof__(&ucfpos_open) scr_icu_ucfpos_open;
extern __typeof__(&udat_formatForFields) scr_icu_udat_formatForFields;
extern __typeof__(&udtitvfmt_close) scr_icu_udtitvfmt_close;
extern __typeof__(&udtitvfmt_closeResult) scr_icu_udtitvfmt_closeResult;
extern __typeof__(&udtitvfmt_formatCalendarToResult) scr_icu_udtitvfmt_formatCalendarToResult;
extern __typeof__(&udtitvfmt_formatToResult) scr_icu_udtitvfmt_formatToResult;
extern __typeof__(&udtitvfmt_open) scr_icu_udtitvfmt_open;
extern __typeof__(&udtitvfmt_openResult) scr_icu_udtitvfmt_openResult;
extern __typeof__(&udtitvfmt_resultAsValue) scr_icu_udtitvfmt_resultAsValue;
extern __typeof__(&ufieldpositer_close) scr_icu_ufieldpositer_close;
extern __typeof__(&ufieldpositer_next) scr_icu_ufieldpositer_next;
extern __typeof__(&ufieldpositer_open) scr_icu_ufieldpositer_open;
extern __typeof__(&ufmtval_nextPosition) scr_icu_ufmtval_nextPosition;
extern __typeof__(&unumf_resultGetAllFieldPositions) scr_icu_unumf_resultGetAllFieldPositions;
extern __typeof__(&unumrf_close) scr_icu_unumrf_close;
extern __typeof__(&unumrf_closeResult) scr_icu_unumrf_closeResult;
extern __typeof__(&unumrf_formatDoubleRange) scr_icu_unumrf_formatDoubleRange;
extern __typeof__(&unumrf_openForSkeletonWithCollapseAndIdentityFallback) scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback;
extern __typeof__(&unumrf_openResult) scr_icu_unumrf_openResult;
extern __typeof__(&unumrf_resultAsValue) scr_icu_unumrf_resultAsValue;
extern __typeof__(&unumsys_getName) scr_icu_unumsys_getName;
extern __typeof__(&unumsys_open) scr_icu_unumsys_open;

#define u_charsToUChars(...) (scr_icu_u_charsToUChars(__VA_ARGS__))
#define u_memcpy(...) (scr_icu_u_memcpy(__VA_ARGS__))
#define u_setDataDirectory(...) (scr_icu_u_setDataDirectory(__VA_ARGS__))
#define u_strFromUTF8(...) (scr_icu_u_strFromUTF8(__VA_ARGS__))
#define ubrk_close(...) (scr_icu_ubrk_close(__VA_ARGS__))
#define ubrk_first(...) (scr_icu_ubrk_first(__VA_ARGS__))
#define ubrk_getRuleStatus(...) (scr_icu_ubrk_getRuleStatus(__VA_ARGS__))
#define ubrk_next(...) (scr_icu_ubrk_next(__VA_ARGS__))
#define ubrk_open(...) (scr_icu_ubrk_open(__VA_ARGS__))
#define ucal_clone(...) (scr_icu_ucal_clone(__VA_ARGS__))
#define ucal_close(...) (scr_icu_ucal_close(__VA_ARGS__))
#define ucal_openTimeZones(...) (scr_icu_ucal_openTimeZones(__VA_ARGS__))
#define ucal_setGregorianChange(...) (scr_icu_ucal_setGregorianChange(__VA_ARGS__))
#define ucfpos_close(...) (scr_icu_ucfpos_close(__VA_ARGS__))
#define ucfpos_constrainCategory(...) (scr_icu_ucfpos_constrainCategory(__VA_ARGS__))
#define ucfpos_getCategory(...) (scr_icu_ucfpos_getCategory(__VA_ARGS__))
#define ucfpos_getField(...) (scr_icu_ucfpos_getField(__VA_ARGS__))
#define ucfpos_getIndexes(...) (scr_icu_ucfpos_getIndexes(__VA_ARGS__))
#define ucfpos_open(...) (scr_icu_ucfpos_open(__VA_ARGS__))
#define ucal_setMillis(...) (scr_icu_ucal_setMillis(__VA_ARGS__))
#define ucol_close(...) (scr_icu_ucol_close(__VA_ARGS__))
#define ucol_open(...) (scr_icu_ucol_open(__VA_ARGS__))
#define ucol_setAttribute(...) (scr_icu_ucol_setAttribute(__VA_ARGS__))
#define ucol_strcollUTF8(...) (scr_icu_ucol_strcollUTF8(__VA_ARGS__))
#define ucurr_getDefaultFractionDigits(...) (scr_icu_ucurr_getDefaultFractionDigits(__VA_ARGS__))
#define udat_close(...) (scr_icu_udat_close(__VA_ARGS__))
#define udat_format(...) (scr_icu_udat_format(__VA_ARGS__))
#define udat_formatForFields(...) (scr_icu_udat_formatForFields(__VA_ARGS__))
#define udat_getCalendar(...) (scr_icu_udat_getCalendar(__VA_ARGS__))
#define udat_open(...) (scr_icu_udat_open(__VA_ARGS__))
#define udat_setCalendar(...) (scr_icu_udat_setCalendar(__VA_ARGS__))
#define udat_toPattern(...) (scr_icu_udat_toPattern(__VA_ARGS__))
#define udatpg_close(...) (scr_icu_udatpg_close(__VA_ARGS__))
#define udatpg_getBestPattern(...) (scr_icu_udatpg_getBestPattern(__VA_ARGS__))
#define udatpg_getBestPatternWithOptions(...) (scr_icu_udatpg_getBestPatternWithOptions(__VA_ARGS__))
#define udatpg_getDefaultHourCycle(...) (scr_icu_udatpg_getDefaultHourCycle(__VA_ARGS__))
#define udatpg_getSkeleton(...) (scr_icu_udatpg_getSkeleton(__VA_ARGS__))
#define udatpg_open(...) (scr_icu_udatpg_open(__VA_ARGS__))
#define udtitvfmt_close(...) (scr_icu_udtitvfmt_close(__VA_ARGS__))
#define udtitvfmt_closeResult(...) (scr_icu_udtitvfmt_closeResult(__VA_ARGS__))
#define udtitvfmt_formatToResult(...) (scr_icu_udtitvfmt_formatToResult(__VA_ARGS__))
#define udtitvfmt_open(...) (scr_icu_udtitvfmt_open(__VA_ARGS__))
#define udtitvfmt_openResult(...) (scr_icu_udtitvfmt_openResult(__VA_ARGS__))
#define udtitvfmt_resultAsValue(...) (scr_icu_udtitvfmt_resultAsValue(__VA_ARGS__))
#define uenum_close(...) (scr_icu_uenum_close(__VA_ARGS__))
#define uenum_next(...) (scr_icu_uenum_next(__VA_ARGS__))
#define uenum_reset(...) (scr_icu_uenum_reset(__VA_ARGS__))
#define uenum_unext(...) (scr_icu_uenum_unext(__VA_ARGS__))
#define ufieldpositer_close(...) (scr_icu_ufieldpositer_close(__VA_ARGS__))
#define ufieldpositer_next(...) (scr_icu_ufieldpositer_next(__VA_ARGS__))
#define ufieldpositer_open(...) (scr_icu_ufieldpositer_open(__VA_ARGS__))
#define ufmtval_getString(...) (scr_icu_ufmtval_getString(__VA_ARGS__))
#define ufmtval_nextPosition(...) (scr_icu_ufmtval_nextPosition(__VA_ARGS__))
#define ulistfmt_close(...) (scr_icu_ulistfmt_close(__VA_ARGS__))
#define ulistfmt_format(...) (scr_icu_ulistfmt_format(__VA_ARGS__))
#define ulistfmt_openForType(...) (scr_icu_ulistfmt_openForType(__VA_ARGS__))
#define uloc_addLikelySubtags(...) (scr_icu_uloc_addLikelySubtags(__VA_ARGS__))
#define uloc_forLanguageTag(...) (scr_icu_uloc_forLanguageTag(__VA_ARGS__))
#define uloc_getCountry(...) (scr_icu_uloc_getCountry(__VA_ARGS__))
#define uloc_getDefault(...) (scr_icu_uloc_getDefault(__VA_ARGS__))
#define uloc_getISO3Country(...) (scr_icu_uloc_getISO3Country(__VA_ARGS__))
#define uloc_getLanguage(...) (scr_icu_uloc_getLanguage(__VA_ARGS__))
#define uloc_getScript(...) (scr_icu_uloc_getScript(__VA_ARGS__))
#define uloc_getVariant(...) (scr_icu_uloc_getVariant(__VA_ARGS__))
#define uloc_openAvailableByType(...) (scr_icu_uloc_openAvailableByType(__VA_ARGS__))
#define uloc_toLanguageTag(...) (scr_icu_uloc_toLanguageTag(__VA_ARGS__))
#define unum_close(...) (scr_icu_unum_close(__VA_ARGS__))
#define unum_open(...) (scr_icu_unum_open(__VA_ARGS__))
#define unumf_close(...) (scr_icu_unumf_close(__VA_ARGS__))
#define unumf_closeResult(...) (scr_icu_unumf_closeResult(__VA_ARGS__))
#define unumf_formatDouble(...) (scr_icu_unumf_formatDouble(__VA_ARGS__))
#define unumf_openForSkeletonAndLocale(...) (scr_icu_unumf_openForSkeletonAndLocale(__VA_ARGS__))
#define unumf_openResult(...) (scr_icu_unumf_openResult(__VA_ARGS__))
#define unumf_resultAsValue(...) (scr_icu_unumf_resultAsValue(__VA_ARGS__))
#define unumf_resultGetAllFieldPositions(...) (scr_icu_unumf_resultGetAllFieldPositions(__VA_ARGS__))
#define unumrf_close(...) (scr_icu_unumrf_close(__VA_ARGS__))
#define unumrf_closeResult(...) (scr_icu_unumrf_closeResult(__VA_ARGS__))
#define unumrf_formatDoubleRange(...) (scr_icu_unumrf_formatDoubleRange(__VA_ARGS__))
#define unumrf_openForSkeletonWithCollapseAndIdentityFallback(...) (scr_icu_unumrf_openForSkeletonWithCollapseAndIdentityFallback(__VA_ARGS__))
#define unumrf_openResult(...) (scr_icu_unumrf_openResult(__VA_ARGS__))
#define unumrf_resultAsValue(...) (scr_icu_unumrf_resultAsValue(__VA_ARGS__))
#define unumsys_close(...) (scr_icu_unumsys_close(__VA_ARGS__))
#define unumsys_isAlgorithmic(...) (scr_icu_unumsys_isAlgorithmic(__VA_ARGS__))
#define unumsys_openByName(...) (scr_icu_unumsys_openByName(__VA_ARGS__))
#define ures_close(...) (scr_icu_ures_close(__VA_ARGS__))
#define ures_getByKey(...) (scr_icu_ures_getByKey(__VA_ARGS__))
#define ures_getUTF8String(...) (scr_icu_ures_getUTF8String(__VA_ARGS__))
#define ures_openDirect(...) (scr_icu_ures_openDirect(__VA_ARGS__))

/** Opens the system ICU and resolves the entry points above. Runs once per
 * process, from scr_intl_data_load; false with the reason in
 * scr_intl_icu_detail(). */
bool scr_intl_icu_open(void);

/** Installs the pack's ICU data file (icudt78l.dat, ICU 78.3) over the data
 * the system library carries (ICU 78.1), before any other ICU call. False
 * with the reason in scr_intl_icu_detail(). */
bool scr_intl_icu_data(const char *path);

/** Why the last scr_intl_icu_* call failed. */
const char *scr_intl_icu_detail(void);
#endif /* __APPLE__ */

#endif /* SCR_INTL_ICU_H */
