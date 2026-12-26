/* Host-driven tasks in library mode (profile_format 3, -DSCR_HOST_LOOP):
 * the pump's status/refusal codes and the runtime entry points the
 * generated profile-named symbols delegate to.
 *
 * Every entry returns int32_t from one shared enum: non-negative for normal
 * states, negative for refusals. Host misuse returns a negative code and
 * never poisons; a script fault routes through the library panic sink and
 * poisons the instance.
 *
 * Threading: one owner thread per instance. Every pump entry except the
 * host-operation settlement entries (P3) verifies the owner before touching
 * runtime state. loop_step never sleeps and never polls: the embedder owns
 * the thread and waits on its own descriptors/handles. */
#ifndef SCR_HOST_LOOP_H
#define SCR_HOST_LOOP_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define SCRIPTC_LOOP_IDLE 0 /* no runnable work without waiting */
#define SCRIPTC_LOOP_WORK 1 /* runnable work remains (budget hit or ready now) */

#define SCRIPTC_LOOP_E_NOT_INITIALIZED (-1) /* loop_init has not been called (or failed) */
#define SCRIPTC_LOOP_E_SHUTDOWN (-2)        /* loop_shutdown was called; loop_init reopens */
#define SCRIPTC_LOOP_E_WRONG_THREAD (-3)    /* called from a thread other than owner */
#define SCRIPTC_LOOP_E_REENTRANT (-4)       /* inside a step, export, or host callback */
#define SCRIPTC_LOOP_E_POISONED (-5)        /* instance poisoned by a prior trap/fault */
#define SCRIPTC_LOOP_E_INVALID (-6)         /* NULL out-param, cap>0 with NULL buf, NaN budget */
#define SCRIPTC_LOOP_E_NOT_FOUND (-7)       /* unknown, stale, zero, or settled op handle */
#define SCRIPTC_LOOP_E_NO_MEM (-8)          /* cross-thread payload copy failed */

/* The module-body evaluator the pump drives (the generated init body). */
int32_t scr_host_loop_init(void (*init)(void), const char *symbol);
/* The profile's void abi.init_symbol delegates here: same lifecycle, a
 * misuse traps through the sink (there is no status to return). */
void scr_host_loop_init_abi(void (*init)(void), const char *symbol);
/* `symbol` is the profile-named entry, recorded so a trap inside the pump
 * names the host entry it came through. */
int32_t scr_host_loop_step(const char *symbol, double budget_ms);
int32_t scr_host_loop_next_deadline(const char *symbol, double *out_ms);
/* POSIX read-readiness descriptors (borrowed until the next pump call). */
int32_t scr_host_loop_poll_fds(int32_t *fds, size_t cap, size_t *out_count);
/* Windows waitable HANDLEs (borrowed until the next pump call). */
int32_t scr_host_loop_wait_handles(void **handles, size_t cap, size_t *out_count);
int32_t scr_host_loop_shutdown(const char *symbol);
/* Per-export reentrancy bracket and the export-return checkpoint. */
void scr_host_loop_entry_begin(void);
void scr_host_loop_entry_end(void);
void scr_host_loop_export_checkpoint(void);

/* Host operations (P3): registration (from the generated callback
 * register symbol) and the thread-safe settlement entries. */
int32_t scr_host_loop_register_op(int32_t slot, void (*fn)(void), void *ctx);
int32_t scr_host_loop_op_resolve(uint64_t handle, const uint8_t *data, size_t len);
int32_t scr_host_loop_op_reject(uint64_t handle, const uint8_t *message, size_t len);
int32_t scr_host_loop_op_cancel(uint64_t handle);
/* Called by the generated hostOperation start; payload is borrowed. */
struct ScrPromise *scr_host_operation(int32_t slot, const char *name, struct ScrBytes *payload);

#endif /* SCR_HOST_LOOP_H */
