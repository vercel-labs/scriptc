/* scriptc runtime — the Windows console raw-input translation, separated
 * from the Win32 calls so scr_stdin_console_input.test.c can check it on
 * any host. scr_events.c feeds it KEY_EVENT records and emits the bytes.
 * Runtime-internal; not part of scr_runtime.h, like the other *_private
 * headers.
 *
 * This is Node's tty reader: libuv's uv_process_tty_read_raw_req reads
 * INPUT_RECORDs and keeps key-down records only, turning a key's character
 * into UTF-8 and a key with no character into its VT sequence. The
 * console's 16-bit text becomes WTF-8, so an unpaired surrogate keeps the
 * three-byte form libuv emits. */
#ifndef SCR_STDIN_CONSOLE_INPUT_PRIVATE_H
#define SCR_STDIN_CONSOLE_INPUT_PRIVATE_H

#include <stdbool.h>
#include <stddef.h>
#include <string.h>

/* Virtual-key codes and KEY_EVENT control-key state bits, from winuser.h
 * and wincon.h. scr_events.c asserts them against the SDK's names where
 * windows.h is included. */
enum {
  SCR_STDIN_VK_CLEAR = 0x0C,
  SCR_STDIN_VK_MENU = 0x12,
  SCR_STDIN_VK_PRIOR = 0x21,
  SCR_STDIN_VK_NEXT = 0x22,
  SCR_STDIN_VK_END = 0x23,
  SCR_STDIN_VK_HOME = 0x24,
  SCR_STDIN_VK_LEFT = 0x25,
  SCR_STDIN_VK_UP = 0x26,
  SCR_STDIN_VK_RIGHT = 0x27,
  SCR_STDIN_VK_DOWN = 0x28,
  SCR_STDIN_VK_INSERT = 0x2D,
  SCR_STDIN_VK_DELETE = 0x2E,
  SCR_STDIN_VK_NUMPAD0 = 0x60,
  SCR_STDIN_VK_NUMPAD1 = 0x61,
  SCR_STDIN_VK_NUMPAD2 = 0x62,
  SCR_STDIN_VK_NUMPAD3 = 0x63,
  SCR_STDIN_VK_NUMPAD4 = 0x64,
  SCR_STDIN_VK_NUMPAD5 = 0x65,
  SCR_STDIN_VK_NUMPAD6 = 0x66,
  SCR_STDIN_VK_NUMPAD7 = 0x67,
  SCR_STDIN_VK_NUMPAD8 = 0x68,
  SCR_STDIN_VK_NUMPAD9 = 0x69,
  SCR_STDIN_VK_DECIMAL = 0x6E,
  SCR_STDIN_VK_F1 = 0x70,
  SCR_STDIN_VK_F2 = 0x71,
  SCR_STDIN_VK_F3 = 0x72,
  SCR_STDIN_VK_F4 = 0x73,
  SCR_STDIN_VK_F5 = 0x74,
  SCR_STDIN_VK_F6 = 0x75,
  SCR_STDIN_VK_F7 = 0x76,
  SCR_STDIN_VK_F8 = 0x77,
  SCR_STDIN_VK_F9 = 0x78,
  SCR_STDIN_VK_F10 = 0x79,
  SCR_STDIN_VK_F11 = 0x7A,
  SCR_STDIN_VK_F12 = 0x7B,
};

enum {
  SCR_STDIN_RIGHT_ALT_PRESSED = 0x0001,
  SCR_STDIN_LEFT_ALT_PRESSED = 0x0002,
  SCR_STDIN_RIGHT_CTRL_PRESSED = 0x0004,
  SCR_STDIN_LEFT_CTRL_PRESSED = 0x0008,
  SCR_STDIN_SHIFT_PRESSED = 0x0010,
  SCR_STDIN_ENHANCED_KEY = 0x0100,
};

#define SCR_STDIN_ALT_PRESSED \
  (SCR_STDIN_RIGHT_ALT_PRESSED | SCR_STDIN_LEFT_ALT_PRESSED)
#define SCR_STDIN_CTRL_PRESSED \
  (SCR_STDIN_RIGHT_CTRL_PRESSED | SCR_STDIN_LEFT_CTRL_PRESSED)

/* INPUT_RECORD.EventType values (wincon.h). Only key records reach stdin;
 * focus, mouse, menu and window-size records are drained and dropped. */
enum {
  SCR_STDIN_KEY_EVENT = 0x0001,
  SCR_STDIN_MOUSE_EVENT = 0x0002,
  SCR_STDIN_WINDOW_BUFFER_SIZE_EVENT = 0x0004,
  SCR_STDIN_MENU_EVENT = 0x0008,
  SCR_STDIN_FOCUS_EVENT = 0x0010,
};

static inline bool scr_stdin_console_is_key_event(unsigned event_type) {
  return event_type == SCR_STDIN_KEY_EVENT;
}

/* One KEY_EVENT_RECORD's fields. ch is the UTF-16 code unit (0 for a key
 * that produced none); repeat is wRepeatCount. */
typedef struct {
  bool key_down;
  unsigned vk;
  unsigned ch;
  unsigned state;
  unsigned repeat;
} ScrStdinConsoleKey;

/* The bytes to hand to stdin. */
typedef void (*ScrStdinConsoleEmit)(void *ctx, const char *bytes, size_t len);

/* Translation state: a high surrogate waits for the low one. */
typedef struct {
  unsigned pending_high;
} ScrStdinConsoleInput;

static inline size_t scr_stdin_console_utf8(unsigned ch, char out[4]) {
  if (ch < 0x80) {
    out[0] = (char)ch;
    return 1;
  }
  if (ch < 0x800) {
    out[0] = (char)(0xC0 | (ch >> 6));
    out[1] = (char)(0x80 | (ch & 0x3F));
    return 2;
  }
  if (ch < 0x10000) {
    out[0] = (char)(0xE0 | (ch >> 12));
    out[1] = (char)(0x80 | ((ch >> 6) & 0x3F));
    out[2] = (char)(0x80 | (ch & 0x3F));
    return 3;
  }
  out[0] = (char)(0xF0 | (ch >> 18));
  out[1] = (char)(0x80 | ((ch >> 12) & 0x3F));
  out[2] = (char)(0x80 | ((ch >> 6) & 0x3F));
  out[3] = (char)(0x80 | (ch & 0x3F));
  return 4;
}

static inline const char *scr_stdin_console_vt_pick(const char *normal, const char *shifted,
                                                    const char *ctrl_key, const char *shift_ctrl,
                                                    bool shift, bool ctrl, size_t *len) {
  const char *seq = shift && ctrl ? shift_ctrl : shift ? shifted : ctrl ? ctrl_key : normal;
  *len = strlen(seq);
  return seq;
}

/* The VT sequence a key with no character produces, ESC included
 * (libuv's get_vt100_fn_key, the same Cygwin-derived table). NULL when
 * this runtime has no sequence for the key. */
static inline const char *scr_stdin_console_vt_key(unsigned vk, bool shift, bool ctrl,
                                                   size_t *len) {
#define SCR_VT_PICK(normal, shifted, ctrl_key, shift_ctrl) \
  scr_stdin_console_vt_pick(normal, shifted, ctrl_key, shift_ctrl, shift, ctrl, len)
  switch (vk) {
    case SCR_STDIN_VK_INSERT: return SCR_VT_PICK("\x1b[2~", "\x1b[2;2~", "\x1b[2;5~", "\x1b[2;6~");
    case SCR_STDIN_VK_END: return SCR_VT_PICK("\x1b[4~", "\x1b[4;2~", "\x1b[4;5~", "\x1b[4;6~");
    case SCR_STDIN_VK_DOWN: return SCR_VT_PICK("\x1b[B", "\x1b[1;2B", "\x1b[1;5B", "\x1b[1;6B");
    case SCR_STDIN_VK_NEXT: return SCR_VT_PICK("\x1b[6~", "\x1b[6;2~", "\x1b[6;5~", "\x1b[6;6~");
    case SCR_STDIN_VK_LEFT: return SCR_VT_PICK("\x1b[D", "\x1b[1;2D", "\x1b[1;5D", "\x1b[1;6D");
    case SCR_STDIN_VK_CLEAR: return SCR_VT_PICK("\x1b[G", "\x1b[1;2G", "\x1b[1;5G", "\x1b[1;6G");
    case SCR_STDIN_VK_RIGHT: return SCR_VT_PICK("\x1b[C", "\x1b[1;2C", "\x1b[1;5C", "\x1b[1;6C");
    case SCR_STDIN_VK_UP: return SCR_VT_PICK("\x1b[A", "\x1b[1;2A", "\x1b[1;5A", "\x1b[1;6A");
    case SCR_STDIN_VK_HOME: return SCR_VT_PICK("\x1b[1~", "\x1b[1;2~", "\x1b[1;5~", "\x1b[1;6~");
    case SCR_STDIN_VK_PRIOR: return SCR_VT_PICK("\x1b[5~", "\x1b[5;2~", "\x1b[5;5~", "\x1b[5;6~");
    case SCR_STDIN_VK_DELETE: return SCR_VT_PICK("\x1b[3~", "\x1b[3;2~", "\x1b[3;5~", "\x1b[3;6~");
    case SCR_STDIN_VK_NUMPAD0: return SCR_VT_PICK("\x1b[2~", "\x1b[2;2~", "\x1b[2;5~", "\x1b[2;6~");
    case SCR_STDIN_VK_NUMPAD1: return SCR_VT_PICK("\x1b[4~", "\x1b[4;2~", "\x1b[4;5~", "\x1b[4;6~");
    case SCR_STDIN_VK_NUMPAD2: return SCR_VT_PICK("\x1b[B", "\x1b[1;2B", "\x1b[1;5B", "\x1b[1;6B");
    case SCR_STDIN_VK_NUMPAD3: return SCR_VT_PICK("\x1b[6~", "\x1b[6;2~", "\x1b[6;5~", "\x1b[6;6~");
    case SCR_STDIN_VK_NUMPAD4: return SCR_VT_PICK("\x1b[D", "\x1b[1;2D", "\x1b[1;5D", "\x1b[1;6D");
    case SCR_STDIN_VK_NUMPAD5: return SCR_VT_PICK("\x1b[G", "\x1b[1;2G", "\x1b[1;5G", "\x1b[1;6G");
    case SCR_STDIN_VK_NUMPAD6: return SCR_VT_PICK("\x1b[C", "\x1b[1;2C", "\x1b[1;5C", "\x1b[1;6C");
    case SCR_STDIN_VK_NUMPAD7: return SCR_VT_PICK("\x1b[A", "\x1b[1;2A", "\x1b[1;5A", "\x1b[1;6A");
    case SCR_STDIN_VK_NUMPAD8: return SCR_VT_PICK("\x1b[1~", "\x1b[1;2~", "\x1b[1;5~", "\x1b[1;6~");
    case SCR_STDIN_VK_NUMPAD9: return SCR_VT_PICK("\x1b[5~", "\x1b[5;2~", "\x1b[5;5~", "\x1b[5;6~");
    case SCR_STDIN_VK_DECIMAL: return SCR_VT_PICK("\x1b[3~", "\x1b[3;2~", "\x1b[3;5~", "\x1b[3;6~");
    case SCR_STDIN_VK_F1: return SCR_VT_PICK("\x1b[[A", "\x1b[23~", "\x1b[11^", "\x1b[23^");
    case SCR_STDIN_VK_F2: return SCR_VT_PICK("\x1b[[B", "\x1b[24~", "\x1b[12^", "\x1b[24^");
    case SCR_STDIN_VK_F3: return SCR_VT_PICK("\x1b[[C", "\x1b[25~", "\x1b[13^", "\x1b[25^");
    case SCR_STDIN_VK_F4: return SCR_VT_PICK("\x1b[[D", "\x1b[26~", "\x1b[14^", "\x1b[26^");
    case SCR_STDIN_VK_F5: return SCR_VT_PICK("\x1b[[E", "\x1b[28~", "\x1b[15^", "\x1b[28^");
    case SCR_STDIN_VK_F6: return SCR_VT_PICK("\x1b[17~", "\x1b[29~", "\x1b[17^", "\x1b[29^");
    case SCR_STDIN_VK_F7: return SCR_VT_PICK("\x1b[18~", "\x1b[31~", "\x1b[18^", "\x1b[31^");
    case SCR_STDIN_VK_F8: return SCR_VT_PICK("\x1b[19~", "\x1b[32~", "\x1b[19^", "\x1b[32^");
    case SCR_STDIN_VK_F9: return SCR_VT_PICK("\x1b[20~", "\x1b[33~", "\x1b[20^", "\x1b[33^");
    case SCR_STDIN_VK_F10: return SCR_VT_PICK("\x1b[21~", "\x1b[34~", "\x1b[21^", "\x1b[34^");
    case SCR_STDIN_VK_F11: return SCR_VT_PICK("\x1b[23~", "\x1b[23$", "\x1b[23^", "\x1b[23@");
    case SCR_STDIN_VK_F12: return SCR_VT_PICK("\x1b[24~", "\x1b[24$", "\x1b[24^", "\x1b[24@");
    default: return NULL;
  }
#undef SCR_VT_PICK
}

/* A numpad key pressed with left Alt and no enhanced flag is Alt-code
 * compose input, not a key of its own (libuv skips these). */
static inline bool scr_stdin_console_compose_key(unsigned vk) {
  switch (vk) {
    case SCR_STDIN_VK_INSERT:
    case SCR_STDIN_VK_END:
    case SCR_STDIN_VK_DOWN:
    case SCR_STDIN_VK_NEXT:
    case SCR_STDIN_VK_LEFT:
    case SCR_STDIN_VK_CLEAR:
    case SCR_STDIN_VK_RIGHT:
    case SCR_STDIN_VK_HOME:
    case SCR_STDIN_VK_UP:
    case SCR_STDIN_VK_PRIOR:
    case SCR_STDIN_VK_NUMPAD0:
    case SCR_STDIN_VK_NUMPAD1:
    case SCR_STDIN_VK_NUMPAD2:
    case SCR_STDIN_VK_NUMPAD3:
    case SCR_STDIN_VK_NUMPAD4:
    case SCR_STDIN_VK_NUMPAD5:
    case SCR_STDIN_VK_NUMPAD6:
    case SCR_STDIN_VK_NUMPAD7:
    case SCR_STDIN_VK_NUMPAD8:
    case SCR_STDIN_VK_NUMPAD9:
      return true;
    default:
      return false;
  }
}

static inline void scr_stdin_console_emit_key(ScrStdinConsoleEmit emit, void *ctx,
                                              unsigned repeat, bool alt, const char *bytes,
                                              size_t len) {
  for (unsigned i = 0; i < repeat; i++) {
    if (alt) emit(ctx, "\x1b", 1);
    if (len != 0) emit(ctx, bytes, len);
  }
}

/* Translates one KEY_EVENT_RECORD. Nothing is emitted for a key-up record
 * except the menu key's character release (an AltGr composition), and a
 * key with neither a character nor a sequence emits nothing; draining
 * those records is what keeps key-up, focus, mouse and resize records from
 * stalling the reader. */
static inline void scr_stdin_console_key(ScrStdinConsoleInput *input,
                                         const ScrStdinConsoleKey *key,
                                         ScrStdinConsoleEmit emit, void *ctx) {
  if (!key->key_down && (key->vk != SCR_STDIN_VK_MENU || key->ch == 0)) return;
  if ((key->state & SCR_STDIN_LEFT_ALT_PRESSED) &&
      !(key->state & SCR_STDIN_ENHANCED_KEY) && scr_stdin_console_compose_key(key->vk))
    return;

  bool alt = (key->state & SCR_STDIN_ALT_PRESSED) != 0;
  bool ctrl = (key->state & SCR_STDIN_CTRL_PRESSED) != 0;
  unsigned repeat = key->repeat != 0 ? key->repeat : 1;

  if (key->ch != 0) {
    if (key->ch >= 0xD800 && key->ch < 0xDC00) {
      input->pending_high = key->ch;
      return;
    }
    char bytes[8];
    size_t len = 0;
    if (input->pending_high != 0) {
      if (key->ch >= 0xDC00 && key->ch < 0xE000) {
        unsigned cp = 0x10000 + ((input->pending_high - 0xD800) << 10) + (key->ch - 0xDC00);
        len = scr_stdin_console_utf8(cp, bytes);
      } else {
        /* Not a pair: both units keep their WTF-8 forms (libuv converts
         * the two code units it was handed). */
        len = scr_stdin_console_utf8(input->pending_high, bytes);
        len += scr_stdin_console_utf8(key->ch, bytes + len);
      }
      input->pending_high = 0;
    } else {
      len = scr_stdin_console_utf8(key->ch, bytes);
    }
    scr_stdin_console_emit_key(emit, ctx, repeat, alt && !ctrl && key->key_down, bytes, len);
    return;
  }

  size_t len = 0;
  const char *vt = scr_stdin_console_vt_key(key->vk, (key->state & SCR_STDIN_SHIFT_PRESSED) != 0,
                                            ctrl, &len);
  if (vt != NULL) scr_stdin_console_emit_key(emit, ctx, repeat, alt, vt, len);
}

#endif
