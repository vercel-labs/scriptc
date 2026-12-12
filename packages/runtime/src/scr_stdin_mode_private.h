/* scriptc runtime — the console input modes process.stdin.setRawMode
 * assigns, as Node 24 computes them (libuv's uv_tty_set_mode in
 * src/win/tty.c). scr_lib.c's Windows arm applies them; the decision is
 * header-only so scr_stdin_mode.test.c can check it on any host.
 * Runtime-internal; not part of scr_runtime.h, like the other *_private
 * headers. */
#ifndef SCR_STDIN_MODE_PRIVATE_H
#define SCR_STDIN_MODE_PRIVATE_H

#include <stdbool.h>

/* wincon.h's console input flags. scr_lib.c asserts these against the
 * SDK's names where windows.h is included. */
enum {
  SCR_STDIN_CONSOLE_PROCESSED_INPUT = 0x0001,
  SCR_STDIN_CONSOLE_LINE_INPUT = 0x0002,
  SCR_STDIN_CONSOLE_ECHO_INPUT = 0x0004,
  SCR_STDIN_CONSOLE_WINDOW_INPUT = 0x0008,
  SCR_STDIN_CONSOLE_VIRTUAL_TERMINAL_INPUT = 0x0200,
};

/* The SetConsoleMode value for each state, and the retry that follows a
 * rejected first value (0 when there is none). */
typedef struct {
  unsigned mode;
  unsigned fallback;
} ScrStdinConsoleModes;

/* Node's setRawMode(true) is libuv's UV_TTY_MODE_RAW_VT: the console
 * input mode becomes ENABLE_WINDOW_INPUT | ENABLE_VIRTUAL_TERMINAL_INPUT,
 * so the console itself turns arrow keys, Home/End and PageUp/PageDown
 * into escape sequences. Consoles before Windows 10 1511 reject the VT
 * flag; libuv retries with ENABLE_WINDOW_INPUT alone. setRawMode(false)
 * is UV_TTY_MODE_NORMAL: the cooked input trio. Both are whole values,
 * not edits of the mode the console happened to be in. */
static inline ScrStdinConsoleModes scr_stdin_console_modes(bool raw) {
  ScrStdinConsoleModes modes;
  if (raw) {
    modes.mode =
        SCR_STDIN_CONSOLE_WINDOW_INPUT | SCR_STDIN_CONSOLE_VIRTUAL_TERMINAL_INPUT;
    modes.fallback = SCR_STDIN_CONSOLE_WINDOW_INPUT;
  } else {
    modes.mode = SCR_STDIN_CONSOLE_PROCESSED_INPUT | SCR_STDIN_CONSOLE_LINE_INPUT |
                 SCR_STDIN_CONSOLE_ECHO_INPUT;
    modes.fallback = 0;
  }
  return modes;
}

/* SetConsoleMode's shape: nonzero on success. Receives the handle
 * untyped so a test can pass its own state. */
typedef bool (*ScrStdinConsoleSetMode)(void *handle, unsigned mode);

/* Applies the state in libuv's order: the value, then the fallback when
 * the console rejects it. Answers whether a call succeeded. */
static inline bool scr_stdin_console_apply(ScrStdinConsoleSetMode set, void *handle,
                                           bool raw) {
  ScrStdinConsoleModes modes = scr_stdin_console_modes(raw);
  if (set(handle, modes.mode)) return true;
  return modes.fallback != 0 && set(handle, modes.fallback);
}

#endif
