#include "scr_os_cpu_models.h"

#include <assert.h>
#include <string.h>

/* os.cpus() model table: libuv records a name in the slot after the one that
 * matched and reports that slot, so a mixed-model host reads one model back
 * for every CPU, as Node does; a scan that matched the last slot has no slot
 * to step to, and a full table drops a new model. */
void scr_os_test_cpu_models(void) {
  char models[SCR_OS_CPU_MODEL_SLOTS][SCR_OS_CPU_MODEL_SIZE];
  memset(models, 0, sizeof models);
  snprintf(models[0], SCR_OS_CPU_MODEL_SIZE, "unknown");

  /* "unknown" cannot match, so the first name claims the empty slot 1 and is
   * recorded in slot 2, the slot every CPU then reports. */
  assert(scr_os_cpu_model_slot(models, "Cortex-A53", 10) == 2);
  assert(strcmp(models[2], "Cortex-A53") == 0);
  assert(models[1][0] == '\0');

  /* The same name again matches that still-empty slot 1 and keeps the text. */
  assert(scr_os_cpu_model_slot(models, "Cortex-A53", 10) == 2);
  assert(strcmp(models[2], "Cortex-A53") == 0);

  /* A second model matches the same empty slot 1 and reports the first
   * model's text instead of its own, which is what Node prints on a
   * mixed-model host: one name for all cores. */
  assert(scr_os_cpu_model_slot(models, "Cortex-A72", 10) == 2);
  assert(strcmp(models[2], "Cortex-A53") == 0);

  /* A name that starts with a filled slot's text matches that slot, and the
   * step records it in the slot after. */
  assert(scr_os_cpu_model_slot(models, "unknownx", 8) == 1);
  assert(strcmp(models[1], "unknownx") == 0);
  assert(scr_os_cpu_model_slot(models, "Cortex-A53x", 11) == 3);
  assert(strcmp(models[3], "Cortex-A53x") == 0);
  assert(strcmp(models[2], "Cortex-A53") == 0);

  /* A full table with no matching slot keeps every name and asks the caller
   * to fall back to slot 0. */
  for (unsigned i = 0; i < SCR_OS_CPU_MODEL_SLOTS; i++)
    snprintf(models[i], SCR_OS_CPU_MODEL_SIZE, "filler");
  assert(scr_os_cpu_model_slot(models, "Cortex-A53", 10) == SCR_OS_CPU_MODEL_SLOTS);
  for (unsigned i = 0; i < SCR_OS_CPU_MODEL_SLOTS; i++) assert(strcmp(models[i], "filler") == 0);

  /* Matching the last slot leaves no slot to step to: the table is
   * unchanged and the model falls back to slot 0, where libuv would read
   * past its array. */
  memset(models[SCR_OS_CPU_MODEL_SLOTS - 1], 0, SCR_OS_CPU_MODEL_SIZE);
  assert(scr_os_cpu_model_slot(models, "Cortex-A53", 10) == SCR_OS_CPU_MODEL_SLOTS);
  assert(models[SCR_OS_CPU_MODEL_SLOTS - 1][0] == '\0');
}
