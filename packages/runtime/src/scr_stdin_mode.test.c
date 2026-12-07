/* Checks the console input modes process.stdin.setRawMode assigns on
 * Windows (scr_stdin_mode_private.h): Node's setRawMode(true) is libuv's
 * UV_TTY_MODE_RAW_VT, setRawMode(false) is UV_TTY_MODE_NORMAL, and a
 * console that rejects the VT flag gets the ENABLE_WINDOW_INPUT retry.
 * The values are wincon.h's; scr_lib.c's Windows arm asserts them against
 * the SDK's names at build time. Runs on any host. */
#include "scr_stdin_mode_private.h"

#include <stdio.h>

typedef struct {
  unsigned calls[4];
  int count;
  int fail_first; /* calls before this one report failure */
} FakeConsole;

static bool fake_set_mode(void *handle, unsigned mode) {
  FakeConsole *console = handle;
  if (console->count < 4) console->calls[console->count] = mode;
  console->count++;
  return console->count > console->fail_first;
}

static int failures;
static void check(bool ok, const char *what) {
  if (!ok) {
    fprintf(stderr, "FAIL %s\n", what);
    failures++;
  }
}

int main(void) {
  ScrStdinConsoleModes raw = scr_stdin_console_modes(true);
  /* ENABLE_WINDOW_INPUT | ENABLE_VIRTUAL_TERMINAL_INPUT. */
  check(raw.mode == 0x0208u, "raw mode asks for window and VT input");
  /* The retry libuv makes on consoles before Windows 10 1511. */
  check(raw.fallback == 0x0008u, "raw mode retries with window input alone");

  ScrStdinConsoleModes normal = scr_stdin_console_modes(false);
  /* ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT. */
  check(normal.mode == 0x0007u, "normal mode asks for the cooked trio");
  check(normal.fallback == 0u, "normal mode has no retry");

  /* A console that accepts the VT flag sees one call with the raw value. */
  FakeConsole accepting = {{0}, 0, 0};
  check(scr_stdin_console_apply(fake_set_mode, &accepting, true), "raw mode applies");
  check(accepting.count == 1, "an accepting console gets one call");
  check(accepting.calls[0] == 0x0208u, "the first raw call carries the VT flag");

  /* One that rejects it sees the retry with ENABLE_WINDOW_INPUT alone. */
  FakeConsole rejecting = {{0}, 0, 1};
  check(scr_stdin_console_apply(fake_set_mode, &rejecting, true), "raw retry applies");
  check(rejecting.count == 2, "a rejecting console gets the retry");
  check(rejecting.calls[0] == 0x0208u, "the rejected call carries the VT flag");
  check(rejecting.calls[1] == 0x0008u, "the retry drops the VT flag");

  /* Both calls failing answers false and stops there. */
  FakeConsole refusing = {{0}, 0, 2};
  check(!scr_stdin_console_apply(fake_set_mode, &refusing, true), "a refusing console fails");
  check(refusing.count == 2, "a refusing console gets no third call");

  /* Leaving raw mode assigns the cooked trio once, with no retry. */
  FakeConsole cooked = {{0}, 0, 0};
  check(scr_stdin_console_apply(fake_set_mode, &cooked, false), "normal mode applies");
  check(cooked.count == 1, "normal mode calls once");
  check(cooked.calls[0] == 0x0007u, "normal mode assigns the cooked trio");

  if (failures != 0) return 1;
  puts("stdin console mode checks passed");
  return 0;
}
