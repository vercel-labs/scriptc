/* Rejected writeFileSync calls must release the converted payload.
 *
 * writeFileSync converts the payload (a string to bytes, a Buffer to a
 * retained view) before it validates the path, the descriptor, the flag and
 * the mode, so every rejection that follows the conversion has to release
 * that conversion on its way out. The fixture loops each rejection kind under
 * the runtime's RC audit, releases its own references, and compares the live
 * byte count with the baseline: one leaked conversion per iteration grows it
 * by a whole payload each time.
 *
 * SCRIPTC_RC_AUDIT disables the release caches, so scr_bytes_live_count() is
 * exact: a payload that is retained (Buffer or converted string) and never
 * released shows up immediately. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

extern long scr_bytes_live_count(void); /* scr_bytes.c */

static int failures;

static ScrDyn *str_value(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

/* One writeFileSync call through the checked-dynamic function value a
 * program holds when it saves the member; answers whether it threw. */
static int call(const char *member, ScrDyn **items, size_t count) {
  ScrDyn *args = scr_dyn_new_arr();
  for (size_t i = 0; i < count; i++) scr_dyn_arr_push(args, scr_dyn_retain(items[i]));
  ScrStr *name = scr_str_new(member, strlen(member));
  ScrDyn *answer = scr_fs_callback_call(name, args);
  scr_str_release(name);
  scr_dyn_release(args);
  scr_dyn_release(answer);
  int threw = scr_exc_pending() ? 1 : 0;
  if (threw) {
    ScrCaught *caught = scr_exc_take();
    scr_caught_release(caught);
  }
  return threw;
}

int main(void) {
  long baseline = scr_bytes_live_count();
  int iterations = 100;

  for (int i = 0; i < iterations; i++) {
    /* A descriptor that is not a valid int32: rejected after the data
     * conversion. */
    ScrDyn *fd = scr_dyn_new_num(1e12);
    ScrDyn *data = str_value("payload");
    ScrDyn *items[] = {fd, data, scr_dyn_undefined()};
    if (!call("writeFileSync", items, 3)) failures++;
    scr_dyn_release(fd);
    scr_dyn_release(data);
  }

  for (int i = 0; i < iterations; i++) {
    /* A path of the wrong type: the checked path throws after the
     * conversion. */
    ScrDyn *path = scr_dyn_new_bool(true);
    ScrDyn *data = str_value("payload");
    ScrDyn *items[] = {path, data};
    if (!call("writeFileSync", items, 2)) failures++;
    scr_dyn_release(path);
    scr_dyn_release(data);
  }

  for (int i = 0; i < iterations; i++) {
    /* An unknown flag: stringToFlags throws before the open. */
    ScrDyn *path = str_value("/dev/null/scriptc-write-reject");
    ScrDyn *data = str_value("payload");
    ScrDyn *options = scr_dyn_new_obj();
    ScrDyn *flag = str_value("zz");
    scr_dyn_obj_set(options, "flag", 4, flag); /* moves the value in */
    ScrDyn *items[] = {path, data, options};
    if (!call("writeFileSync", items, 3)) failures++;
    scr_dyn_release(path);
    scr_dyn_release(data);
    scr_dyn_release(options);
  }

  for (int i = 0; i < iterations; i++) {
    /* A non-integer mode: parseFileMode throws before the open. */
    ScrDyn *path = str_value("/dev/null/scriptc-write-reject");
    ScrDyn *data = str_value("payload");
    ScrDyn *options = scr_dyn_new_obj();
    ScrDyn *mode = scr_dyn_new_num(1.5);
    scr_dyn_obj_set(options, "mode", 4, mode); /* moves the value in */
    ScrDyn *items[] = {path, data, options};
    if (!call("writeFileSync", items, 3)) failures++;
    scr_dyn_release(path);
    scr_dyn_release(data);
    scr_dyn_release(options);
  }

  long live = scr_bytes_live_count();
  if (failures != 0) {
    fprintf(stderr, "%d rejected writeFileSync calls did not throw\n", failures);
    return 1;
  }
  if (live != baseline) {
    fprintf(stderr, "%ld payload allocation(s) leaked over rejected writeFileSync calls\n",
            live - baseline);
    return 1;
  }
  printf("ok\n");
  return 0;
}
