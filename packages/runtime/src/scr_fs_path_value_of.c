/* fs.promises — the validated path of an untyped argument as a VALUE:
 * the path string, or the error the validation raises. The promises
 * functions reject with an invalid path rather than throwing it, so their
 * lowering converts the argument ahead of the call and answers the error
 * as a rejection; scr_fs_path_value.c's throwing form cannot say that.
 * The validation itself is the same scr_value_fs_path (this unit links
 * beside it), minus the descriptor forms: no fs.promises path parameter
 * reads a file descriptor.
 *
 * A separate runtime unit, selected only by programs that pass an untyped
 * value as an fs.promises path, so no other executable changes. */
#include "scr_runtime.h"

/* Borrows value and name; answer +1. */
ScrDyn *scr_value_fs_path_value(const ScrDyn *value, ScrStr *name) {
  ScrStr *path = scr_value_fs_path(value, name, false);
  if (path) {
    ScrDyn *out = scr_dyn_new_str(path);
    scr_str_release(path);
    return out;
  }
  ScrCaught *caught = scr_exc_take();
  ScrDyn *error = scr_caught_to_dyn(caught);
  scr_caught_release(caught);
  return error;
}
