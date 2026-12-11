#include "scr_os_cpu_models.h"

#include <assert.h>
#include <string.h>

/* os.cpus() model table: distinct models take distinct slots, a repeated
 * model keeps its slot, and a full table drops a new model instead of
 * matching past the last slot. */
void scr_os_test_cpu_models(void) {
  static const char *const names[] = {
      "Cortex-A53",  "Cortex-A72",  "Cortex-A76", "Neoverse-N1",
      "Cortex-A55",  "Cortex-A78",  "Cortex-M33", "Cortex-R52",
  };
  char models[SCR_OS_CPU_MODEL_SLOTS][SCR_OS_CPU_MODEL_SIZE];
  memset(models, 0, sizeof models);
  snprintf(models[0], SCR_OS_CPU_MODEL_SIZE, "unknown");

  for (unsigned i = 0; i < 7; i++) {
    unsigned slot = scr_os_cpu_model_slot(models, names[i], (int)strlen(names[i]));
    assert(slot == i + 1);
    assert(strcmp(models[slot], names[i]) == 0);
  }
  /* A repeated name keeps the slot and text it already has. */
  assert(scr_os_cpu_model_slot(models, names[0], (int)strlen(names[0])) == 1);
  /* Every slot is taken: the eighth distinct model is dropped, and the seven
   * stored names stay intact. */
  assert(scr_os_cpu_model_slot(models, names[7], (int)strlen(names[7])) == SCR_OS_CPU_MODEL_SLOTS);
  for (unsigned i = 0; i < 7; i++) assert(strcmp(models[i + 1], names[i]) == 0);
  assert(strcmp(models[0], "unknown") == 0);
}
