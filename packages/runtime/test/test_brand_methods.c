/* The brand-method table an Intl class's prototype answers from. One entry is
 * stored per method name a thread has read, in a table that must grow with
 * them; a fixed four-entry table was written past its end on the fifth name.
 * Built with ASan, that write is a failure rather than quiet corruption.
 *
 * The entry must own its copy of the name: the caller's text is property-key
 * storage that does not outlive the read. */
#include "../src/scr_runtime.h"

#include <stdio.h>
#include <string.h>

static const char *names[] = {"segment", "resolvedOptions", "m3", "m4", "m5", "m6"};

int main(void) {
  scr_init();
  for (size_t i = 0; i < sizeof names / sizeof names[0]; i++) {
    size_t name_len = strlen(names[i]);
    ScrDyn *method = scr_dyn_handle_class_brand_method(SCR_DYNH_SEGMENTER, "Intl.Segmenter.prototype",
                                                       names[i], name_len, 1);
    if (method == NULL) return 2;
    scr_dyn_release(method);
  }
  printf("brand methods ok\n");
  fflush(stdout);
  return 0;
}
