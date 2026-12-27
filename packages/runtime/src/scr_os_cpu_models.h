/* os.cpus() model table: libuv keeps at most 8 distinct model strings, with
 * slot 0 seeded to "unknown". A slot matches when the name starts with its
 * text, and the first empty slot matches anything. libuv's scan increments
 * its slot cursor before leaving the loop, so the name it stores for a CPU
 * lands in the slot after the one that matched, and the CPU reports that
 * slot. Node inherits the step, so os.cpus() names one model for every core
 * on a host whose CPUs report several models; this table reproduces it. */
#ifndef SCR_OS_CPU_MODELS_H
#define SCR_OS_CPU_MODELS_H

#include <stdio.h>
#include <string.h>

enum { SCR_OS_CPU_MODEL_SLOTS = 8, SCR_OS_CPU_MODEL_SIZE = 64 };

/* The slot holding p's model, filling it with p[0..len) when it is empty.
 * The scan stops one past the slot that matched, as libuv's does, so on a
 * mixed-model host every model after the first matches the still-empty
 * slot 1 and reports the second model's text, as Node does. Answers
 * SCR_OS_CPU_MODEL_SLOTS when no slot matched or the step would leave the
 * table (libuv reads past it there; the model falls back to slot 0). */
static inline unsigned scr_os_cpu_model_slot(char models[SCR_OS_CPU_MODEL_SLOTS][SCR_OS_CPU_MODEL_SIZE],
                                             const char *p, int len) {
  unsigned slot = 0;
  while (slot < SCR_OS_CPU_MODEL_SLOTS && strncmp(p, models[slot], strlen(models[slot]))) slot++;
  if (slot == SCR_OS_CPU_MODEL_SLOTS) return SCR_OS_CPU_MODEL_SLOTS;
  /* libuv's loop post-increment: the match is recorded in the next slot. */
  if (++slot == SCR_OS_CPU_MODEL_SLOTS) return SCR_OS_CPU_MODEL_SLOTS;
  if (models[slot][0] == '\0') snprintf(models[slot], SCR_OS_CPU_MODEL_SIZE, "%.*s", len, p);
  return slot;
}

#endif /* SCR_OS_CPU_MODELS_H */
