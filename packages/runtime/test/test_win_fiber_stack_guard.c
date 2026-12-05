/* Windows fiber stack-guard oracle (run by win-fiber-stack-guard.test.ts on a
 * Windows host, built with zig cc like the release lane). A Windows fiber
 * runs on a stack of its own, so the stack guard the compiled entry checks
 * read must be the running stack's, not the thread's first one: a guard that
 * stays behind makes recursion on a later fiber trap early or not at all.
 * scr_async.c re-points the guard at every switch and on a fresh fiber
 * (scr_stack_guard_follow_current_stack); this drives that function from a
 * fiber created with the Win32 Fibers API and checks it names that fiber's
 * own extent. */
#include "scr_runtime.h"

#include <stdio.h>
#include <windows.h>

static int failures = 0;
static int checks = 0;

static void check(bool ok, const char *name) {
  checks++;
  if (!ok) {
    failures++;
    printf("FAIL %s\n", name);
  }
}

typedef struct {
  LPVOID main_fiber;
  uintptr_t on_fiber;
  uintptr_t expected;
  bool ran;
} Probe;

static void CALLBACK probe_fiber(void *param) {
  Probe *probe = param;
  ULONG_PTR low = 0, high = 0;
  GetCurrentThreadStackLimits(&low, &high);
  probe->expected = scr_stack_guard_for((uintptr_t)low, (size_t)(high - low));
  scr_stack_guard_follow_current_stack();
  probe->on_fiber = scr_stack_guard;
  probe->ran = true;
  SwitchToFiber(probe->main_fiber);
}

int main(void) {
  scr_stack_guard_init();
  Probe probe = {0};
  uintptr_t thread_guard = scr_stack_guard;
  check(thread_guard != 0, "the thread's stack guard is armed");

  probe.main_fiber = ConvertThreadToFiber(NULL);
  check(probe.main_fiber != NULL, "the thread converts to a fiber");
  LPVOID fiber = CreateFiberEx(0, 0, 0, probe_fiber, &probe);
  check(fiber != NULL, "the probe fiber starts");
  SwitchToFiber(fiber);

  check(probe.ran, "the probe fiber ran");
  check(probe.on_fiber == probe.expected, "the guard names the fiber's own stack");
  check(probe.on_fiber != thread_guard, "the fiber's guard differs from the thread's");

  /* Back on the thread's stack, the same call names it again. */
  scr_stack_guard_follow_current_stack();
  check(scr_stack_guard == thread_guard, "the guard returns with the thread's stack");

  DeleteFiber(fiber);
  printf("%d checks, %d failures\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
