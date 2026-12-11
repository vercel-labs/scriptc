/* os.cpus() model table: libuv keeps at most 8 distinct model strings, with
 * slot 0 seeded to "unknown". A slot matches when the name starts with its
 * text; the first empty slot matches anything, and a filled slot keeps the
 * first name that claimed it. */
#ifndef SCR_OS_CPU_MODELS_H
#define SCR_OS_CPU_MODELS_H

#include <stdio.h>
#include <string.h>

enum { SCR_OS_CPU_MODEL_SLOTS = 8, SCR_OS_CPU_MODEL_SIZE = 64 };

/* The slot holding p's model, filling the first empty matching slot with
 * p[0..len) when it is the one that matched. Answers SCR_OS_CPU_MODEL_SLOTS
 * when every slot holds a different model. */
static inline unsigned scr_os_cpu_model_slot(char models[SCR_OS_CPU_MODEL_SLOTS][SCR_OS_CPU_MODEL_SIZE],
                                             const char *p, int len) {
  for (unsigned slot = 0; slot < SCR_OS_CPU_MODEL_SLOTS; slot++)
    if (!strncmp(p, models[slot], strlen(models[slot]))) {
      if (models[slot][0] == '\0') snprintf(models[slot], SCR_OS_CPU_MODEL_SIZE, "%.*s", len, p);
      return slot;
    }
  return SCR_OS_CPU_MODEL_SLOTS;
}

#endif /* SCR_OS_CPU_MODELS_H */
