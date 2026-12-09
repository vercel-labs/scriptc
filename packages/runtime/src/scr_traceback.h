/* scriptc runtime — captured stack frames for producer entry wrappers
 * (scr_traceback.c). Included by scr_runtime.h, which says where new
 * declarations go.
 *
 * `traceback.capture()` returns the running source frames as a flat array
 * of strings: `[fn0, file0, line0, col0, fn1, file1, line1, col1, ...]`,
 * innermost first. `fn` and `file` are "" when absent, and `line`/`col` are
 * decimal strings, "0" when unknown. The producer formats its language's
 * entry traceback; the runtime attaches no formatting of its own.
 *
 * The unit is optional: a program that calls none of it links none of
 * scr_traceback.o, and only a module whose IR reads the stack carries the
 * frame-push overhead. */
#ifndef SCR_TRACEBACK_H
#define SCR_TRACEBACK_H

#include "scr_array.h"

/* +1 array of ScrStr elements (SCR_ELEM_STR). Never NULL. */
ScrArr *scr_traceback_capture(void);

#endif
