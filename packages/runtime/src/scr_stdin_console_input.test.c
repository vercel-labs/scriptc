/* Checks the Windows console raw-input translation
 * (scr_stdin_console_input_private.h): key-down characters, VT sequences
 * for keys with no character, modifier prefixes, repeats, UTF-16 pairs and
 * the records that must produce nothing (key-up, unmapped keys, Alt-code
 * compose keys). scr_events.c asserts the constants against the SDK's
 * names at build time; this runs on any host. */
#include "scr_stdin_console_input_private.h"

#include <stdio.h>
#include <string.h>

typedef struct {
  char data[512];
  size_t len;
} Sink;

static void sink_emit(void *ctx, const char *bytes, size_t len) {
  Sink *sink = ctx;
  if (sink->len + len > sizeof sink->data) {
    fprintf(stderr, "FAIL emit: sink overflow\n");
    sink->len = sizeof sink->data;
    return;
  }
  memcpy(sink->data + sink->len, bytes, len);
  sink->len += len;
}

static int failures;

static void check(bool ok, const char *what) {
  if (!ok) {
    fprintf(stderr, "FAIL %s\n", what);
    failures++;
  }
}

static void expect(ScrStdinConsoleInput *input, bool key_down, unsigned vk, unsigned ch,
                   unsigned state, unsigned repeat, const char *what, const char *want,
                   size_t want_len) {
  Sink sink = {{0}, 0};
  ScrStdinConsoleKey key = {key_down, vk, ch, state, repeat};
  scr_stdin_console_key(input, &key, sink_emit, &sink);
  if (sink.len == want_len && memcmp(sink.data, want, want_len) == 0) return;
  failures++;
  fprintf(stderr, "FAIL %s: want ", what);
  for (size_t i = 0; i < want_len; i++) fprintf(stderr, "%02x", (unsigned char)want[i]);
  fprintf(stderr, " got ");
  for (size_t i = 0; i < sink.len; i++) fprintf(stderr, "%02x", (unsigned char)sink.data[i]);
  fputc('\n', stderr);
}

#define KEY(input, vk, ch, state, repeat, what, want) \
  expect(input, true, vk, ch, state, repeat, what, want, sizeof(want) - 1)

int main(void) {
  ScrStdinConsoleInput input = {0};

  /* Only key records are read; focus, mouse, menu and window-size records
   * are dropped before any read happens. */
  check(scr_stdin_console_is_key_event(SCR_STDIN_KEY_EVENT), "key event is read");
  check(!scr_stdin_console_is_key_event(SCR_STDIN_MOUSE_EVENT), "mouse event is dropped");
  check(!scr_stdin_console_is_key_event(SCR_STDIN_WINDOW_BUFFER_SIZE_EVENT),
        "resize event is dropped");
  check(!scr_stdin_console_is_key_event(SCR_STDIN_MENU_EVENT), "menu event is dropped");
  check(!scr_stdin_console_is_key_event(SCR_STDIN_FOCUS_EVENT), "focus event is dropped");

  KEY(&input, SCR_STDIN_VK_UP, 0, 0, 1, "Up", "\x1b[A");
  KEY(&input, SCR_STDIN_VK_DOWN, 0, 0, 1, "Down", "\x1b[B");
  KEY(&input, SCR_STDIN_VK_RIGHT, 0, 0, 1, "Right", "\x1b[C");
  KEY(&input, SCR_STDIN_VK_LEFT, 0, 0, 1, "Left", "\x1b[D");
  KEY(&input, SCR_STDIN_VK_HOME, 0, 0, 1, "Home", "\x1b[1~");
  KEY(&input, SCR_STDIN_VK_END, 0, 0, 1, "End", "\x1b[4~");
  KEY(&input, SCR_STDIN_VK_PRIOR, 0, 0, 1, "PageUp", "\x1b[5~");
  KEY(&input, SCR_STDIN_VK_NEXT, 0, 0, 1, "PageDown", "\x1b[6~");
  KEY(&input, SCR_STDIN_VK_INSERT, 0, 0, 1, "Insert", "\x1b[2~");
  KEY(&input, SCR_STDIN_VK_DELETE, 0, 0, 1, "Delete", "\x1b[3~");

  KEY(&input, SCR_STDIN_VK_UP, 0, SCR_STDIN_SHIFT_PRESSED, 1, "Shift+Up", "\x1b[1;2A");
  KEY(&input, SCR_STDIN_VK_UP, 0, SCR_STDIN_LEFT_CTRL_PRESSED, 1, "Ctrl+Up", "\x1b[1;5A");
  KEY(&input, SCR_STDIN_VK_UP, 0, SCR_STDIN_SHIFT_PRESSED | SCR_STDIN_RIGHT_CTRL_PRESSED, 1,
      "Shift+Ctrl+Up", "\x1b[1;6A");
  KEY(&input, SCR_STDIN_VK_F1, 0, 0, 1, "F1", "\x1b[[A");
  KEY(&input, SCR_STDIN_VK_F5, 0, SCR_STDIN_SHIFT_PRESSED, 1, "Shift+F5", "\x1b[28~");

  KEY(&input, 0, 'a', 0, 1, "a", "a");
  KEY(&input, 0, 'a', 0, 3, "a repeated", "aaa");
  KEY(&input, 0, 'a', SCR_STDIN_LEFT_ALT_PRESSED, 1, "Alt+a", "\x1b" "a");
  KEY(&input, 0, 'a', SCR_STDIN_LEFT_ALT_PRESSED | SCR_STDIN_LEFT_CTRL_PRESSED, 1,
      "Ctrl+Alt+a has no prefix", "a");
  KEY(&input, 0, 0x00E9, 0, 1, "e-acute", "\xc3\xa9");
  KEY(&input, SCR_STDIN_VK_UP, 0, 0, 2, "Up repeated", "\x1b[A\x1b[A");
  KEY(&input, SCR_STDIN_VK_F5, 0, SCR_STDIN_LEFT_ALT_PRESSED, 1, "Alt+F5", "\x1b\x1b[[E");

  /* Key-up records produce no bytes. The menu key's character release is
   * the one exception (an AltGr composition). */
  expect(&input, false, SCR_STDIN_VK_UP, 0, 0, 1, "Up key-up", "", 0);
  expect(&input, false, 0, 'a', 0, 1, "a key-up", "", 0);
  expect(&input, false, SCR_STDIN_VK_MENU, 0, 0, 1, "menu key-up", "", 0);
  expect(&input, false, SCR_STDIN_VK_MENU, 0x00E9, 0, 1, "AltGr release", "\xc3\xa9", 2);

  /* A numpad key with left Alt and no enhanced flag composes a character;
   * the enhanced key is a real key. */
  expect(&input, true, SCR_STDIN_VK_NUMPAD1, 0, SCR_STDIN_LEFT_ALT_PRESSED, 1, "Alt-code",
         "", 0);
  KEY(&input, SCR_STDIN_VK_NUMPAD1, 0, SCR_STDIN_LEFT_ALT_PRESSED | SCR_STDIN_ENHANCED_KEY, 1,
      "enhanced numpad", "\x1b\x1b[4~");

  /* A key with no character and no sequence produces nothing. */
  KEY(&input, SCR_STDIN_VK_MENU, 0, 0, 1, "bare menu", "");

  /* UTF-16: a surrogate pair is one code point; an unpaired low surrogate
   * keeps the WTF-8 form libuv emits. */
  KEY(&input, 0, 0xD83D, 0, 1, "high surrogate", "");
  KEY(&input, 0, 0xDE00, 0, 1, "surrogate pair", "\xf0\x9f\x98\x80");
  KEY(&input, 0, 0xDE00, 0, 1, "lone low surrogate", "\xed\xb8\x80");
  KEY(&input, 0, 0xD83D, 0, 1, "high surrogate", "");
  KEY(&input, 0, 'a', 0, 1, "unpaired high keeps its form", "\xed\xa0\xbd" "a");

  if (failures != 0) return 1;
  puts("stdin console input checks passed");
  return 0;
}
