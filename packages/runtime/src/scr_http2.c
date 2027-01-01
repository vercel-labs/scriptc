/* node:http2 — REAL HTTP/2 over the net loop: the h2c (cleartext,
 * prior-knowledge) server and client sessions the Node suite's http2
 * family exercises, with an RFC 7540 frame codec and an RFC 7541 HPACK
 * codec written here (nothing vendored).
 *
 * ── Design note ──────────────────────────────────────────────────────
 *
 * Layering. One ScrH2Session per TCP connection, attached as the
 * socket's native reader (the scr_http.c parser-seam precedent): every
 * read(2) chunk feeds the frame reassembly buffer, complete frames
 * dispatch to the per-stream state machines, and outbound frames go
 * through scr_net_sock_write_native. The server side hangs a refcounted
 * ScrH2SrvCtx off the net server (native-conn + http_ctx alias, exactly
 * the ScrHttpSrvCtx shape — the ctx's leading `proto` tag keeps the two
 * parser families apart on the shared alias slot); the client side dials
 * scr_net_connect and installs the same reader.
 *
 * HPACK. The decoder is COMPLETE (static + dynamic table, all literal
 * forms, size updates, Huffman — peers index and Huffman-code at will;
 * Node's encoder does both). The encoder is deliberately minimal and
 * RFC-valid: indexed for exact static-table matches, literal WITHOUT
 * indexing otherwise (indexed name when the static table has it), no
 * Huffman, no dynamic insertions — the peer's decoder state machine
 * never depends on choices we don't make.
 *
 * Flow control. Both windows are tracked on send (DATA splits to
 * min(stream window, connection window, peer max frame); the remainder
 * buffers until WINDOW_UPDATE/SETTINGS reopen it) and replenished
 * eagerly on receive (a WINDOW_UPDATE pair — stream + connection — goes
 * out per DATA frame, so the peer never stalls).
 *
 * Events, Node-shaped. 'stream'/'response'/'data' fire inline at frame
 * dispatch (macrotask position, like every net callback); 'end' fires
 * when END_STREAM has arrived, the recv queue is drained, and the
 * stream is FLOWING (a 'data' listener or resume() — Node's paused-mode
 * holdback); stream 'close' and session lifecycle emits are DEFERRED to
 * the unit's sweep (scr_net_set_proto_sweep — the scr_http.c emit-queue
 * pattern), one pass after the work that flagged them. A stream closing
 * with a nonzero code fires 'error' (ERR_HTTP2_STREAM_ERROR, Node's
 * message) before its 'close'; rstCode carries the code either way.
 *
 * Ownership. The socket owns its session (+1 through native_ctx); the
 * session holds the socket (+1, dropped when the socket reports closed
 * — that break is what unwinds the pair) and every OPEN stream (+1,
 * dropped at stream settlement); a stream holds its session (+1 for its
 * whole life — safe: the session's stream ref drops first). Listener
 * lists drop at settlement (the cycle story shared with scr_net.c), and
 * an atexit cleanup drains the emit queue so the RC audit stays clean.
 *
 * The differential harness pattern is scr_net.c's: fixtures bind port 0,
 * report `PORT <n>` on stderr, and a Node driver (or the program's own
 * in-process h2 client — the Node-suite shape) does the talking. */
#include "scr_optional.h"
#include "scr_platform.h"
#include "scr_runtime.h"

#include <errno.h>
#include <math.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdatomic.h>
#include <math.h>
#include <stdio.h>
#include <sys/stat.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifndef _WIN32
#include <poll.h>
#include <unistd.h>
#if defined(__linux__)
#include <sys/inotify.h>
#endif
#else
#include <io.h>
#include <process.h> /* _getpid */
#endif

#ifdef _WIN32
#define SCR_H2_LSEEK _lseeki64
#define SCR_H2_READ _read
typedef __int64 scr_h2_file_off;
#else
#define SCR_H2_LSEEK lseek
#define SCR_H2_READ read
typedef off_t scr_h2_file_off;
/* No effect on a regular file or a directory; on a FIFO it keeps the open
 * from waiting for a writer. A libc without the flag keeps the plain open. */
#ifndef O_NONBLOCK
#define O_NONBLOCK 0
#endif
#endif

static void scr_h2_oom(void) {
  fputs("scriptc: out of memory\n", stderr);
  abort();
}

/* The response's implicit date header text, as Node adds it. */
static size_t scr_h2_date_text(char *buf, size_t cap) {
  time_t now = time(NULL);
  struct tm g;
#ifdef _WIN32
  gmtime_s(&g, &now);
#else
  gmtime_r(&now, &g);
#endif
  return strftime(buf, cap, "%a, %d %b %Y %H:%M:%S GMT", &g);
}

/* ── HPACK tables (RFC 7541 Appendices A and B, generated) ───────────── */

typedef struct {
  uint32_t code;
  uint8_t len;
} ScrH2Huff;

typedef struct {
  const char *name;
  const char *value;
} ScrH2StaticEntry;

static const ScrH2Huff SCR_H2_HUFF[257] = {
  {0x1ff8u, 13}, {0x7fffd8u, 23}, {0xfffffe2u, 28}, {0xfffffe3u, 28},
  {0xfffffe4u, 28}, {0xfffffe5u, 28}, {0xfffffe6u, 28}, {0xfffffe7u, 28},
  {0xfffffe8u, 28}, {0xffffeau, 24}, {0x3ffffffcu, 30}, {0xfffffe9u, 28},
  {0xfffffeau, 28}, {0x3ffffffdu, 30}, {0xfffffebu, 28}, {0xfffffecu, 28},
  {0xfffffedu, 28}, {0xfffffeeu, 28}, {0xfffffefu, 28}, {0xffffff0u, 28},
  {0xffffff1u, 28}, {0xffffff2u, 28}, {0x3ffffffeu, 30}, {0xffffff3u, 28},
  {0xffffff4u, 28}, {0xffffff5u, 28}, {0xffffff6u, 28}, {0xffffff7u, 28},
  {0xffffff8u, 28}, {0xffffff9u, 28}, {0xffffffau, 28}, {0xffffffbu, 28},
  {0x14u, 6}, {0x3f8u, 10}, {0x3f9u, 10}, {0xffau, 12},
  {0x1ff9u, 13}, {0x15u, 6}, {0xf8u, 8}, {0x7fau, 11},
  {0x3fau, 10}, {0x3fbu, 10}, {0xf9u, 8}, {0x7fbu, 11},
  {0xfau, 8}, {0x16u, 6}, {0x17u, 6}, {0x18u, 6},
  {0x0u, 5}, {0x1u, 5}, {0x2u, 5}, {0x19u, 6},
  {0x1au, 6}, {0x1bu, 6}, {0x1cu, 6}, {0x1du, 6},
  {0x1eu, 6}, {0x1fu, 6}, {0x5cu, 7}, {0xfbu, 8},
  {0x7ffcu, 15}, {0x20u, 6}, {0xffbu, 12}, {0x3fcu, 10},
  {0x1ffau, 13}, {0x21u, 6}, {0x5du, 7}, {0x5eu, 7},
  {0x5fu, 7}, {0x60u, 7}, {0x61u, 7}, {0x62u, 7},
  {0x63u, 7}, {0x64u, 7}, {0x65u, 7}, {0x66u, 7},
  {0x67u, 7}, {0x68u, 7}, {0x69u, 7}, {0x6au, 7},
  {0x6bu, 7}, {0x6cu, 7}, {0x6du, 7}, {0x6eu, 7},
  {0x6fu, 7}, {0x70u, 7}, {0x71u, 7}, {0x72u, 7},
  {0xfcu, 8}, {0x73u, 7}, {0xfdu, 8}, {0x1ffbu, 13},
  {0x7fff0u, 19}, {0x1ffcu, 13}, {0x3ffcu, 14}, {0x22u, 6},
  {0x7ffdu, 15}, {0x3u, 5}, {0x23u, 6}, {0x4u, 5},
  {0x24u, 6}, {0x5u, 5}, {0x25u, 6}, {0x26u, 6},
  {0x27u, 6}, {0x6u, 5}, {0x74u, 7}, {0x75u, 7},
  {0x28u, 6}, {0x29u, 6}, {0x2au, 6}, {0x7u, 5},
  {0x2bu, 6}, {0x76u, 7}, {0x2cu, 6}, {0x8u, 5},
  {0x9u, 5}, {0x2du, 6}, {0x77u, 7}, {0x78u, 7},
  {0x79u, 7}, {0x7au, 7}, {0x7bu, 7}, {0x7ffeu, 15},
  {0x7fcu, 11}, {0x3ffdu, 14}, {0x1ffdu, 13}, {0xffffffcu, 28},
  {0xfffe6u, 20}, {0x3fffd2u, 22}, {0xfffe7u, 20}, {0xfffe8u, 20},
  {0x3fffd3u, 22}, {0x3fffd4u, 22}, {0x3fffd5u, 22}, {0x7fffd9u, 23},
  {0x3fffd6u, 22}, {0x7fffdau, 23}, {0x7fffdbu, 23}, {0x7fffdcu, 23},
  {0x7fffddu, 23}, {0x7fffdeu, 23}, {0xffffebu, 24}, {0x7fffdfu, 23},
  {0xffffecu, 24}, {0xffffedu, 24}, {0x3fffd7u, 22}, {0x7fffe0u, 23},
  {0xffffeeu, 24}, {0x7fffe1u, 23}, {0x7fffe2u, 23}, {0x7fffe3u, 23},
  {0x7fffe4u, 23}, {0x1fffdcu, 21}, {0x3fffd8u, 22}, {0x7fffe5u, 23},
  {0x3fffd9u, 22}, {0x7fffe6u, 23}, {0x7fffe7u, 23}, {0xffffefu, 24},
  {0x3fffdau, 22}, {0x1fffddu, 21}, {0xfffe9u, 20}, {0x3fffdbu, 22},
  {0x3fffdcu, 22}, {0x7fffe8u, 23}, {0x7fffe9u, 23}, {0x1fffdeu, 21},
  {0x7fffeau, 23}, {0x3fffddu, 22}, {0x3fffdeu, 22}, {0xfffff0u, 24},
  {0x1fffdfu, 21}, {0x3fffdfu, 22}, {0x7fffebu, 23}, {0x7fffecu, 23},
  {0x1fffe0u, 21}, {0x1fffe1u, 21}, {0x3fffe0u, 22}, {0x1fffe2u, 21},
  {0x7fffedu, 23}, {0x3fffe1u, 22}, {0x7fffeeu, 23}, {0x7fffefu, 23},
  {0xfffeau, 20}, {0x3fffe2u, 22}, {0x3fffe3u, 22}, {0x3fffe4u, 22},
  {0x7ffff0u, 23}, {0x3fffe5u, 22}, {0x3fffe6u, 22}, {0x7ffff1u, 23},
  {0x3ffffe0u, 26}, {0x3ffffe1u, 26}, {0xfffebu, 20}, {0x7fff1u, 19},
  {0x3fffe7u, 22}, {0x7ffff2u, 23}, {0x3fffe8u, 22}, {0x1ffffecu, 25},
  {0x3ffffe2u, 26}, {0x3ffffe3u, 26}, {0x3ffffe4u, 26}, {0x7ffffdeu, 27},
  {0x7ffffdfu, 27}, {0x3ffffe5u, 26}, {0xfffff1u, 24}, {0x1ffffedu, 25},
  {0x7fff2u, 19}, {0x1fffe3u, 21}, {0x3ffffe6u, 26}, {0x7ffffe0u, 27},
  {0x7ffffe1u, 27}, {0x3ffffe7u, 26}, {0x7ffffe2u, 27}, {0xfffff2u, 24},
  {0x1fffe4u, 21}, {0x1fffe5u, 21}, {0x3ffffe8u, 26}, {0x3ffffe9u, 26},
  {0xffffffdu, 28}, {0x7ffffe3u, 27}, {0x7ffffe4u, 27}, {0x7ffffe5u, 27},
  {0xfffecu, 20}, {0xfffff3u, 24}, {0xfffedu, 20}, {0x1fffe6u, 21},
  {0x3fffe9u, 22}, {0x1fffe7u, 21}, {0x1fffe8u, 21}, {0x7ffff3u, 23},
  {0x3fffeau, 22}, {0x3fffebu, 22}, {0x1ffffeeu, 25}, {0x1ffffefu, 25},
  {0xfffff4u, 24}, {0xfffff5u, 24}, {0x3ffffeau, 26}, {0x7ffff4u, 23},
  {0x3ffffebu, 26}, {0x7ffffe6u, 27}, {0x3ffffecu, 26}, {0x3ffffedu, 26},
  {0x7ffffe7u, 27}, {0x7ffffe8u, 27}, {0x7ffffe9u, 27}, {0x7ffffeau, 27},
  {0x7ffffebu, 27}, {0xffffffeu, 28}, {0x7ffffecu, 27}, {0x7ffffedu, 27},
  {0x7ffffeeu, 27}, {0x7ffffefu, 27}, {0x7fffff0u, 27}, {0x3ffffeeu, 26},
  {0x3fffffffu, 30},
};

static const ScrH2StaticEntry SCR_H2_STATIC[61] = {
  {":authority", ""},
  {":method", "GET"},
  {":method", "POST"},
  {":path", "/"},
  {":path", "/index.html"},
  {":scheme", "http"},
  {":scheme", "https"},
  {":status", "200"},
  {":status", "204"},
  {":status", "206"},
  {":status", "304"},
  {":status", "400"},
  {":status", "404"},
  {":status", "500"},
  {"accept-charset", ""},
  {"accept-encoding", "gzip, deflate"},
  {"accept-language", ""},
  {"accept-ranges", ""},
  {"accept", ""},
  {"access-control-allow-origin", ""},
  {"age", ""},
  {"allow", ""},
  {"authorization", ""},
  {"cache-control", ""},
  {"content-disposition", ""},
  {"content-encoding", ""},
  {"content-language", ""},
  {"content-length", ""},
  {"content-location", ""},
  {"content-range", ""},
  {"content-type", ""},
  {"cookie", ""},
  {"date", ""},
  {"etag", ""},
  {"expect", ""},
  {"expires", ""},
  {"from", ""},
  {"host", ""},
  {"if-match", ""},
  {"if-modified-since", ""},
  {"if-none-match", ""},
  {"if-range", ""},
  {"if-unmodified-since", ""},
  {"last-modified", ""},
  {"link", ""},
  {"location", ""},
  {"max-forwards", ""},
  {"proxy-authenticate", ""},
  {"proxy-authorization", ""},
  {"range", ""},
  {"referer", ""},
  {"refresh", ""},
  {"retry-after", ""},
  {"server", ""},
  {"set-cookie", ""},
  {"strict-transport-security", ""},
  {"transfer-encoding", ""},
  {"user-agent", ""},
  {"vary", ""},
  {"via", ""},
  {"www-authenticate", ""},
};

/* ── Huffman decoding (bit-walk over a tree built once) ──────────────── */

typedef struct ScrH2HuffNode {
  struct ScrH2HuffNode *child[2];
  int sym; /* -1 = interior */
} ScrH2HuffNode;

static SCR_TL ScrH2HuffNode *scr_h2_huff_root = NULL;

static ScrH2HuffNode *scr_h2_huff_node(void) {
  ScrH2HuffNode *n = calloc(1, sizeof *n);
  if (!n) scr_h2_oom();
  n->sym = -1;
  return n;
}

static void scr_h2_huff_init(void) {
  if (scr_h2_huff_root) return;
  scr_h2_huff_root = scr_h2_huff_node();
  for (int s = 0; s < 257; s++) {
    ScrH2HuffNode *n = scr_h2_huff_root;
    for (int b = SCR_H2_HUFF[s].len - 1; b >= 0; b--) {
      int bit = (SCR_H2_HUFF[s].code >> b) & 1;
      if (!n->child[bit]) n->child[bit] = scr_h2_huff_node();
      n = n->child[bit];
    }
    n->sym = s;
  }
}

/* Decode `n` Huffman bytes into a malloc'd buffer (*out, *out_len).
 * False on EOS-in-string or a truncated non-padding tail. */
static bool scr_h2_huff_decode(const uint8_t *p, size_t n, char **out, size_t *out_len) {
  scr_h2_huff_init();
  size_t cap = n * 2 + 8;
  char *buf = malloc(cap);
  if (!buf) scr_h2_oom();
  size_t len = 0;
  ScrH2HuffNode *node = scr_h2_huff_root;
  int depth = 0; /* bits since the last emitted symbol (padding check) */
  for (size_t i = 0; i < n; i++) {
    for (int b = 7; b >= 0; b--) {
      int bit = (p[i] >> b) & 1;
      node = node->child[bit];
      depth++;
      if (!node) { free(buf); return false; }
      if (node->sym >= 0) {
        if (node->sym == 256) { free(buf); return false; } /* EOS in string */
        if (len == cap) {
          cap *= 2;
          buf = realloc(buf, cap);
          if (!buf) scr_h2_oom();
        }
        buf[len++] = (char)node->sym;
        node = scr_h2_huff_root;
        depth = 0;
      }
    }
  }
  /* Padding must be a prefix of EOS (all-ones), at most 7 bits: the
   * walk from the root must not have consumed 8+ bits, and every
   * consumed bit must have been 1 — the all-ones path from the root. */
  if (depth > 7) { free(buf); return false; }
  ScrH2HuffNode *ones = scr_h2_huff_root;
  for (int i = 0; i < depth; i++) ones = ones->child[1];
  if (node != ones) { free(buf); return false; }
  *out = buf;
  *out_len = len;
  return true;
}

/* ── HPACK decoder (RFC 7541) ────────────────────────────────────────── */

typedef struct {
  char *name;
  size_t name_len;
  char *value;
  size_t value_len;
} ScrH2TableEntry;

/* The dynamic table: a ring of entries, newest at (head-1). Size
 * accounting per RFC 7541 §4.1 (32 bytes overhead per entry). */
typedef struct {
  ScrH2TableEntry *e;
  size_t cap;   /* ring capacity (entries) */
  size_t head;  /* next insert slot */
  size_t n;     /* live entries */
  size_t size;  /* octets per §4.1 */
  size_t max;   /* current max (SETTINGS value, lowered by updates) */
  size_t settings_max; /* the SETTINGS_HEADER_TABLE_SIZE ceiling */
} ScrH2Dyntab;

static void scr_h2_dyntab_init(ScrH2Dyntab *t) {
  memset(t, 0, sizeof *t);
  t->max = 4096;
  t->settings_max = 4096;
}

static void scr_h2_dyntab_evict(ScrH2Dyntab *t, size_t need) {
  while (t->n > 0 && t->size + need > t->max) {
    size_t oldest = (t->head + t->cap - t->n) % t->cap;
    ScrH2TableEntry *e = &t->e[oldest];
    t->size -= e->name_len + e->value_len + 32;
    free(e->name);
    free(e->value);
    t->n--;
  }
}

static void scr_h2_dyntab_add(ScrH2Dyntab *t, const char *name, size_t name_len,
                               const char *value, size_t value_len) {
  size_t need = name_len + value_len + 32;
  scr_h2_dyntab_evict(t, need);
  if (need > t->max) return; /* larger than the table: evicts all, adds nothing */
  if (t->n == t->cap) {
    size_t ncap = t->cap ? t->cap * 2 : 16;
    ScrH2TableEntry *ne = malloc(ncap * sizeof *ne);
    if (!ne) scr_h2_oom();
    /* re-lay the ring oldest-first */
    for (size_t i = 0; i < t->n; i++) {
      size_t idx = (t->head + t->cap - t->n + i) % t->cap;
      ne[i] = t->e[idx];
    }
    free(t->e);
    t->e = ne;
    t->cap = ncap;
    t->head = t->n;
  }
  ScrH2TableEntry *e = &t->e[t->head];
  e->name = malloc(name_len + 1);
  e->value = malloc(value_len + 1);
  if (!e->name || !e->value) scr_h2_oom();
  memcpy(e->name, name, name_len);
  e->name[name_len] = 0;
  memcpy(e->value, value, value_len);
  e->value[value_len] = 0;
  e->name_len = name_len;
  e->value_len = value_len;
  t->head = (t->head + 1) % t->cap;
  t->n++;
  t->size += need;
}

static void scr_h2_dyntab_free(ScrH2Dyntab *t) {
  for (size_t i = 0; i < t->n; i++) {
    size_t idx = (t->head + t->cap - t->n + i) % t->cap;
    free(t->e[idx].name);
    free(t->e[idx].value);
  }
  free(t->e);
  memset(t, 0, sizeof *t);
}

/* index 1..61 static, 62.. dynamic (newest first). False = bad index. */
static bool scr_h2_table_lookup(const ScrH2Dyntab *t, uint64_t idx,
                                 const char **name, size_t *name_len,
                                 const char **value, size_t *value_len) {
  if (idx >= 1 && idx <= 61) {
    const ScrH2StaticEntry *e = &SCR_H2_STATIC[idx - 1];
    *name = e->name;
    *name_len = strlen(e->name);
    *value = e->value;
    *value_len = strlen(e->value);
    return true;
  }
  if (idx >= 62 && idx - 62 < t->n) {
    size_t back = (size_t)(idx - 62); /* 0 = newest */
    size_t slot = (t->head + t->cap - 1 - back) % t->cap;
    const ScrH2TableEntry *e = &t->e[slot];
    *name = e->name;
    *name_len = e->name_len;
    *value = e->value;
    *value_len = e->value_len;
    return true;
  }
  return false;
}

/* §5.1 integer decode. False on truncation/overflow. */
static bool scr_h2_int_decode(const uint8_t **pp, const uint8_t *end, int prefix_bits,
                               uint64_t *out) {
  if (*pp >= end) return false;
  uint64_t max_prefix = (1u << prefix_bits) - 1;
  uint64_t v = **pp & max_prefix;
  (*pp)++;
  if (v < max_prefix) {
    *out = v;
    return true;
  }
  int shift = 0;
  for (;;) {
    if (*pp >= end || shift > 56) return false;
    uint8_t b = **pp;
    (*pp)++;
    v += (uint64_t)(b & 0x7f) << shift;
    shift += 7;
    if ((b & 0x80) == 0) break;
  }
  *out = v;
  return true;
}

/* §5.2 string literal: length-prefixed, optionally Huffman. The result
 * is always a fresh malloc'd buffer the caller frees. */
static bool scr_h2_str_decode(const uint8_t **pp, const uint8_t *end,
                               char **out, size_t *out_len) {
  if (*pp >= end) return false;
  bool huff = (**pp & 0x80) != 0;
  uint64_t len;
  if (!scr_h2_int_decode(pp, end, 7, &len)) return false;
  if ((uint64_t)(end - *pp) < len) return false;
  if (huff) {
    if (!scr_h2_huff_decode(*pp, (size_t)len, out, out_len)) return false;
  } else {
    char *buf = malloc((size_t)len + 1);
    if (!buf) scr_h2_oom();
    memcpy(buf, *pp, (size_t)len);
    buf[len] = 0;
    *out = buf;
    *out_len = (size_t)len;
  }
  *pp += len;
  return true;
}

/* One decoded header list: parallel ScrStr arrays (the ScrHttpReq header
 * storage shape — names arrive lowercase on a valid h2 wire). */
typedef struct {
  ScrStr **names;  /* each +1 */
  ScrStr **values; /* each +1 */
  size_t n, cap;
} ScrH2Headers;

static void scr_h2_headers_push(ScrH2Headers *h, ScrStr *name /*moves*/, ScrStr *value /*moves*/) {
  if (h->n == h->cap) {
    h->cap = h->cap ? h->cap * 2 : 8;
    h->names = realloc(h->names, h->cap * sizeof *h->names);
    h->values = realloc(h->values, h->cap * sizeof *h->values);
    if (!h->names || !h->values) scr_h2_oom();
  }
  h->names[h->n] = name;
  h->values[h->n] = value;
  h->n++;
}

/* One decoded field for the application. A regular field (no leading ':')
 * whose value holds a control character other than HTAB, or DEL, is left
 * out of the list, as nghttp2 ignores it in Node (RFC 9113 section 8.2.1
 * calls such a field malformed); its HPACK state is already applied. */
static void scr_h2_headers_take(ScrH2Headers *h, const char *name, size_t name_len,
                                const char *value, size_t value_len) {
  if (name_len > 0 && name[0] != ':') {
    for (size_t i = 0; i < value_len; i++) {
      unsigned char ch = (unsigned char)value[i];
      if ((ch < 0x20 && ch != '\t') || ch == 0x7f) return;
    }
  }
  scr_h2_headers_push(h, scr_str_new(name, name_len), scr_str_new(value, value_len));
}

static void scr_h2_headers_free(ScrH2Headers *h) {
  for (size_t i = 0; i < h->n; i++) {
    scr_str_release(h->names[i]);
    scr_str_release(h->values[i]);
  }
  free(h->names);
  free(h->values);
  memset(h, 0, sizeof *h);
}

/* Decode a complete header block into `out`. False = COMPRESSION_ERROR. */
static bool scr_h2_hpack_decode(ScrH2Dyntab *t, const uint8_t *p, size_t n, ScrH2Headers *out) {
  const uint8_t *end = p + n;
  while (p < end) {
    uint8_t b = *p;
    if (b & 0x80) {
      /* §6.1 indexed */
      uint64_t idx;
      if (!scr_h2_int_decode(&p, end, 7, &idx)) return false;
      const char *nm, *vl;
      size_t nl, vll;
      if (idx == 0 || !scr_h2_table_lookup(t, idx, &nm, &nl, &vl, &vll)) return false;
      scr_h2_headers_take(out, nm, nl, vl, vll);
      continue;
    }
    if ((b & 0xe0) == 0x20) {
      /* §6.3 dynamic table size update */
      uint64_t sz;
      if (!scr_h2_int_decode(&p, end, 5, &sz)) return false;
      if (sz > t->settings_max) return false;
      t->max = (size_t)sz;
      scr_h2_dyntab_evict(t, 0);
      continue;
    }
    /* §6.2 literals: incremental (01xxxxxx, 6-bit name index), without
     * indexing (0000xxxx), never indexed (0001xxxx) — 4-bit name index. */
    bool incremental = (b & 0xc0) == 0x40;
    int prefix = incremental ? 6 : 4;
    uint64_t idx;
    if (!scr_h2_int_decode(&p, end, prefix, &idx)) return false;
    char *name;
    size_t name_len;
    bool name_owned = false;
    if (idx == 0) {
      if (!scr_h2_str_decode(&p, end, &name, &name_len)) return false;
      name_owned = true;
    } else {
      const char *nm, *vl;
      size_t nl, vll;
      if (!scr_h2_table_lookup(t, idx, &nm, &nl, &vl, &vll)) return false;
      name = (char *)nm;
      name_len = nl;
    }
    char *value;
    size_t value_len;
    if (!scr_h2_str_decode(&p, end, &value, &value_len)) {
      if (name_owned) free(name);
      return false;
    }
    if (incremental) scr_h2_dyntab_add(t, name, name_len, value, value_len);
    scr_h2_headers_take(out, name, name_len, value, value_len);
    if (name_owned) free(name);
    free(value);
  }
  return true;
}

/* ── HPACK encoder (static-match + literal-without-indexing) ─────────── */

typedef struct {
  char *data;
  size_t len, cap;
} ScrH2Buf;

static void scr_h2_buf_reserve(ScrH2Buf *b, size_t extra) {
  if (b->len + extra <= b->cap) return;
  size_t ncap = b->cap ? b->cap : 256;
  while (ncap < b->len + extra) ncap *= 2;
  b->data = realloc(b->data, ncap);
  if (!b->data) scr_h2_oom();
  b->cap = ncap;
}

static void scr_h2_buf_put(ScrH2Buf *b, const void *p, size_t n) {
  scr_h2_buf_reserve(b, n);
  memcpy(b->data + b->len, p, n);
  b->len += n;
}

static void scr_h2_buf_u8(ScrH2Buf *b, uint8_t v) { scr_h2_buf_put(b, &v, 1); }

static void scr_h2_int_encode(ScrH2Buf *b, uint8_t first_bits, int prefix_bits, uint64_t v) {
  uint64_t max_prefix = (1u << prefix_bits) - 1;
  if (v < max_prefix) {
    scr_h2_buf_u8(b, (uint8_t)(first_bits | v));
    return;
  }
  scr_h2_buf_u8(b, (uint8_t)(first_bits | max_prefix));
  v -= max_prefix;
  while (v >= 128) {
    scr_h2_buf_u8(b, (uint8_t)(v % 128 + 128));
    v /= 128;
  }
  scr_h2_buf_u8(b, (uint8_t)v);
}

static void scr_h2_str_encode(ScrH2Buf *b, const char *s, size_t n) {
  scr_h2_int_encode(b, 0x00, 7, n); /* no Huffman bit */
  scr_h2_buf_put(b, s, n);
}

/* Encode one header. Exact static match → indexed; static name match →
 * literal-without-indexing with indexed name; else both literal. */
static void scr_h2_hpack_encode_ex(ScrH2Buf *b, const char *name, size_t name_len,
                                    const char *value, size_t value_len, bool never) {
  int name_idx = 0;
  for (int i = 0; i < 61; i++) {
    const ScrH2StaticEntry *e = &SCR_H2_STATIC[i];
    if (strlen(e->name) != name_len || memcmp(e->name, name, name_len) != 0) continue;
    if (name_idx == 0) name_idx = i + 1;
    if (!never && strlen(e->value) == value_len && memcmp(e->value, value, value_len) == 0) {
      scr_h2_int_encode(b, 0x80, 7, (uint64_t)(i + 1));
      return;
    }
  }
  scr_h2_int_encode(b, never ? 0x10 : 0x00, 4, (uint64_t)name_idx);
  if (name_idx == 0) scr_h2_str_encode(b, name, name_len);
  scr_h2_str_encode(b, value, value_len);
}

static void scr_h2_hpack_encode(ScrH2Buf *b, const char *name, size_t name_len,
                                 const char *value, size_t value_len) {
  scr_h2_hpack_encode_ex(b, name, name_len, value, value_len, false);
}

/* ── frames (RFC 7540 §4, §6) ────────────────────────────────────────── */

enum {
  SCR_H2_F_DATA = 0x0,
  SCR_H2_F_HEADERS = 0x1,
  SCR_H2_F_PRIORITY = 0x2,
  SCR_H2_F_RST_STREAM = 0x3,
  SCR_H2_F_SETTINGS = 0x4,
  SCR_H2_F_PUSH_PROMISE = 0x5,
  SCR_H2_F_PING = 0x6,
  SCR_H2_F_GOAWAY = 0x7,
  SCR_H2_F_WINDOW_UPDATE = 0x8,
  SCR_H2_F_CONTINUATION = 0x9,
  SCR_H2_F_ALTSVC = 0xa,
  SCR_H2_F_ORIGIN = 0xc,
};

enum {
  SCR_H2_FLAG_END_STREAM = 0x1,  /* DATA, HEADERS */
  SCR_H2_FLAG_ACK = 0x1,         /* SETTINGS, PING */
  SCR_H2_FLAG_END_HEADERS = 0x4, /* HEADERS, PUSH_PROMISE, CONTINUATION */
  SCR_H2_FLAG_PADDED = 0x8,      /* DATA, HEADERS, PUSH_PROMISE */
  SCR_H2_FLAG_PRIORITY = 0x20,   /* HEADERS */
};

/* NGHTTP2 error-code names (RST_STREAM / GOAWAY codes 0..13) — the
 * ERR_HTTP2_STREAM_ERROR message vocabulary. */
static const char *const SCR_H2_CODE_NAMES[] = {
  "NGHTTP2_NO_ERROR", "NGHTTP2_PROTOCOL_ERROR", "NGHTTP2_INTERNAL_ERROR",
  "NGHTTP2_FLOW_CONTROL_ERROR", "NGHTTP2_SETTINGS_TIMEOUT", "NGHTTP2_STREAM_CLOSED",
  "NGHTTP2_FRAME_SIZE_ERROR", "NGHTTP2_REFUSED_STREAM", "NGHTTP2_CANCEL",
  "NGHTTP2_COMPRESSION_ERROR", "NGHTTP2_CONNECT_ERROR", "NGHTTP2_ENHANCE_YOUR_CALM",
  "NGHTTP2_INADEQUATE_SECURITY", "NGHTTP2_HTTP_1_1_REQUIRED",
};

static const char *scr_h2_code_name(uint32_t code) {
  if (code < sizeof SCR_H2_CODE_NAMES / sizeof *SCR_H2_CODE_NAMES) {
    return SCR_H2_CODE_NAMES[code];
  }
  return NULL;
}

static const char SCR_H2_PREFACE[24] = "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";

enum {
  SCR_H2_DEFAULT_WINDOW = 65535,
  SCR_H2_DEFAULT_MAX_FRAME = 16384,
};

/* ── the handles ─────────────────────────────────────────────────────── */

/* Stream state: the RFC machine collapsed to what the API observes. */
enum {
  SCR_H2_S_OPEN = 0,
  SCR_H2_S_CLOSED_LOCAL = 1,  /* END_STREAM sent */
  SCR_H2_S_CLOSED_REMOTE = 2, /* END_STREAM received */
  SCR_H2_S_CLOSED = 3,
};

typedef struct ScrH2Chunk {
  struct ScrH2Chunk *next;
  size_t len;
  char data[];
} ScrH2Chunk;

struct ScrH2Stream {
  size_t rc;
  int32_t id;
  int state;
  bool destroyed;       /* dead to the wire: no more frames in or out */
  bool api_closed;      /* stream.closed: the close began (Node's CLOSED flag) */
  bool api_destroyed;   /* stream.destroyed: destroy() ran, or 'close' began */
  bool aborted;         /* closed while the writable side was still open */
  uint32_t rst_code;    /* stream.rstCode — set by either side's RST */
  bool rst_sent, rst_recv;
  bool respond_sent;    /* server: respond() ran */
  bool want_end;        /* end() called; END_STREAM rides the last flush */
  bool end_recv;        /* END_STREAM arrived */
  bool end_after_headers; /* END_STREAM rode the initial HEADERS block */
  bool end_emitted;
  bool close_queued, close_emitted;
  bool err_code_queued; /* a nonzero-code 'error' rides the close sweep */
  bool suppress_rst_error; /* the stream's error was already reported */
  bool flowing;         /* a 'data' listener or resume(); pause() clears */
  bool user_paused;     /* the program called pause() */
  bool had_data;        /* a nonempty DATA frame arrived (the empty-body
                         * 'end' rule: nothing to consume — Node emits
                         * 'end' without a reader) */
  bool enc_utf8;        /* setEncoding('utf8') */
  struct ScrH2Session *sess; /* +1 for the stream's whole life */
  /* the compat pair (Http2ServerRequest/Response over this stream), +1
   * each; the settle releases both — that break unwinds the stream↔res
   * ownership cycle (res holds the stream through the ops vtable) */
  ScrHttpReq *compat_req;
  ScrHttpRes *compat_res;
  /* recv queue (paused-mode buffering), one node per DATA frame */
  ScrH2Chunk *rq_head, *rq_tail;
  /* send buffer for window-blocked bytes */
  ScrH2Buf wbuf;
  int64_t send_window;
  /* the LOCAL receive window: the credit this side has advertised for the
   * peer's DATA (state.localWindowSize). */
  int64_t recv_window;
  /* receive credit the app has not consumed yet: peer DATA arrives against
   * the local window and is given back only as the stream (or its compat
   * request) hands it to the program, so an unread body stalls at the
   * flow-control window instead of buffering without bound. */
  uint32_t recv_unacked;
  /* client: the request's HEADERS block waits here while the peer's
   * maxConcurrentStreams is reached (Node defers the block until a slot
   * frees; the stream stays `pending` with no id meanwhile) */
  ScrH2Buf deferred_block;
  bool deferred;
  bool deferred_end;
  /* client: a request the closing session could not take. Node answers it
   * on the returned stream (an 'error' on the next tick, then a close with
   * rst 2) instead of throwing, so a retry from a stream's error handler
   * cannot throw before the session's own lifecycle handlers run. Nothing
   * of it reaches the wire. */
  bool doomed;
  bool doomed_destroyed; /* the session was destroyed: Node names a different code */
  /* client: whether this stream holds one of the peer's concurrency slots
   * (released when the stream closes on the wire, not when its readable
   * drains) */
  bool slot_held;
  /* the session-memory accounting for this stream (its own state and the
   * request block it keeps), given back when the stream settles */
  size_t mem;
  /* respondWithFile/respondWithFD: the descriptor source, streamed as the
   * peer's windows open (never buffered whole). */
  int file_fd;             /* -1 when there is no source */
  bool file_owns_fd;       /* the unit opened it and closes it */
  bool file_done;          /* drained, gone, or replaced */
  /* A non-regular source (FIFO, character device) has no length: the pump
   * streams it until a writer's data has arrived and the source then ends,
   * Node's file-stream shape. */
  bool file_eof_mode;
  bool file_got_data;
  /* FIFO sources only: whether a writer has been connected (poll tells a
   * writer-less FIFO from one whose writer closed without writing). */
  bool file_is_fifo;
  bool file_saw_writer;
  /* FIFO sources only: the wait that watches for a writer off the loop. */
  struct ScrH2FifoWait *fifo_wait; /* the outstanding wait job (borrowed) */
  char *fifo_path;                 /* the source's path (owned, NULL when none) */
  int fifo_ino_fd;                 /* inotify fd (> 2) or 0 when none */
  scr_h2_file_off file_off;
  scr_h2_file_off file_remaining;
  double file_retry_handle; /* a pending backpressure retry timer (0 none) */
  /* respond(..., { waitForTrailers: true }), sendTrailers and the
   * 'wantTrailers'/'trailers' pair of events. */
  bool want_trailers;   /* the response waits for a trailer block */
  bool trailers_ready;  /* 'wantTrailers' fired: sendTrailers may go out */
  bool wanttrailers_queued; /* the deferred 'wantTrailers' visit is queued */
  bool sent_trailers;
  bool got_response;    /* client: the final response HEADERS arrived */
  bool ready_state;     /* client: Node has initialized the stream (past IDLE) */
  bool ready_emitted;   /* the 'ready' event fired (once per stream) */
  /* stream.setTimeout's own idle timer (independent of the session socket's):
   * armed only while the stream is open; activity refreshes it until it
   * fires, after which it is done (Node's idle-timer shape). */
  double timeout_handle; /* 0 = none */
  double timeout_ms;     /* the configured idle delay (0 = no timer) */
  /* The header blocks this stream sent, as Node reports them: sentHeaders,
   * sentInfoHeaders (a list) and sentTrailers. */
  ScrDyn *sent_headers_dom;
  ScrDyn *sent_info_dom;
  ScrDyn *sent_trailers_dom;
  char *origin;
  size_t origin_len;
  bool got_trailers;    /* the request/response trailer block arrived */
  ScrNetLs data_ls, end_ls, close_ls, err_ls, resp_ls, aborted_ls, ready_ls,
      trailers_ls, wanttrailers_ls, push_ls, frameerr_ls, headers_ls, continue_ls, timeout_ls;
  /* The AsyncLocalStorage context of the request() call that created a
   * client stream (+1, NULL outside a store); NULL on server streams,
   * whose own events Node runs with no store. */
  ScrAlsCtx *als;
  /* `for await` over the stream: the iterator reading its body (borrowed;
   * it clears this backlink when released). While it exists the body's
   * paused-mode queue is drained by its next(), not by 'data' listeners. */
  struct ScrH2Iter *iter;
  /* The http2.*.stream.* diagnostics channels. Node's writable dispatches
   * one write at a time and queues the rest, so its bodyChunkSent reports
   * a single chunk until a flush coalesces the queue into one writev; the
   * fields here record that state. */
  ScrDyn *dc_queue;        /* +1: chunks queued behind the in-flight write,
                            * each { chunk, encoding } */
  bool dc_write_inflight;  /* a chunk was dispatched; its flush not run yet */
  bool dc_flush_queued;    /* the flush entry is in the emit queue */
  bool dc_ended;           /* end() ran: bodySent is due */
  bool dc_body_sent;       /* the bodySent publish happened */
  bool dc_started;         /* the start publish happened */
  bool dc_closed;          /* the close publish happened */
  bool head_request;       /* the request block's :method was HEAD */
};

/* The SETTINGS the API observes (session.localSettings/remoteSettings —
 * Node's record shape; maxHeaderSize aliases maxHeaderListSize). */
typedef struct {
  uint32_t header_table_size;
  bool enable_push;
  uint32_t initial_window_size;
  uint32_t max_frame_size;
  uint32_t max_concurrent_streams;
  uint32_t max_header_list_size;
  bool enable_connect_protocol;
} ScrH2Settings;

static void scr_h2_settings_defaults(ScrH2Settings *s) {
  s->header_table_size = 4096;
  s->enable_push = true;
  s->initial_window_size = 65535;
  s->max_frame_size = 16384;
  s->max_concurrent_streams = 0xffffffffu;
  s->max_header_list_size = 65535;
  s->enable_connect_protocol = false;
}

/* One setting a record may name. `max` is the largest value a numeric
 * setting takes; the flags carry none. */
typedef struct {
  const char *key;
  uint16_t id;
  bool boolean;
  double max;
} ScrH2SettingKey;

/* The settings a record may name, in the order Node packs them. */
static const ScrH2SettingKey SCR_H2_SETTING_KEYS[] = {
  { "headerTableSize", 0x1, false, 4294967295.0 },
  { "enablePush", 0x2, true, 0 },
  { "maxConcurrentStreams", 0x3, false, 4294967295.0 },
  { "initialWindowSize", 0x4, false, 2147483647.0 },
  { "maxFrameSize", 0x5, false, 16777215.0 },
  { "maxHeaderListSize", 0x6, false, 4294967295.0 },
  { "enableConnectProtocol", 0x8, true, 0 },
};
enum { SCR_H2_NSETTINGS = sizeof SCR_H2_SETTING_KEYS / sizeof *SCR_H2_SETTING_KEYS };

/* The order Node's validateSettings reads the known settings in: the numeric
 * settings in kSettings order, then the flags. maxHeaderSize, the alias of
 * maxHeaderListSize, is checked with that setting's id. The frame itself
 * packs in id order (SCR_H2_SETTING_KEYS), so the two orders differ. */
static const uint16_t SCR_H2_SETTING_VALIDATE_ORDER[] = { 0x1, 0x4, 0x5, 0x3, 0x6, 0x2, 0x8 };

static const ScrH2SettingKey *scr_h2_setting_by_id(uint16_t id) {
  for (size_t k = 0; k < SCR_H2_NSETTINGS; k++) {
    if (SCR_H2_SETTING_KEYS[k].id == id) return &SCR_H2_SETTING_KEYS[k];
  }
  return NULL;
}

/* One recognized setting of the server's record: the value its frame carries
 * (present) and that value, 0/1 for the flags. The maxHeaderSize alias takes
 * the slot after the packed ids. */
typedef struct {
  bool present;
  uint32_t value;
} ScrH2SettingValue;

/* The server-side ctx (the ScrHttpSrvCtx shape; `proto` FIRST — the
 * http_ctx alias slot is shared with scr_http.c's parser family). */
typedef struct ScrH2SrvCtx {
  int proto; /* SCR_NET_PROTO_H2 */
  size_t rc;
  ScrNetLs stream_ls;
  ScrNetLs session_ls;
  ScrNetLs request_ls; /* the compat (req, res) listeners — createServer's
                         * eager handler and server.on("request", ...) */
  ScrNetLs connect_ls; /* traditional/RFC 8441 CONNECT (req, res) listeners */
  ScrNetLs session_error_ls; /* server 'sessionError' (err, session) */
  ScrNetLs timeout_ls;       /* server 'timeout' (session): the server-level
                              * idle timeout Node's Http2Server applies to each
                              * accepted session */
  ScrNetLs check_continue_ls; /* server 'checkContinue' (req, res) */
  ScrNetLs unknown_protocol_ls;
  double unknown_protocol_timeout;
  void *http1_ctx;     /* borrowed: owned by the TLS wrapper's inner hook */
  ScrH2SettingValue settings[SCR_H2_NSETTINGS + 1];
  ScrH2Settings settings_after;
  uint8_t settings_payload[SCR_H2_NSETTINGS * 6];
  size_t settings_len;
  /* Node's compat dispatch is itself a 'stream' listener, added when the
   * first 'request' listener is: `compat_pos` 'stream' listeners were
   * registered before it and run before the (req, res) pair is built. */
  bool compat_placed;
  size_t compat_pos;
  /* The server's live sessions, each +1: server.close() closes them all
   * (Node's closeAllSessions), and each leaves the list when its socket
   * closes. */
  ScrH2Session **sessions;
  size_t nsessions, sessions_cap;
} ScrH2SrvCtx;

/* A SETTINGS frame this side sent and the peer has not acknowledged: the
 * local record as it reads once it is (frames are acknowledged in order),
 * and settings()'s callback. */
typedef struct {
  ScrH2Settings after;
  ScrClosure *cb; /* owned, nullable */
  ScrH2SettingsFn fn;
} ScrH2PendingSettings;

/* A PING this side sent and the peer has not answered: its eight bytes,
 * when it left, and ping()'s callback. `cancelled` pings answer with
 * ERR_HTTP2_PING_CANCEL from the sweep (one sent while connecting or after
 * close(), and every open one when the session goes away). */
typedef struct {
  uint8_t payload[8];
  double sent;
  bool cancelled;
  ScrClosure *cb; /* owned */
} ScrH2Ping;

struct ScrH2Session {
  size_t rc;
  bool client;
  bool destroyed;
  bool closed;          /* close() called, or a GOAWAY received */
  bool close_requested; /* close() was the caller: it owns the shutdown notice */
  bool close_queued, close_emitted;
  bool connect_queued;  /* client 'connect' emit pending */
  bool preface_done;    /* server: magic received; client: always true */
  bool goaway_sent, goaway_recv;
  bool goaway_final_sent; /* the graceful close's second GOAWAY went out */
  /* server.close() closed this session: its 'close' is deferred one turn so
   * the server's own 'close' callback runs first, as Node orders them. */
  bool srv_closing, srv_close_deferred;
  /* Node's maxSessionMemory (MB, 10 by default): what the streams this
   * session carries hold, refused once the limit is passed. */
  size_t mem_used;
  size_t max_session_memory;
  uint32_t goaway_code;
  /* The first GOAWAY's last-stream id: RFC 9113 6.8 forbids increasing it
   * in a later GOAWAY, so the shutdown notice repeats it (nghttp2). */
  uint32_t goaway_last_stream_id;
  ScrNetSocket *sock;   /* +1; dropped (NULLed) when the socket closes */
  ScrH2SrvCtx *srv;
  /* Node captures the server's timeout policy when a session is accepted:
   * whether the server-level timeout forwards to its listeners is fixed for
   * this session, whatever server.timeout becomes later. */
  bool srv_timeout_forward;     /* +1; NULL on client sessions */
  /* Darwin: the session socket's setTimeout and the server idle timeout run
   * on the runtime's timer loop; the kqueue idle timer does not wake the
   * loop on this platform. */
  double srv_timeout_handle;
  double srv_timeout_ms;
  double sock_timeout_handle;
  double sock_timeout_ms;
  double destroy_timer_handle;
  /* frame reassembly */
  char *rbuf;
  size_t rlen, rcap;
  /* an in-flight header block (HEADERS + CONTINUATIONs) */
  ScrH2Buf hblock;
  int32_t hblock_stream;
  uint8_t hblock_flags;
  bool hblock_active;
  /* HPACK */
  ScrH2Dyntab dec_table;
  /* client: the :authority default (host[:port] from the connect URL) */
  char *authority;
  size_t authority_len;
  /* streams (live vector, each +1) */
  ScrH2Stream **streams;
  size_t nstreams, streams_cap;
  int32_t next_stream_id;      /* client request ids: 1, 3, 5, ... */
  int32_t last_recv_stream_id; /* the GOAWAY last-stream answer */
  int32_t last_proc_stream_id; /* the highest peer-initiated stream id
                                * processed (nghttp2's last_proc_stream_id):
                                * goaway()'s default lastStreamID. */
  /* The highest peer-initiated stream this side created: a HEADERS block
   * on a lower id is a closed stream's late frame, dropped rather than
   * opening a stream again. */
  int32_t max_created_stream_id;
  /* flow control + peer settings */
  int64_t send_window;
  int64_t recv_credited;
  uint32_t peer_max_frame;
  uint32_t peer_init_window;
  /* client: the requests whose HEADERS wait for a concurrency slot (+1
   * each), and the client streams whose HEADERS went out (the count the
   * peer's maxConcurrentStreams bounds) */
  ScrH2Stream **deferred;
  size_t ndeferred, deferred_cap;
  size_t client_live;
  /* the API-visible settings records + the in-flight local ack */
  ScrH2Settings local_settings, remote_settings;
  ScrH2PendingSettings *pending;
  size_t npending, pending_cap;
  ScrH2Ping *pings;
  size_t npings, pings_cap;
  bool pings_queued; /* a sweep visit for cancelled pings is queued */
  bool connected;    /* client: the transport is established */
  bool error_emitted;
  ScrError *teardown_error;
  bool origin_set_ready;
  char **origin_set;
  size_t *origin_set_len;
  size_t norigin_set, origin_set_cap;
  ScrNetLs stream_ls, close_ls, err_ls, connect_ls, goaway_ls,
      remote_settings_ls, local_settings_ls, ping_ls, altsvc_ls, origin_ls, timeout_ls;
  /* The stream the last lookup by id found (borrowed from `streams`):
   * the frames of one stream arrive together, and a frame's context
   * lookup and its handling ask for the same stream. */
  ScrH2Stream *last_found;
  /* The AsyncLocalStorage context the session was created in (+1, NULL
   * outside a store): the connect() call's for a client session, the
   * server's listen() context for a server session. */
  ScrAlsCtx *als;
};

/* ── refcounts + the RC audit ────────────────────────────────────────── */

#ifdef SCR_RC_AUDIT
static SCR_TL long scr_h2_sessions_live = 0;
static SCR_TL long scr_h2_streams_live = 0;
long scr_http2_live_count(void) { return scr_h2_sessions_live + scr_h2_streams_live; }
#endif

ScrH2Session *scr_http2_session_retain(ScrH2Session *s) {
  if (s && s->rc != SIZE_MAX) s->rc++;
  return s;
}

static void scr_h2_session_free(ScrH2Session *s);

void scr_http2_session_release(ScrH2Session *s) {
  if (!s || s->rc == SIZE_MAX) return;
  if (--s->rc == 0) scr_h2_session_free(s);
}

void *scr_http2_session_retain_v(void *p) { return scr_http2_session_retain(p); }
void scr_http2_session_release_v(void *p) { scr_http2_session_release(p); }

ScrH2Stream *scr_http2_stream_retain(ScrH2Stream *st) {
  if (st && st->rc != SIZE_MAX) st->rc++;
  return st;
}

static void scr_h2_stream_free(ScrH2Stream *st);
static bool scr_h2_file_pump(ScrH2Stream *st);
static void scr_h2_stream_fire_ready(ScrH2Stream *st);
static void scr_h2_stream_touch_timeout(ScrH2Stream *st);
static void scr_h2_file_close(ScrH2Stream *st);
static ScrDyn *scr_h2_pairs_to_dom(ScrArr *pairs /*borrowed, nullable*/, double status);
static ScrArr *scr_h2_dom_to_pairs(const ScrDyn *headers);

typedef struct {
  char *name;
  size_t len;
} ScrH2SensitiveName;

typedef struct {
  ScrH2SensitiveName *items;
  size_t n, cap;
} ScrH2Sensitive;

static void scr_h2_sensitive_init(ScrH2Sensitive *set, ScrArr *sensitive);
static void scr_h2_sensitive_free(ScrH2Sensitive *set);
static bool scr_h2_field_never_indexed(const ScrH2Sensitive *set, const char *lower,
                                       size_t name_len, size_t value_len);

static SCR_TL ScrSym *g_h2_sensitive_symbol;
static void scr_h2_sensitive_symbol_free(void) {
  if (g_h2_sensitive_symbol != NULL) {
    scr_sym_release(g_h2_sensitive_symbol);
    g_h2_sensitive_symbol = NULL;
  }
}

ScrSym *scr_http2_sensitive_symbol(void) {
  if (g_h2_sensitive_symbol == NULL) {
    ScrStr *desc = scr_str_new("sensitiveHeaders", 16);
    g_h2_sensitive_symbol = scr_sym_new(desc);
    scr_str_release(desc);
    scr_atexit(scr_h2_sensitive_symbol_free);
  }
  return scr_sym_retain(g_h2_sensitive_symbol);
}

static bool scr_h2_sensitive_holes_ok(double holes) {
  if (holes <= 1000000.0) return true;
  static const char text[] =
    "A sensitiveHeaders list with more than a million holes is not supported yet";
  scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "SC2020");
  return false;
}

static bool scr_h2_dom_set_sensitive(ScrDyn *obj, ScrArr *sensitive, bool given) {
  if (!given || g_h2_sensitive_symbol == NULL) return true;
  double n = sensitive != NULL ? scr_arr_len(sensitive) : 0;
  double entries = 0;
  if (sensitive != NULL)
    for (double at = scr_arr_next_present(sensitive, 0); at < n;
         at = scr_arr_next_present(sensitive, at + 1))
      entries++;
  if (!scr_h2_sensitive_holes_ok(n - entries)) return false;
  ScrDyn *key = scr_dyn_new_symbol(g_h2_sensitive_symbol);
  ScrDyn *list = scr_dyn_new_arr();
  for (size_t i = 0; i < (size_t)n; i++) {
    const ScrStr *entry = scr_arr_peek_ref(sensitive, (double)i);
    if (entry == NULL) {
      scr_dyn_arr_push_hole(list);
      continue;
    }
    scr_dyn_arr_push(list, scr_dyn_new_str((ScrStr *)entry));
  }
  scr_dyn_symbol_key_set(obj, key, list);
  scr_dyn_release(key);
  scr_dyn_release(list);
  return true;
}

void scr_http2_stream_release(ScrH2Stream *st) {
  if (!st || st->rc == SIZE_MAX) return;
  if (--st->rc == 0) scr_h2_stream_free(st);
}

void *scr_http2_stream_retain_v(void *p) { return scr_http2_stream_retain(p); }
void scr_http2_stream_release_v(void *p) { scr_http2_stream_release(p); }

static ScrH2SrvCtx *scr_h2_srv_ctx_retain(ScrH2SrvCtx *ctx) {
  ctx->rc++;
  return ctx;
}

static void scr_h2_srv_ctx_release(ScrH2SrvCtx *ctx) {
  if (--ctx->rc > 0) return;
  scr_net_ls_drop(&ctx->stream_ls);
  scr_net_ls_drop(&ctx->session_ls);
  scr_net_ls_drop(&ctx->timeout_ls);
  scr_net_ls_drop(&ctx->request_ls);
  scr_net_ls_drop(&ctx->connect_ls);
  scr_net_ls_drop(&ctx->session_error_ls);
  scr_net_ls_drop(&ctx->check_continue_ls);
  scr_net_ls_drop(&ctx->unknown_protocol_ls);
  /* the session list is BORROWED: each session removes its own entry when it
   * frees (and a session holding this ctx keeps it alive meanwhile), so the
   * list is empty by the time the ctx goes */
  free(ctx->sessions);
  free(ctx);
}

/* Track a server session while it is live. The list is BORROWED: the
 * session itself removes its entry as it frees (its socket owns it until
 * then), so an exit-time cleanup that releases the sockets cannot leave a
 * list ref keeping the session and its socket alive. */
static void scr_h2_srv_track_session(ScrH2SrvCtx *srv, ScrH2Session *s) {
  if (srv->nsessions == srv->sessions_cap) {
    srv->sessions_cap = srv->sessions_cap ? srv->sessions_cap * 2 : 4;
    srv->sessions = realloc(srv->sessions, srv->sessions_cap * sizeof *srv->sessions);
    if (!srv->sessions) scr_h2_oom();
  }
  srv->sessions[srv->nsessions++] = s;
}

static void scr_h2_srv_untrack_session(ScrH2SrvCtx *srv, ScrH2Session *s) {
  for (size_t i = 0; i < srv->nsessions; i++) {
    if (srv->sessions[i] == s) {
      memmove(srv->sessions + i, srv->sessions + i + 1,
              (srv->nsessions - i - 1) * sizeof *srv->sessions);
      srv->nsessions--;
      return;
    }
  }
}

/* server.close(): close every live session the way Node's closeAllSessions
 * does — each sends its GOAWAY and finishes once its streams drain. */
static void scr_h2_srv_close_sessions(void *ctx) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  if (srv == NULL || srv->proto != SCR_NET_PROTO_H2 || srv->nsessions == 0) return;
  size_t n = srv->nsessions;
  ScrH2Session **snap = malloc(n * sizeof *snap);
  if (!snap) scr_h2_oom();
  for (size_t i = 0; i < n; i++) snap[i] = scr_http2_session_retain(srv->sessions[i]);
  for (size_t i = 0; i < n; i++) {
    snap[i]->srv_closing = true;
    scr_http2_session_close(snap[i], NULL);
    scr_http2_session_release(snap[i]);
  }
  free(snap);
}

static void scr_h2_stream_drop_lists(ScrH2Stream *st) {
  scr_net_ls_drop(&st->data_ls);
  scr_net_ls_drop(&st->end_ls);
  scr_net_ls_drop(&st->close_ls);
  scr_net_ls_drop(&st->err_ls);
  scr_net_ls_drop(&st->resp_ls);
  scr_net_ls_drop(&st->aborted_ls);
  scr_net_ls_drop(&st->ready_ls);
  scr_net_ls_drop(&st->timeout_ls);
  scr_net_ls_drop(&st->trailers_ls);
  scr_net_ls_drop(&st->wanttrailers_ls);
  scr_net_ls_drop(&st->push_ls);
  scr_net_ls_drop(&st->frameerr_ls);
  scr_net_ls_drop(&st->headers_ls);
  scr_net_ls_drop(&st->continue_ls);
}

static void scr_h2_stream_free(ScrH2Stream *st) {
  if (st->timeout_handle > 0) {
    scr_clear_interval(st->timeout_handle);
    st->timeout_handle = 0;
  }
  scr_dyn_release(st->sent_headers_dom);
  scr_dyn_release(st->sent_info_dom);
  scr_dyn_release(st->sent_trailers_dom);
  scr_dyn_release(st->dc_queue);
  scr_h2_stream_drop_lists(st);
  scr_http_req_release(st->compat_req);
  scr_http_res_release(st->compat_res);
  ScrH2Chunk *c = st->rq_head;
  while (c) {
    ScrH2Chunk *next = c->next;
    free(c);
    c = next;
  }
  free(st->wbuf.data);
  free(st->origin);
  scr_h2_file_close(st);
  scr_http2_session_release(st->sess);
  scr_als_ctx_release(st->als);
  free(st);
#ifdef SCR_RC_AUDIT
  scr_h2_streams_live--;
#endif
}

static void scr_h2_session_drop_lists(ScrH2Session *s) {
  for (size_t i = 0; i < s->npending; i++) {
    if (s->pending[i].cb) scr_closure_release(s->pending[i].cb);
    s->pending[i].cb = NULL;
  }
  scr_net_ls_drop(&s->stream_ls);
  scr_net_ls_drop(&s->close_ls);
  scr_net_ls_drop(&s->err_ls);
  scr_net_ls_drop(&s->connect_ls);
  scr_net_ls_drop(&s->goaway_ls);
  scr_net_ls_drop(&s->remote_settings_ls);
  scr_net_ls_drop(&s->local_settings_ls);
  scr_net_ls_drop(&s->ping_ls);
  scr_net_ls_drop(&s->altsvc_ls);
  scr_net_ls_drop(&s->origin_ls);
  scr_net_ls_drop(&s->timeout_ls);
}

/* Darwin's idle timers hold a session ref through their closures and are
 * loop refs of their own: a destroyed or peer-closed session must drop both,
 * or the path keeps the session and the process alive until the timeout
 * expires. A graceful session.close() is different: Node stops forwarding
 * the server-level timeout but keeps the session's own socket timeout, so
 * an open stream can still hear 'timeout'. */
static void scr_h2_session_clear_srv_idle_timer(ScrH2Session *s) {
  if (s->srv_timeout_handle > 0) {
    scr_clear_interval(s->srv_timeout_handle);
    s->srv_timeout_handle = 0;
  }
  s->srv_timeout_ms = 0;
}

static void scr_h2_session_clear_sock_idle_timer(ScrH2Session *s) {
  if (s->sock_timeout_handle > 0) {
    scr_clear_interval(s->sock_timeout_handle);
    s->sock_timeout_handle = 0;
  }
  s->sock_timeout_ms = 0;
}

static void scr_h2_session_clear_idle_timers(ScrH2Session *s) {
  scr_h2_session_clear_srv_idle_timer(s);
  scr_h2_session_clear_sock_idle_timer(s);
}

static void scr_h2_session_free(ScrH2Session *s) {
  scr_h2_session_clear_idle_timers(s);
  if (s->destroy_timer_handle > 0) {
    scr_clear_interval(s->destroy_timer_handle);
    s->destroy_timer_handle = 0;
  }
  scr_h2_session_drop_lists(s);
  for (size_t i = 0; i < s->nstreams; i++) scr_http2_stream_release(s->streams[i]);
  free(s->streams);
  free(s->pending);
  for (size_t i = 0; i < s->npings; i++) scr_closure_release(s->pings[i].cb);
  free(s->pings);
  free(s->rbuf);
  free(s->hblock.data);
  free(s->authority);
  for (size_t i = 0; i < s->ndeferred; i++) scr_http2_stream_release(s->deferred[i]);
  free(s->deferred);
  for (size_t i = 0; i < s->norigin_set; i++) free(s->origin_set[i]);
  free(s->origin_set);
  free(s->origin_set_len);
  scr_h2_dyntab_free(&s->dec_table);
  if (s->srv) {
    scr_h2_srv_untrack_session(s->srv, s);
    scr_h2_srv_ctx_release(s->srv);
  }
  if (s->sock) scr_net_sock_release(s->sock);
  scr_als_ctx_release(s->als);
  scr_error_release(s->teardown_error);
  free(s);
#ifdef SCR_RC_AUDIT
  scr_h2_sessions_live--;
#endif
}

/* ── the deferred-emit queue (the scr_http.c pattern) ────────────────── */

enum {
  SCR_H2_EMIT_STREAM_CLOSE,    /* the compat pair's close, then the stream's */
  SCR_H2_EMIT_STREAM_CLOSED,   /* 'error' (nonzero code) then 'close' */
  SCR_H2_EMIT_STREAM_RST,      /* deferred RST_STREAM (superseded by session GOAWAY) */
  SCR_H2_EMIT_SESSION_CLOSE,   /* session 'close' */
  SCR_H2_EMIT_SESSION_CONNECT, /* client 'connect' */
  SCR_H2_EMIT_SESSION_PINGS,   /* cancelled ping() callbacks */
  SCR_H2_EMIT_STREAM_DRAIN,    /* deliver buffered data (+ maybe 'end') */
  SCR_H2_EMIT_STREAM_WANT_TRAILERS, /* the body drained: fire 'wantTrailers' */
  SCR_H2_EMIT_STREAM_READY,    /* the stream initialized: 'ready' */
  SCR_H2_EMIT_STREAM_DC_FLUSH, /* the writable's dispatch completed: the
                                * diagnostics channels' chunk flush */
};

typedef struct {
  int kind;
  void *h; /* +1, typed by kind */
} ScrH2Emit;

static SCR_TL ScrH2Emit *scr_h2_emits = NULL;
static SCR_TL size_t scr_h2_emits_head = 0, scr_h2_emits_len = 0, scr_h2_emits_cap = 0;
static SCR_TL bool scr_h2_exiting = false;

static void scr_h2_stream_close_compat(ScrH2Stream *st, bool emit);
static void scr_h2_session_cancel_pings(ScrH2Session *s);

static void scr_h2_emit_release(ScrH2Emit *e) {
  switch (e->kind) {
  case SCR_H2_EMIT_STREAM_CLOSE:
    /* a close that never ran (process exit) still owes the pair's refs */
    scr_h2_stream_close_compat((ScrH2Stream *)e->h, false);
    scr_http2_stream_release((ScrH2Stream *)e->h);
    break;
  case SCR_H2_EMIT_STREAM_CLOSED:
  case SCR_H2_EMIT_STREAM_RST:
  case SCR_H2_EMIT_STREAM_DRAIN:
  case SCR_H2_EMIT_STREAM_WANT_TRAILERS:
  case SCR_H2_EMIT_STREAM_READY:
  case SCR_H2_EMIT_STREAM_DC_FLUSH:
    scr_http2_stream_release((ScrH2Stream *)e->h);
    break;
  default:
    scr_http2_session_release((ScrH2Session *)e->h);
    break;
  }
}

static void scr_h2_emit_push(int kind, void *h /*moves +1*/) {
  if (scr_h2_exiting) {
    ScrH2Emit e = { kind, h };
    scr_h2_emit_release(&e);
    return;
  }
  if (scr_h2_emits_len == scr_h2_emits_cap) {
    if (scr_h2_emits_head > 0) {
      memmove(scr_h2_emits, scr_h2_emits + scr_h2_emits_head,
              (scr_h2_emits_len - scr_h2_emits_head) * sizeof *scr_h2_emits);
      scr_h2_emits_len -= scr_h2_emits_head;
      scr_h2_emits_head = 0;
    }
    if (scr_h2_emits_len == scr_h2_emits_cap) {
      scr_h2_emits_cap = scr_h2_emits_cap ? scr_h2_emits_cap * 2 : 8;
      scr_h2_emits = realloc(scr_h2_emits, scr_h2_emits_cap * sizeof *scr_h2_emits);
      if (!scr_h2_emits) scr_h2_oom();
    }
  }
  scr_h2_emits[scr_h2_emits_len].kind = kind;
  scr_h2_emits[scr_h2_emits_len].h = h;
  scr_h2_emits_len++;
}

/* ── the streams' diagnostics channels ────────────────────────────────
 *
 * Node's lib/internal/http2/core.js publishes twelve process-global
 * channels around a stream's life:
 *
 *   http2.client.stream.created       { stream, headers }  at request()
 *   http2.client.stream.start         { stream, headers }  as HEADERS go out
 *   http2.client.stream.bodyChunkSent { stream, writev, data, encoding }
 *   http2.client.stream.bodySent      { stream }           the writable ended
 *   http2.client.stream.finish        { stream, headers, flags }
 *   http2.client.stream.close         { stream }           the close begins
 *   http2.client.stream.error         { stream, error }
 *   http2.server.stream.created       { stream, headers }  at HEADERS receipt
 *   http2.server.stream.start         { stream, headers }
 *   http2.server.stream.finish        { stream, headers, flags }  respond()
 *   http2.server.stream.close         { stream }
 *   http2.server.stream.error         { stream, error }
 *
 * Each publish is guarded by hasSubscribers and the message is built only
 * then (Node's own guard). The channels belong to the diagnostics-channel
 * unit, which a program links only when it imports
 * node:diagnostics_channel: `scr_optional_dc` is NULL otherwise, so a
 * program without the unit pays no per-event cost. Handles resolve lazily
 * and are cached: the registry interns a channel's name for the process.
 *
 * A message's `stream` is the runtime's SCR_DYNH_H2_STREAM handle over the
 * same stream object the caller holds, so `msg.stream === stream` in Node
 * holds here too.
 *
 * The server publishes no bodyChunkSent/bodySent (Node gates those to
 * client sessions), and created/start/finish carry the same header object
 * the stream's own API sees. */

enum {
  SCR_H2_DC_CLIENT_CREATED,
  SCR_H2_DC_CLIENT_START,
  SCR_H2_DC_CLIENT_BODY_CHUNK_SENT,
  SCR_H2_DC_CLIENT_BODY_SENT,
  SCR_H2_DC_CLIENT_FINISH,
  SCR_H2_DC_CLIENT_CLOSE,
  SCR_H2_DC_CLIENT_ERROR,
  SCR_H2_DC_SERVER_CREATED,
  SCR_H2_DC_SERVER_START,
  SCR_H2_DC_SERVER_FINISH,
  SCR_H2_DC_SERVER_CLOSE,
  SCR_H2_DC_SERVER_ERROR,
  SCR_H2_DC_CHANNELS,
};

static const char *const scr_h2_dc_names[SCR_H2_DC_CHANNELS] = {
  "http2.client.stream.created", "http2.client.stream.start",
  "http2.client.stream.bodyChunkSent", "http2.client.stream.bodySent",
  "http2.client.stream.finish", "http2.client.stream.close",
  "http2.client.stream.error",
  "http2.server.stream.created", "http2.server.stream.start",
  "http2.server.stream.finish", "http2.server.stream.close",
  "http2.server.stream.error",
};

static SCR_TL ScrDcHandleCache scr_h2_dc_cache[SCR_H2_DC_CHANNELS];

/* The channel's handle, or NaN when the unit is not linked. */
static double scr_h2_dc_handle(int index) {
  return scr_dc_channel_handle(&scr_h2_dc_cache[index], scr_h2_dc_names[index]);
}

static bool scr_h2_dc_active(int index) {
  return scr_dc_channel_active(&scr_h2_dc_cache[index], scr_h2_dc_names[index]);
}

/* Publish a message this unit built (+1). */
static void scr_h2_dc_publish(int index, ScrDyn *message /*+1*/) {
  scr_dc_channel_publish(&scr_h2_dc_cache[index], scr_h2_dc_names[index], message);
}

/* { stream } (+1): every message starts with it, in Node's key order. */
static ScrDyn *scr_h2_dc_message(ScrH2Stream *st) {
  ScrDyn *message = scr_dyn_new_obj();
  scr_dyn_obj_set(message, "stream", 6, scr_dyn_new_handle(st, SCR_DYNH_H2_STREAM));
  return message;
}

static int scr_h2_dc_side(ScrH2Stream *st, int client_index, int server_index) {
  return st->sess->client ? client_index : server_index;
}

/* { stream, headers }: created/start. */
static void scr_h2_dc_publish_headers(int index, ScrH2Stream *st, ScrDyn *headers) {
  if (!scr_h2_dc_active(index)) return;
  ScrDyn *message = scr_h2_dc_message(st);
  scr_dyn_obj_set(message, "headers", 7, scr_dyn_retain(headers));
  scr_h2_dc_publish(index, message);
}

/* { stream }: bodySent/close. */
static void scr_h2_dc_publish_stream(int index, ScrH2Stream *st) {
  if (!scr_h2_dc_active(index)) return;
  scr_h2_dc_publish(index, scr_h2_dc_message(st));
}

/* { stream, headers, flags }: finish. Node's STREAM_FLAGS_* value. */
static void scr_h2_dc_publish_finish(int index, ScrH2Stream *st, ScrDyn *headers,
                                     double flags) {
  if (!scr_h2_dc_active(index)) return;
  ScrDyn *message = scr_h2_dc_message(st);
  scr_dyn_obj_set(message, "headers", 7, scr_dyn_retain(headers));
  scr_dyn_obj_set(message, "flags", 5, scr_dyn_new_num(flags));
  scr_h2_dc_publish(index, message);
}

/* Node's STREAM_FLAGS_* bits as a respond() observes them:
 * READY 1, CLOSED 2, HEADERS_SENT 4, HEAD_REQUEST 8, ABORTED 16,
 * HAS_TRAILERS 32. */
static double scr_h2_dc_server_flags(const ScrH2Stream *st) {
  double flags = 1 /* READY */ + 4 /* HEADERS_SENT */;
  if (st->api_closed || st->close_queued || st->close_emitted) flags += 2;
  if (st->head_request) flags += 8;
  if (st->aborted) flags += 16;
  if (st->want_trailers) flags += 32;
  return flags;
}

static ScrError *scr_h2_stream_error(ScrStr *msg);

/* { stream, error } for an error this unit built itself (a filesystem
 * failure): Node's destroy publishes it ahead of the 'error' listeners. */
static void scr_h2_dc_publish_error_value(ScrH2Stream *st, const ScrError *error) {
  int index = scr_h2_dc_side(st, SCR_H2_DC_CLIENT_ERROR, SCR_H2_DC_SERVER_ERROR);
  if (!scr_h2_dc_active(index)) return;
  ScrDyn *message = scr_h2_dc_message(st);
  scr_dyn_obj_set(message, "error", 5, scr_dyn_from_error(error));
  scr_h2_dc_publish(index, message);
}

/* { stream, error }: the stream's own error object, exactly as its 'error'
 * listeners receive it (ERR_HTTP2_STREAM_ERROR per the wire code, or the
 * error a local destroy carried). */
static void scr_h2_dc_publish_error(ScrH2Stream *st, ScrStr *msg /*borrowed*/) {
  int index = scr_h2_dc_side(st, SCR_H2_DC_CLIENT_ERROR, SCR_H2_DC_SERVER_ERROR);
  if (!scr_h2_dc_active(index)) return;
  ScrDyn *message = scr_h2_dc_message(st);
  ScrError *error = scr_h2_stream_error(msg); /* +1 */
  scr_dyn_obj_set(message, "error", 5, scr_dyn_from_error(error));
  scr_error_release(error);
  scr_h2_dc_publish(index, message);
}

/* { stream, writev, data, encoding }: one dispatched chunk (writev false)
 * or one flush of the queue (writev true). `data` moves in. */
static void scr_h2_dc_publish_chunk(ScrH2Stream *st, ScrDyn *data /*+1*/, bool writev,
                                    const char *encoding, size_t encoding_len) {
  if (!scr_h2_dc_active(SCR_H2_DC_CLIENT_BODY_CHUNK_SENT)) {
    scr_dyn_release(data);
    return;
  }
  ScrDyn *message = scr_h2_dc_message(st);
  scr_dyn_obj_set(message, "writev", 6, scr_dyn_new_bool(writev));
  scr_dyn_obj_set(message, "data", 4, data);
  ScrStr *enc = scr_str_new(encoding, encoding_len);
  scr_dyn_obj_set(message, "encoding", 8, scr_dyn_new_str(enc));
  scr_str_release(enc);
  scr_h2_dc_publish(SCR_H2_DC_CLIENT_BODY_CHUNK_SENT, message);
}

static void scr_h2_dc_push_queue(ScrH2Stream *st, ScrDyn *chunk /*+1*/, const char *encoding,
                                 size_t encoding_len) {
  if (st->dc_queue == NULL) st->dc_queue = scr_dyn_new_arr();
  ScrDyn *entry = scr_dyn_new_obj();
  scr_dyn_obj_set(entry, "chunk", 5, chunk);
  ScrStr *enc = scr_str_new(encoding, encoding_len);
  scr_dyn_obj_set(entry, "encoding", 8, scr_dyn_new_str(enc));
  scr_str_release(enc);
  scr_dyn_arr_push(st->dc_queue, entry);
}

static void scr_h2_dc_schedule_flush(ScrH2Stream *st) {
  if (st->dc_flush_queued || st->destroyed) return;
  st->dc_flush_queued = true;
  scr_h2_emit_push(SCR_H2_EMIT_STREAM_DC_FLUSH, scr_http2_stream_retain(st));
}

/* The writable's dispatch completed: a queued chunk (or the queue as one
 * writev) goes out now, and with nothing queued the writable is idle
 * again. bodySent follows the last flush, as Node's _final does. */
static void scr_h2_dc_flush(ScrH2Stream *st) {
  st->dc_flush_queued = false;
  if (!st->sess->client || !st->sess->connected || st->destroyed) return;
  if (st->dc_queue != NULL) {
    ScrDyn *queue = st->dc_queue;
    st->dc_queue = NULL;
    double n = scr_dyn_arr_len(queue);
    if (n == 1) {
      ScrDyn *entry = scr_dyn_arr_at(queue, 0); /* +1 */
      ScrDyn *chunk = scr_dyn_obj_get(entry, "chunk", 5);
      ScrDyn *enc = scr_dyn_obj_get(entry, "encoding", 8);
      const char *ename = enc != NULL && enc->kind == SCR_DYN_STR ? enc->v.str->data : "";
      size_t enlen = enc != NULL && enc->kind == SCR_DYN_STR ? enc->v.str->len : 0;
      scr_h2_dc_publish_chunk(
          st, chunk != NULL ? scr_dyn_retain(chunk) : scr_dyn_retain(scr_dyn_undefined()), false,
          ename, enlen);
      scr_dyn_release(entry);
    } else {
      scr_h2_dc_publish_chunk(st, queue, true, "", 0);
      queue = NULL; /* the message took the array */
    }
    if (queue != NULL) scr_dyn_release(queue);
    st->dc_write_inflight = true; /* a new dispatch, its flush due next */
    if (st->dc_queue != NULL) scr_h2_dc_schedule_flush(st);
    else st->dc_write_inflight = false;
  } else {
    st->dc_write_inflight = false;
  }
  if (st->dc_ended && !st->dc_body_sent) {
    st->dc_body_sent = true;
    scr_h2_dc_publish_stream(SCR_H2_DC_CLIENT_BODY_SENT, st);
  }
}

/* A body chunk the program wrote. Node's writable dispatches it at once
 * when it is idle and queues it behind an in-flight write otherwise; a
 * stream that has not initialized (a connecting session) is corked, so its
 * chunks all flush together as one writev. */
static void scr_h2_dc_write(ScrH2Stream *st, ScrDyn *chunk /*+1*/, const char *encoding,
                            size_t encoding_len) {
  if (!st->sess->client || !scr_h2_dc_active(SCR_H2_DC_CLIENT_BODY_CHUNK_SENT)) {
    scr_dyn_release(chunk);
    return;
  }
  if (!st->sess->connected || st->dc_write_inflight) {
    scr_h2_dc_push_queue(st, chunk, encoding, encoding_len);
    if (st->sess->connected) scr_h2_dc_schedule_flush(st);
    return;
  }
  scr_h2_dc_publish_chunk(st, chunk, false, encoding, encoding_len);
  st->dc_write_inflight = true;
  scr_h2_dc_schedule_flush(st);
}

/* end(): bodySent is due. A pending queue publishes it after the flush;
 * an idle writable publishes it on the next turn (Node's _final). */
static void scr_h2_dc_end(ScrH2Stream *st) {
  if (st->dc_ended || !st->sess->client) return;
  st->dc_ended = true;
  if (!st->sess->connected) return; /* the ready flush publishes it */
  if (!st->dc_write_inflight && st->dc_queue == NULL) scr_h2_dc_schedule_flush(st);
}

/* The stream initialized (a connecting session's stream): the corked
 * chunks flush as one message, then start, then a bodySent that end()
 * owed. Node's kInit order. */
static void scr_h2_dc_ready(ScrH2Stream *st) {
  if (!st->sess->client || st->destroyed) return;
  if (st->dc_queue != NULL) {
    ScrDyn *queue = st->dc_queue;
    st->dc_queue = NULL;
    double n = scr_dyn_arr_len(queue);
    if (n == 1) {
      ScrDyn *entry = scr_dyn_arr_at(queue, 0); /* +1 */
      ScrDyn *chunk = scr_dyn_obj_get(entry, "chunk", 5);
      ScrDyn *enc = scr_dyn_obj_get(entry, "encoding", 8);
      const char *ename = enc != NULL && enc->kind == SCR_DYN_STR ? enc->v.str->data : "";
      size_t enlen = enc != NULL && enc->kind == SCR_DYN_STR ? enc->v.str->len : 0;
      scr_h2_dc_publish_chunk(
          st, chunk != NULL ? scr_dyn_retain(chunk) : scr_dyn_retain(scr_dyn_undefined()), false,
          ename, enlen);
      scr_dyn_release(entry);
      scr_dyn_release(queue);
    } else {
      scr_h2_dc_publish_chunk(st, queue, true, "", 0);
    }
  }
  st->dc_write_inflight = false;
  if (!st->dc_started) {
    st->dc_started = true;
    if (st->sent_headers_dom != NULL) {
      scr_h2_dc_publish_headers(SCR_H2_DC_CLIENT_START, st, st->sent_headers_dom);
    } else {
      scr_h2_dc_publish_stream(SCR_H2_DC_CLIENT_START, st);
    }
  }
  if (st->dc_ended && !st->dc_body_sent) {
    st->dc_body_sent = true;
    scr_h2_dc_publish_stream(SCR_H2_DC_CLIENT_BODY_SENT, st);
  }
}

/* The close began (Node's closeStream): the close publish, once. */
static void scr_h2_dc_close(ScrH2Stream *st) {
  if (st->dc_closed) return;
  st->dc_closed = true;
  scr_h2_dc_publish_stream(scr_h2_dc_side(st, SCR_H2_DC_CLIENT_CLOSE, SCR_H2_DC_SERVER_CLOSE), st);
}

/* close() ends the writable, as Node's closeStream does, so a bodySent
 * that end() never published is due: inline when the writable is idle
 * (Node's _final runs inside end()), after the pending flush otherwise. */
static void scr_h2_dc_close_end(ScrH2Stream *st) {
  if (!st->sess->client || st->dc_ended) return;
  /* A request the session could not open never reaches its writable: Node
   * publishes no bodySent for it (its destroy publishes close then error). */
  if (st->doomed) return;
  st->dc_ended = true;
  if (!st->sess->connected) return;
  if (!st->dc_write_inflight && st->dc_queue == NULL) {
    st->dc_body_sent = true;
    scr_h2_dc_publish_stream(SCR_H2_DC_CLIENT_BODY_SENT, st);
  } else {
    scr_h2_dc_schedule_flush(st);
  }
}

/* ── frame send ──────────────────────────────────────────────────────── */

static bool scr_h2_sock_alive(ScrH2Session *s) {
  return s->sock != NULL && !scr_net_sock_destroyed(s->sock);
}

static void scr_h2_session_touch_timeout(ScrH2Session *s);

static void scr_h2_send_frame(ScrH2Session *s, uint8_t type, uint8_t flags,
                               int32_t stream_id, const void *payload, size_t n) {
  if (!scr_h2_sock_alive(s)) return;
  uint8_t head[9];
  head[0] = (uint8_t)(n >> 16);
  head[1] = (uint8_t)(n >> 8);
  head[2] = (uint8_t)n;
  head[3] = type;
  head[4] = flags;
  head[5] = (uint8_t)((uint32_t)stream_id >> 24) & 0x7f;
  head[6] = (uint8_t)((uint32_t)stream_id >> 16);
  head[7] = (uint8_t)((uint32_t)stream_id >> 8);
  head[8] = (uint8_t)stream_id;
  scr_net_sock_write_native(s->sock, (const char *)head, 9);
  if (n > 0) scr_net_sock_write_native(s->sock, payload, n);
  scr_h2_session_touch_timeout(s);
}

/* Record a SETTINGS frame about to go out; `after` is the local record its
 * acknowledgment brings. */
static void scr_h2_settings_pending_push(ScrH2Session *s, const ScrH2Settings *after,
                                          ScrClosure *cb /*moves, nullable*/, ScrH2SettingsFn fn) {
  if (s->npending == s->pending_cap) {
    s->pending_cap = s->pending_cap ? s->pending_cap * 2 : 2;
    s->pending = realloc(s->pending, s->pending_cap * sizeof *s->pending);
    if (!s->pending) scr_h2_oom();
  }
  s->pending[s->npending].after = *after;
  s->pending[s->npending].cb = cb;
  s->pending[s->npending].fn = fn;
  s->npending++;
}

/* The local settings this side has submitted, as a receive-side gate reads
 * them: nghttp2 applies a submitted frame at once, while localSettings keeps
 * answering the ACKED record until the peer acknowledges the frame. */
static const ScrH2Settings *scr_h2_session_submitted_settings(const ScrH2Session *s) {
  return s->npending > 0 ? &s->pending[s->npending - 1].after : &s->local_settings;
}

/* Send this side's SETTINGS frame. `max_concurrent_streams` is an advertised
 * limit from the handshake options (0xffffffff = none). The frame's record
 * is the pending entry's `after`: localSettings keeps answering the ACKED
 * record until the peer acknowledges the frame, as Node's does. */
static void scr_h2_send_settings(ScrH2Session *s, uint32_t max_concurrent_streams) {
  ScrH2Settings after = s->local_settings;
  if (max_concurrent_streams != 0xffffffffu) after.max_concurrent_streams = max_concurrent_streams;
  scr_h2_settings_pending_push(s, &after, NULL, NULL);
  uint8_t payload[12];
  size_t n = 0;
  /* An advertised limit from the handshake options: MAX_CONCURRENT_STREAMS
   * (0x3), as nghttp2 submits it. Defaults stay off the wire: an empty
   * SETTINGS frame carries ENABLE_PUSH=1, as Node's client leaves push
   * enabled. (A pushed stream is still declined here — the receive-side push
   * surface is not modeled.) */
  if (after.max_concurrent_streams != 0xffffffffu) {
    uint32_t v = after.max_concurrent_streams;
    payload[n++] = 0x0;
    payload[n++] = 0x3;
    payload[n++] = (uint8_t)(v >> 24);
    payload[n++] = (uint8_t)(v >> 16);
    payload[n++] = (uint8_t)(v >> 8);
    payload[n++] = (uint8_t)v;
  }
  if (after.enable_connect_protocol) {
    payload[n++] = 0x0;
    payload[n++] = 0x8;
    payload[n++] = 0;
    payload[n++] = 0;
    payload[n++] = 0;
    payload[n++] = 1;
  }
  scr_h2_send_frame(s, SCR_H2_F_SETTINGS, 0, 0, n > 0 ? payload : NULL, n);
}

static void scr_h2_send_settings_ack(ScrH2Session *s) {
  scr_h2_send_frame(s, SCR_H2_F_SETTINGS, SCR_H2_FLAG_ACK, 0, NULL, 0);
}

static void scr_h2_send_rst(ScrH2Session *s, int32_t stream_id, uint32_t code) {
  uint8_t p[4] = { (uint8_t)(code >> 24), (uint8_t)(code >> 16), (uint8_t)(code >> 8), (uint8_t)code };
  scr_h2_send_frame(s, SCR_H2_F_RST_STREAM, 0, stream_id, p, 4);
}

static void scr_h2_send_window_update(ScrH2Session *s, int32_t stream_id, uint32_t inc) {
  uint8_t p[4] = { (uint8_t)(inc >> 24) & 0x7f, (uint8_t)(inc >> 16), (uint8_t)(inc >> 8), (uint8_t)inc };
  scr_h2_send_frame(s, SCR_H2_F_WINDOW_UPDATE, 0, stream_id, p, 4);
}

static void scr_h2_conn_credit(ScrH2Session *s, uint32_t n) {
  s->recv_credited += (int64_t)n;
  if (s->recv_credited >= SCR_H2_DEFAULT_WINDOW / 2) {
    scr_h2_send_window_update(s, 0, (uint32_t)s->recv_credited);
    s->recv_credited = 0;
  }
}

/* The program consumed n bytes of a stream's body: give the peer that much
 * credit back on the stream, as nghttp2 does when data is read. Data
 * nobody reads keeps its credit, so the peer's window is what bounds the
 * buffered body. Connection credit is not tied to consumption (see the
 * DATA path): it returns as frames arrive, so one unread body cannot
 * starve the connection's other streams. */
static void scr_h2_stream_consume(ScrH2Stream *st, size_t n) {
  if (st == NULL || n == 0 || st->sess == NULL) return;
  ScrH2Session *s = st->sess;
  uint32_t stream_take = (uint32_t)n;
  if (stream_take > st->recv_unacked) stream_take = st->recv_unacked;
  if (stream_take > 0) {
    st->recv_unacked -= stream_take;
    if (!s->destroyed) scr_h2_send_window_update(s, st->id, stream_take);
  }
}

static void scr_h2_send_goaway_inner(ScrH2Session *s, uint32_t code, bool again) {
  if (s->goaway_sent && !again) return;
  /* RFC 9113 6.8: a GOAWAY's last stream identifier MUST NOT increase
   * across frames. A peer can open a stream the server has not answered yet
   * between the close's first GOAWAY and the shutdown notice; that stream is
   * refused, not advertised as processed, so the notice repeats the first
   * frame's id (nghttp2's last_proc_stream_id behavior). */
  uint32_t last =
      s->goaway_sent ? s->goaway_last_stream_id : (uint32_t)s->last_recv_stream_id;
  s->goaway_sent = true;
  s->goaway_last_stream_id = last;
  uint8_t p[8] = {
    (uint8_t)(last >> 24) & 0x7f, (uint8_t)(last >> 16), (uint8_t)(last >> 8), (uint8_t)last,
    (uint8_t)(code >> 24), (uint8_t)(code >> 16), (uint8_t)(code >> 8), (uint8_t)code,
  };
  scr_h2_send_frame(s, SCR_H2_F_GOAWAY, 0, 0, p, 8);
}

static void scr_h2_send_goaway(ScrH2Session *s, uint32_t code) {
  scr_h2_send_goaway_inner(s, code, false);
}

/* A header block as HEADERS (+ CONTINUATIONs past the peer's max frame). */
static void scr_h2_send_headers(ScrH2Session *s, int32_t stream_id, const ScrH2Buf *block,
                                 bool end_stream) {
  size_t max = s->peer_max_frame ? s->peer_max_frame : SCR_H2_DEFAULT_MAX_FRAME;
  size_t off = 0;
  bool first = true;
  do {
    size_t n = block->len - off;
    if (n > max) n = max;
    uint8_t type = first ? SCR_H2_F_HEADERS : SCR_H2_F_CONTINUATION;
    uint8_t flags = 0;
    if (first && end_stream) flags |= SCR_H2_FLAG_END_STREAM;
    if (off + n == block->len) flags |= SCR_H2_FLAG_END_HEADERS;
    scr_h2_send_frame(s, type, flags, stream_id, block->data + off, n);
    off += n;
    first = false;
  } while (off < block->len);
}

/* ── stream bookkeeping ──────────────────────────────────────────────── */

static ScrH2Stream *scr_h2_find_stream(ScrH2Session *s, int32_t id) {
  if (s->last_found != NULL && s->last_found->id == id) return s->last_found;
  for (size_t i = 0; i < s->nstreams; i++) {
    if (s->streams[i]->id == id) return s->last_found = s->streams[i];
  }
  return NULL;
}

static ScrH2Stream *scr_h2_stream_new(ScrH2Session *sess, int32_t id) {
  ScrH2Stream *st = calloc(1, sizeof *st);
  if (!st) scr_h2_oom();
  st->rc = 1;
  st->id = id;
  st->file_fd = -1;
  st->sess = scr_http2_session_retain(sess);
  if (sess->client) st->als = scr_als_capture();
  st->send_window = (int64_t)sess->peer_init_window;
  st->recv_window = (int64_t)sess->local_settings.initial_window_size;
#ifdef SCR_RC_AUDIT
  scr_h2_streams_live++;
#endif
  if (sess->nstreams == sess->streams_cap) {
    sess->streams_cap = sess->streams_cap ? sess->streams_cap * 2 : 8;
    sess->streams = realloc(sess->streams, sess->streams_cap * sizeof *sess->streams);
    if (!sess->streams) scr_h2_oom();
  }
  sess->streams[sess->nstreams++] = scr_http2_stream_retain(st);
  return st;
}

/* Close the compat pair of a stream whose 'close' is due and release both
 * refs — the break that unwinds the stream↔res ownership cycle. The
 * request closes before the response, the order of Node's two listeners
 * on the stream's 'close'; both ride scr_http.c's emit queue, behind a
 * 'finish' that end() queued there. */
static void scr_h2_stream_close_compat(ScrH2Stream *st, bool emit) {
  if (st->compat_req == NULL && st->compat_res == NULL) return;
  ScrHttpReq *req = st->compat_req;
  ScrHttpRes *res = st->compat_res;
  st->compat_req = NULL;
  st->compat_res = NULL;
  if (emit) {
    if (req != NULL) scr_http_h2_req_close(req);
    if (res != NULL) scr_http_h2_res_close(res);
  }
  scr_http_res_release(res);
  scr_http_req_release(req);
}

/* Drop the session's ref on a settled stream (its 'close' is queued or
 * emitted — the vector entry is what kept it discoverable by id). */
static void scr_h2_session_forget_stream(ScrH2Session *s, ScrH2Stream *st) {
  if (s->last_found == st) s->last_found = NULL;
  for (size_t i = 0; i < s->nstreams; i++) {
    if (s->streams[i] == st) {
      memmove(s->streams + i, s->streams + i + 1, (s->nstreams - i - 1) * sizeof *s->streams);
      s->nstreams--;
      scr_http2_stream_release(st);
      return;
    }
  }
}

static void scr_h2_session_maybe_finish_close(ScrH2Session *s);
static void scr_h2_session_flush_deferred(ScrH2Session *s);
/* force: flush every queued request whatever the peer's limit (session
 * close lets them go out, as Node does). */
static void scr_h2_session_flush_deferred_mode(ScrH2Session *s, bool force);
static bool scr_h2_stream_local_closed(ScrH2Stream *st);
static void scr_h2_stream_mark_ready_tick(ScrClosure *cb);

/* Give the stream's concurrency slot back and let the next deferred request
 * go. A slot is held from the moment a request's HEADERS go out until the
 * stream closes ON THE WIRE (both directions done) — not until the program
 * has drained the readable, which Node does not wait for: a completed
 * response with an unread body must not keep the peer's limit occupied. */
static void scr_h2_stream_release_slot(ScrH2Stream *st) {
  if (!st->slot_held) return;
  st->slot_held = false;
  ScrH2Session *s = st->sess;
  if (s == NULL || !s->client || s->client_live == 0) return;
  s->client_live--;
  scr_h2_session_flush_deferred(s);
}

/* Both halves are done on the wire: the slot goes back now. */
static void scr_h2_stream_maybe_release_slot(ScrH2Stream *st) {
  if (st->end_recv && scr_h2_stream_local_closed(st)) scr_h2_stream_release_slot(st);
}

/* A settling stream leaves the deferred queue (its block never went out) or
 * ends its slot usage. */
static void scr_h2_stream_deferred_drop(ScrH2Session *s, ScrH2Stream *st) {
  if (st->deferred) {
    st->deferred = false;
    for (size_t i = 0; i < s->ndeferred; i++) {
      if (s->deferred[i] != st) continue;
      memmove(s->deferred + i, s->deferred + i + 1, (s->ndeferred - i - 1) * sizeof *s->deferred);
      s->ndeferred--;
      scr_http2_stream_release(st); /* the queue's ref */
      break;
    }
    free(st->deferred_block.data);
    st->deferred_block.data = NULL;
    st->deferred_block.len = st->deferred_block.cap = 0;
    return;
  }
  scr_h2_stream_release_slot(st);
}

/* Queue the stream's 'close' (idempotent) and forget it session-side. */
static void scr_h2_stream_settle(ScrH2Stream *st) {
  if (st->close_queued || st->close_emitted) return;
  /* The sent-header readbacks stay readable through 'close' and after it
   * (Node keeps them for the stream's lifetime); the final release drops
   * them with the stream. */
  scr_h2_file_close(st);
  if (st->timeout_handle > 0) {
    scr_clear_interval(st->timeout_handle);
    st->timeout_handle = 0;
  }
  st->close_queued = true;
  st->api_closed = true;
  st->state = SCR_H2_S_CLOSED;
  /* the compat pair closes with the stream's own deferred 'close' (the
   * sweep), which is where Node's pair hears of it */
  scr_h2_emit_push(SCR_H2_EMIT_STREAM_CLOSE, scr_http2_stream_retain(st));
  ScrH2Session *sess = scr_http2_session_retain(st->sess);
  /* The stream's own window goes with the stream; the connection credit of
   * its unread body already returned as the frames arrived. The stream
   * leaves the session's vector before anything program-visible runs, so a
   * teardown that starts from the publish below finds the entries it still
   * has to settle, never this one. */
  st->recv_unacked = 0;
  if (st->mem != 0) {
    sess->mem_used -= st->mem;
    st->mem = 0;
  }
  scr_h2_session_forget_stream(sess, st);
  /* Node publishes the close channel as the close begins (closeStream),
   * before the stream's 'error' and 'close' listeners run. A subscriber may
   * re-enter the runtime from here — destroying the session, the stream or
   * the connection — so the stream and its session are held across the
   * publish and the stream is already out of the session's bookkeeping. */
  scr_http2_stream_retain(st);
  scr_h2_dc_close(st);
  scr_http2_stream_release(st);
  /* A request the peer's concurrency limit held back leaves the deferred
   * queue without its block ever going out; one that did go out gives its
   * slot back. Either way the next held-back request may now go. */
  scr_h2_stream_deferred_drop(sess, st);
  scr_h2_session_maybe_finish_close(sess);
  scr_http2_session_release(sess);
}

/* ── data receive: paused-mode queue + flowing delivery ──────────────── */

static void scr_h2_stream_rq_push(ScrH2Stream *st, const char *data, size_t n) {
  ScrH2Chunk *c = malloc(sizeof *c + n);
  if (!c) scr_h2_oom();
  c->next = NULL;
  c->len = n;
  memcpy(c->data, data, n);
  if (st->rq_tail) st->rq_tail->next = c;
  else st->rq_head = c;
  st->rq_tail = c;
}

static void scr_h2_stream_fire_data(ScrH2Stream *st, const char *data, size_t n) {
  if (st->data_ls.n == 0) return;
  ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
  chunk->is_buffer = true; /* Node delivers a Buffer */
  memcpy(chunk->data, data, n);
  ScrNetL *snap;
  size_t nl = scr_net_ls_snapshot(&st->data_ls, &snap);
  scr_dyn_this_push(st, SCR_DYNH_H2_STREAM);
  scr_dyn_chunk_enc(st->enc_utf8);
  for (size_t i = 0; i < nl; i++) {
    if (!scr_exc_pending()) ((ScrNetDataFn)snap[i].fn)(snap[i].cb, chunk);
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_chunk_enc(false);
  scr_dyn_this_pop();
  free(snap);
  scr_bytes_release(chunk);
}

static void scr_h2_stream_maybe_emit_end_reader(ScrH2Stream *st, bool reader) {
  if (st->end_emitted || !st->end_recv || st->rq_head != NULL) return;
  /* FLOWING is Node's consumption gate — except an EMPTY body, which has
   * nothing to consume: Node emits 'end' there without a reader. An async
   * iterator is a reader too: it drains the queue itself, so its last
   * next() makes the body consumed. */
  if (!reader && !st->flowing && st->had_data) return;
  if (st->destroyed) return;
  st->end_emitted = true;
  scr_net_fire0_this(&st->end_ls, st, SCR_DYNH_H2_STREAM);
  if (scr_exc_pending()) return;
  /* fully done? both halves closed → settle */
  if (st->state == SCR_H2_S_CLOSED_REMOTE || st->state == SCR_H2_S_CLOSED) {
    /* our half must be done too before the close */
    if (st->want_end && st->wbuf.len == 0) scr_h2_stream_settle(st);
    else if (st->state == SCR_H2_S_CLOSED) scr_h2_stream_settle(st);
  }
}

static void scr_h2_stream_maybe_emit_end(ScrH2Stream *st) {
  scr_h2_stream_maybe_emit_end_reader(st, false);
}

/* Drain the paused-mode queue into 'data' listeners (flowing only). */
static void scr_h2_stream_drain(ScrH2Stream *st) {
  while (st->flowing && st->rq_head) {
    ScrH2Chunk *c = st->rq_head;
    st->rq_head = c->next;
    if (!st->rq_head) st->rq_tail = NULL;
    scr_h2_stream_fire_data(st, c->data, c->len);
    scr_h2_stream_consume(st, c->len);
    free(c);
    if (scr_exc_pending()) return;
  }
  scr_h2_stream_maybe_emit_end(st);
}

static void scr_h2_stream_queue_drain(ScrH2Stream *st) {
  scr_h2_emit_push(SCR_H2_EMIT_STREAM_DRAIN, scr_http2_stream_retain(st));
}

/* ── the sweep (deferred emits) ──────────────────────────────────────── */

/* ping()'s callback: (null, duration, payload) for an answered ping, the
 * ERR_HTTP2_PING_CANCEL error alone for a cancelled one. */
static void scr_h2_dyn_fire_ping(ScrClosure *cb, bool acked, double duration, const uint8_t *payload) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  if (!acked) {
    ScrStr *msg = scr_str_new("HTTP2 ping cancelled", 20);
    ScrError *e = scr_error_new(0, msg);
    scr_error_set_code(e, "ERR_HTTP2_PING_CANCEL");
    ScrDyn *err = scr_dyn_from_error(e);
    scr_error_release(e);
    scr_str_release(msg);
    ScrDyn *args[1] = { err };
    ScrDyn *r = scr_dyn_call(fn, args, 1, "callback");
    scr_dyn_release(r);
    scr_dyn_release(err);
    scr_dyn_release(fn);
    return;
  }
  ScrDyn *err = scr_dyn_new_null();
  ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 8);
  bytes->is_buffer = true;
  memcpy(bytes->data, payload, 8);
  ScrDyn *dur = scr_dyn_new_num(duration);
  ScrDyn *buf = scr_dyn_new_bytes(bytes);
  ScrDyn *args[3] = { err, dur, buf };
  ScrDyn *r = scr_dyn_call(fn, args, 3, "callback");
  scr_dyn_release(r);
  scr_dyn_release(buf);
  scr_dyn_release(dur);
  scr_dyn_release(err);
  scr_dyn_release(fn);
  scr_bytes_release(bytes);
}

/* Answer every cancelled ping, oldest first. */
static void scr_h2_session_cancel_pings(ScrH2Session *s) {
  s->pings_queued = false;
  size_t i = 0;
  while (i < s->npings && !scr_exc_pending()) {
    if (!s->pings[i].cancelled) {
      i++;
      continue;
    }
    ScrH2Ping ping = s->pings[i];
    memmove(s->pings + i, s->pings + i + 1, (s->npings - i - 1) * sizeof *s->pings);
    s->npings--;
    scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
    scr_h2_dyn_fire_ping(ping.cb, false, 0, ping.payload);
    scr_dyn_this_pop();
    scr_closure_release(ping.cb);
  }
}

/* A stream that closed with a nonzero code errors before anything hears
 * of the close — except NO_ERROR and CANCEL (Node's rule on both the
 * closing and the receiving side). */
static SCR_TL ScrError *scr_h2_err_override = NULL;

/* ── async iteration (for await over the stream) ──────────────────────
 * Node's streams are Duplexes, so the stream handle answers
 * Symbol.asyncIterator: next() hands the loop one body chunk per call (a
 * Buffer, or a string after setEncoding), return() destroys the stream the
 * way Node's destroyOnReturn does (RST_STREAM CANCEL) and answers done,
 * and a stream error rejects a parked next(). The iterator is the body's
 * reader: frames queue in the paused-mode rq and next() takes them, so the
 * stream's own flow-control window still bounds an unread body. */

/* The iterator state one stream shares. Every reader parked on it is
 * recorded with its iterator object's creation number: when a chunk is
 * available the oldest reader takes it, which is the order Node's readable
 * serves (the first-created iterator's read is the one that runs first). */
typedef struct ScrH2Iter {
  size_t rc;
  ScrH2Stream *st; /* +1: the iterator may outlive its boxes */
  struct {
    ScrPromise *p; /* +1 */
    uint64_t order;
  } *waiting;
  size_t nwaiting;
  size_t wcap;
  ScrError *error; /* +1: a stream error no next() was waiting for */
  bool done;       /* the loop saw, or must see, {done: true} */
  uint64_t next_order;
} ScrH2Iter;

/* One `stream[Symbol.asyncIterator]()` answer. Each call makes one of
 * these over the stream's shared state; its three method closures own it. */
typedef struct ScrH2IterObj {
  size_t rc;
  ScrH2Iter *it; /* +1 */
  uint64_t order;
} ScrH2IterObj;

static void *scr_h2_iter_retain_v(void *p) {
  ScrH2Iter *it = (ScrH2Iter *)p;
  it->rc++;
  return it;
}

static void scr_h2_iter_release_v(void *p) {
  ScrH2Iter *it = (ScrH2Iter *)p;
  if (--it->rc > 0) return;
  if (it->st != NULL && it->st->iter == it) it->st->iter = NULL;
  for (size_t i = 0; i < it->nwaiting; i++) scr_promise_release(it->waiting[i].p);
  free(it->waiting);
  scr_error_release(it->error);
  scr_http2_stream_release(it->st);
  free(it);
}

static void *scr_h2_iter_obj_retain_v(void *p) {
  ScrH2IterObj *obj = (ScrH2IterObj *)p;
  obj->rc++;
  return obj;
}

static void scr_h2_iter_obj_release_v(void *p) {
  ScrH2IterObj *obj = (ScrH2IterObj *)p;
  if (--obj->rc > 0) return;
  scr_h2_iter_release_v(obj->it);
  free(obj);
}

/* Park a next() promise for its iterator object. */
static void scr_h2_iter_push_waiter(ScrH2Iter *it, ScrPromise *p, uint64_t order) {
  if (it->nwaiting == it->wcap) {
    it->wcap = it->wcap ? it->wcap * 2 : 2;
    it->waiting = realloc(it->waiting, it->wcap * sizeof *it->waiting);
    if (!it->waiting) scr_h2_oom();
  }
  it->waiting[it->nwaiting].p = scr_promise_retain(p);
  it->waiting[it->nwaiting].order = order;
  it->nwaiting++;
}

/* The parked next() of the oldest iterator object, removed from the list.
 * +1, or NULL. */
static ScrPromise *scr_h2_iter_shift_waiter(ScrH2Iter *it) {
  if (it->nwaiting == 0) return NULL;
  size_t pick = 0;
  for (size_t i = 1; i < it->nwaiting; i++) {
    if (it->waiting[i].order < it->waiting[pick].order) pick = i;
  }
  ScrPromise *p = it->waiting[pick].p;
  memmove(it->waiting + pick, it->waiting + pick + 1,
          (it->nwaiting - pick - 1) * sizeof *it->waiting);
  it->nwaiting--;
  return p;
}

static ScrH2IterObj *scr_h2_iter_of(ScrClosure *clo) {
  return (ScrH2IterObj *)scr_box_get_ref(clo->caps[0]); /* +1 */
}

/* Node's stream error: ERR_HTTP2_STREAM_ERROR with the message the wire
 * code spells, or the error a local destroy carried. +1. */
static ScrError *scr_h2_stream_error(ScrStr *msg) {
  if (scr_h2_err_override != NULL) return scr_error_retain(scr_h2_err_override);
  ScrError *error = scr_error_new(0 /* Error */, msg);
  scr_error_set_code(error, "ERR_HTTP2_STREAM_ERROR");
  return error;
}

/* Node's iterator-close error for the other readers of a stream whose loop
 * left early: the iterator's return() destroys the stream with an
 * AbortError, and every sibling read rejects with it. +1. */
static ScrError *scr_h2_iter_abort_error(void) {
  static const char message[] = "The operation was aborted";
  ScrStr *text = scr_str_new(message, sizeof message - 1);
  ScrError *error = scr_error_new(0 /* Error */, text);
  scr_str_release(text);
  scr_str_release(error->name);
  error->name = scr_str_new("AbortError", 10);
  error->name_present = true;
  scr_error_set_code(error, "ABORT_ERR");
  return error;
}

/* Node's read-after-abort error: a stream the peer tore down before its
 * body ended rejects its reader with ERR_STREAM_PREMATURE_CLOSE instead of
 * pretending the body finished. +1. */
static ScrError *scr_h2_premature_close(void) {
  static const char message[] = "Premature close";
  ScrStr *text = scr_str_new(message, sizeof message - 1);
  ScrError *error = scr_error_new(0 /* Error */, text);
  scr_str_release(text);
  scr_error_set_code(error, "ERR_STREAM_PREMATURE_CLOSE");
  return error;
}

/* One iterator result, the protocol's shape. Consumes both. */
static void scr_h2_iter_settle_result(ScrPromise *p, ScrDyn *value, bool done) {
  ScrDyn *result = scr_dyn_new_obj();
  scr_dyn_obj_set(result, "value", 5, value);
  scr_dyn_obj_set(result, "done", 4, scr_dyn_new_bool(done));
  scr_promise_fulfill_ref(p, result, scr_dyn_retain_v, scr_dyn_release_v, NULL);
}

static void scr_h2_iter_settle_done(ScrPromise *p) {
  scr_h2_iter_settle_result(p, scr_dyn_retain(scr_dyn_undefined()), true);
}

static void scr_h2_iter_reject(ScrPromise *p, ScrError *err) {
  scr_throw_obj(scr_error_retain(err), &scr_error_retain_v, &scr_error_release_v,
                scr_error_trace_arg());
  scr_promise_reject_pending(p);
}

/* Every parked next() answers {value: undefined, done: true}. */
static void scr_h2_iter_drain_done(ScrH2Iter *it) {
  ScrPromise *p;
  while ((p = scr_h2_iter_shift_waiter(it)) != NULL) {
    scr_h2_iter_settle_done(p);
    scr_promise_release(p);
  }
}

/* Every parked next() rejects with the stream's error (Node hands the
 * error to each pending read). */
static void scr_h2_iter_drain_reject(ScrH2Iter *it, ScrError *err) {
  ScrPromise *p;
  while ((p = scr_h2_iter_shift_waiter(it)) != NULL) {
    scr_h2_iter_reject(p, err);
    scr_promise_release(p);
  }
}

/* The body's next chunk as the loop sees it: a Buffer, or the decoded
 * string in a stream the program put in string mode. +1. */
static ScrDyn *scr_h2_iter_chunk(ScrH2Stream *st, const char *data, size_t n) {
  if (st->enc_utf8) {
    ScrStr *text = scr_str_new(data, n);
    ScrDyn *out = scr_dyn_new_str(text);
    scr_str_release(text);
    return out;
  }
  ScrBytes *chunk = scr_bytes_new(SCR_BYTES_U8, (double)n);
  chunk->is_buffer = true; /* Node delivers a Buffer */
  memcpy(chunk->data, data, n);
  ScrDyn *out = scr_dyn_new_bytes(chunk);
  scr_bytes_release(chunk);
  return out;
}

/* Pop the oldest queued chunk and give its flow-control credit back. +1,
 * NULL when the queue is empty. */
static ScrDyn *scr_h2_iter_take(ScrH2Stream *st) {
  ScrH2Chunk *c = st->rq_head;
  if (c == NULL) return NULL;
  st->rq_head = c->next;
  if (!st->rq_head) st->rq_tail = NULL;
  ScrDyn *value = scr_h2_iter_chunk(st, c->data, c->len);
  size_t n = c->len;
  free(c);
  scr_h2_stream_consume(st, n);
  return value;
}

/* A frame landed in the paused queue while a read was parked: hand one
 * chunk to the oldest parked reader (the iterator, not a 'data' listener,
 * is the reader). One chunk per pass keeps Node's order: the reader that
 * just took a chunk re-parks first and takes the next one, so a second
 * iterator never interleaves with it. next() re-runs this after parking to
 * pick up chunks that arrived while the body ran. */
static void scr_h2_iter_notify(ScrH2Stream *st) {
  ScrH2Iter *it = st->iter;
  if (it == NULL || it->done || it->error != NULL) return;
  if (st->rq_head == NULL || it->nwaiting == 0) return;
  ScrPromise *p = scr_h2_iter_shift_waiter(it);
  scr_h2_iter_settle_result(p, scr_h2_iter_take(st), false);
  scr_promise_release(p);
}

/* END_STREAM with reads parked and nothing left to read: 'end' first
 * (Node's order), then every parked read's done result. */
static void scr_h2_iter_notify_end(ScrH2Stream *st) {
  ScrH2Iter *it = st->iter;
  if (it == NULL || it->done || it->error != NULL) return;
  if (st->rq_head != NULL) return;
  /* The body's 'end' listeners run inside the completion, and one of them
   * may tear the stream down — which settles every reader parked on the
   * iterator, releases the loop object, and with it the last reference to
   * this state. Hold the state across the emit and settle whoever is left
   * through that reference, never through the pointer the emit may have
   * freed. */
  ScrH2Iter *held = scr_h2_iter_retain_v(it);
  it->done = true;
  scr_h2_stream_maybe_emit_end_reader(st, true);
  scr_h2_iter_drain_done(held);
  scr_h2_iter_release_v(held);
}

/* The stream failed: every parked next() rejects with the error, or the
 * error waits for the next call. Node's iterator is the stream's internal
 * error listener, so an iterated stream never takes the unhandled path. */
static void scr_h2_iter_error(ScrH2Stream *st, ScrStr *msg) {
  ScrH2Iter *it = st->iter;
  if (it == NULL || it->done) return;
  ScrError *err = scr_h2_stream_error(msg);
  it->done = true;
  if (it->nwaiting > 0) {
    /* A settled read can run its continuation before the next waiter is
     * rejected; that continuation can leave the loop and release the last
     * reference to this state. Hold it across the drain, as the end
     * notification does, and settle the rest through that reference. */
    ScrH2Iter *held = scr_h2_iter_retain_v(it);
    scr_h2_iter_drain_reject(held, err);
    scr_h2_iter_release_v(held);
  } else if (it->error == NULL) {
    it->error = scr_error_retain(err);
  }
  scr_error_release(err);
}

/* The stream closed under the loop. A stream the peer ABORTED before its
 * body ended (the server-side writable was still open when the connection
 * went away — the reset is CANCEL, which no error listener sees, so relying
 * on the stream's error path would report a truncated body as a clean end)
 * rejects its readers with Node's ERR_STREAM_PREMATURE_CLOSE. Measured: a
 * server stream whose response had already ended, and every client stream
 * whose peer goes away, END the loop in Node instead — those closes carry
 * the aborted flag unset. A buffered stream error still wins over any end. */
static void scr_h2_iter_close(ScrH2Stream *st) {
  ScrH2Iter *it = st->iter;
  if (it == NULL || it->done) return;
  if (st->aborted && !st->end_recv) {
    ScrError *err = scr_h2_premature_close();
    it->done = true;
    if (it->nwaiting > 0) {
      ScrH2Iter *held = scr_h2_iter_retain_v(it);
      scr_h2_iter_drain_reject(held, err);
      scr_h2_iter_release_v(held);
    } else if (it->error == NULL) {
      it->error = scr_error_retain(err);
    }
    scr_error_release(err);
    return;
  }
  if (it->error != NULL) return;
  it->done = true;
  {
    ScrH2Iter *held = scr_h2_iter_retain_v(it);
    scr_h2_iter_drain_done(held);
    scr_h2_iter_release_v(held);
  }
}

static ScrDyn *scr_h2_iter_next(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrH2IterObj *obj = scr_h2_iter_of(clo); /* +1 */
  ScrH2Iter *it = obj->it;
  ScrH2Stream *st = it->st;
  ScrPromise *p = scr_promise_new();
  if (it->error != NULL) {
    /* a stream error no earlier read was parked for still reaches this one */
    ScrError *err = it->error;
    it->error = NULL;
    it->done = true;
    scr_h2_iter_reject(p, err);
    scr_error_release(err);
  } else if (it->done) {
    scr_h2_iter_settle_done(p);
  } else if (st->rq_head != NULL) {
    scr_h2_iter_settle_result(p, scr_h2_iter_take(st), false);
  } else if (st->end_recv) {
    it->done = true;
    scr_h2_stream_maybe_emit_end_reader(st, true);
    scr_h2_iter_settle_done(p);
  } else if (st->destroyed || st->close_queued || st->close_emitted) {
    it->done = true;
    if (st->aborted && !st->end_recv) {
      ScrError *err = scr_h2_premature_close();
      scr_h2_iter_reject(p, err);
      scr_error_release(err);
    } else {
      scr_h2_iter_settle_done(p);
    }
  } else {
    scr_h2_iter_push_waiter(it, p, obj->order);
    /* a chunk may already be queued from a frame that arrived while the
     * previous read's body ran */
    scr_h2_iter_notify(st);
  }
  scr_h2_iter_obj_release_v(obj);
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

/* return(): the loop left early. Node's destroyOnReturn destroys the stream
 * with NGHTTP2_CANCEL (8) and queues RST_STREAM(8) in nghttp2's outbound queue;
 * if the stream's 'close' listener destroys the session before that flush,
 * nghttp2 drops the queued RST_STREAM in favor of the session's GOAWAY
 * (NGHTTP2_ERR_SESSION_CLOSING). */
static void scr_h2_stream_begin_close(ScrH2Stream *st);

static void scr_h2_stream_close_deferred_rst(ScrH2Stream *st, uint32_t code) {
  if (st->destroyed || st->close_queued || st->close_emitted) return;
  st->api_destroyed = true;
  st->rst_code = code;
  bool send_rst = st->state != SCR_H2_S_CLOSED && scr_h2_sock_alive(st->sess);
  st->rst_sent = true;
  st->destroyed = true;
  scr_h2_stream_begin_close(st);
  scr_h2_stream_settle(st);
  if (send_rst) {
    scr_h2_emit_push(SCR_H2_EMIT_STREAM_RST, scr_http2_stream_retain(st));
  }
}

static ScrDyn *scr_h2_iter_return(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)args;
  (void)argc;
  ScrH2IterObj *obj = scr_h2_iter_of(clo); /* +1 */
  ScrH2Iter *it = obj->it;
  ScrH2Stream *st = it->st;
  it->done = true;
  /* The loop that leaves early ends; the stream is destroyed under every
   * other reader, which Node rejects with the AbortError the destroy
   * carries. */
  ScrError *abort = scr_h2_iter_abort_error();
  scr_h2_iter_drain_reject(it, abort);
  if (it->error == NULL) it->error = scr_error_retain(abort);
  scr_error_release(abort);
  if (!st->destroyed && !st->close_queued && !st->close_emitted) {
    scr_h2_stream_close_deferred_rst(st, 8 /* NGHTTP2_CANCEL */);
  }
  scr_h2_iter_obj_release_v(obj);
  ScrPromise *p = scr_promise_new();
  scr_h2_iter_settle_done(p);
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

/* throw(err): rejects with the thrown value; Node's iterator does not
 * destroy the stream for it. */
static ScrDyn *scr_h2_iter_throw(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  ScrH2IterObj *obj = scr_h2_iter_of(clo); /* +1 */
  ScrH2Iter *it = obj->it;
  it->done = true;
  /* Node leaves other readers of the stream pending after a throw; ending
   * them here keeps a second live loop from hanging on a stream nobody will
   * close through this iterator object. */
  scr_h2_iter_drain_done(it);
  ScrPromise *p = scr_promise_new();
  ScrDyn *value = argc > 0 && args[0] != NULL ? scr_dyn_retain(args[0])
                                              : scr_dyn_retain(scr_dyn_undefined());
  scr_throw_obj(value, scr_dyn_retain_v, scr_dyn_release_v, scr_dyn_trace_v);
  scr_promise_reject_pending(p);
  scr_h2_iter_obj_release_v(obj);
  ScrDyn *out = scr_dyn_new_promise(p);
  scr_promise_release(p);
  return out;
}

static ScrDyn *scr_h2_iter_method(ScrH2IterObj *obj, ScrDynThunk thunk, const char *name) {
  ScrClosure *clo = scr_closure_new((void *)thunk, 1);
  clo->caps[0] = scr_box_new_obj(scr_h2_iter_obj_retain_v, scr_h2_iter_obj_release_v, NULL);
  scr_box_set_ref(clo->caps[0], scr_h2_iter_obj_retain_v(obj));
  return scr_dyn_new_func(clo, thunk, 0, "()", name);
}

/* `stream[Symbol.asyncIterator]()`: one iterator per stream — a second
 * read answers an object over the same iterator (the readline precedent). */
static ScrDyn *scr_h2_stream_async_iterator(ScrH2Stream *st) {
  ScrH2Iter *it = st->iter;
  bool created = false;
  if (it == NULL) {
    it = calloc(1, sizeof *it);
    if (!it) scr_h2_oom();
    it->rc = 1;
    it->st = scr_http2_stream_retain(st);
    st->iter = it; /* borrowed: the iterator clears it on release */
    created = true;
  }
  ScrH2IterObj *obj = calloc(1, sizeof *obj);
  if (!obj) scr_h2_oom();
  obj->rc = 1;
  obj->it = scr_h2_iter_retain_v(it);
  obj->order = it->next_order++;
  ScrDyn *object = scr_dyn_new_obj();
  scr_dyn_obj_set(object, "next", 4, scr_h2_iter_method(obj, scr_h2_iter_next, "next"));
  scr_dyn_obj_set(object, "return", 6, scr_h2_iter_method(obj, scr_h2_iter_return, "return"));
  scr_dyn_obj_set(object, "throw", 5, scr_h2_iter_method(obj, scr_h2_iter_throw, "throw"));
  /* The three method closures own this object (and, through it, one
   * reference to the shared state); nothing else holds a construction
   * reference, so a second live iterator cannot leave a count unowned. */
  scr_h2_iter_obj_release_v(obj);
  /* A state this call created is owned only by the iterator objects over
   * it (the stream's backlink is borrowed): the object that just took its
   * reference keeps it alive, so the creation reference goes now. A state
   * borrowed from an earlier iterator must not lose a reference nobody
   * took — a second live iterator would leave it one owner short. */
  if (created) scr_h2_iter_release_v(it);
  return object;
}

/* The Symbol.asyncIterator method value the handle answers; the protocol
 * calls it with the stream handle as `this`. */
static ScrDyn *scr_h2_stream_async_iterator_thunk(ScrClosure *clo, ScrDyn *const *args,
                                                  size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  ScrDyn *self = scr_dyn_this_get(); /* +1 */
  ScrDyn *out = NULL;
  if (self != NULL && self->kind == SCR_DYN_HANDLE && self->v.handle.tag == SCR_DYNH_H2_STREAM) {
    out = scr_h2_stream_async_iterator((ScrH2Stream *)self->v.handle.ptr);
  }
  scr_dyn_release(self);
  if (out == NULL) {
    static const char message[] = "Http2Stream.prototype[Symbol.asyncIterator] called on a non-stream";
    scr_throw_error_msg(SCR_ERR_TYPE, message, sizeof message - 1);
  }
  return out;
}

static void scr_h2_stream_fire_error(ScrH2Stream *st) {
  uint32_t code = st->rst_code;
  if (st->suppress_rst_error) {
    st->suppress_rst_error = false;
    return;
  }
  if (code == 0 || code == 8 || scr_exc_pending()) return;
  ScrError *teardown = st->sess != NULL ? st->sess->teardown_error : NULL;
  char msg[256];
  int n;
  if (teardown != NULL && teardown->message != NULL &&
      teardown->message->len < sizeof msg - 1) {
    memcpy(msg, teardown->message->data, teardown->message->len);
    n = (int)teardown->message->len;
    msg[n] = 0;
  } else {
    const char *name = scr_h2_code_name(code);
    n = name != NULL
        ? snprintf(msg, sizeof msg, "Stream closed with error code %s", name)
        : snprintf(msg, sizeof msg, "Stream closed with error code %" PRIu32, code);
  }
  ScrError *saved_override = scr_h2_err_override;
  if (teardown != NULL) scr_h2_err_override = teardown;
  /* A raw stream (no compatibility pair) has no internal error listener in
   * Node, so an unlistened stream error throws there — an empty list here
   * takes the fatal path on purpose. A compatibility stream swallows it
   * (Node's compat layer listens), which is why a compat-only server
   * survives a peer reset; so does an async iterator, which is Node's
   * internal stream listener while the loop reads. */
  /* Node publishes the error channel in the stream's destroy, ahead of the
   * 'error' listeners (and of the throw when none are attached) — a
   * compatibility stream's own listeners do not suppress the publish. */
  if (scr_h2_dc_active(scr_h2_dc_side(st, SCR_H2_DC_CLIENT_ERROR, SCR_H2_DC_SERVER_ERROR))) {
    ScrStr *log = scr_str_new(msg, (size_t)n);
    scr_h2_dc_publish_error(st, log);
    scr_str_release(log);
  }
  if (st->err_ls.n > 0 ||
      (st->compat_req == NULL && st->compat_res == NULL && st->iter == NULL)) {
    ScrStr *m = scr_str_new(msg, (size_t)n);
    scr_h2_iter_error(st, m);
    scr_net_fire_err_this(&st->err_ls, m, st, SCR_DYNH_H2_STREAM);
    scr_str_release(m);
  } else if (st->iter != NULL) {
    ScrStr *m = scr_str_new(msg, (size_t)n);
    scr_h2_iter_error(st, m);
    scr_str_release(m);
  }
  scr_h2_err_override = saved_override;
}

/* The stream's own 'close' listeners, after its 'error' and after the
 * compatibility pair's close. */
static void scr_h2_stream_fire_close(ScrH2Stream *st) {
  /* A loop parked on next() ends here rather than outliving the stream. */
  scr_h2_iter_close(st);
  if (!scr_exc_pending()) scr_net_fire0_this(&st->close_ls, st, SCR_DYNH_H2_STREAM);
  /* The sent-header readbacks stay on the stream for its lifetime (Node
   * keeps them after 'close' too); its final release frees them. */
  scr_h2_stream_drop_lists(st);
}

static ScrDyn *scr_h2_pairs_to_dom(ScrArr *pairs /*borrowed, nullable*/, double status);
static int scr_h2_pairs_status(ScrArr *pairs /*borrowed*/);

static void scr_h2_stream_want_trailers(ScrH2Stream *st);

/* The peer's HTTP/2 window is not the only bound on a file response: the
 * socket's own write backlog is. A pump that would push the transport
 * past this cap stops and arms a short timer; the retry runs through the
 * loop's ordinary timer dispatch, which still polls the sockets. A
 * blocked response must never report itself as immediately runnable work:
 * the dispatch loop would then spin without polling, so the socket could
 * never drain, timers could not run, and one slow reader would freeze
 * every connection. */
#define SCR_H2_FILE_BACKLOG_BYTES (64.0 * 1024.0)
#define SCR_H2_FILE_RETRY_MS 1.0

static void scr_h2_stream_flush(ScrH2Stream *st);
static void scr_h2_stream_reset(ScrH2Stream *st, uint32_t code);

static void scr_h2_file_retry_tick(ScrClosure *cb) {
  ScrH2Stream *st = (ScrH2Stream *)scr_box_get_ref(cb->caps[0]); /* +1 */
  st->file_retry_handle = 0;
  if (!st->destroyed && !st->close_queued && st->file_fd >= 0 && st->file_remaining > 0) {
    scr_h2_stream_flush(st);
  }
  scr_http2_stream_release(st);
}

static void scr_h2_file_schedule_retry(ScrH2Stream *st) {
  if (st->file_retry_handle > 0) return;
  ScrClosure *tick = scr_closure_new((void *)&scr_h2_file_retry_tick, 1);
  tick->caps[0] = scr_box_new_obj(scr_http2_stream_retain_v, scr_http2_stream_release_v, NULL);
  scr_box_set_ref(tick->caps[0], scr_http2_stream_retain(st));
  double handle = scr_set_timeout_handle(tick, SCR_H2_FILE_RETRY_MS);
  if (handle > 0) {
    scr_timer_unref(handle);
    st->file_retry_handle = handle;
  }
}

/* Re-queue a server-close-induced session 'close' after the turn in which
 * the server's own close callback runs. */
static void scr_h2_session_queue_close(ScrH2Session *s);

static void scr_h2_session_close_tick(ScrClosure *cb) {
  ScrH2Session *s = (ScrH2Session *)scr_box_get_ref(cb->caps[0]); /* +1 */
  if (s != NULL && !s->close_emitted) {
    s->close_queued = false;
    scr_h2_session_queue_close(s);
  }
  scr_http2_session_release(s);
}

static bool scr_h2_proto_pending(void) { return scr_h2_emits_head < scr_h2_emits_len; }

static void scr_h2_proto_sweep(void) {
  while (scr_h2_emits_head < scr_h2_emits_len) {
    ScrH2Emit e = scr_h2_emits[scr_h2_emits_head++];
    ScrAlsCtx *prev = scr_als_dispatch_enter(
        e.kind == SCR_H2_EMIT_STREAM_CLOSE || e.kind == SCR_H2_EMIT_STREAM_CLOSED ||
                e.kind == SCR_H2_EMIT_STREAM_RST ||
                e.kind == SCR_H2_EMIT_STREAM_DRAIN ||
                e.kind == SCR_H2_EMIT_STREAM_WANT_TRAILERS ||
                e.kind == SCR_H2_EMIT_STREAM_READY ||
                e.kind == SCR_H2_EMIT_STREAM_DC_FLUSH
            ? ((ScrH2Stream *)e.h)->als
            : ((ScrH2Session *)e.h)->als);
    bool yield = false;
    switch (e.kind) {
    case SCR_H2_EMIT_STREAM_CLOSE: {
      ScrH2Stream *st = (ScrH2Stream *)e.h;
      if (st->close_emitted) break;
      st->close_emitted = true;
      if (st->compat_req != NULL || st->compat_res != NULL) {
        /* The pair listens to its stream from the start, so its close
         * events come after the stream's 'error' and before the 'close'
         * listeners the program added. They ride scr_http.c's queue: this
         * entry stays at the head of the queue as the stream's own close
         * (ahead of a session 'close' queued behind it), and the sweep
         * steps aside for that queue. */
        scr_h2_emits_head--;
        scr_h2_emits[scr_h2_emits_head].kind = SCR_H2_EMIT_STREAM_CLOSED;
        scr_http2_stream_retain(st); /* the entry keeps its ref; this one is `e`'s */
        scr_h2_stream_fire_error(st);
        scr_h2_stream_close_compat(st, true);
        yield = true;
        break;
      }
      scr_h2_stream_fire_error(st);
      scr_h2_stream_fire_close(st);
      break;
    }
    case SCR_H2_EMIT_STREAM_CLOSED:
      scr_h2_stream_fire_close((ScrH2Stream *)e.h);
      break;
    case SCR_H2_EMIT_STREAM_RST: {
      ScrH2Stream *st = (ScrH2Stream *)e.h;
      /* A stream destroyed while its session is still alive sends its
       * RST_STREAM, even after session.goaway(): Node's goaway() only
       * signals no new streams, and a destroyed stream still cancels the
       * peer's side. Only a destroyed session (which tears its streams down
       * with it) suppresses the RST. */
      if (st->sess != NULL && !st->sess->destroyed && scr_h2_sock_alive(st->sess)) {
        scr_h2_send_rst(st->sess, st->id, st->rst_code);
      }
      break;
    }
    case SCR_H2_EMIT_STREAM_DRAIN:
      scr_h2_stream_drain((ScrH2Stream *)e.h);
      break;
    case SCR_H2_EMIT_STREAM_WANT_TRAILERS:
      scr_h2_stream_want_trailers((ScrH2Stream *)e.h);
      break;
    case SCR_H2_EMIT_STREAM_READY:
      scr_h2_stream_fire_ready((ScrH2Stream *)e.h);
      break;
    case SCR_H2_EMIT_STREAM_DC_FLUSH:
      scr_h2_dc_flush((ScrH2Stream *)e.h);
      break;
    case SCR_H2_EMIT_SESSION_PINGS:
      scr_h2_session_cancel_pings((ScrH2Session *)e.h);
      break;
    case SCR_H2_EMIT_SESSION_CLOSE: {
      ScrH2Session *s = (ScrH2Session *)e.h;
      if (s->srv_closing && !s->srv_close_deferred) {
        /* Node's server 'close' callback runs before its sessions' 'close'
         * events; one turn of deferral keeps that order. */
        s->srv_close_deferred = true;
        s->close_queued = false;
        ScrClosure *tick = scr_closure_new((void *)&scr_h2_session_close_tick, 1);
        tick->caps[0] = scr_box_new_obj(scr_http2_session_retain_v, scr_http2_session_release_v, NULL);
        scr_box_set_ref(tick->caps[0], scr_http2_session_retain(s));
        scr_next_tick(tick);
        break;
      }
      if (!s->close_emitted) {
        s->close_emitted = true;
        scr_net_fire0_this(&s->close_ls, s, SCR_DYNH_H2_SESSION);
        scr_h2_session_drop_lists(s);
        /* The listeners have run in the snapshot the session captured, and
         * nothing dispatches in it again: it goes with them. A store whose
         * value holds the session's socket reaches the session through the
         * socket's native reader context, so keeping the snapshot would pin
         * the cycle snapshot -> Set -> socket -> session -> snapshot after
         * the session closed (the scr_net.c/scr_http.c settle story). */
        scr_als_ctx_release(s->als);
        s->als = NULL;
      }
      break;
    }
    case SCR_H2_EMIT_SESSION_CONNECT: {
      ScrH2Session *s = (ScrH2Session *)e.h;
      if (!s->destroyed) {
        /* (session, socket) through the registered adapters — fire0's
         * zero-arg shape would starve the (session, socket) listeners. */
        ScrNetL *snap;
        size_t n = scr_net_ls_snapshot(&s->connect_ls, &snap);
        scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
        for (size_t i = 0; i < n; i++) {
          if (!scr_exc_pending()) {
            ScrNetSocket *sock = s->sock ? scr_net_sock_retain(s->sock) : NULL;
            ((ScrH2ConnectFn)snap[i].fn)(snap[i].cb, scr_http2_session_retain(s), sock);
          }
          scr_closure_release(snap[i].cb);
        }
        scr_dyn_this_pop();
        free(snap);
        scr_net_ls_drop(&s->connect_ls); /* fires once */
      }
      break;
    }
    }
    scr_als_dispatch_leave(prev);
    scr_h2_emit_release(&e);
    if (scr_exc_pending() || yield) return;
  }
  scr_h2_emits_head = scr_h2_emits_len = 0;
}

static void scr_h2_cleanup_atexit(void) {
  scr_h2_exiting = true;
  while (scr_h2_emits_head < scr_h2_emits_len) {
    ScrH2Emit e = scr_h2_emits[scr_h2_emits_head++];
    scr_h2_emit_release(&e);
  }
  free(scr_h2_emits);
  scr_h2_emits = NULL;
  scr_h2_emits_head = scr_h2_emits_len = scr_h2_emits_cap = 0;
}

static const ScrHttpH2Ops scr_h2_compat_ops;
static void scr_h2_request_hook(void *ctx, ScrClosure *cb, void *fn, bool once);
static void scr_h2_connect_hook(void *ctx, ScrClosure *cb, void *h1_fn, void *h2_fn, bool once);
static void scr_h2_upgrade_hook(void *ctx, ScrClosure *cb, void *fn, bool once);
static void scr_h2_check_hook(void *ctx, ScrClosure *cb, void *fn, bool once, bool expectation);

static void scr_http2_install(void) {
  static SCR_TL bool installed = false;
  if (installed) return;
  installed = true;
  scr_atexit(scr_h2_cleanup_atexit);
  scr_net_set_proto_sweep(&scr_h2_proto_pending, &scr_h2_proto_sweep);
  /* the compat seam: scr_http.c routes h2-backed responses through the
   * ops vtable and h2-tagged 'request' registrations through the hook */
  scr_http_set_h2_ops(&scr_h2_compat_ops);
  scr_http_set_h2_request_hook(&scr_h2_request_hook);
  scr_http_set_h2_check_hook(&scr_h2_check_hook);
  scr_http_set_h2_connect_hook(&scr_h2_connect_hook);
  scr_http_set_h2_upgrade_hook(&scr_h2_upgrade_hook);
}

/* ── session lifecycle ───────────────────────────────────────────────── */

/* Queue a sweep visit that answers the cancelled pings. */
static void scr_h2_session_queue_pings(ScrH2Session *s) {
  if (s->pings_queued) return;
  s->pings_queued = true;
  scr_h2_emit_push(SCR_H2_EMIT_SESSION_PINGS, scr_http2_session_retain(s));
}

static void scr_h2_session_queue_close(ScrH2Session *s) {
  if (s->close_queued || s->close_emitted) return;
  s->close_queued = true;
  /* pings the peer will never answer are cancelled before 'close' */
  if (s->npings > 0) {
    for (size_t i = 0; i < s->npings; i++) s->pings[i].cancelled = true;
    scr_h2_session_queue_pings(s);
  }
  scr_h2_emit_push(SCR_H2_EMIT_SESSION_CLOSE, scr_http2_session_retain(s));
}

/* A graceful close whose last stream just drained: end the write half —
 * the peer answers FIN, the socket closes, the session settles. */
static void scr_h2_session_maybe_finish_close(ScrH2Session *s) {
  if (!s->closed || s->destroyed || s->nstreams > 0) return;
  if (scr_h2_sock_alive(s)) {
    /* A graceful close()'s last act is a second GOAWAY (nghttp2's shutdown
     * notice): the peer hears 'goaway' for it as well, then the FIN. A
     * session that ended because the peer sent GOAWAY answers it once (the
     * receipt path) and only ends its write half; it has no shutdown notice
     * of its own, which Node's client does not send. */
    if (s->close_requested && !s->goaway_final_sent) {
      s->goaway_final_sent = true;
      scr_h2_send_goaway_inner(s, 0, true);
    }
    scr_net_sock_end(s->sock);
  }
}

static bool scr_h2_stream_local_closed(ScrH2Stream *st);

/* A stream begins to close (Node's closeStream): `closed` answers true
 * from here, and a stream whose WRITABLE side is still open aborted — the
 * flag is set and 'aborted' fires now, before the close. A stream that
 * already ended its side (end(), an END_STREAM on its HEADERS) closes
 * quietly. Called for a peer's reset, close(code), destroy() and a session
 * teardown alike; the caller settles the stream next. */
static void scr_h2_stream_begin_close(ScrH2Stream *st) {
  if (st->api_closed || st->close_queued || st->close_emitted) return;
  st->api_closed = true;
  if (st->aborted || st->want_end || scr_h2_stream_local_closed(st)) return;
  st->aborted = true;
  /* the compat request listens to its stream from the start, so it hears
   * of the abort before any listener the program added */
  if (st->compat_req != NULL) scr_http_h2_req_aborted(st->compat_req);
  if (!scr_exc_pending()) scr_net_fire0_this(&st->aborted_ls, st, SCR_DYNH_H2_STREAM);
}

/* Settle every live stream at session teardown. `code` is the reset code
 * the streams report: NGHTTP2_CANCEL when the connection went away under
 * them (Node closes each open stream with it), the session's own code for
 * a local destroy(). */
static void scr_h2_session_abort_streams(ScrH2Session *s, uint32_t code) {
  /* Settling a stream publishes its close, and a subscriber may re-enter
   * this teardown (destroying the session again) or leave a stream that an
   * earlier pass already settled in the vector: the loop must make progress
   * on the entries that remain either way, or it spins forever on one that
   * settle treats as done. */
  while (s->nstreams > 0) {
    ScrH2Stream *st = scr_http2_stream_retain(s->streams[0]);
    if (!st->api_closed) st->rst_code = code;
    /* A pending body iterator over the compat request rejects with Node's
     * ERR_STREAM_PREMATURE_CLOSE when the session goes away under it; a
     * stream reset on a live session completes it instead (begin_close). */
    if (st->compat_req != NULL) scr_http_h2_req_body_premature_close(st->compat_req);
    scr_h2_stream_begin_close(st);
    st->destroyed = true;
    scr_h2_stream_settle(st); /* forgets it from the vector */
    /* settle is idempotent: an entry a re-entrant pass already settled has
     * its close queued and stays in the vector, and this loop is the only
     * thing that can drop it now. */
    if (s->nstreams > 0 && s->streams[0] == st) scr_h2_session_forget_stream(s, st);
    scr_http2_stream_release(st);
    if (scr_exc_pending()) return;
  }
}

static void scr_h2_session_fail_code(ScrH2Session *s, const char *text, const char *code) {
  if (s->error_emitted) return;
  s->error_emitted = true;
  ScrStr *msg = scr_str_new(text, strlen(text));
  /* A protocol failure is Node's ERR_HTTP2_ERROR carrying the text; a
   * transport failure keeps the code its message names (ECONNREFUSED and
   * friends); a coded failure (the session memory limit) names its own.
   * The listeners on both lists see that same error. */
  ScrError *payload = NULL;
  if (code != NULL) {
    payload = scr_error_new(SCR_ERR_ERROR, msg);
    scr_error_set_code(payload, code);
  }
  ScrError *saved = scr_event_error_payload;
  if (payload != NULL) scr_event_error_payload = payload;
  if (s->srv != NULL && s->srv->session_error_ls.n > 0) {
    ScrNetL *snap;
    size_t n = scr_net_ls_snapshot(&s->srv->session_error_ls, &snap);
    ScrNetServer *server = s->sock ? scr_net_sock_server(s->sock) : NULL;
    scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) {
        ((ScrH2SessionErrorFn)snap[i].fn)(snap[i].cb, msg,
                                          scr_http2_session_retain(s));
      }
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
  }
  if (!scr_exc_pending() && s->err_ls.n > 0) {
    scr_net_fire_err_this(&s->err_ls, msg, s, SCR_DYNH_H2_SESSION);
  }
  scr_event_error_payload = saved;
  if (payload != NULL) scr_error_release(payload);
  scr_str_release(msg);
}

static void scr_h2_session_fail(ScrH2Session *s, const char *text, bool protocol_error) {
  scr_h2_session_fail_code(s, text, protocol_error ? "ERR_HTTP2_ERROR" : NULL);
}

/* Deferred socket teardown for session.destroy(): mirrors Node's
 * FinishClose + finishSessionClose (stop reading from the socket, wait for
 * the peer's reply bytes such as GOAWAY to land in the kernel receive buffer,
 * then end write half and close without draining them). A short fallback timer
 * closes the socket if a silent peer sends nothing. */
static void scr_h2_on_closed(void *ctx);

static void scr_h2_finish_destroy_sock(ScrH2Session *s, bool from_readable) {
  if (s->destroy_timer_handle > 0) {
    scr_clear_interval(s->destroy_timer_handle);
    s->destroy_timer_handle = 0;
  }
  if (scr_h2_sock_alive(s)) {
    ScrNetSocket *sock = scr_net_sock_retain(s->sock);
    scr_net_sock_set_native_reader_keep_ctx(sock, NULL, NULL, &scr_h2_on_closed, s);
#ifdef __APPLE__
    /* Once EVFILT_READ has fired, the peer's reply bytes are already in the
     * kernel receive buffer; closing directly without a preceding SHUT_WR FIN
     * avoids a loopback FIN-before-RST race under CPU load on XNU. */
    if (!from_readable) scr_net_sock_end(sock);
#else
    (void)from_readable;
    scr_net_sock_end(sock);
#endif
    scr_net_sock_destroy(sock);
    scr_net_sock_release(sock);
  }
}

static void scr_h2_on_destroy_readable(void *ctx) {
  scr_h2_finish_destroy_sock((ScrH2Session *)ctx, true);
}

static void scr_h2_destroy_fallback_tick(ScrClosure *cb) {
  ScrH2Session *s = (ScrH2Session *)scr_box_get_ref(cb->caps[0]); /* +1 */
  s->destroy_timer_handle = 0;
  scr_h2_finish_destroy_sock(s, false);
  scr_http2_session_release(s);
}

static void scr_h2_session_finish_destroy(ScrH2Session *s, bool alive, bool sent_goaway_here) {
  scr_h2_session_queue_close(s);
  if (alive && s->sock != NULL) {
    ScrNetSocket *sock = s->sock;
    if (scr_net_sock_connecting(sock) || !s->preface_done) {
      scr_net_sock_destroy(sock);
    } else if (sent_goaway_here && !s->goaway_recv) {
      scr_net_sock_set_native_reader_keep_ctx(sock, NULL, &scr_h2_on_destroy_readable,
                                              &scr_h2_on_closed, s);
      ScrClosure *tick = scr_closure_new((void *)&scr_h2_destroy_fallback_tick, 1);
      tick->caps[0] = scr_box_new_obj(scr_http2_session_retain_v, scr_http2_session_release_v, NULL);
      scr_box_set_ref(tick->caps[0], scr_http2_session_retain(s));
      double handle = scr_set_timeout_handle(tick, 50.0);
      if (handle > 0) s->destroy_timer_handle = handle;
    } else {
      scr_net_sock_end(sock);
      scr_net_sock_destroy(sock);
    }
  }
}

void scr_http2_session_destroy(ScrH2Session *s) {
  if (s->destroyed) return;
  bool alive = scr_h2_sock_alive(s);
  bool sent_goaway_here = false;
  /* Node's Http2Session::FinishClose sends GOAWAY(NO_ERROR) when the socket
   * is established and no GOAWAY has been sent yet. */
  if (alive && s->preface_done && !scr_net_sock_connecting(s->sock) && !s->goaway_sent) {
    scr_h2_send_goaway(s, 0 /* NGHTTP2_NO_ERROR */);
    sent_goaway_here = true;
  }
  s->destroyed = true;
  scr_h2_session_clear_idle_timers(s);
  scr_h2_session_abort_streams(s, s->goaway_recv ? s->goaway_code
                                                 : 0 /* NGHTTP2_NO_ERROR */);
  scr_h2_session_finish_destroy(s, alive, sent_goaway_here);
}

void scr_http2_session_close(ScrH2Session *s, ScrClosure *cb /*moves, nullable*/) {
  if (cb) scr_net_ls_add(&s->close_ls, cb, NULL, true);
  if (s->closed || s->destroyed) return;
  /* Node lets the requests a concurrency slot held back go out as the
   * session closes (they get real ids and 'ready'; the peer refuses those
   * past its limit with REFUSED_STREAM, which the request reports as
   * ERR_HTTP2_STREAM_ERROR). Without this they would stay queued forever
   * and the graceful-close callback would never run. */
  if (s->client) scr_h2_session_flush_deferred_mode(s, true);
  s->closed = true;
  s->close_requested = true;
  /* Node drops server.timeout forwarding on close but keeps the session's
   * own setTimeout through a graceful close (an open stream still hears
   * 'timeout'); only destroy and a peer close clear that timer. */
  scr_h2_session_clear_srv_idle_timer(s);
  scr_h2_send_goaway(s, 0 /* NGHTTP2_NO_ERROR */);
  scr_h2_session_maybe_finish_close(s);
}

/* ── the socket-facing callbacks (native reader) ─────────────────────── */

static void scr_h2_dispatch_headers(ScrH2Session *s, int32_t stream_id, uint8_t flags,
                                     ScrH2Headers *h);
static void scr_h2_stream_flush(ScrH2Stream *st);

static void scr_h2_compat_dispatch(ScrH2Session *s, ScrH2Stream *st, const ScrH2Headers *h,
                                    bool end_stream, ScrNetLs *listeners, bool auto_continue);

/* The settings record the API observes, in Node's key order (maxHeaderSize
 * aliases maxHeaderListSize and comes after it in a session's record, before
 * it in getDefaultSettings()). Node adds customSettings only when the record
 * has custom settings, which this unit never sends or keeps. +1. */
static ScrDyn *scr_h2_settings_dom(const ScrH2Settings *st, bool defaults) {
  ScrDyn *obj = scr_dyn_new_obj();
  scr_dyn_obj_set(obj, "headerTableSize", 15, scr_dyn_new_num((double)st->header_table_size));
  scr_dyn_obj_set(obj, "enablePush", 10, scr_dyn_new_bool(st->enable_push));
  scr_dyn_obj_set(obj, "initialWindowSize", 17, scr_dyn_new_num((double)st->initial_window_size));
  scr_dyn_obj_set(obj, "maxFrameSize", 12, scr_dyn_new_num((double)st->max_frame_size));
  scr_dyn_obj_set(obj, "maxConcurrentStreams", 20, scr_dyn_new_num((double)st->max_concurrent_streams));
  if (defaults) scr_dyn_obj_set(obj, "maxHeaderSize", 13, scr_dyn_new_num((double)st->max_header_list_size));
  scr_dyn_obj_set(obj, "maxHeaderListSize", 17, scr_dyn_new_num((double)st->max_header_list_size));
  if (!defaults) scr_dyn_obj_set(obj, "maxHeaderSize", 13, scr_dyn_new_num((double)st->max_header_list_size));
  scr_dyn_obj_set(obj, "enableConnectProtocol", 21, scr_dyn_new_bool(st->enable_connect_protocol));
  return obj;
}

/* Fire a settings-payload list: each entry's fn is (cb, settings +1). */
static void scr_h2_fire_settings(ScrNetLs *ls, ScrH2Session *s, const ScrH2Settings *st) {
  if (ls->n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(ls, &snap);
  scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrH2SettingsFn)snap[i].fn)(snap[i].cb, scr_h2_settings_dom(st, false));
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* Response bytes queued behind the peer's flow-control window count toward
 * the session's memory: a blocked response keeps them allocated though
 * nothing is in flight. */
static void scr_h2_stream_wbuf_put(ScrH2Stream *st, const void *data, size_t n) {
  size_t before = st->wbuf.len;
  scr_h2_buf_put(&st->wbuf, data, n);
  size_t added = st->wbuf.len - before;
  if (added != 0 && st->sess != NULL) {
    st->mem += added;
    st->sess->mem_used += added;
  }
}
static void scr_h2_fire_altsvc(ScrH2Session *s, ScrStr *alt, ScrStr *origin, double stream_id);
static void scr_h2_fire_origin(ScrH2Session *s, ScrArr *origins);
#define SCR_H2_MAX_ORIGIN_SET 128
static void scr_h2_origin_set_init(ScrH2Session *s);
static bool scr_h2_origin_set_add(ScrH2Session *s, const char *origin, size_t len);
static void scr_h2_origin_set_delete(ScrH2Session *s, const char *origin, size_t len);
/* The requests a concurrency slot held back when a goaway arrived. Node
 * reports them the way it reports a stream the peer refuses: a peer that
 * allows at least one concurrent stream never sends a held block past its
 * last-stream-id and reports REFUSED_STREAM (ERR_HTTP2_STREAM_ERROR, rst 7),
 * while one that allows none leaves the request unsendable from the start
 * and the session's teardown reports its protocol error (ERR_HTTP2_ERROR,
 * rst 2). The stream keeps its deferred flag through the close so nothing
 * of the held block reaches the wire, and settling releases the queue's
 * reference. */
static void scr_h2_session_fail_deferred(ScrH2Session *s) {
  bool unsendable = s->remote_settings.max_concurrent_streams == 0;
  const char *text = unsendable ? "Protocol error"
                                : "Stream closed with error code NGHTTP2_REFUSED_STREAM";
  const char *code = unsendable ? "ERR_HTTP2_ERROR" : "ERR_HTTP2_STREAM_ERROR";
  uint32_t rst = unsendable ? 2 /* NGHTTP2_INTERNAL_ERROR */ : 7 /* NGHTTP2_REFUSED_STREAM */;
  while (s->ndeferred > 0) {
    ScrH2Stream *st = scr_http2_stream_retain(s->deferred[0]);
    st->rst_code = rst;
    st->suppress_rst_error = true;
    /* the stream leaves the session first (its 'close' rides the sweep), so
     * an error handler that retries already sees a drained session, the way
     * Node destroys the stream before it emits the error */
    scr_http2_stream_close(st, rst, NULL);
    ScrStr *m = scr_str_new(text, strlen(text));
    ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
    scr_error_set_code(e, code);
    /* An async iterator is Node's internal error listener while the loop
     * reads, so a request the program reads with for await settles its loop
     * instead of taking the fatal path; only a raw stream nobody listens to
     * is fatal, as on the stream's own error path. */
    scr_h2_err_override = e;
    /* Node's destroy publishes the error channel ahead of the 'error'
     * listeners; the close channel went out as the close began above. */
    scr_h2_dc_publish_error(st, m);
    scr_h2_iter_error(st, m);
    if (st->err_ls.n > 0 ||
        (st->compat_req == NULL && st->compat_res == NULL && st->iter == NULL)) {
      scr_net_fire_err_this(&st->err_ls, m, st, SCR_DYNH_H2_STREAM);
    }
    scr_h2_err_override = NULL;
    scr_error_release(e);
    scr_str_release(m);
    scr_http2_stream_release(st);
    if (scr_exc_pending()) return;
  }
}

/* One complete frame. Returns false when the session tore down. */
static bool scr_h2_on_frame_in(ScrH2Session *s, uint8_t type, uint8_t flags, int32_t stream_id,
                                const uint8_t *p, size_t n);

/* A frame that drives an open stream's events (DATA, WINDOW_UPDATE,
 * RST_STREAM, and a client's HEADERS, CONTINUATION and PUSH_PROMISE) runs
 * in that stream's context; other frames, a server stream's opening
 * HEADERS included, in the session's, which the socket callbacks below
 * enter. */
static bool scr_h2_on_frame(ScrH2Session *s, uint8_t type, uint8_t flags, int32_t stream_id,
                             const uint8_t *p, size_t n) {
  bool stream_frame = type == SCR_H2_F_DATA || type == SCR_H2_F_WINDOW_UPDATE ||
                      type == SCR_H2_F_RST_STREAM ||
                      (s->client && (type == SCR_H2_F_HEADERS || type == SCR_H2_F_CONTINUATION ||
                                     type == SCR_H2_F_PUSH_PROMISE));
  ScrH2Stream *st = stream_frame && stream_id != 0 ? scr_h2_find_stream(s, stream_id) : NULL;
  ScrAlsCtx *prev = st != NULL ? scr_als_dispatch_enter(st->als) : NULL;
  bool ok = scr_h2_on_frame_in(s, type, flags, stream_id, p, n);
  if (st != NULL) scr_als_dispatch_leave(prev);
  return ok;
}

static bool scr_h2_on_frame_in(ScrH2Session *s, uint8_t type, uint8_t flags, int32_t stream_id,
                                const uint8_t *p, size_t n) {
  /* An open header block admits only its CONTINUATIONs. */
  if (s->hblock_active && type != SCR_H2_F_CONTINUATION) {
    goto proto_err;
  }
  switch (type) {
  case SCR_H2_F_HEADERS: {
    if (flags & SCR_H2_FLAG_PADDED) {
      if (n < 1) goto proto_err;
      uint8_t pad = p[0];
      if ((size_t)pad + 1 > n) goto proto_err;
      p += 1;
      n -= 1 + pad;
    }
    if (flags & SCR_H2_FLAG_PRIORITY) {
      if (n < 5) goto proto_err;
      p += 5;
      n -= 5;
    }
    s->hblock.len = 0;
    scr_h2_buf_put(&s->hblock, p, n);
    s->hblock_stream = stream_id;
    s->hblock_flags = flags;
    if (flags & SCR_H2_FLAG_END_HEADERS) {
      ScrH2Headers h = {0};
      bool ok = scr_h2_hpack_decode(&s->dec_table, (const uint8_t *)s->hblock.data, s->hblock.len, &h);
      s->hblock.len = 0;
      if (!ok) {
        scr_h2_headers_free(&h);
        goto compression_err;
      }
      scr_h2_dispatch_headers(s, stream_id, s->hblock_flags, &h);
      scr_h2_headers_free(&h);
    } else {
      s->hblock_active = true;
    }
    break;
  }
  case SCR_H2_F_CONTINUATION: {
    if (!s->hblock_active || stream_id != s->hblock_stream) goto proto_err;
    scr_h2_buf_put(&s->hblock, p, n);
    if (flags & SCR_H2_FLAG_END_HEADERS) {
      s->hblock_active = false;
      ScrH2Headers h = {0};
      bool ok = scr_h2_hpack_decode(&s->dec_table, (const uint8_t *)s->hblock.data, s->hblock.len, &h);
      s->hblock.len = 0;
      if (!ok) {
        scr_h2_headers_free(&h);
        goto compression_err;
      }
      scr_h2_dispatch_headers(s, stream_id, s->hblock_flags, &h);
      scr_h2_headers_free(&h);
    }
    break;
  }
  case SCR_H2_F_DATA: {
    if (flags & SCR_H2_FLAG_PADDED) {
      if (n < 1) goto proto_err;
      uint8_t pad = p[0];
      if ((size_t)pad + 1 > n) goto proto_err;
      p += 1;
      n -= 1 + pad;
    }
    ScrH2Stream *st = scr_h2_find_stream(s, stream_id);
    if (n > 0) {
      /* Connection credit returns as the frame is processed, as Node's
       * does: the connection window bounds the session, not a reader, so
       * one stream's unread body must not stall the others. The stream's
       * own credit stays with the data until the program consumes it. */
      scr_h2_conn_credit(s, (uint32_t)n);
      if (st && !st->destroyed) st->recv_unacked += (uint32_t)n;
    }
    if (!st || st->destroyed) break; /* late DATA on a gone stream: drop */
    if (n > 0) scr_h2_stream_touch_timeout(st);
    if (st->compat_req != NULL) {
      /* the compat req owns the READ side: DATA feeds req 'data',
       * END_STREAM fires req 'end' — the stream's own queue stays empty */
      if (n > 0) {
        scr_http_h2_req_data(st->compat_req, (const char *)p, n);
        if (scr_exc_pending()) return false;
      }
      if (flags & SCR_H2_FLAG_END_STREAM) {
        st->end_recv = true;
        scr_h2_stream_maybe_release_slot(st);
        st->end_emitted = true;
        st->state = st->state == SCR_H2_S_CLOSED_LOCAL ? SCR_H2_S_CLOSED : SCR_H2_S_CLOSED_REMOTE;
        scr_http_h2_req_end(st->compat_req);
        if (scr_exc_pending()) return false;
        if (st->state == SCR_H2_S_CLOSED) scr_h2_stream_settle(st);
      }
      break;
    }
    if (n > 0) {
      st->had_data = true;
      if (st->flowing && st->rq_head == NULL) {
        scr_h2_stream_fire_data(st, (const char *)p, n);
        scr_h2_stream_consume(st, n);
        if (scr_exc_pending()) return false;
      } else {
        scr_h2_stream_rq_push(st, (const char *)p, n);
        if (st->flowing) scr_h2_stream_queue_drain(st);
        else scr_h2_iter_notify(st);
      }
    }
    if (flags & SCR_H2_FLAG_END_STREAM) {
      st->end_recv = true;
      scr_h2_stream_maybe_release_slot(st);
      st->state = st->state == SCR_H2_S_CLOSED_LOCAL ? SCR_H2_S_CLOSED : SCR_H2_S_CLOSED_REMOTE;
      scr_h2_stream_maybe_emit_end(st);
      if (scr_exc_pending()) return false;
      scr_h2_iter_notify_end(st);
      if (scr_exc_pending()) return false;
      if (st->state == SCR_H2_S_CLOSED && st->end_emitted) scr_h2_stream_settle(st);
    }
    break;
  }
  case SCR_H2_F_SETTINGS: {
    if (flags & SCR_H2_FLAG_ACK) {
      /* the oldest unacknowledged frame took effect: the local record is
       * what that frame made it, its callback runs, then 'localSettings' */
      if (s->npending == 0) break;
      ScrH2PendingSettings done = s->pending[0];
      memmove(s->pending, s->pending + 1, (s->npending - 1) * sizeof *s->pending);
      s->npending--;
      /* A local INITIAL_WINDOW_SIZE this side advertised applies to the
       * receive window of every open stream once the peer acknowledges it. */
      if (done.after.initial_window_size != s->local_settings.initial_window_size) {
        int64_t delta = (int64_t)done.after.initial_window_size -
                        (int64_t)s->local_settings.initial_window_size;
        for (size_t i = 0; i < s->nstreams; i++) s->streams[i]->recv_window += delta;
      }
      s->local_settings = done.after;
      /* The HEADER_TABLE_SIZE this side advertised is the HPACK decoder's
       * ceiling: once the peer acknowledges the frame, its encoder may size
       * its dynamic table up to it (RFC 7541 §6.3). A lowered setting
       * shrinks the current table too. */
      s->dec_table.settings_max = done.after.header_table_size;
      if (s->dec_table.max > s->dec_table.settings_max) {
        s->dec_table.max = s->dec_table.settings_max;
        scr_h2_dyntab_evict(&s->dec_table, 0);
      }
      if (done.cb != NULL) {
        scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
        done.fn(done.cb, scr_h2_settings_dom(&s->local_settings, false));
        scr_dyn_this_pop();
        scr_closure_release(done.cb);
        if (scr_exc_pending()) return false;
      }
      scr_h2_fire_settings(&s->local_settings_ls, s, &s->local_settings);
      if (scr_exc_pending()) return false;
      break;
    }
    for (size_t off = 0; off + 6 <= n; off += 6) {
      uint16_t id = (uint16_t)((p[off] << 8) | p[off + 1]);
      uint32_t v = ((uint32_t)p[off + 2] << 24) | ((uint32_t)p[off + 3] << 16) |
                   ((uint32_t)p[off + 4] << 8) | p[off + 5];
      if (id == 0x4) {
        /* INITIAL_WINDOW_SIZE: adjust every open stream by the delta */
        int64_t delta = (int64_t)v - (int64_t)s->peer_init_window;
        s->peer_init_window = v;
        s->remote_settings.initial_window_size = v;
        for (size_t i = 0; i < s->nstreams; i++) {
          s->streams[i]->send_window += delta;
          if (delta > 0) scr_h2_stream_flush(s->streams[i]);
        }
      } else if (id == 0x5) {
        s->peer_max_frame = v;
        s->remote_settings.max_frame_size = v;
      } else if (id == 0x1) {
        s->remote_settings.header_table_size = v;
      } else if (id == 0x2) {
        s->remote_settings.enable_push = v != 0;
      } else if (id == 0x3) {
        s->remote_settings.max_concurrent_streams = v;
      } else if (id == 0x6) {
        s->remote_settings.max_header_list_size = v;
      } else if (id == 0x8) {
        s->remote_settings.enable_connect_protocol = v != 0;
      }
      /* HEADER_TABLE_SIZE (0x1) governs OUR encoder's dynamic table — it
       * never indexes, so any ceiling is honored; the rest are recorded
       * for the remoteSettings read (MAX_CONCURRENT_STREAMS backpressure
       * is not modeled). */
    }
    /* The whole frame is applied before a raised MAX_CONCURRENT_STREAMS
     * releases the requests it held back, so one frame that also changes
     * INITIAL_WINDOW_SIZE sends them with the new window (RFC 9113 6.9.2:
     * the change applies to every existing stream, queued ones included),
     * whichever order the two settings appear in. */
    scr_h2_session_flush_deferred(s);
    scr_h2_send_settings_ack(s);
    scr_h2_fire_settings(&s->remote_settings_ls, s, &s->remote_settings);
    if (scr_exc_pending()) return false;
    break;
  }
  case SCR_H2_F_PING: {
    if (n != 8) break;
    if (!(flags & SCR_H2_FLAG_ACK)) {
      /* answered at once, then 'ping' with the eight bytes */
      scr_h2_send_frame(s, SCR_H2_F_PING, SCR_H2_FLAG_ACK, 0, p, 8);
      if (s->ping_ls.n > 0) {
        ScrBytes *bytes = scr_bytes_new(SCR_BYTES_U8, 8);
        bytes->is_buffer = true;
        memcpy(bytes->data, p, 8);
        ScrNetL *snap;
        size_t nl = scr_net_ls_snapshot(&s->ping_ls, &snap);
        scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
        for (size_t i = 0; i < nl; i++) {
          if (!scr_exc_pending()) ((ScrNetDataFn)snap[i].fn)(snap[i].cb, bytes);
          scr_closure_release(snap[i].cb);
        }
        scr_dyn_this_pop();
        free(snap);
        scr_bytes_release(bytes);
        if (scr_exc_pending()) return false;
      }
      break;
    }
    /* the answer to the oldest ping that carried these bytes */
    for (size_t i = 0; i < s->npings; i++) {
      if (s->pings[i].cancelled || memcmp(s->pings[i].payload, p, 8) != 0) continue;
      ScrH2Ping ping = s->pings[i];
      memmove(s->pings + i, s->pings + i + 1, (s->npings - i - 1) * sizeof *s->pings);
      s->npings--;
      scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
      scr_h2_dyn_fire_ping(ping.cb, true, scr_perf_now() - ping.sent, ping.payload);
      scr_dyn_this_pop();
      scr_closure_release(ping.cb);
      if (scr_exc_pending()) return false;
      break;
    }
    break;
  }
  case SCR_H2_F_WINDOW_UPDATE: {
    if (n != 4) goto proto_err;
    uint32_t inc = (((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]) & 0x7fffffff;
    if (stream_id == 0) {
      s->send_window += inc;
      for (size_t i = 0; i < s->nstreams && !scr_exc_pending(); i++) {
        scr_h2_stream_flush(s->streams[i]);
      }
    } else {
      ScrH2Stream *st = scr_h2_find_stream(s, stream_id);
      if (st) {
        st->send_window += inc;
        scr_h2_stream_flush(st);
      }
    }
    break;
  }
  case SCR_H2_F_RST_STREAM: {
    if (n != 4) goto proto_err;
    uint32_t code = ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3];
    ScrH2Stream *st = scr_h2_find_stream(s, stream_id);
    if (st && !st->destroyed) {
      scr_http2_stream_retain(st); /* an 'aborted' listener may drop it */
      st->rst_recv = true;
      st->rst_code = code;
      st->destroyed = true;
      scr_h2_stream_begin_close(st);
      /* Node completes a compatibility request the peer reset: its 'end'
       * runs with no trailers (after 'aborted'), so a handler never hangs
       * and the request settles instead of staying retained. A raw stream
       * gets no 'end' here, as in Node. */
      if (st->compat_req != NULL && !st->end_recv) {
        st->end_recv = true;
        scr_h2_stream_maybe_release_slot(st);
        st->end_emitted = true;
        scr_http_h2_req_end(st->compat_req);
      }
      scr_h2_stream_settle(st);
      scr_http2_stream_release(st);
      if (scr_exc_pending()) return false;
    }
    break;
  }
  case SCR_H2_F_GOAWAY: {
    if (n < 8) goto proto_err;
    uint32_t code = ((uint32_t)p[4] << 24) | ((uint32_t)p[5] << 16) | ((uint32_t)p[6] << 8) | p[7];
    s->goaway_recv = true;
    s->goaway_code = code;
    {
      ScrNetL *snap;
      size_t nl = scr_net_ls_snapshot(&s->goaway_ls, &snap);
      int32_t last = (int32_t)((((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]) & 0x7fffffff);
      /* the opaque data, when the frame carries any (a Buffer; Node passes
       * undefined otherwise) */
      ScrBytes *opaque = NULL;
      if (n > 8 && nl > 0) {
        opaque = scr_bytes_new(SCR_BYTES_U8, (double)(n - 8));
        opaque->is_buffer = true;
        memcpy(opaque->data, p + 8, n - 8);
      }
      scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
      for (size_t i = 0; i < nl; i++) {
        if (!scr_exc_pending()) {
          ((ScrH2GoawayFn)snap[i].fn)(snap[i].cb, (double)code, (double)last, opaque);
        }
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      if (opaque != NULL) scr_bytes_release(opaque);
      if (scr_exc_pending()) return false;
    }
    if (code != 0) {
      /* an error GOAWAY tears the session down NOW, and Node reports it as
       * the session error ("Session closed with error code <code>") */
      char text[48];
      int len = snprintf(text, sizeof text, "Session closed with error code %u", (unsigned)code);
      scr_h2_session_fail_code(s, text, "ERR_HTTP2_SESSION_ERROR");
      if (scr_exc_pending()) return false;
      scr_http2_session_destroy(s);
      return false;
    }
    /* NO_ERROR: Node's session.close() answers with its own GOAWAY and
     * winds down as the streams drain. The session takes no new requests
     * from here on, and that state is set BEFORE the held requests hear
     * their error: Node reports their failure on the returned stream, so a
     * retry from an error handler runs against a closed session and cannot
     * extend the drain. */
    if (!s->closed) {
      s->closed = true;
      if (!s->goaway_sent && scr_h2_sock_alive(s)) scr_h2_send_goaway(s, 0);
    }
    /* A clean goaway ends every request the concurrency limit still held
     * back: the peer will not process an id past its last-stream-id, so the
     * block never goes out. Without this the request stays queued until the
     * peer closes the connection, and a graceful shutdown never completes on
     * its own. */
    scr_h2_session_fail_deferred(s);
    if (scr_exc_pending()) return false;
    scr_h2_session_maybe_finish_close(s);
    break;
  }
  case SCR_H2_F_PUSH_PROMISE: {
    /* The promised header block still updates HPACK state (decode it),
     * then the promise is refused — push is not modeled yet. */
    if (flags & SCR_H2_FLAG_PADDED) {
      if (n < 1) goto proto_err;
      uint8_t pad = p[0];
      if ((size_t)pad + 1 > n) goto proto_err;
      p += 1;
      n -= 1 + pad;
    }
    if (n < 4) goto proto_err;
    int32_t promised = (int32_t)((((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3]) & 0x7fffffff);
    /* M1 restriction: a promise split across CONTINUATION frames is not
     * reassembled — Node's promises fit one frame in practice. */
    if (!(flags & SCR_H2_FLAG_END_HEADERS)) goto proto_err;
    ScrH2Headers h = {0};
    bool ok = scr_h2_hpack_decode(&s->dec_table, p + 4, n - 4, &h);
    scr_h2_headers_free(&h);
    if (!ok) goto compression_err;
    scr_h2_send_rst(s, promised, 7 /* NGHTTP2_REFUSED_STREAM */);
    break;
  }
  case SCR_H2_F_ALTSVC: {
    /* origin length (2), origin, then the alternative service. A frame too
     * short for its own origin length is malformed, and Node terminates the
     * session rather than ignoring it. */
    if (n < 2) goto proto_err;
    size_t olen = ((size_t)p[0] << 8) | p[1];
    if (2 + olen > n) goto proto_err;
    ScrStr *origin = scr_str_new((const char *)p + 2, olen);
    ScrStr *alt = scr_str_new((const char *)p + 2 + olen, n - 2 - olen);
    scr_h2_fire_altsvc(s, alt, origin, (double)stream_id);
    scr_str_release(alt);
    scr_str_release(origin);
    if (scr_exc_pending()) return false;
    break;
  }
  case SCR_H2_F_ORIGIN: {
    /* Node accepts ORIGIN only on TLS sessions: a cleartext peer's frame is
     * read and discarded, with no 'origin' event. With no listener the
     * entries are not materialized at all; the frame-size limit above
     * bounds the rest. A frame that names a stream, or whose last entry
     * runs past the payload, is discarded WHOLE (Node emits nothing for it,
     * not the entries it could read). */
    if (!s->client || !scr_http2_session_encrypted(s) || stream_id != 0) break;
    size_t off = 0;
    bool complete = true;
    while (off < n) {
      if (off + 2 > n) {
        complete = false;
        break;
      }
      size_t len = ((size_t)p[off] << 8) | p[off + 1];
      if (off + 2 + len > n) {
        complete = false;
        break;
      }
      off += 2 + len;
    }
    if (complete) {
      scr_h2_origin_set_init(s);
      ScrArr *origins = s->origin_ls.n > 0 ? scr_arr_new(SCR_ELEM_STR, 4) : NULL;
      off = 0;
      bool room = true;
      while (off < n && room) {
        size_t len = ((size_t)p[off] << 8) | p[off + 1];
        room = scr_h2_origin_set_add(s, (const char *)p + off + 2, len);
        if (room && origins != NULL)
          scr_arr_push_ref(origins, scr_str_new((const char *)p + off + 2, len));
        off += 2 + len;
      }
      if (!room) {
        if (origins != NULL) scr_arr_release(origins);
        char text[96];
        snprintf(text, sizeof text,
                 "The server sent more ORIGIN frames than the allowed number of %d",
                 SCR_H2_MAX_ORIGIN_SET);
        ScrStr *message = scr_str_new(text, strlen(text));
        ScrError *error = scr_error_new(SCR_ERR_ERROR, message);
        scr_error_set_code(error, "ERR_HTTP2_TOO_MANY_ORIGINS");
        scr_str_release(message);
        s->teardown_error = error;
        bool alive = scr_h2_sock_alive(s);
        if (alive) scr_h2_send_goaway(s, 2);
        s->destroyed = true;
        scr_h2_session_clear_idle_timers(s);
        scr_h2_session_abort_streams(s, 2);
        scr_h2_session_finish_destroy(s, alive, false);
        scr_h2_session_fail_code(s, text, "ERR_HTTP2_TOO_MANY_ORIGINS");
        return false;
      }
      if (origins != NULL) {
        scr_h2_fire_origin(s, origins);
        scr_arr_release(origins);
      }
    }
    if (s->destroyed) return false;
    if (scr_exc_pending()) return false;
    break;
  }
  default:
    break; /* PRIORITY, unknown: ignored */
  }
  return true;
proto_err:
  scr_h2_send_goaway(s, 1 /* NGHTTP2_PROTOCOL_ERROR */);
  scr_h2_session_fail(s, "Protocol error", true);
  scr_http2_session_destroy(s);
  return false;
compression_err:
  /* A header block that does not decode leaves the shared HPACK state
   * unusable: the connection ends with Node's COMPRESSION_ERROR (RFC 7540
   * 4.3), not a protocol error and not a stream reset. */
  scr_h2_send_goaway(s, 9 /* NGHTTP2_COMPRESSION_ERROR */);
  scr_h2_session_fail(s, "Compression error", true);
  scr_http2_session_destroy(s);
  return false;
}

static void scr_h2_on_data_in(void *ctx, const char *buf, size_t n);
static void scr_h2_srv_timeout_arm(ScrH2Session *s, double ms);
static void scr_h2_session_timeout_arm(ScrH2Session *s, double ms);

/* Activity (inbound reads or outbound writes) postpones both the server-level
 * idle timeout and session.setTimeout on Darwin, matching Linux's
 * scr_net_sock_touch and Node's session[kUpdateTimer](). */
static void scr_h2_session_touch_timeout(ScrH2Session *s) {
  if (s == NULL || s->destroyed || s->close_emitted) return;
  if (!s->client && s->srv_timeout_forward && s->srv_timeout_ms > 0) {
    scr_h2_srv_timeout_arm(s, s->srv_timeout_ms);
  }
  if (s->sock_timeout_ms > 0) {
    scr_h2_session_timeout_arm(s, s->sock_timeout_ms);
  }
}

static void scr_h2_on_write_progress(void *ctx) {
  scr_h2_session_touch_timeout((ScrH2Session *)ctx);
}

/* The socket's callbacks run in the session's context. */
static void scr_h2_on_data(void *ctx, const char *buf, size_t n) {
  ScrAlsCtx *prev = scr_als_dispatch_enter(((ScrH2Session *)ctx)->als);
  scr_h2_on_data_in(ctx, buf, n);
  scr_als_dispatch_leave(prev);
}

static void scr_h2_on_data_in(void *ctx, const char *buf, size_t n) {
  ScrH2Session *s = ctx;
  if (s->destroyed) return;
  scr_h2_session_touch_timeout(s);
  /* append to the reassembly buffer */
  if (s->rlen + n > s->rcap) {
    size_t ncap = s->rcap ? s->rcap : 4096;
    while (ncap < s->rlen + n) ncap *= 2;
    s->rbuf = realloc(s->rbuf, ncap);
    if (!s->rbuf) scr_h2_oom();
    s->rcap = ncap;
  }
  memcpy(s->rbuf + s->rlen, buf, n);
  s->rlen += n;
  size_t off = 0;
  scr_http2_session_retain(s); /* callbacks may drop every other ref */
  if (!s->client && !s->preface_done) {
    /* A wrong byte anywhere in what arrived refuses the connection at
     * once (Node's bad client magic), not only after all 24 preface
     * bytes came in. */
    size_t have = s->rlen - off < 24 ? s->rlen - off : 24;
    if (memcmp(s->rbuf + off, SCR_H2_PREFACE, have) != 0) {
      scr_h2_session_fail(s, "Received bad client magic byte string", true);
      scr_http2_session_destroy(s);
      goto done;
    }
    if (s->rlen - off < 24) goto done;
    s->preface_done = true;
    off += 24;
  }
  while (!s->destroyed && s->rlen - off >= 9) {
    const uint8_t *h = (const uint8_t *)s->rbuf + off;
    size_t len = ((size_t)h[0] << 16) | ((size_t)h[1] << 8) | h[2];
    /* A frame past the SETTINGS_MAX_FRAME_SIZE this side advertised is a
     * connection error of type FRAME_SIZE_ERROR, decided on the eight-byte
     * header: the payload is never buffered. */
    /* A reduction of SETTINGS_MAX_FRAME_SIZE only applies once the peer
     * acknowledges it (RFC 9113 6.5.3): until then the peer may keep
     * sending frames the previous, larger limit allowed. The enforced
     * limit is therefore the largest acknowledged-or-pending value this
     * side has advertised. */
    uint32_t recv_max = s->local_settings.max_frame_size;
    for (size_t i = 0; i < s->npending; i++) {
      if (s->pending[i].after.max_frame_size > recv_max)
        recv_max = s->pending[i].after.max_frame_size;
    }
    if (recv_max == 0) recv_max = SCR_H2_DEFAULT_MAX_FRAME;
    if (len > (size_t)recv_max) {
      scr_h2_send_goaway(s, 6 /* NGHTTP2_FRAME_SIZE_ERROR */);
      scr_h2_session_fail(s, "Protocol error", true);
      scr_http2_session_destroy(s);
      goto done;
    }
    if (s->rlen - off < 9 + len) break;
    uint8_t type = h[3];
    uint8_t flags = h[4];
    int32_t stream_id = (int32_t)((((uint32_t)h[5] << 24) | ((uint32_t)h[6] << 16) |
                                   ((uint32_t)h[7] << 8) | h[8]) & 0x7fffffff);
    if (stream_id > s->last_recv_stream_id &&
        (s->client ? (stream_id % 2 == 0) : (stream_id % 2 == 1))) {
      s->last_recv_stream_id = stream_id;
    }
    off += 9;
    if (!scr_h2_on_frame(s, type, flags, stream_id, (const uint8_t *)s->rbuf + off, len)) {
      off += len;
      break;
    }
    off += len;
    if (scr_exc_pending()) break;
  }
done:
  if (off > 0 && off < s->rlen) memmove(s->rbuf, s->rbuf + off, s->rlen - off);
  s->rlen -= off < s->rlen ? off : s->rlen;
  scr_http2_session_release(s);
}

static void scr_h2_on_eof_in(void *ctx);

static void scr_h2_on_eof(void *ctx) {
  ScrAlsCtx *prev = scr_als_dispatch_enter(((ScrH2Session *)ctx)->als);
  scr_h2_on_eof_in(ctx);
  scr_als_dispatch_leave(prev);
}

static void scr_h2_on_eof_in(void *ctx) {
  ScrH2Session *s = ctx;
  if (s->destroyed) return;
  /* The peer is done sending and can no longer carry frames: Node ends the
   * session with its socket. Abort any open streams, then a closed session
   * with nothing left destroys itself (kMaybeDestroy), releasing the idle
   * timers and the socket so the process can exit. */
  scr_h2_session_abort_streams(s, 8 /* NGHTTP2_CANCEL */);
  /* A server session the peer ended cannot carry anything more: Node ends it
   * with the socket, so release it once the streams are settled rather than
   * leaving its idle timers and socket to outlive the peer. A session from
   * performServerHandshake has no Http2Server owner and keeps the old
   * wind-down (its socket close still settles it). */
  if (!s->destroyed && s->srv != NULL) {
    s->closed = true;
    scr_http2_session_destroy(s);
  }
}

static void scr_h2_on_closed_in(void *ctx);

static void scr_h2_on_closed(void *ctx) {
  ScrAlsCtx *prev = scr_als_dispatch_enter(((ScrH2Session *)ctx)->als);
  scr_h2_on_closed_in(ctx);
  scr_als_dispatch_leave(prev);
}

static void scr_h2_on_closed_in(void *ctx) {
  ScrH2Session *s = ctx;
  s->destroyed = true;
  scr_h2_session_clear_idle_timers(s);
  if (s->destroy_timer_handle > 0) {
    scr_clear_interval(s->destroy_timer_handle);
    s->destroy_timer_handle = 0;
  }
  /* the socket is gone: the server no longer owns a live session */
  if (s->srv != NULL) scr_h2_srv_untrack_session(s->srv, s);
  scr_h2_session_abort_streams(s, 8 /* NGHTTP2_CANCEL */);
  scr_h2_session_queue_close(s);
  if (s->sock) {
    /* break the socket↔session cycle (the socket still owns the ctx) */
    scr_net_sock_release(s->sock);
    s->sock = NULL;
  }
}

static bool scr_h2_on_err_in(void *ctx, ScrStr *msg);
static void scr_h2_on_timeout(void *ctx);

static bool scr_h2_on_err(void *ctx, ScrStr *msg) {
  ScrAlsCtx *prev = scr_als_dispatch_enter(((ScrH2Session *)ctx)->als);
  bool consumed = scr_h2_on_err_in(ctx, msg);
  scr_als_dispatch_leave(prev);
  return consumed;
}

static bool scr_h2_str_ends_with(const ScrStr *s, const char *suffix) {
  size_t slen = strlen(suffix);
  return s != NULL && s->len >= slen && memcmp(s->data + (s->len - slen), suffix, slen) == 0;
}

static bool scr_h2_on_err_in(void *ctx, ScrStr *msg) {
  ScrH2Session *s = ctx;
  if (s->destroyed) return true;
  /* Node's socketOnError: ignore ECONNRESET after a GOAWAY frame was received
   * and destroy the session with the received GOAWAY code (no error event,
   * and open streams settle with goaway_code instead of NGHTTP2_CANCEL). */
  if (s->goaway_recv && scr_h2_str_ends_with(msg, "ECONNRESET")) {
    scr_http2_session_destroy(s);
    return true;
  }
  /* Any other write that fails after the peer's GOAWAY (or our own teardown)
   * is the connection winding down, not a session error: Node does not report
   * the EPIPE a teardown write can raise. */
  if (s->goaway_recv) return true;
  /* A server session always has a listener in Node (the server's own, which
   * re-emits as 'sessionError'), so its socket error is never unhandled; a
   * client session without an 'error' listener leaves it to the socket. */
  if (s->srv == NULL && s->err_ls.n == 0) return false;
  scr_h2_session_fail(s, (const char *)msg->data, false);
  return true;
}

static void scr_h2_session_ctx_free(void *ctx) { scr_http2_session_release(ctx); }

/* maxSessionMemory is counted in megabytes of 1,000,000 bytes (Node's option
 * unit), 10 by default. */
#define SCR_H2_SESSION_MEMORY_MB 1000000u
#define SCR_H2_DEFAULT_SESSION_MEMORY (10u * SCR_H2_SESSION_MEMORY_MB)

/* Node stores the option as a uint32 holding Math.max(1, value), then
 * multiplies by the unit: a fractional value truncates, and the slot's
 * ToUint32 maps NaN and Infinity to 0 (every stream then over budget). */
static size_t scr_h2_memory_budget(double mb) {
  if (mb != mb || mb == INFINITY) return 0;
  if (mb < 1.0) mb = 1.0;
  return (size_t)(uint32_t)fmod(mb, 4294967296.0) * SCR_H2_SESSION_MEMORY_MB;
}

static ScrH2Session *scr_h2_session_new(bool client) {
  scr_http2_install();
  ScrH2Session *s = calloc(1, sizeof *s);
  if (!s) scr_h2_oom();
  s->rc = 1;
  s->als = scr_als_capture();
  s->client = client;
  s->preface_done = client; /* clients never RECEIVE the magic */
  s->next_stream_id = 1;
  s->send_window = SCR_H2_DEFAULT_WINDOW;
  s->peer_max_frame = SCR_H2_DEFAULT_MAX_FRAME;
  s->peer_init_window = SCR_H2_DEFAULT_WINDOW;
  s->max_session_memory = SCR_H2_DEFAULT_SESSION_MEMORY;
  scr_h2_settings_defaults(&s->local_settings);
  scr_h2_settings_defaults(&s->remote_settings);
  /* a session that sent or received no MAX_HEADER_LIST_SIZE has none:
   * Node reports the unlimited value there, 65535 only as the default
   * getDefaultSettings() names */
  s->local_settings.max_header_list_size = 0xffffffffu;
  s->remote_settings.max_header_list_size = 0xffffffffu;
  scr_h2_dyntab_init(&s->dec_table);
#ifdef SCR_RC_AUDIT
  scr_h2_sessions_live++;
#endif
  return s;
}

/* ── stream send path ────────────────────────────────────────────────── */

static bool scr_h2_stream_local_closed(ScrH2Stream *st) {
  return st->state == SCR_H2_S_CLOSED_LOCAL || st->state == SCR_H2_S_CLOSED;
}

static void scr_h2_stream_mark_local_closed(ScrH2Stream *st) {
  st->state = st->state == SCR_H2_S_CLOSED_REMOTE || st->state == SCR_H2_S_CLOSED
      ? SCR_H2_S_CLOSED
      : SCR_H2_S_CLOSED_LOCAL;
  scr_h2_stream_maybe_release_slot(st);
}

/* Both halves are done: settle once the read side was delivered. A server
 * stream whose request body nobody asked for is dumped so that it can
 * close, as Node resumes one the program never read or paused. */
static void scr_h2_stream_both_closed(ScrH2Stream *st) {
  if (st->state != SCR_H2_S_CLOSED) return;
  if (st->end_emitted || !st->end_recv) {
    scr_h2_stream_settle(st);
    return;
  }
  if (!st->sess->client && !st->flowing && !st->user_paused && st->iter == NULL) {
    st->flowing = true;
    scr_h2_stream_queue_drain(st);
  }
}

static void scr_h2_encode_regulars(ScrH2Buf *b, ScrArr *pairs, const ScrH2Sensitive *set);

/* A trailer HEADERS block ends the stream: END_STREAM rides it, and a
 * block with no fields goes out as an empty HEADERS frame (Node's
 * sendTrailers({})), which a peer's 'trailers' event never reports. */
static void scr_h2_send_trailers_block(ScrH2Stream *st, ScrArr *pairs,
                                       ScrArr *sensitive,
                                       bool sensitive_given) {
  if (st->destroyed || scr_h2_stream_local_closed(st)) return;
  if (pairs != NULL) {
    ScrDyn *dom = scr_h2_pairs_to_dom(pairs, 0);
    if (!scr_h2_dom_set_sensitive(dom, sensitive, sensitive_given)) {
      scr_dyn_release(dom);
      return;
    }
    if (st->sent_trailers_dom != NULL) scr_dyn_release(st->sent_trailers_dom);
    st->sent_trailers_dom = dom;
  }
  ScrH2Buf block = {0};
  ScrH2Sensitive names;
  scr_h2_sensitive_init(&names, sensitive);
  scr_h2_encode_regulars(&block, pairs, &names);
  scr_h2_sensitive_free(&names);
  scr_h2_send_headers(st->sess, st->id, &block, true);
  free(block.data);
  st->sent_trailers = true;
  scr_h2_stream_mark_local_closed(st);
  scr_h2_stream_both_closed(st);
}

/* The body is drained and the response waits for trailers (Node's
 * onStreamTrailers): the compat pair's collected block goes out first (its
 * listener is the first one, as in Node), then the program's 'wantTrailers'
 * listeners run, and a stream nobody listens on finishes with an empty
 * block (Node's auto-send). */
static void scr_h2_stream_want_trailers(ScrH2Stream *st) {
  st->wanttrailers_queued = false;
  if (st->trailers_ready || st->destroyed || scr_h2_stream_local_closed(st)) return;
  st->trailers_ready = true;
  if (st->compat_res != NULL) {
    ScrArr *pairs = scr_http_h2_res_trailer_pairs(st->compat_res);
    scr_h2_send_trailers_block(st, pairs, NULL, false);
    scr_arr_release(pairs);
  }
  /* Node's auto-send happens only when the emit had no listeners at all.
   * A one-shot listener leaves the list as it runs, so the count is read
   * BEFORE the fire: a listener that defers sendTrailers() must not find
   * an empty block already closing the stream. */
  bool listened = st->wanttrailers_ls.n > 0;
  scr_net_fire0_this(&st->wanttrailers_ls, st, SCR_DYNH_H2_STREAM);
  if (!listened && !scr_h2_stream_local_closed(st) && st->compat_res == NULL) {
    scr_h2_send_trailers_block(st, NULL, NULL, false);
  }
}

/* Flush window-permitting bytes; the END_STREAM rides the flush that
 * empties the buffer (an empty DATA frame when end() found it empty), or
 * the trailer block when the response waits for one. */
static void scr_h2_stream_flush(ScrH2Stream *st) {
  ScrH2Session *s = st->sess;
  /* A deferred request has no id yet: nothing may go on the wire (a frame on
   * stream 0 is a session-level protocol error). Its body waits in wbuf and
   * flushes once the block goes out. */
  if (st->deferred) return;
  if (st->destroyed || scr_h2_stream_local_closed(st) || !scr_h2_sock_alive(s)) return;
  /* A file source feeds the peer's windows before the buffer does; a
   * blocked window stops this pass until WINDOW_UPDATE calls back in. */
  if (!scr_h2_file_pump(st)) return;
  /* A response waiting for trailers (or a compat response, which always
   * does in Node) holds END_STREAM off the body: the trailer block ends
   * the stream. */
  bool trailers_expected = st->want_trailers;
  size_t max_frame = s->peer_max_frame ? s->peer_max_frame : SCR_H2_DEFAULT_MAX_FRAME;
  size_t off = 0;
  while (off < st->wbuf.len) {
    int64_t window = st->send_window < s->send_window ? st->send_window : s->send_window;
    if (window <= 0) break;
    size_t n = st->wbuf.len - off;
    if (n > (size_t)window) n = (size_t)window;
    if (n > max_frame) n = max_frame;
    bool last = off + n == st->wbuf.len;
    uint8_t flags = last && st->want_end && !trailers_expected ? SCR_H2_FLAG_END_STREAM : 0;
    scr_h2_send_frame(s, SCR_H2_F_DATA, flags, st->id, st->wbuf.data + off, n);
    st->send_window -= (int64_t)n;
    s->send_window -= (int64_t)n;
    off += n;
    if (flags & SCR_H2_FLAG_END_STREAM) scr_h2_stream_mark_local_closed(st);
  }
  if (off > 0) {
    memmove(st->wbuf.data, st->wbuf.data + off, st->wbuf.len - off);
    st->wbuf.len -= off;
    if (off != 0 && st->sess != NULL && st->mem >= off) {
      st->mem -= off;
      st->sess->mem_used -= off;
    }
    /* Bytes left the buffer: the transfer is progressing, so the stream is
     * not idle. A window update calls back into this flush with no matching
     * write() call, and that send is the only activity an upload-free
     * response has — without this refresh a long, actively drained body
     * times out mid-transfer. A flush that sends nothing (window or socket
     * blocked) stays idle, as Node's does. */
    scr_h2_stream_touch_timeout(st);
  }
  if (st->wbuf.len == 0 && st->want_end && !scr_h2_stream_local_closed(st)) {
    if (trailers_expected) {
      /* The END_STREAM follows the trailer block. The flush runs inside
       * end(), while the program may not have registered its
       * 'wantTrailers' listener yet; Node's emission is a write-completion
       * callback, so defer it to the next sweep like Node's next tick. */
      if (!st->trailers_ready && !st->wanttrailers_queued) {
        st->wanttrailers_queued = true;
        scr_h2_emit_push(SCR_H2_EMIT_STREAM_WANT_TRAILERS, scr_http2_stream_retain(st));
      }
    } else {
      scr_h2_send_frame(s, SCR_H2_F_DATA, SCR_H2_FLAG_END_STREAM, st->id, NULL, 0);
      scr_h2_stream_touch_timeout(st);
      scr_h2_stream_mark_local_closed(st);
    }
  }
  scr_h2_stream_both_closed(st);
}

static void scr_h2_stream_send(ScrH2Stream *st, const char *data, size_t n) {
  scr_h2_stream_touch_timeout(st);
  if (st->destroyed || scr_h2_stream_local_closed(st)) return;
  scr_h2_stream_wbuf_put(st, data, n);
  scr_h2_stream_flush(st);
}

/* ── the outgoing header-list builder ────────────────────────────────── */


static bool scr_h2_name_is_ci(const ScrStr *name, const char *text);

static int scr_h2_sensitive_cmp(const void *a, const void *b) {
  const ScrH2SensitiveName *x = a, *y = b;
  size_t common = x->len < y->len ? x->len : y->len;
  int order = memcmp(x->name, y->name, common);
  if (order != 0) return order;
  return x->len < y->len ? -1 : x->len > y->len;
}

static void scr_h2_sensitive_add(ScrH2Sensitive *set, const ScrStr *name) {
  char *low = malloc(name->len > 0 ? name->len : 1);
  if (!low) scr_h2_oom();
  for (size_t k = 0; k < name->len; k++) {
    char c = name->data[k];
    low[k] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
  }
  if (set->n == set->cap) {
    size_t cap = set->cap != 0 ? set->cap * 2 : 8;
    set->items = realloc(set->items, cap * sizeof *set->items);
    if (!set->items) scr_h2_oom();
    set->cap = cap;
  }
  set->items[set->n].name = low;
  set->items[set->n].len = name->len;
  set->n++;
}

static int scr_h2_sensitive_ref_cmp(const void *a, const void *b) {
  const ScrStr *x = *(const ScrStr *const *)a;
  const ScrStr *y = *(const ScrStr *const *)b;
  if (x == y) return 0;
  size_t common = x->len < y->len ? x->len : y->len;
  for (size_t k = 0; k < common; k++) {
    unsigned char cx = (unsigned char)x->data[k];
    unsigned char cy = (unsigned char)y->data[k];
    if (cx >= 'A' && cx <= 'Z') cx = (unsigned char)(cx + 32);
    if (cy >= 'A' && cy <= 'Z') cy = (unsigned char)(cy + 32);
    if (cx != cy) return cx < cy ? -1 : 1;
  }
  return x->len < y->len ? -1 : x->len > y->len;
}

static void scr_h2_sensitive_init(ScrH2Sensitive *set, ScrArr *sensitive) {
  memset(set, 0, sizeof *set);
  if (sensitive == NULL) return;
  double n = scr_arr_len(sensitive);
  const ScrStr **refs = NULL;
  size_t nrefs = 0, refs_cap = 0;
  for (double at = scr_arr_next_present(sensitive, 0); at < n;
       at = scr_arr_next_present(sensitive, at + 1)) {
    const ScrStr *entry = scr_arr_peek_ref(sensitive, at);
    if (entry == NULL) continue;
    if (nrefs == refs_cap) {
      size_t cap = refs_cap != 0 ? refs_cap * 2 : 8;
      const ScrStr **grown = realloc(refs, cap * sizeof *refs);
      if (!grown) scr_h2_oom();
      refs = grown;
      refs_cap = cap;
    }
    refs[nrefs++] = entry;
  }
  if (nrefs > 1) qsort(refs, nrefs, sizeof *refs, scr_h2_sensitive_ref_cmp);
  for (size_t i = 0; i < nrefs; i++) {
    if (i > 0 && scr_h2_sensitive_ref_cmp(&refs[i - 1], &refs[i]) == 0) continue;
    scr_h2_sensitive_add(set, refs[i]);
  }
  free(refs);
  if (set->n > 1) {
    qsort(set->items, set->n, sizeof *set->items, scr_h2_sensitive_cmp);
    size_t unique = 1;
    for (size_t i = 1; i < set->n; i++) {
      if (scr_h2_sensitive_cmp(&set->items[unique - 1], &set->items[i]) == 0) {
        free(set->items[i].name);
        continue;
      }
      set->items[unique++] = set->items[i];
    }
    set->n = unique;
  }
}

static void scr_h2_sensitive_free(ScrH2Sensitive *set) {
  for (size_t i = 0; i < set->n; i++) free(set->items[i].name);
  free(set->items);
  memset(set, 0, sizeof *set);
}

static bool scr_h2_sensitive_has(const ScrH2Sensitive *set, const char *lower, size_t len) {
  if (set == NULL) return false;
  size_t lo = 0, hi = set->n;
  while (lo < hi) {
    size_t mid = lo + (hi - lo) / 2;
    const ScrH2SensitiveName *entry = &set->items[mid];
    size_t common = entry->len < len ? entry->len : len;
    int order = memcmp(entry->name, lower, common);
    if (order == 0) order = entry->len < len ? -1 : entry->len > len;
    if (order == 0) return true;
    if (order < 0) lo = mid + 1;
    else hi = mid;
  }
  return false;
}

static bool scr_h2_field_never_indexed(const ScrH2Sensitive *set, const char *lower,
                                       size_t name_len, size_t value_len) {
  static const char auth[] = "authorization";
  static const char cookie[] = "cookie";
  if (name_len == sizeof auth - 1 && memcmp(lower, auth, name_len) == 0) return true;
  if (name_len == sizeof cookie - 1 && memcmp(lower, cookie, name_len) == 0 && value_len < 20)
    return true;
  return scr_h2_sensitive_has(set, lower, name_len);
}

/* Encode one `name: value` with the NAME lowercased on the wire (h2
 * requires lowercase header names). */
static void scr_h2_encode_field(ScrH2Buf *b, const ScrH2Sensitive *set, const char *name,
                                size_t name_len, const char *value, size_t value_len) {
  char stack[256];
  const char *low = name;
  bool upper = false;
  for (size_t k = 0; k < name_len; k++) {
    if (name[k] >= 'A' && name[k] <= 'Z') {
      upper = true;
      break;
    }
  }
  if (upper) {
    char *buf = stack;
    if (name_len > sizeof stack) {
      buf = malloc(name_len);
      if (!buf) scr_h2_oom();
    }
    for (size_t k = 0; k < name_len; k++) {
      char c = name[k];
      buf[k] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
    }
    low = buf;
    bool never = scr_h2_field_never_indexed(set, low, name_len, value_len);
    scr_h2_hpack_encode_ex(b, low, name_len, value, value_len, never);
    if (buf != stack) free(buf);
    return;
  }
  bool never = scr_h2_field_never_indexed(set, low, name_len, value_len);
  scr_h2_hpack_encode_ex(b, low, name_len, value, value_len, never);
}

static const ScrH2Sensitive scr_h2_no_sensitive_names = {NULL, 0, 0};

static ScrArr *scr_h2_dom_sensitive(const ScrDyn *headers, bool *present) {
  if (present != NULL) *present = false;
  if (headers == NULL ||
      (headers->kind != SCR_DYN_OBJ && headers->kind != SCR_DYN_PROXY &&
       headers->kind != SCR_DYN_TYPED_REF))
    return NULL;
  ScrSym *sym = scr_http2_sensitive_symbol();
  ScrDyn *key = scr_dyn_new_symbol(sym);
  scr_sym_release(sym);
  ScrDyn *value = scr_dyn_symbol_key_get(headers, key, true);
  scr_dyn_release(key);
  if (value == NULL || value->kind == SCR_DYN_UNDEF || value->kind == SCR_DYN_NULL) {
    scr_dyn_release(value);
    return NULL;
  }
  if (present != NULL) *present = true;
  bool capsule = value->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_array_ops(value) != NULL;
  bool array = value->kind == SCR_DYN_ARR || capsule;
  if (!array) {
    scr_dyn_release(value);
    static const char text[] = "sensitiveHeaders.map is not a function";
    scr_throw_error_msg(SCR_ERR_TYPE, text, sizeof text - 1);
    return NULL;
  }
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 4);
  double len = capsule ? (double)((const ScrArr *)value->v.typed_ref.ptr)->len
                       : (double)scr_dyn_arr_length(value);
  scr_arr_set_len(out, len);
  double holes = 0;
  for (double i = 0; i < len && !scr_exc_pending(); i++) {
    bool now_capsule = value->kind == SCR_DYN_TYPED_REF && scr_dyn_typed_ref_array_ops(value) != NULL;
    ScrDyn *item = now_capsule ? scr_dyn_typed_ref_element(value, (size_t)i)
                                : value->kind == SCR_DYN_ARR && scr_dyn_arr_has_index(value, (size_t)i)
                                      ? scr_dyn_retain(value->v.arr.items[(size_t)i])
                                      : NULL;
    if (item == NULL) {
      if (!scr_h2_sensitive_holes_ok(++holes)) break;
      continue;
    }
    ScrDyn *name = NULL;
    if (item->kind == SCR_DYN_STR) {
      ScrStr *src = item->v.str;
      char stack[256];
      char *buf = src->len <= sizeof stack ? stack : malloc(src->len);
      if (!buf) scr_h2_oom();
      for (size_t k = 0; k < src->len; k++) {
        char c = src->data[k];
        buf[k] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
      }
      ScrStr *low = scr_str_new(buf, src->len);
      if (buf != stack) free(buf);
      name = scr_dyn_new_str(low);
      scr_str_release(low);
    } else if (item->kind == SCR_DYN_UNDEF || item->kind == SCR_DYN_NULL) {
      static const char text[] = "Cannot read properties of undefined (reading 'toLowerCase')";
      scr_throw_error_msg(SCR_ERR_TYPE, text, sizeof text - 1);
    } else {
      ScrDyn *fold = scr_dyn_option_read(item, "toLowerCase", 11);
      if (fold != NULL && fold->kind == SCR_DYN_FUNC) {
        scr_dyn_this_push_dyn(item);
        name = scr_dyn_call(fold, NULL, 0, "toLowerCase");
        scr_dyn_this_pop();
      }
      scr_dyn_release(fold);
      if (name == NULL && !scr_exc_pending()) {
        static const char text[] = "v.toLowerCase is not a function";
        scr_throw_error_msg(SCR_ERR_TYPE, text, sizeof text - 1);
      }
    }
    scr_dyn_release(item);
    if (name != NULL && name->kind == SCR_DYN_STR)
      scr_arr_set_ref(out, i, scr_str_retain(name->v.str));
    scr_dyn_release(name);
  }
  scr_dyn_release(value);
  if (scr_exc_pending()) {
    scr_arr_release(out);
    return NULL;
  }
  return out;
}

/* Append `name: value` unless the name is a pseudo-header (those are
 * placed by the caller in canonical positions). `pairs` is the lowered
 * flat [name, value, ...] ScrArr (borrowed, nullable). */
static void scr_h2_encode_regulars(ScrH2Buf *b, ScrArr *pairs, const ScrH2Sensitive *set) {
  if (!pairs) return;
  size_t n = (size_t)scr_arr_len(pairs);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = scr_arr_get_ref(pairs, (double)(i + 1));
    if (name->len > 0 && name->data[0] != ':') {
      scr_h2_encode_field(b, set, name->data, name->len, value->data, value->len);
    }
    scr_str_release(name);
    scr_str_release(value);
  }
}

/* Node's check on the names of an outgoing header list, before anything
 * is sent: a regular name that holds a space throws ERR_INVALID_HTTP_TOKEN
 * with the lowercased name. False with the exception pending. */
static bool scr_h2_name_is_ci(const ScrStr *name, const char *text) {
  size_t n = strlen(text);
  if (name->len != n) return false;
  for (size_t k = 0; k < n; k++) {
    char c = name->data[k];
    if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    if (c != text[k]) return false;
  }
  return true;
}

/* Node's isIllegalConnectionSpecificHeader: an HTTP/2 request may not carry
 * the HTTP/1 connection-specific fields, and `te` may only hold "trailers"
 * (the JS client compares that value literally, case-sensitively). */
static bool scr_h2_field_illegal(const ScrStr *name, const ScrStr *value) {
  static const char *const forbidden[] = {"connection", "upgrade", "http2-settings",
                                          "keep-alive", "proxy-connection",
                                          "transfer-encoding"};
  for (size_t i = 0; i < sizeof forbidden / sizeof *forbidden; i++) {
    if (scr_h2_name_is_ci(name, forbidden[i])) return true;
  }
  if (scr_h2_name_is_ci(name, "te")) {
    static const char want[] = "trailers";
    return !(value->len == sizeof want - 1 && memcmp(value->data, want, value->len) == 0);
  }
  return false;
}

/* Node's kValidPseudoHeaders: a request may carry only the pseudo-headers
 * the HTTP/2 specification defines. :status passes this client-side check
 * (Node validates the list before it knows it is a request); a server
 * rejects it. */
static bool scr_h2_pseudo_allowed(const ScrStr *name) {
  static const char *const allowed[] = {":status", ":method", ":authority",
                                         ":scheme", ":path",  ":protocol"};
  for (size_t i = 0; i < sizeof allowed / sizeof *allowed; i++) {
    if (scr_h2_name_is_ci(name, allowed[i])) return true;
  }
  return false;
}

static bool scr_h2_single_value_field(const ScrStr *name);

static bool scr_h2_regular_names_valid(ScrArr *pairs /*borrowed, nullable*/) {
  size_t n = pairs ? (size_t)scr_arr_len(pairs) : 0;
  ScrStr **singles = n > 0 ? calloc(n / 2 + 1, sizeof *singles) : NULL;
  size_t nsingle = 0;
  if (n > 0 && singles == NULL) scr_h2_oom();
  bool ok = true;
  for (size_t i = 0; i + 1 < n && ok; i += 2) {
    ScrStr *name = scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = scr_arr_get_ref(pairs, (double)(i + 1));
    if (name->len > 0 && name->data[0] != ':' && scr_h2_single_value_field(name)) {
      bool duplicate = false;
      for (size_t k = 0; k < nsingle && !duplicate; k++) {
        if (singles[k]->len != name->len) continue;
        duplicate = true;
        for (size_t j = 0; j < name->len && duplicate; j++) {
          char a = singles[k]->data[j];
          char b = name->data[j];
          if (a >= 'A' && a <= 'Z') a = (char)(a + 32);
          if (b >= 'A' && b <= 'Z') b = (char)(b + 32);
          duplicate = a == b;
        }
      }
      if (duplicate) {
        ScrJsonBuf b;
        scr_jb_init(&b);
        scr_jb_puts(&b, "Header field \"");
        for (size_t k = 0; k < name->len; k++) {
          char c = name->data[k];
          scr_jb_putc(&b, c >= 'A' && c <= 'Z' ? (char)(c + 32) : c);
        }
        scr_jb_puts(&b, "\" must only have a single value");
        ScrStr *msg = scr_jb_finish(&b);
        scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len,
                                 "ERR_HTTP2_HEADER_SINGLE_VALUE");
        scr_str_release(msg);
        ok = false;
      } else {
        singles[nsingle++] = scr_str_retain(name);
      }
    }
    bool valid = true;
    /* Node lowercases every key before any check, so the messages below
     * carry the lowercased field name. A pseudo-header is validated first
     * (processHeader's ':' branch): only the fields the specification
     * defines may appear. An empty name is dropped at encoding, as Node
     * drops it; any other name must be an HTTP token. */
    if (!ok) {
      valid = false;
    } else if (name->len > 0 && name->data[0] == ':' && !scr_h2_pseudo_allowed(name)) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_putc(&b, '"');
      for (size_t k = 0; k < name->len; k++) {
        char c = name->data[k];
        scr_jb_putc(&b, c >= 'A' && c <= 'Z' ? (char)(c + 32) : c);
      }
      scr_jb_puts(&b, "\" is an invalid pseudoheader or is used incorrectly");
      ScrStr *msg = scr_jb_finish(&b);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len,
                               "ERR_HTTP2_INVALID_PSEUDOHEADER");
      scr_str_release(msg);
      valid = false;
    } else if (name->len > 0 && name->data[0] != ':' && !scr_http_header_name_is_token(name)) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "Header name must be a valid HTTP token [\"");
      for (size_t k = 0; k < name->len; k++) {
        char c = name->data[k];
        scr_jb_putc(&b, c >= 'A' && c <= 'Z' ? (char)(c + 32) : c);
      }
      scr_jb_puts(&b, "\"]");
      ScrStr *msg = scr_jb_finish(&b);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_HTTP_TOKEN");
      scr_str_release(msg);
      valid = false;
    } else if (name->len > 0 && name->data[0] != ':' && scr_h2_field_illegal(name, value)) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "HTTP/1 Connection specific headers are forbidden: \"");
      for (size_t k = 0; k < name->len; k++) {
        char c = name->data[k];
        scr_jb_putc(&b, c >= 'A' && c <= 'Z' ? (char)(c + 32) : c);
      }
      scr_jb_puts(&b, "\"");
      ScrStr *msg = scr_jb_finish(&b);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len,
                               "ERR_HTTP2_INVALID_CONNECTION_HEADERS");
      scr_str_release(msg);
      valid = false;
    }
    scr_str_release(name);
    scr_str_release(value);
    if (!valid) ok = false;
  }
  for (size_t k = 0; k < nsingle; k++) scr_str_release(singles[k]);
  free(singles);
  return ok;
}

/* The implicit date header's text, +1 (the statCheck header record carries
 * the same auto date Node puts there before the check runs). */
static ScrStr *scr_h2_date_str(void) {
  char date[40];
  time_t now = time(NULL);
  struct tm g;
#ifdef _WIN32
  gmtime_s(&g, &now);
#else
  gmtime_r(&now, &g);
#endif
  size_t n = strftime(date, sizeof date, "%a, %d %b %Y %H:%M:%S GMT", &g);
  return scr_str_new(date, n);
}

/* The implicit date header (Node's auto date on respond). */
static void scr_h2_encode_date(ScrH2Buf *b, const ScrH2Sensitive *set) {
  char date[40];
  time_t now = time(NULL);
  struct tm g;
#ifdef _WIN32
  gmtime_s(&g, &now);
#else
  gmtime_r(&now, &g);
#endif
  size_t n = strftime(date, sizeof date, "%a, %d %b %Y %H:%M:%S GMT", &g);
  bool never = scr_h2_field_never_indexed(set, "date", 4, n);
  scr_h2_hpack_encode_ex(b, "date", 4, date, n, never);
}

/* The pseudo-header value in `pairs`, +1 (NULL when absent). */
static ScrStr *scr_h2_pairs_pseudo(ScrArr *pairs, const char *name) {
  if (!pairs) return NULL;
  size_t want = strlen(name);
  size_t n = (size_t)scr_arr_len(pairs);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = scr_arr_get_ref(pairs, (double)i);
    bool hit = nm->len == want && memcmp(nm->data, name, want) == 0;
    scr_str_release(nm);
    if (hit) return scr_arr_get_ref(pairs, (double)(i + 1));
  }
  return NULL;
}

/* ── stream API (respond / write / end / close / destroy / events) ───── */

void scr_http2_stream_respond(ScrH2Stream *st, ScrArr *pairs /*borrowed, nullable*/,
                               ScrArr *sensitive,
                               bool sensitive_given, bool end_stream) {
  scr_http2_stream_respond_wait(st, pairs, sensitive, sensitive_given, end_stream, false);
}

void scr_http2_stream_respond_wait(ScrH2Stream *st, ScrArr *pairs /*borrowed, nullable*/,
                                    ScrArr *sensitive,
                                    bool sensitive_given, bool end_stream, bool wait_trailers) {
  ScrH2Session *s = st->sess;
  if (st->destroyed || st->respond_sent || !scr_h2_sock_alive(s)) return;
  if (!scr_h2_regular_names_valid(pairs)) return; /* nothing sent: respond() may be called again */
  {
    int status_code = scr_h2_pairs_status(pairs);
    ScrDyn *dom = scr_h2_pairs_to_dom(pairs, status_code >= 0 ? status_code : 200);
    if (!scr_h2_dom_set_sensitive(dom, sensitive, sensitive_given)) {
      scr_dyn_release(dom);
      return;
    }
    st->respond_sent = true;
    st->want_trailers = wait_trailers;
    if (st->sent_headers_dom != NULL) scr_dyn_release(st->sent_headers_dom);
    ScrStr *own_date = scr_h2_pairs_pseudo(pairs, "date");
    if (own_date == NULL) {
      char date[64];
      size_t date_len = scr_h2_date_text(date, sizeof date);
      ScrStr *date_str = scr_str_new(date, date_len);
      scr_dyn_obj_set(dom, "date", 4, scr_dyn_new_str(date_str));
      scr_str_release(date_str);
    } else {
      scr_str_release(own_date);
    }
    st->sent_headers_dom = dom;
  }
  ScrH2Buf block = {0};
  ScrH2Sensitive names;
  scr_h2_sensitive_init(&names, sensitive);
  ScrStr *status = scr_h2_pairs_pseudo(pairs, ":status");
  {
    const char *text = status ? status->data : "200";
    size_t text_len = status ? status->len : 3;
    bool never = scr_h2_field_never_indexed(&names, ":status", 7, text_len);
    scr_h2_hpack_encode_ex(&block, ":status", 7, text, text_len, never);
  }
  if (status) scr_str_release(status);
  scr_h2_encode_regulars(&block, pairs, &names);
  /* Node's auto date header (last unless the caller provided one) */
  ScrStr *own_date = scr_h2_pairs_pseudo(pairs, "date");
  if (own_date) {
    scr_str_release(own_date);
  } else {
    scr_h2_encode_date(&block, &names);
  }
  scr_h2_sensitive_free(&names);
  /* A response that waits for trailers sends its HEADERS without
   * END_STREAM even when the caller asked to end: the trailer block ends
   * it after 'wantTrailers'. */
  bool close_here = end_stream && !wait_trailers;
  scr_h2_stream_touch_timeout(st);
  scr_h2_send_headers(s, st->id, &block, close_here);
  free(block.data);
  /* Node publishes the server's finish once respond() submitted the
   * response HEADERS (the flags are its stream-state bits at that point). */
  if (st->sent_headers_dom != NULL) {
    scr_h2_dc_publish_finish(SCR_H2_DC_SERVER_FINISH, st, st->sent_headers_dom,
                             scr_h2_dc_server_flags(st));
  }
  if (close_here) {
    scr_h2_stream_mark_local_closed(st);
    scr_h2_stream_both_closed(st);
  } else if (wait_trailers && end_stream) {
    st->want_end = true;
    scr_h2_stream_flush(st);
  }
}

/* The :status pseudo value of a header pairs array, as Node coerces it
 * (`headers[":status"] |= 0`): -1 when absent. A string value parses its
 * leading digits (the buffer is not NUL-terminated, so no strtol). */
static ScrDyn *scr_h2_pairs_to_dom(ScrArr *pairs /*borrowed, nullable*/, double status);

static int scr_h2_pairs_status(ScrArr *pairs /*borrowed*/) {
  ScrStr *v = scr_h2_pairs_pseudo(pairs, ":status");
  if (v == NULL) return -1;
  int status = 0;
  for (size_t k = 0; k < v->len; k++) {
    char c = v->data[k];
    if (c < '0' || c > '9') break;
    status = status * 10 + (c - '0');
    if (status > 100000) break;
  }
  scr_str_release(v);
  return status;
}

/* Node's pseudo-header checks for an outgoing block: only `:status` is
 * allowed, and it must be a 1xx other than 101. Returns false with the
 * exception pending. */
static bool scr_h2_info_names_valid(ScrArr *pairs /*borrowed, nullable*/) {
  size_t n = pairs ? (size_t)scr_arr_len(pairs) : 0;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = scr_arr_get_ref(pairs, (double)i);
    bool is_status = name->len == 7 && memcmp(name->data, ":status", 7) == 0;
    if (name->len > 0 && name->data[0] == ':' && !is_status) {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "\"");
      for (size_t k = 0; k < name->len; k++) scr_jb_putc(&b, name->data[k]);
      scr_jb_puts(&b, "\" is an invalid pseudoheader or is used incorrectly");
      ScrStr *msg = scr_jb_finish(&b);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_HTTP2_INVALID_PSEUDOHEADER");
      scr_str_release(msg);
      scr_str_release(name);
      return false;
    }
    scr_str_release(name);
  }
  int status = scr_h2_pairs_status(pairs);
  if (status >= 0) {
    char recv[32], msg[96];
    if (status == 101) {
      static const char text[] = "HTTP status code 101 (Switching Protocols) is forbidden in HTTP/2";
      scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_STATUS_101");
      return false;
    }
    if (status < 100 || status >= 200) {
      snprintf(recv, sizeof recv, "%d", status);
      int len = snprintf(msg, sizeof msg, "Invalid informational status code: %s", recv);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_HTTP2_INVALID_INFO_STATUS");
      return false;
    }
  }
  return scr_h2_regular_names_valid(pairs);
}

/* Http2Stream.additionalHeaders: an informational HEADERS block before the
 * response starts (the compat response's writeContinue/writeEarlyHints/
 * writeInformation ride it). */
void scr_http2_stream_additional_headers(ScrH2Stream *st, ScrArr *pairs,
                                         ScrArr *sensitive,
                                         bool sensitive_given) {
  if (st->destroyed || st->close_queued || scr_h2_stream_local_closed(st)) {
    static const char text[] = "The stream has been destroyed";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_INVALID_STREAM");
    return;
  }
  if (st->respond_sent) {
    static const char text[] = "Cannot specify additional headers after response initiated";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1,
                             "ERR_HTTP2_HEADERS_AFTER_RESPOND");
    return;
  }
  if (!scr_h2_info_names_valid(pairs)) return;
  int status = scr_h2_pairs_status(pairs);
  {
    ScrDyn *info = scr_h2_pairs_to_dom(pairs, status >= 0 ? status : 0);
    if (!scr_h2_dom_set_sensitive(info, sensitive, sensitive_given)) {
      scr_dyn_release(info);
      return;
    }
    if (st->sent_info_dom == NULL) st->sent_info_dom = scr_dyn_new_arr();
    scr_dyn_arr_push(st->sent_info_dom, info);
  }
  ScrH2Buf block = {0};
  ScrH2Sensitive names;
  scr_h2_sensitive_init(&names, sensitive);
  if (status >= 0) {
    char stbuf[16];
    int stn = snprintf(stbuf, sizeof stbuf, "%d", status);
    bool never = scr_h2_field_never_indexed(&names, ":status", 7, (size_t)stn);
    scr_h2_hpack_encode_ex(&block, ":status", 7, stbuf, (size_t)stn, never);
  }
  scr_h2_encode_regulars(&block, pairs, &names);
  scr_h2_sensitive_free(&names);
  scr_h2_stream_touch_timeout(st);
  scr_h2_send_headers(st->sess, st->id, &block, false);
  free(block.data);
}

/* Http2Stream.sendTrailers: the trailer block ends the stream. */
void scr_http2_stream_send_trailers(ScrH2Stream *st, ScrArr *pairs,
                                    ScrArr *sensitive,
                                    bool sensitive_given) {
  /* Node's order: an explicitly destroyed stream answers first, then a
   * block that already went out (the send itself closes the stream, so the
   * closed state must not shadow it). */
  if (st->destroyed || st->api_destroyed) {
    static const char text[] = "The stream has been destroyed";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_INVALID_STREAM");
    return;
  }
  if (st->sent_trailers) {
    static const char text[] = "Trailing headers have already been sent";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1,
                             "ERR_HTTP2_TRAILERS_ALREADY_SENT");
    return;
  }
  if (st->destroyed || st->close_queued || scr_h2_stream_local_closed(st)) {
    static const char text[] = "The stream has been destroyed";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_INVALID_STREAM");
    return;
  }
  if (!st->trailers_ready) {
    static const char text[] =
        "Trailing headers cannot be sent until after the wantTrailers event is emitted";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1,
                             "ERR_HTTP2_TRAILERS_NOT_READY");
    return;
  }
  /* no pseudo-header may appear in a trailer block */
  size_t n = pairs ? (size_t)scr_arr_len(pairs) : 0;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = scr_arr_get_ref(pairs, (double)i);
    if (name->len > 0 && name->data[0] == ':') {
      ScrJsonBuf b;
      scr_jb_init(&b);
      scr_jb_puts(&b, "\"");
      for (size_t k = 0; k < name->len; k++) scr_jb_putc(&b, name->data[k]);
      scr_jb_puts(&b, "\" is an invalid pseudoheader or is used incorrectly");
      ScrStr *msg = scr_jb_finish(&b);
      scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len,
                               "ERR_HTTP2_INVALID_PSEUDOHEADER");
      scr_str_release(msg);
      scr_str_release(name);
      return;
    }
    scr_str_release(name);
  }
  if (!scr_h2_regular_names_valid(pairs)) return;
  scr_h2_stream_touch_timeout(st);
  scr_h2_send_trailers_block(st, pairs, sensitive, sensitive_given);
}

void scr_http2_stream_write_str(ScrH2Stream *st, ScrStr *data /*borrowed*/) {
  bool live = !st->destroyed && !st->want_end && !scr_h2_stream_local_closed(st);
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_h2_stream_send(st, bytes, data->len);
  scr_str_utf8_end(owned);
  /* the chunk goes out as dispatched: the diagnostics channel reports it
   * with the caller's own value (a string, utf8 by default) */
  if (live) scr_h2_dc_write(st, scr_dyn_new_str(data), "utf8", 4);
}

void scr_http2_stream_write_bytes(ScrH2Stream *st, ScrBytes *data /*borrowed*/) {
  bool live = !st->destroyed && !st->want_end && !scr_h2_stream_local_closed(st);
  SCR_BYTES_SNAPSHOT(data);
  scr_h2_stream_send(st, (const char *)data->data, (size_t)(data->len * scr_bytes_elem_size(data->elem)));
  if (live) scr_h2_dc_write(st, scr_dyn_new_buffer(data), "buffer", 6);
}

void scr_http2_stream_end(ScrH2Stream *st) {
  if (st->destroyed || st->want_end || scr_h2_stream_local_closed(st)) return;
  st->want_end = true;
  scr_h2_stream_flush(st);
  scr_h2_dc_end(st);
}

void scr_http2_stream_end_str(ScrH2Stream *st, ScrStr *data /*borrowed*/) {
  if (st->destroyed || st->want_end || scr_h2_stream_local_closed(st)) return;
  char *owned;
  const char *bytes = scr_str_utf8(data, &owned);
  scr_h2_stream_wbuf_put(st, bytes, data->len);
  scr_str_utf8_end(owned);
  st->want_end = true;
  scr_h2_stream_flush(st);
  scr_h2_dc_write(st, scr_dyn_new_str(data), "utf8", 4);
  scr_h2_dc_end(st);
}

void scr_http2_stream_end_bytes(ScrH2Stream *st, ScrBytes *data /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(data);
  if (st->destroyed || st->want_end || scr_h2_stream_local_closed(st)) return;
  scr_h2_stream_wbuf_put(st, data->data, (size_t)(data->len * scr_bytes_elem_size(data->elem)));
  st->want_end = true;
  scr_h2_stream_flush(st);
  scr_h2_dc_write(st, scr_dyn_new_buffer(data), "buffer", 6);
  scr_h2_dc_end(st);
}


/* A positioned read that leaves the descriptor's position alone, as Node's
 * fs.read with an explicit position does. */
static int scr_h2_pread_at(int fd, char *buf, size_t n, scr_h2_file_off off) {
#ifdef _WIN32
  scr_h2_file_off save = _lseeki64(fd, 0, SEEK_CUR);
  if (save < 0) return -1;
  if (_lseeki64(fd, off, SEEK_SET) < 0) {
    int e = errno;
    _lseeki64(fd, save, SEEK_SET);
    errno = e;
    return -1;
  }
  int r = _read(fd, buf, (unsigned)n);
  int e = errno;
  _lseeki64(fd, save, SEEK_SET);
  errno = e;
  return r;
#else
  return (int)pread(fd, buf, n, (off_t)off);
#endif
}

static const char *scr_h2_errno_name(int e) {
  switch (e) {
  case ENOENT: return "ENOENT";
  case EACCES: return "EACCES";
  case EISDIR: return "EISDIR";
  case EBADF: return "EBADF";
  case EMFILE: return "EMFILE";
  case ENFILE: return "ENFILE";
  case ENOMEM: return "ENOMEM";
  case ELOOP: return "ELOOP";
  case ENAMETOOLONG: return "ENAMETOOLONG";
  default: return "EIO";
  }
}

/* Node reports a failed respondWithFile/respondWithFD open/read as the raw
 * fs error on the stream, then resets it with NGHTTP2_INTERNAL_ERROR. */
/* Node's ErrnoException message for a failed file open/stat ("ENOENT: no
 * such file or directory, open '<path>'"), +1; `code` comes back borrowed. */
static ScrStr *scr_h2_file_error_message(int err, const char *action, const char *path,
                                          size_t pathlen, const char **code) {
  const char *name = scr_h2_errno_name(err);
  const char *text = strerror(err);
  char lower[160];
  size_t i = 0;
  for (; text != NULL && text[i] != '\0' && i + 1 < sizeof lower; i++)
    lower[i] = i == 0 ? (char)(text[0] >= 'A' && text[0] <= 'Z' ? text[0] + 32 : text[0]) : text[i];
  lower[i] = '\0';
  ScrH2Buf msg = {0};
  scr_h2_buf_put(&msg, name, strlen(name));
  scr_h2_buf_put(&msg, ": ", 2);
  scr_h2_buf_put(&msg, lower, i);
  scr_h2_buf_put(&msg, ", ", 2);
  scr_h2_buf_put(&msg, action, strlen(action));
  if (path != NULL) {
    scr_h2_buf_put(&msg, " '", 2);
    scr_h2_buf_put(&msg, path, pathlen);
    scr_h2_buf_put(&msg, "'", 1);
  }
  ScrStr *m = scr_str_new(msg.data, msg.len);
  free(msg.data);
  *code = name;
  return m;
}

/* Node's respondWithFile refusal for a source it will not stream (the
 * code's error on the stream, then the NGHTTP2_INTERNAL_ERROR reset): a
 * directory is ERR_HTTP2_SEND_FILE, and any other non-regular source with
 * an offset or length is ERR_HTTP2_SEND_FILE_NOSEEK, each with Node's own
 * message. Every other type streams; a FIFO's non-blocking open and path
 * watch keep the loop off the writer. */
static void scr_h2_stream_fail_send_file(ScrH2Stream *st, const char *message, const char *code) {
  ScrStr *m = scr_str_new(message, strlen(message));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_error_set_code(e, code);
  scr_h2_dc_publish_error_value(st, e);
  scr_h2_err_override = e;
  scr_net_fire_err_this(&st->err_ls, m, st, SCR_DYNH_H2_STREAM);
  scr_h2_err_override = NULL;
  scr_error_release(e);
  scr_str_release(m);
  st->suppress_rst_error = true;
  scr_h2_stream_reset(st, 2 /* NGHTTP2_INTERNAL_ERROR */);
}

static void scr_h2_stream_fail_file(ScrH2Stream *st, int err, const char *action,
                                    const char *path, size_t pathlen) {
  const char *name = NULL;
  ScrStr *m = scr_h2_file_error_message(err, action, path, pathlen, &name);
  ScrError *e = scr_error_from_event_message(m);
  scr_error_set_code(e, name);
  /* This path reports its own error, and the reset it submits afterwards
   * suppresses the shared error path: the channel publish belongs here,
   * where Node's destroy would emit it, ahead of the listeners. */
  scr_h2_dc_publish_error_value(st, e);
  scr_h2_err_override = e;
  scr_net_fire_err_this(&st->err_ls, m, st, SCR_DYNH_H2_STREAM);
  scr_h2_err_override = NULL;
  scr_error_release(e);
  scr_str_release(m);
  st->suppress_rst_error = true;
  scr_h2_stream_reset(st, 2 /* NGHTTP2_INTERNAL_ERROR */);
}

static void scr_h2_respond_with_content(ScrH2Stream *st, ScrArr *pairs,
                                         ScrArr *sensitive,
                                         bool sensitive_given, const char *data, size_t len,
                                         bool wait_trailers) {
  if (wait_trailers) {
    scr_http2_stream_respond_wait(st, pairs, sensitive, sensitive_given, false, true);
    if (len > 0) scr_h2_stream_send(st, data, len);
    scr_http2_stream_end(st);
    return;
  }
  if (len == 0) {
    scr_http2_stream_respond_wait(st, pairs, sensitive, sensitive_given, true, false);
    return;
  }
  scr_http2_stream_respond_wait(st, pairs, sensitive, sensitive_given, false, false);
  scr_h2_stream_send(st, data, len);
  scr_http2_stream_end(st);
}

static void scr_h2_fifo_wait_cancel(ScrH2Stream *st);

static void scr_h2_file_close(ScrH2Stream *st) {
  /* A wait job may still poll these numbers: it closes them in its destroy,
   * after the worker has stopped, so they are never closed under it. */
  scr_h2_fifo_wait_cancel(st);
  if (st->file_retry_handle > 0) {
    scr_clear_interval(st->file_retry_handle);
    st->file_retry_handle = 0;
  }
  if (st->file_fd >= 0) {
    if (st->file_owns_fd) {
#ifdef _WIN32
      _close(st->file_fd);
#else
      close(st->file_fd);
#endif
    }
    st->file_fd = -1;
  }
  free(st->fifo_path);
  st->fifo_path = NULL;
  st->file_done = true;
  st->file_remaining = 0;
}

/* Feed the peer's windows from the descriptor source. False when this pass
 * stopped (window exhausted, or the stream reset); true when there is
 * nothing more to do now. */
static void scr_h2_close_fd(int fd);

#if !defined(_WIN32)
/* A FIFO with no writer yet: Node's blocking open/read waits off the loop.
 * The wait runs on the shared work queue for at most one 100 ms poll and
 * never blocks in a syscall that cannot be interrupted; an inotify watch
 * catches a writer that opens and closes between polls (kernel-queued
 * events), so a zero read after a writer lived is EOF. `after` re-runs the
 * pump, which reads the bytes and ends the source; the stream keeps owning
 * the descriptors until the job is destroyed. */
typedef struct ScrH2FifoWait {
  ScrH2Stream *st; /* +1 */
  int fd;          /* borrowed while the job lives; a private dup for a borrowed source */
  int ino_fd;      /* borrowed likewise, 0 when unavailable */
  bool fd_owned_by_wait; /* the wait opened or duplicated fd and closes it */
  int close_fd;    /* a cancelled stream hands its descriptor over here */
  int close_ino;
  _Atomic int cancel;
  int saw_writer;
} ScrH2FifoWait;

static int scr_h2_fifo_wait_inflight = 0; /* main thread: one wait at a time */

static void scr_h2_fifo_wait_work(void *p) {
  ScrH2FifoWait *w = p;
  if (atomic_load_explicit(&w->cancel, memory_order_relaxed)) return;
  struct pollfd pfds[2];
  nfds_t n = 0;
  if (w->ino_fd > 2) {
    pfds[n].fd = w->ino_fd;
    pfds[n].events = POLLIN;
    pfds[n].revents = 0;
    n++;
  }
  if (w->fd >= 0) {
    pfds[n].fd = w->fd;
    pfds[n].events = POLLIN;
    pfds[n].revents = 0;
    n++;
  }
  if (n == 0) return;
  if (w->ino_fd > 2) {
    if (poll(pfds, n, 100) <= 0) return;
    if (pfds[0].revents & POLLIN) {
#if defined(__linux__)
      char evbuf[4096];
      ssize_t got;
      while ((got = read(w->ino_fd, evbuf, sizeof evbuf)) > 0) {
        for (char *q = evbuf; q < evbuf + got;) {
          struct inotify_event *ev = (struct inotify_event *)(void *)q;
          if (ev->mask & (IN_OPEN | IN_CLOSE_WRITE | IN_CLOSE_NOWRITE)) w->saw_writer = 1;
          q += sizeof *ev + ev->len;
        }
      }
#endif
    }
    return;
  }
  (void)poll(pfds, n, 100);
}

static void scr_h2_fifo_wait_after(void *p) {
  ScrH2FifoWait *w = p;
  scr_h2_fifo_wait_inflight = 0;
  ScrH2Stream *st = w->st;
  if (st == NULL) return;
  if (st->fifo_wait == w) st->fifo_wait = NULL;
  if (atomic_load_explicit(&w->cancel, memory_order_relaxed)) return;
  if (w->saw_writer) st->file_saw_writer = true;
  if (st->destroyed || st->close_queued) return;
  if (scr_h2_file_pump(st)) scr_h2_stream_flush(st);
}

static void scr_h2_fifo_wait_destroy(void *p) {
  ScrH2FifoWait *w = p;
  if (w->fd_owned_by_wait && w->fd >= 0) scr_h2_close_fd(w->fd);
  if (w->close_fd >= 0) scr_h2_close_fd(w->close_fd);
  if (w->close_ino > 2) scr_h2_close_fd(w->close_ino);
  if (w->st != NULL) scr_http2_stream_release(w->st);
  free(w);
}

/* Install (or reuse) the path watch that records a writer connecting: it
 * must cover the moment the read side opens, because a writer that comes and
 * goes before the first wait is otherwise invisible — a FIFO no writer ever
 * opened and one whose writer left look identical to poll(). A writer can
 * only connect after this side opened, so watching first closes the race. */
static void scr_h2_fifo_watch_path(ScrH2Stream *st, const char *path) {
#if defined(__linux__)
  if (st->fifo_ino_fd > 2) return;
  int ino = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
  if (ino > 2) {
    if (inotify_add_watch(ino, path, IN_OPEN | IN_CLOSE_WRITE | IN_CLOSE_NOWRITE) >= 0)
      st->fifo_ino_fd = ino;
    else
      scr_h2_close_fd(ino);
  }
#else
  (void)st;
  (void)path;
#endif
}

/* The watch went on before this side opened, so the queue now holds our own
 * IN_OPEN — and a writer's, if one connected in that instant (the writer that
 * woke on our open). Remove ours by counting: one IN_OPEN is this side, any
 * beyond it (or any close, which a reader never produces yet) is a writer. A
 * descriptor source was opened by the program before the watch existed, so
 * any IN_OPEN seen there is a writer's. */
static void scr_h2_fifo_watch_drained(ScrH2Stream *st, bool we_opened) {
#if defined(__linux__)
  if (st->fifo_ino_fd <= 2) return;
  char evbuf[4096];
  int opens = 0;
  bool close_seen = false;
  ssize_t got;
  while ((got = read(st->fifo_ino_fd, evbuf, sizeof evbuf)) > 0) {
    for (char *q = evbuf; q < evbuf + got;) {
      struct inotify_event *ev = (struct inotify_event *)(void *)q;
      if (ev->mask & IN_OPEN) opens++;
      if (ev->mask & (IN_CLOSE_WRITE | IN_CLOSE_NOWRITE)) close_seen = true;
      q += sizeof *ev + ev->len;
    }
  }
  if (close_seen || (we_opened ? opens > 1 : opens > 0)) st->file_saw_writer = true;
#else
  (void)st;
  (void)we_opened;
#endif
}

static bool scr_h2_fifo_wait_start(ScrH2Stream *st) {
  if (st->fifo_wait != NULL || scr_h2_fifo_wait_inflight != 0) return false;
  ScrH2FifoWait *w = calloc(1, sizeof *w);
  if (!w) scr_h2_oom();
  w->fd = st->file_fd;
  /* The descriptor form borrows the caller's fd: poll a private duplicate so
   * a cancelled or settled stream never leaves the worker on a descriptor
   * the program can close and reuse. The duplicate is close-on-exec like the
   * descriptors this unit opens, so a child spawned during the wait does not
   * inherit a readable copy of a source the program closed on exec. */
  if (!st->file_owns_fd && w->fd >= 0) {
#ifdef F_DUPFD_CLOEXEC
    int copy = fcntl(w->fd, F_DUPFD_CLOEXEC, 0);
#else
    int copy = dup(w->fd);
    if (copy >= 0) fcntl(copy, F_SETFD, FD_CLOEXEC);
#endif
    if (copy >= 0) {
      w->fd = copy;
      w->fd_owned_by_wait = true;
    }
  }
  w->close_fd = -1;
  w->close_ino = -1;
  if (st->fifo_path != NULL && st->fifo_ino_fd <= 2) {
#if defined(__linux__)
    int ino = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
    if (ino > 2) {
      if (inotify_add_watch(ino, st->fifo_path, IN_OPEN | IN_CLOSE_WRITE | IN_CLOSE_NOWRITE) >= 0)
        st->fifo_ino_fd = ino;
      else
        scr_h2_close_fd(ino);
    }
#endif
  }
  w->ino_fd = st->fifo_ino_fd;
  w->st = scr_http2_stream_retain(st);
  st->fifo_wait = w;
  scr_h2_fifo_wait_inflight = 1;
  scr_work_submit(w, scr_h2_fifo_wait_work, scr_h2_fifo_wait_after, scr_h2_fifo_wait_destroy);
  return true;
}

static void scr_h2_fifo_wait_cancel(ScrH2Stream *st) {
  ScrH2FifoWait *w = st->fifo_wait;
  if (w == NULL) {
    /* No wait outstanding (a completed source, an error): the watch
     * descriptor still belongs to the stream and closes here. */
    if (st->fifo_ino_fd > 2) {
      scr_h2_close_fd(st->fifo_ino_fd);
      st->fifo_ino_fd = 0;
    }
    return;
  }
  atomic_store_explicit(&w->cancel, 1, memory_order_relaxed);
  /* Only a descriptor the stream opened is handed to the job's destroy. The
   * descriptor form's fd belongs to the caller: the job polls its own
   * duplicate, and file_close leaves the borrowed number alone. */
  if (st->file_fd >= 0 && st->file_owns_fd) {
    w->close_fd = st->file_fd;
    st->file_fd = -1;
  }
  if (st->fifo_ino_fd > 2) {
    w->close_ino = st->fifo_ino_fd;
    st->fifo_ino_fd = 0;
  }
}
#else
static bool scr_h2_fifo_wait_start(ScrH2Stream *st) {
  (void)st;
  return false;
}
static void scr_h2_fifo_wait_cancel(ScrH2Stream *st) { (void)st; }
#endif

static int scr_h2_file_nonblock(ScrH2Stream *st) {
#if defined(_WIN32)
  (void)st;
  return -1;
#else
  if (!st->file_eof_mode || st->file_owns_fd) return -1;
  int flags = fcntl(st->file_fd, F_GETFL);
  if (flags < 0 || (flags & O_NONBLOCK) != 0) return -1;
  if (fcntl(st->file_fd, F_SETFL, flags | O_NONBLOCK) < 0) return -1;
  return flags;
#endif
}

static void scr_h2_file_restore_flags(int fd, int flags) {
#if defined(_WIN32)
  (void)fd;
  (void)flags;
#else
  if (fd >= 0 && flags >= 0) (void)fcntl(fd, F_SETFL, flags);
#endif
}

static bool scr_h2_file_pump_pass(ScrH2Stream *st) {
  ScrH2Session *s = st->sess;
  size_t max_frame = s->peer_max_frame ? s->peer_max_frame : SCR_H2_DEFAULT_MAX_FRAME;
  while (st->file_remaining > 0 && !st->destroyed) {
    if (s->sock != NULL && scr_net_sock_writable_length(s->sock) >= SCR_H2_FILE_BACKLOG_BYTES) {
      /* a parked retry is not activity: the stream's idle deadline keeps
       * counting from the last bytes actually sent (Node times a stalled
       * transfer out), so the period retries must not refresh it. */
      scr_h2_file_schedule_retry(st);
      return false;
    }
    int64_t window = st->send_window < s->send_window ? st->send_window : s->send_window;
    if (window <= 0) return false;
    if (st->file_eof_mode) {
      /* A source with no length streams until it ends. A non-blocking read
       * that returns 0 before any byte arrived means no writer has produced
       * one yet (Node's open/read wait off the loop); the pump parks like a
       * window-blocked body and retries instead of ending the response. */
      size_t chunk = (size_t)window;
      if (chunk > max_frame) chunk = max_frame;
      if ((scr_h2_file_off)chunk > st->file_remaining) chunk = (size_t)st->file_remaining;
#ifndef _WIN32
      /* Readiness before the read: a borrowed descriptor can be blocking
       * (respondWithFD's caller opened the FIFO), and a read with no data
       * would park the event loop. Polling reports readiness without
       * changing a shared descriptor's status flags; with no data the pump
       * parks like a window-blocked body. */
      struct pollfd ready_pfd;
      ready_pfd.fd = st->file_fd;
      ready_pfd.events = POLLIN;
      ready_pfd.revents = 0;
      if (poll(&ready_pfd, 1, 0) == 0) {
        if (st->file_is_fifo && scr_h2_fifo_wait_start(st)) return false;
        scr_h2_file_schedule_retry(st);
        return false;
      }
#endif
      char *buf = malloc(chunk);
      if (!buf) scr_h2_oom();
#ifndef _WIN32
      ssize_t got = read(st->file_fd, buf, chunk);
#else
      int got = _read(st->file_fd, buf, (unsigned)chunk);
#endif
      if (got < 0) {
        int err = errno;
        free(buf);
#ifndef _WIN32
        if (err == EAGAIN || err == EWOULDBLOCK || err == EINTR) {
          scr_h2_file_schedule_retry(st);
          return false;
        }
#endif
        scr_h2_file_close(st);
        scr_http2_stream_close(st, 2 /* NGHTTP2_INTERNAL_ERROR */, NULL);
        return false;
      }
      if (got == 0) {
        free(buf);
        /* With no writer a FIFO reads as ended, and one whose writer closed
         * without writing reads the same; Node's blocking open/read only
         * reaches the second. poll tells them apart: a connected writer
         * clears POLLHUP, and a closed one sets it again. Any other
         * lengthless source (/dev/null, a device) ends at its first zero
         * read, as Node's stream does. */
        bool ends = true;
        if (st->file_is_fifo) {
#ifndef _WIN32
          struct pollfd pfd;
          pfd.fd = st->file_fd;
          pfd.events = POLLIN;
          pfd.revents = 0;
          int pr = poll(&pfd, 1, 0);
          if (pr > 0 && (pfd.revents & POLLHUP) == 0) {
            st->file_saw_writer = true; /* a writer is connected */
            ends = false;
          } else {
            /* A writer that already came and went leaves POLLHUP behind like
             * a FIFO no writer ever opened; the bytes it delivered are what
             * tell the two apart. */
            ends = st->file_saw_writer || st->file_got_data;
          }
#endif
        }
        if (!ends) {
          /* Wait for the writer off the loop: one bounded poll per job, and
           * the loop retry stays as the fallback when a job cannot start. */
          if (scr_h2_fifo_wait_start(st)) return false;
          scr_h2_file_schedule_retry(st);
          return false;
        }
        st->file_remaining = 0;
        break;
      }
      st->file_got_data = true;
      scr_h2_send_frame(s, SCR_H2_F_DATA, 0, st->id, buf, (size_t)got);
      scr_h2_stream_touch_timeout(st);
      free(buf);
      if ((scr_h2_file_off)got >= st->file_remaining) st->file_remaining = 0;
      else st->file_remaining -= got;
      st->send_window -= got;
      s->send_window -= got;
      continue;
    }
    size_t chunk = (size_t)window;
    if (chunk > max_frame) chunk = max_frame;
    if ((scr_h2_file_off)chunk > st->file_remaining) chunk = (size_t)st->file_remaining;
    char *buf = malloc(chunk);
    if (!buf) scr_h2_oom();
    int n = scr_h2_pread_at(st->file_fd, buf, chunk, st->file_off);
    if (n < 0) {
      free(buf);
      /* A descriptor read failure resets the stream mid-body, Node's
       * stream.close(NGHTTP2_INTERNAL_ERROR) after the headers. */
      scr_h2_file_close(st);
      scr_h2_stream_reset(st, 2 /* NGHTTP2_INTERNAL_ERROR */);
      return false;
    }
    if (n == 0) {
      /* The file shrank under the stat: EOF ends the body, as Node's file
       * pipe ends the stream at EOF rather than waiting for the stat's
       * length. */
      free(buf);
      st->file_remaining = 0;
      break;
    }
    scr_h2_send_frame(s, SCR_H2_F_DATA, 0, st->id, buf, (size_t)n);
    scr_h2_stream_touch_timeout(st);
    free(buf);
    st->file_off += n;
    st->file_remaining -= n;
    st->send_window -= n;
    s->send_window -= n;
  }
  if (st->file_remaining <= 0) {
    scr_h2_file_close(st);
    /* the body is complete: END_STREAM rides an empty DATA frame, or the
     * trailer block when the response waits for one */
    st->want_end = true;
  }
  return true;
}

static bool scr_h2_file_pump(ScrH2Stream *st) {
  if (st->file_fd < 0 || st->file_done) return true;
  int fd = st->file_fd;
  int flags = scr_h2_file_nonblock(st);
  bool done = scr_h2_file_pump_pass(st);
  scr_h2_file_restore_flags(fd, flags);
  return done;
}

/* respondWithFile/respondWithFD open, stat and read on a turn of their
 * own (Node's fs callbacks), so a stream 'error' listener registered right
 * after the call hears a missing file instead of the process exiting. */
typedef struct ScrH2FileCall {
  size_t rc;
  ScrH2Stream *st;    /* +1 */
  ScrStr *path;       /* +1; NULL for the descriptor form */
  ScrArr *pairs;      /* +1 */
  ScrArr *sensitive;
  bool sensitive_given;
  int fd;             /* the descriptor form's fd */
  double offset, length;
  /* whether the options spelled offset/length at all: Node refuses a
   * non-regular source on presence, whatever the value (-1 and NaN too) */
  bool has_offset, has_length;
  bool wait_trailers;
  ScrDyn *check;      /* +1; the statCheck callable, nullable */
  ScrDyn *on_error;   /* +1; the onError callback, nullable */
} ScrH2FileCall;

static void *scr_h2_file_call_retain(void *p) {
  ScrH2FileCall *c = p;
  c->rc++;
  return c;
}

static void scr_h2_file_call_release(void *p) {
  ScrH2FileCall *c = p;
  if (--c->rc > 0) return;
  scr_http2_stream_release(c->st);
  scr_str_release(c->path);
  scr_arr_release(c->pairs);
  scr_arr_release(c->sensitive);
  scr_dyn_release(c->check);
  scr_dyn_release(c->on_error);
  free(c);
}

/* The descriptor a runtime-owned response file keeps must not survive an
 * exec: a child spawned between the open and a later fcntl would inherit
 * it, so O_CLOEXEC (POSIX) / _O_NOINHERIT (Windows CRT) is part of the open
 * itself. O_NONBLOCK keeps opening a FIFO from parking the event-loop
 * thread until a writer appears; the path watch retries the open, and a
 * regular file read is unaffected by the flag, so no later clearing is
 * needed. */
static int scr_h2_open_read(const char *path) {
#ifdef _WIN32
  /* _O_NOINHERIT: Node's descriptors are not inherited by spawned children */
  return _open(path, _O_RDONLY | _O_BINARY | _O_NOINHERIT);
#else
  /* Node (libuv) opens files non-inheritable and without blocking the loop:
   * O_CLOEXEC keeps the descriptor out of spawned children, and O_NONBLOCK
   * makes a FIFO with no writer answer EAGAIN instead of parking the event
   * loop inside open() (regular files ignore it; the caller retries). */
#ifdef O_CLOEXEC
  return open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK);
#else
  int fd = open(path, O_RDONLY | O_NONBLOCK);
  /* The libc without O_CLOEXEC: set close-on-exec on the returned
   * descriptor, the window until the fcntl being the best it allows. */
  if (fd >= 0) {
    int flags = fcntl(fd, F_GETFD);
    if (flags >= 0) (void)fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
  }
  return fd;
#endif
#endif
}

static void scr_h2_close_fd(int fd) {
#ifdef _WIN32
  _close(fd);
#else
  close(fd);
#endif
}

/* Node's validatePath: a NUL byte in the path is a catchable TypeError
 * with this message (control bytes echoed as \xNN). */
static void scr_h2_path_nul_error(ScrStr *path) {
  ScrJsonBuf b;
  scr_jb_init(&b);
  scr_jb_puts(&b,
              "The argument 'path' must be a string, Uint8Array, or URL without null bytes. "
              "Received '");
  for (size_t i = 0; i < path->len; i++) {
    unsigned char ch = (unsigned char)path->data[i];
    if (ch >= 0x20 && ch < 0x7f) {
      scr_jb_putc(&b, (char)ch);
    } else {
      char esc[8];
      int n = snprintf(esc, sizeof esc, "\\x%02x", (unsigned)ch);
      scr_jb_puts(&b, esc);
    }
  }
  scr_jb_puts(&b, "'");
  ScrStr *msg = scr_jb_finish(&b);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg->data, msg->len, "ERR_INVALID_ARG_VALUE");
  scr_str_release(msg);
}

static ScrDyn *scr_h2_stat_record(const struct stat *info) {
  ScrDyn *obj = scr_dyn_new_obj();
  scr_dyn_obj_set(obj, "size", 4, scr_dyn_new_num((double)info->st_size));
  scr_dyn_obj_set(obj, "mode", 4, scr_dyn_new_num((double)info->st_mode));
  scr_dyn_obj_set(obj, "dev", 3, scr_dyn_new_num((double)info->st_dev));
  scr_dyn_obj_set(obj, "ino", 3, scr_dyn_new_num((double)info->st_ino));
  scr_dyn_obj_set(obj, "nlink", 5, scr_dyn_new_num((double)info->st_nlink));
  scr_dyn_obj_set(obj, "uid", 3, scr_dyn_new_num((double)info->st_uid));
  scr_dyn_obj_set(obj, "gid", 3, scr_dyn_new_num((double)info->st_gid));
  return obj;
}

/* Whether the pairs array names `name` (ASCII-case-insensitive). */
static bool scr_h2_pairs_has(ScrArr *pairs, const char *name) {
  size_t cl = strlen(name);
  size_t n = pairs != NULL ? (size_t)scr_arr_len(pairs) : 0;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = scr_arr_get_ref(pairs, (double)i);
    bool eq = nm->len == cl;
    for (size_t k = 0; eq && k < cl; k++) {
      char ch = nm->data[k];
      if (ch >= 'A' && ch <= 'Z') ch = (char)(ch + 32);
      eq = ch == name[k];
    }
    scr_str_release(nm);
    if (eq) return true;
  }
  return false;
}

/* Node's onError: the program's callback answers a failure the runtime
 * reports instead of the stream 'error'. `message` and `code` are borrowed
 * and reach the program as the Error Node hands it there. False when none
 * is set. */
static bool scr_h2_file_on_error_value(ScrH2FileCall *c, ScrStr *message /*borrowed*/,
                                        const char *code /*borrowed*/) {
  if (c->on_error == NULL || c->on_error->kind == SCR_DYN_NULL ||
      c->on_error->kind == SCR_DYN_UNDEF) {
    return false;
  }
  ScrError *e = scr_error_from_event_message(message);
  scr_error_set_code(e, code);
  ScrDyn *arg = scr_dyn_from_error(e);
  scr_error_release(e);
  ScrDyn *args[1] = { arg };
  ScrDyn *result = scr_dyn_call(c->on_error, args, 1, "onError");
  scr_dyn_release(result);
  scr_dyn_release(arg);
  scr_dyn_release(c->on_error);
  c->on_error = NULL;
  return true;
}

/* The onError for a failed open/stat: Node's ErrnoException message with the
 * errno name as the code. False when none is set. */
static bool scr_h2_file_on_error(ScrH2FileCall *c, int err, const char *action, const char *path,
                                  size_t pathlen) {
  if (c->on_error == NULL || c->on_error->kind == SCR_DYN_NULL ||
      c->on_error->kind == SCR_DYN_UNDEF) {
    return false;
  }
  const char *code = NULL;
  ScrStr *m = scr_h2_file_error_message(err, action, path, pathlen, &code);
  bool fired = scr_h2_file_on_error_value(c, m, code);
  scr_str_release(m);
  return fired;
}

static void scr_h2_file_call_defer_ms(ScrH2FileCall *c, double ms);

static void scr_h2_file_call_cleanup(ScrH2FileCall *c) {
  scr_h2_file_call_release(c);
}

static void scr_h2_file_call_fire(ScrClosure *cb) {
  ScrH2FileCall *c = scr_box_get_ref(cb->caps[0]); /* +1 */
  ScrH2Stream *st = c->st;
  if (st == NULL || st->destroyed || st->respond_sent || st->close_queued) {
    scr_h2_file_call_cleanup(c);
    return;
  }
  char *owned = NULL;
  const char *cpath = c->path != NULL ? scr_str_utf8(c->path, &owned) : NULL;
  int fd = c->fd;
  bool owns = c->path != NULL;
  if (owns) {
    /* A FIFO's watch goes on before the read side opens: a writer can only
     * connect once this side did, and the watch must be queued by then. */
    struct stat pre;
    if (stat(cpath, &pre) == 0 && S_ISFIFO(pre.st_mode)) {
      if (st->fifo_path == NULL) {
        size_t plen = strlen(cpath);
        st->fifo_path = malloc(plen + 1);
        if (st->fifo_path != NULL) memcpy(st->fifo_path, cpath, plen + 1);
      }
      // The watch helpers are POSIX-only (Windows has no FIFOs); keep the
      // calls behind the same guard as their definitions there.
#ifndef _WIN32
      if (st->fifo_path != NULL) scr_h2_fifo_watch_path(st, st->fifo_path);
#endif
    }
    fd = scr_h2_open_read(cpath);
#ifndef _WIN32
    if (fd >= 0) scr_h2_fifo_watch_drained(st, true);
#endif
    if (fd < 0) {
      int err = errno;
#ifndef _WIN32
      if (err == EAGAIN || err == EWOULDBLOCK) {
        /* a FIFO nobody writes yet: Node's open waits off the loop and the
         * request stays pending — retry from the timer, never in open() */
        scr_str_utf8_end(owned);
        /* the timer's box owns a reference of its own: retain for it before
         * this fire releases the one it took */
        scr_h2_file_call_retain(c);
        scr_h2_file_call_defer_ms(c, SCR_H2_FILE_RETRY_MS);
        scr_h2_file_call_cleanup(c);
        return;
      }
#endif
      if (!scr_h2_file_on_error(c, err, "open", cpath, strlen(cpath))) {
        scr_h2_stream_fail_file(st, err, "open", cpath, strlen(cpath));
      }
      scr_str_utf8_end(owned);
      scr_h2_file_call_cleanup(c);
      return;
    }
  }
  struct stat info;
  bool stat_ok;
#ifdef _WIN32
  struct _stat64 win_info;
  stat_ok = _fstat64(fd, &win_info) == 0;
  if (stat_ok) {
    memset(&info, 0, sizeof info);
    info.st_size = (long long)win_info.st_size;
    info.st_mode = win_info.st_mode;
    info.st_dev = win_info.st_dev;
    info.st_ino = win_info.st_ino;
  }
#else
  stat_ok = fstat(fd, &info) == 0;
#endif
  if (!stat_ok) {
    int err = errno;
    if (owns) scr_h2_close_fd(fd);
    if (!(owns && scr_h2_file_on_error(c, err, "fstat", cpath, cpath != NULL ? strlen(cpath) : 0))) {
      scr_h2_stream_fail_file(st, err, "fstat", cpath, cpath != NULL ? strlen(cpath) : 0);
    }
    scr_str_utf8_end(owned);
    scr_h2_file_call_cleanup(c);
    return;
  }
  bool is_file = S_ISREG(info.st_mode);
  /* Node's doSendFileFD refuses a non-regular source before statCheck when
   * it is a directory (ERR_HTTP2_SEND_FILE) or when the options carry an
   * offset or length (ERR_HTTP2_SEND_FILE_NOSEEK: a FIFO, socket or device
   * cannot seek): the descriptor is closed, and when the options carry
   * onError the callback answers the refusal, leaving the stream to the
   * program; otherwise the stream is reset with NGHTTP2_INTERNAL_ERROR.
   * Every other non-regular source streams, a FIFO included: the open above
   * is non-blocking and the path watch retries it until a writer connects,
   * so the event-loop thread never waits in open(). The refusal goes by
   * the options' presence bits, not the values: Node tests `!== undefined`,
   * so { offset: -1 } or { offset: NaN } refuses too (an absent offset or
   * length arrives as -1 with its bit clear). The descriptor form's
   * descriptor belongs to the caller: its type is not checked here, so
   * statCheck runs as Node's doSendFD lets it. */
  bool is_dir = S_ISDIR(info.st_mode);
  if (owns && !is_file && (is_dir || c->has_offset || c->has_length)) {
    const char *message = is_dir ? "Directories cannot be sent"
                                 : "Offset or length can only be specified for regular files";
    const char *code = is_dir ? "ERR_HTTP2_SEND_FILE" : "ERR_HTTP2_SEND_FILE_NOSEEK";
    scr_h2_close_fd(fd);
    /* The FIFO's path watch and cached path belong to this refused source:
     * release them before onError runs, so a retry on the same stream
     * (onError answering with another respondWithFile) installs a fresh
     * watch on its own path instead of reusing this one. No wait job is
     * outstanding before the source streams, so this only closes the
     * watch descriptor. */
    scr_h2_fifo_wait_cancel(st);
    free(st->fifo_path);
    st->fifo_path = NULL;
    ScrStr *refusal = scr_str_new(message, strlen(message));
    if (!scr_h2_file_on_error_value(c, refusal, code)) {
      scr_h2_stream_fail_send_file(st, message, code);
    }
    scr_str_release(refusal);
    scr_str_utf8_end(owned);
    scr_h2_file_call_cleanup(c);
    return;
  }
  scr_h2_file_off size = (scr_h2_file_off)info.st_size;
  scr_h2_file_off start = c->offset > 0 ? (scr_h2_file_off)c->offset : 0;
  /* An explicit nonnegative length is the byte budget for every source; a
   * non-regular source's stat size says nothing about its contents, so the
   * regular-file clamps below do not apply to it. */
  scr_h2_file_off want = c->length >= 0 ? (scr_h2_file_off)c->length : size - start;
  if (is_file) {
    if (start > size) { start = size; want = 0; }
    if (start + want > size) want = size - start;
  }
  if (want < 0) want = 0;
  /* Node's statCheck: (stat, headers); an explicit false cancels the
   * response, leaving the stream for the program to answer itself. The
   * record it receives is the one that answers, so a callback that edits
   * it changes the response (Node passes the caller's live headers
   * object). */
  bool has_check = c->check != NULL && c->check->kind != SCR_DYN_NULL &&
                   c->check->kind != SCR_DYN_UNDEF;
  ScrArr *pairs = c->pairs;
  ScrArr *owned_pairs = NULL;
  if (has_check) {
    ScrDyn *stat_obj = scr_h2_stat_record(&info);
    ScrDyn *hdrs = scr_h2_pairs_to_dom(c->pairs, -1);
    if (!scr_h2_dom_set_sensitive(hdrs, c->sensitive, c->sensitive_given)) {
      scr_dyn_release(hdrs);
      scr_dyn_release(stat_obj);
      if (owns) scr_h2_close_fd(fd);
      scr_str_utf8_end(owned);
      scr_h2_file_call_cleanup(c);
      return;
    }
    {
      ScrStr *date = scr_h2_date_str();
      scr_dyn_obj_set(hdrs, "date", 4, scr_dyn_new_str(date));
      scr_str_release(date);
    }
    ScrDyn *check_args[2] = { stat_obj, hdrs };
    ScrDyn *answer = scr_dyn_call(c->check, check_args, 2, "statCheck");
    /* Only an explicit false cancels the response (Node's === false). */
    bool proceed = !(answer != NULL && answer->kind == SCR_DYN_BOOL && !answer->v.b);
    scr_dyn_release(answer);
    scr_dyn_release(stat_obj);
    scr_dyn_release(c->check);
    c->check = NULL;
    if (scr_exc_pending()) {
      scr_dyn_release(hdrs);
      if (owns) scr_h2_close_fd(fd);
      scr_str_utf8_end(owned);
      scr_h2_file_call_cleanup(c);
      return;
    }
    if (!proceed || st->respond_sent || st->destroyed) {
      scr_dyn_release(hdrs);
      if (owns) scr_h2_close_fd(fd);
      scr_str_utf8_end(owned);
      scr_h2_file_call_cleanup(c);
      return;
    }
    /* respondWithFile's response carries the regular file's exact length,
     * overriding whatever the check left there (Node assigns it after the
     * callback, and leaves the descriptor form's headers alone). */
    if (owns && is_file) {
      char lenbuf[32];
      int lenlen = snprintf(lenbuf, sizeof lenbuf, "%lld", (long long)want);
      ScrStr *clen = scr_str_new(lenbuf, (size_t)lenlen);
      scr_dyn_obj_set(hdrs, "content-length", 14, scr_dyn_new_str(clen));
      scr_str_release(clen);
    }
    bool live_given = false;
    ScrArr *live = scr_h2_dom_sensitive(hdrs, &live_given);
    if (scr_exc_pending()) {
      scr_arr_release(live);
      scr_dyn_release(hdrs);
      if (owns) scr_h2_close_fd(fd);
      scr_str_utf8_end(owned);
      scr_h2_file_call_cleanup(c);
      return;
    }
    scr_arr_release(c->sensitive);
    c->sensitive = live;
    c->sensitive_given = live_given;
    owned_pairs = scr_h2_dom_to_pairs(hdrs);
    if (scr_exc_pending()) {
      scr_dyn_release(hdrs);
      if (owns) scr_h2_close_fd(fd);
      scr_str_utf8_end(owned);
      scr_h2_file_call_cleanup(c);
      return;
    }
    pairs = owned_pairs;
    scr_dyn_release(hdrs);
  } else if (owns && is_file) {
    /* Node replaces the caller's content-length with the range's actual
     * byte count for a regular file (a range response with the full
     * length would be rejected by the peer), so the old field goes and the
     * computed one takes its place. */
    size_t n = (size_t)scr_arr_len(pairs);
    owned_pairs = scr_arr_new(SCR_ELEM_STR, (double)n + 2);
    for (size_t i = 0; i + 1 < n; i += 2) {
      ScrStr *name = scr_arr_get_ref(pairs, (double)i);
      ScrStr *value = scr_arr_get_ref(pairs, (double)(i + 1));
      bool clen = name->len == 14;
      for (size_t k = 0; clen && k < 14; k++) {
        char ch = name->data[k];
        if (ch >= 'A' && ch <= 'Z') ch = (char)(ch + 32);
        clen = ch == "content-length"[k];
      }
      if (clen) {
        scr_str_release(name);
        scr_str_release(value);
      } else {
        scr_arr_push_ref(owned_pairs, name);  /* moves the refs */
        scr_arr_push_ref(owned_pairs, value);
      }
    }
    char lenbuf[32];
    int lenlen = snprintf(lenbuf, sizeof lenbuf, "%lld", (long long)want);
    scr_arr_push_ref(owned_pairs, scr_str_new("content-length", 14));
    scr_arr_push_ref(owned_pairs, scr_str_new(lenbuf, (size_t)lenlen));
    pairs = owned_pairs;
  }
  scr_http2_stream_respond_wait(st, pairs, c->sensitive, c->sensitive_given, false,
                                 c->wait_trailers);
  if (owned_pairs != NULL) scr_arr_release(owned_pairs);
  if (st->respond_sent && !st->destroyed && !st->close_queued) {
    st->file_fd = fd;
    st->file_owns_fd = owns;
    st->file_done = false;
    st->file_eof_mode = !is_file;
    st->file_got_data = false;
#ifndef _WIN32
    st->file_is_fifo = S_ISFIFO(info.st_mode);
#else
    st->file_is_fifo = false;
#endif
#ifndef _WIN32
    if (st->file_is_fifo && st->fifo_path == NULL && cpath != NULL) {
      size_t plen = strlen(cpath);
      st->fifo_path = malloc(plen + 1);
      if (st->fifo_path != NULL) memcpy(st->fifo_path, cpath, plen + 1);
    }
    if (st->file_is_fifo && st->fifo_ino_fd <= 2) {
      /* A descriptor source names no path of its own; the fd link is the
       * path the watch can follow. */
      char link[48];
      int n = snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
      if (n > 0 && (size_t)n < sizeof link) {
        scr_h2_fifo_watch_path(st, link);
        scr_h2_fifo_watch_drained(st, false);
      }
    }
#endif
    st->file_saw_writer = false;
    st->file_off = start;
    /* A non-regular source with an explicit length keeps it as its budget;
     * without one it streams until EOF. */
    st->file_remaining =
      is_file ? want : (c->length >= 0 ? want : (scr_h2_file_off)INT64_MAX);
    /* cpath may point into the conversion buffer: the watch and path copy
     * above are its last use. */
    scr_str_utf8_end(owned);
    scr_h2_stream_flush(st);
  } else if (owns) {
    scr_str_utf8_end(owned);
    scr_h2_close_fd(fd);
  } else {
    scr_str_utf8_end(owned);
  }
  scr_h2_file_call_cleanup(c);
}

static void scr_h2_file_call_defer_ms(ScrH2FileCall *c, double ms) {
  /* A zero-delay timer, not scr_next_tick: the open/stat error delivery is
   * an ordinary IO callback turn in Node, and the timer runner is the
   * runtime's deferral path for it. */
  ScrClosure *tick = scr_closure_new((void *)&scr_h2_file_call_fire, 1);
  tick->caps[0] = scr_box_new_obj(scr_h2_file_call_retain, scr_h2_file_call_release, NULL);
  scr_box_set_ref(tick->caps[0], c);
  double handle = scr_set_timeout_handle(tick, ms);
  if (handle > 0) scr_timer_unref(handle);
}

static void scr_h2_file_call_defer(ScrH2FileCall *c) { scr_h2_file_call_defer_ms(c, 0); }

/* Node's respondWithFD/respondWithFile entry checks: a destroyed or closed
 * stream, a response already initiated, then the status a response source
 * may not carry (204, 205, 304 and a HEAD request have no payload). False
 * with the exception pending. */
static bool scr_h2_source_guard(ScrH2Stream *st) {
  if (st->destroyed || st->api_destroyed || scr_http2_stream_closed(st)) {
    static const char text[] = "The stream has been destroyed";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_INVALID_STREAM");
    return false;
  }
  if (st->respond_sent) {
    static const char text[] = "Response has already been initiated.";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_HEADERS_SENT");
    return false;
  }
  return true;
}

static bool scr_h2_source_ready(ScrH2Stream *st, const ScrArr *pairs) {
  if (!scr_h2_source_guard(st)) return false;
  int raw_status = scr_h2_pairs_status((ScrArr *)pairs);
  double status = raw_status > 0 ? (double)raw_status : 200;
  if (status == 204 || status == 205 || status == 304 || st->head_request) {
    char msg[96];
    int n = snprintf(msg, sizeof msg, "Responses with %d status must not have a payload", (int)status);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "ERR_HTTP2_PAYLOAD_FORBIDDEN");
    return false;
  }
  return true;
}

void scr_http2_stream_respond_with_file(ScrH2Stream *st, ScrStr *path /*borrowed*/,
                                       ScrArr *pairs,
                                       ScrArr *sensitive,
                                       bool sensitive_given, double offset,
                                       double length, bool has_offset, bool has_length,
                                       bool wait_trailers, ScrDyn *check /*borrowed, nullable*/,
                                       ScrDyn *on_error /*borrowed, nullable*/) {
  if (!scr_h2_source_ready(st, pairs)) {
    return;
  }
  /* Node validates the path synchronously, before any fs work. */
  if (memchr(path->data, '\0', path->len) != NULL) {
    scr_h2_path_nul_error(path);
    return;
  }
  ScrH2FileCall *c = calloc(1, sizeof *c);
  if (!c) scr_h2_oom();
  c->rc = 1;
  c->st = scr_http2_stream_retain(st);
  c->path = scr_str_retain(path);
  c->pairs = pairs != NULL ? scr_arr_retain(pairs) : scr_arr_new(SCR_ELEM_STR, 2);
  c->sensitive = sensitive != NULL ? scr_arr_retain(sensitive) : NULL;
  c->sensitive_given = sensitive_given;
  c->fd = -1;
  c->offset = offset;
  c->length = length;
  c->has_offset = has_offset;
  c->has_length = has_length;
  c->wait_trailers = wait_trailers;
  c->check = check != NULL ? scr_dyn_retain(check) : NULL;
  c->on_error = on_error != NULL ? scr_dyn_retain(on_error) : NULL;
  scr_h2_file_call_defer(c);
}

void scr_http2_stream_respond_with_fd(ScrH2Stream *st, double fd, ScrArr *pairs /*borrowed, nullable*/,
                                      ScrArr *sensitive,
                                      bool sensitive_given, double offset, double length,
                                      bool has_offset,
                                      bool has_length, bool wait_trailers,
                                      ScrDyn *check /*borrowed, nullable*/,
                                      ScrDyn *on_error /*borrowed, nullable*/) {
  if (!scr_h2_source_ready(st, pairs)) {
    return;
  }
  ScrH2FileCall *c = calloc(1, sizeof *c);
  if (!c) scr_h2_oom();
  c->rc = 1;
  c->st = scr_http2_stream_retain(st);
  c->path = NULL;
  c->pairs = pairs != NULL ? scr_arr_retain(pairs) : scr_arr_new(SCR_ELEM_STR, 2);
  c->sensitive = sensitive != NULL ? scr_arr_retain(sensitive) : NULL;
  c->sensitive_given = sensitive_given;
  c->fd = (int)fd;
  c->offset = offset;
  c->length = length;
  c->has_offset = has_offset;
  c->has_length = has_length;
  c->wait_trailers = wait_trailers;
  c->check = check != NULL ? scr_dyn_retain(check) : NULL;
  c->on_error = on_error != NULL ? scr_dyn_retain(on_error) : NULL;
  scr_h2_file_call_defer(c);
}

/* An internal failure (a file source's open or read error): the stream is
 * reset with its code, as Node's destroy(err, code) does — the public
 * close()'s clean-end rule does not apply. */
static void scr_h2_stream_reset(ScrH2Stream *st, uint32_t code) {
  if (st->destroyed || st->close_queued || st->close_emitted) return;
  st->rst_code = code;
  st->rst_sent = true;
  st->destroyed = true;
  if (st->state != SCR_H2_S_CLOSED && scr_h2_sock_alive(st->sess)) {
    scr_h2_send_rst(st->sess, st->id, code);
  }
  scr_h2_stream_begin_close(st);
  scr_h2_stream_settle(st);
}

void scr_http2_stream_close(ScrH2Stream *st, double code, ScrClosure *cb /*moves, nullable*/) {
  if (cb) scr_net_ls_add(&st->close_ls, cb, NULL, true);
  if (st->destroyed || st->close_queued || st->close_emitted) return;
  /* close() ends the writable before it resets (Node's closeStream), which
   * is what makes its bodySent precede the close publish. */
  scr_h2_dc_close_end(st);
  uint32_t c = code >= 0 && code <= 0xffffffff ? (uint32_t)code : 0;
  st->rst_code = c;
  /* Node's closeStream ends the writable side first — when a HEADERS block
   * already went out, that END_STREAM closes the stream before the RST it
   * also submits can reach the peer, so the peer reports a clean end of
   * body (no error). Without headers on the wire there is nothing to end
   * with, and the RST carries the code (a client sees
   * ERR_HTTP2_STREAM_ERROR). A stream whose writable side already ended is
   * reset with the code as well. */
  bool headers_out = st->sess->client ? true : st->respond_sent;
  /* The RST the close submits is moot only when the stream closes with the
   * END_STREAM this close sends — i.e. the peer's half already ended
   * (END_STREAM received). While the peer's half is still open the reset
   * travels, as Node's does. */
  /* The clean end needs an END_STREAM that can actually go out: output still
   * queued behind the peer's flow-control window, a file source still
   * streaming, or a trailer block the program has not sent yet would hold it
   * back forever, leaving the peer waiting — Node submits the reset in those
   * cases. */
  bool can_end = st->wbuf.len == 0 && (st->file_fd < 0 || st->file_done) &&
                 !(st->want_trailers && !st->sent_trailers);
  if (headers_out && st->end_recv && !st->want_end && !scr_h2_stream_local_closed(st) &&
      can_end && scr_h2_sock_alive(st->sess)) {
    if (!st->aborted) {
      st->aborted = true;
      if (st->compat_req != NULL) scr_http_h2_req_aborted(st->compat_req);
      if (!scr_exc_pending()) scr_net_fire0_this(&st->aborted_ls, st, SCR_DYNH_H2_STREAM);
      if (scr_exc_pending()) return;
    }
    st->want_end = true;
    scr_h2_stream_flush(st);
    scr_h2_stream_begin_close(st);
    scr_h2_stream_settle(st);
    return;
  }
  st->rst_sent = true;
  st->destroyed = true;
  /* A deferred request never went on the wire: a frame for it would name
   * stream 0, which resets the whole session. */
  if (!st->deferred && st->state != SCR_H2_S_CLOSED && scr_h2_sock_alive(st->sess)) {
    scr_h2_send_rst(st->sess, st->id, c);
  }
  scr_h2_stream_begin_close(st);
  scr_h2_stream_settle(st);
}

void scr_http2_stream_destroy(ScrH2Stream *st) {
  st->api_destroyed = true;
  if (st->destroyed || st->close_emitted) return;
  st->rst_sent = true;
  st->destroyed = true;
  if (!st->deferred && st->state != SCR_H2_S_CLOSED && scr_h2_sock_alive(st->sess)) {
    scr_h2_send_rst(st->sess, st->id, 0 /* NGHTTP2_NO_ERROR */);
  }
  scr_h2_stream_begin_close(st);
  scr_h2_stream_settle(st);
}

void scr_http2_stream_set_encoding(ScrH2Stream *st, ScrStr *enc /*borrowed*/) {
  /* ascii/latin1 deliver through the same string window as utf8 (the
   * suite's bodies are ASCII; SEMANTICS.md notes the residue) */
  if ((enc->len == 4 && memcmp(enc->data, "utf8", 4) == 0) ||
      (enc->len == 5 && memcmp(enc->data, "utf-8", 5) == 0) ||
      (enc->len == 5 && memcmp(enc->data, "ascii", 5) == 0) ||
      (enc->len == 6 && memcmp(enc->data, "latin1", 6) == 0)) {
    st->enc_utf8 = true;
    return;
  }
  char msg[96];
  int n = snprintf(msg, sizeof msg, "Unknown encoding: %.*s", (int)(enc->len > 40 ? 40 : enc->len), enc->data);
  scr_throw_error_msg_code(SCR_ERR_TYPE, msg, (size_t)n, "ERR_UNKNOWN_ENCODING");
}

/* The chaining spelling (`client.request(h).setEncoding(enc)`): same
 * write, answers the receiver +1. */
ScrH2Stream *scr_http2_stream_set_encoding_ret(ScrH2Stream *st, ScrStr *enc /*borrowed*/) {
  scr_http2_stream_set_encoding(st, enc);
  return scr_http2_stream_retain(st);
}

void scr_http2_stream_resume(ScrH2Stream *st) {
  if (st->flowing) return;
  st->flowing = true;
  if (st->rq_head || (st->end_recv && !st->end_emitted)) scr_h2_stream_queue_drain(st);
}

void scr_http2_stream_pause(ScrH2Stream *st) {
  st->flowing = false;
  st->user_paused = true;
}

void scr_http2_stream_on_data(ScrH2Stream *st, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->data_ls, cb, (void *)fn, once);
  if (!st->flowing) {
    st->flowing = true;
    if (st->rq_head || (st->end_recv && !st->end_emitted)) scr_h2_stream_queue_drain(st);
  }
}

/* Zero-payload stream events; 'end' arms the drain when it already
 * happened (a late listener still sees Node's ordering guarantees). */
void scr_http2_stream_on_end(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->end_emitted || st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->end_ls, cb, NULL, once);
}

void scr_http2_stream_on_close(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->close_ls, cb, NULL, once);
}

void scr_http2_stream_on_aborted(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->aborted_ls, cb, NULL, once);
}

/* Http2Stream 'ready': the stream initialized. A request made while the
 * session was connecting initializes on 'connect' and hears this; one made
 * on a connected session initializes inside request(), before a listener can
 * attach (Node's shape — the event is then unobservable). */
static void scr_h2_stream_fire_ready(ScrH2Stream *st) {
  if (st == NULL || st->destroyed || st->ready_emitted) return;
  st->ready_emitted = true;
  scr_http2_stream_retain(st);
  scr_net_fire0_this(&st->ready_ls, st, SCR_DYNH_H2_STREAM);
  /* Node's kInit: the corked chunks flush, then start is published, then a
   * bodySent that end() owed while the stream was pending. */
  scr_h2_dc_ready(st);
  scr_http2_stream_release(st);
}

void scr_http2_stream_on_ready(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->destroyed || st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->ready_ls, cb, NULL, once);
}

/* The stream's own idle timer (Node's Http2Stream.setTimeout): independent
 * of the session socket's timer, armed while the stream is open, and it
 * never destroys the connection. */
static void scr_h2_stream_timeout_tick(ScrClosure *cb) {
  ScrH2Stream *st = (ScrH2Stream *)scr_box_get_ref(cb->caps[0]); /* +1 */
  st->timeout_handle = 0;
  if (!st->destroyed && !st->close_emitted) {
    scr_net_fire0_this(&st->timeout_ls, st, SCR_DYNH_H2_STREAM);
  }
  scr_http2_stream_release(st);
}

void scr_http2_stream_on_timeout(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->destroyed || st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->timeout_ls, cb, NULL, once);
}

void scr_http2_stream_set_timeout(ScrH2Stream *st, double msecs) {
  if (st->timeout_handle > 0) {
    scr_clear_interval(st->timeout_handle);
    st->timeout_handle = 0;
  }
  st->timeout_ms = msecs > 0 ? msecs : 0;
  if (!(msecs > 0) || st->destroyed || st->close_emitted) return;
  ScrClosure *tick = scr_closure_new((void *)&scr_h2_stream_timeout_tick, 1);
  tick->caps[0] = scr_box_new_obj(scr_http2_stream_retain_v, scr_http2_stream_release_v, NULL);
  scr_box_set_ref(tick->caps[0], scr_http2_stream_retain(st));
  double handle = scr_set_timeout_handle(tick, msecs);
  if (handle > 0) {
    st->timeout_handle = handle;
    scr_timer_unref(handle);
  }
}

/* Stream activity refreshes the idle timer (Node's stream timeout is
 * idle-based: activity postpones it, including after it fired — the event
 * listener hears each idle period; a setTimeout callback is once). */
static void scr_h2_stream_touch_timeout(ScrH2Stream *st) {
  if (st->timeout_ms > 0) scr_http2_stream_set_timeout(st, st->timeout_ms);
}

void scr_http2_stream_set_timeout_cb(ScrH2Stream *st, double msecs, ScrClosure *cb /*moves*/) {
  if (st->destroyed || st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  /* setTimeout(0, cb) disables the timer and does NOT register the
   * callback; a registration of that same function leaves with it (Node's
   * removeListener('timeout', callback)), as the session's setTimeout does. */
  if (!(msecs > 0)) {
    scr_net_ls_remove_last(&st->timeout_ls, cb);
    scr_closure_release(cb);
    scr_http2_stream_set_timeout(st, msecs);
    return;
  }
  scr_net_ls_add(&st->timeout_ls, cb, NULL, true);
  scr_http2_stream_set_timeout(st, msecs);
}

/* DEP0194: priority signalling was removed by RFC 9113. Node warns once per
 * process (through process.emitWarning, so the report waits a tick) and
 * ignores the options. */
static SCR_TL bool scr_h2_dep0194_emitted = false;

static void scr_h2_dep0194_tick(void) {
  static const char message[] = "http2Stream.priority is longer supported after priority "
                                "signalling was deprecated in RFC 9113";
  ScrStr *text = scr_str_new(message, sizeof message - 1);
  scr_emit_warning("DeprecationWarning", "DEP0194", text);
  scr_str_release(text);
}

void scr_http2_stream_priority(ScrH2Stream *st /*borrowed, nullable*/,
                                const ScrDyn *opts /*borrowed, nullable*/) {
  (void)st;
  (void)opts;
  if (scr_h2_dep0194_emitted) return;
  scr_h2_dep0194_emitted = true;
  /* The tick takes no closure argument: schedule it as a raw tick so it is
   * called through its own type (the closure form calls it through a
   * one-argument pointer, which UBSan reports). Inherited from canary. */
  scr_next_tick_raw(&scr_h2_dep0194_tick);
}

void scr_http2_stream_on_error(ScrH2Stream *st, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->err_ls, cb, (void *)fn, once);
}

/* 'response' (client): the emitted adapter receives the raw payload
 * (pairs, status, flags) and builds the headers record program-side. */
void scr_http2_stream_on_response(ScrH2Stream *st, ScrClosure *cb /*moves*/, ScrH2RespFn fn, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->resp_ls, cb, (void *)fn, once);
}

void scr_http2_stream_on_trailers(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->trailers_ls, cb, NULL, once);
}

void scr_http2_stream_on_want_trailers(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->wanttrailers_ls, cb, NULL, once);
}

void scr_http2_stream_on_headers(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->headers_ls, cb, NULL, once);
}

void scr_http2_stream_on_continue(ScrH2Stream *st, ScrClosure *cb /*moves*/, bool once) {
  if (st->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&st->continue_ls, cb, NULL, once);
}

double scr_http2_stream_id(ScrH2Stream *st) { return (double)st->id; }
double scr_http2_stream_rst_code(ScrH2Stream *st) { return (double)st->rst_code; }
/* Node destroys a stream after it closed, on a later turn: `destroyed` is
 * false right after close(code) and true from the stream's 'close' on, and
 * destroy() sets it at once. */
bool scr_http2_stream_destroyed(ScrH2Stream *st) { return st->api_destroyed || st->close_emitted; }
bool scr_http2_stream_closed(ScrH2Stream *st) {
  return st->api_closed || st->close_queued || st->close_emitted;
}
/* The stream's own HEADERS went out: respond() on a server stream, the
 * request on a client stream (sent by request() itself). */
/* The header blocks Node exposes on the stream; undefined before one was
 * sent. */
ScrDyn *scr_http2_stream_sent_headers(ScrH2Stream *st) {
  return st->sent_headers_dom != NULL ? scr_dyn_retain(st->sent_headers_dom)
                                      : scr_dyn_undefined();
}

ScrDyn *scr_http2_stream_sent_info_headers(ScrH2Stream *st) {
  return st->sent_info_dom != NULL ? scr_dyn_retain(st->sent_info_dom) : scr_dyn_undefined();
}

ScrDyn *scr_http2_stream_sent_trailers(ScrH2Stream *st) {
  return st->sent_trailers_dom != NULL ? scr_dyn_retain(st->sent_trailers_dom)
                                       : scr_dyn_undefined();
}

/* Http2Stream.state: Node's read-only snapshot of the stream machine. */
ScrDyn *scr_http2_stream_state(ScrH2Stream *st) {
  /* A client request the session has not initialized yet is still IDLE
   * until the connection sets it up (Node's state 1); the fields it never
   * set read zero there. One object per call: nothing is allocated before
   * this branch is chosen. */
  if (st->sess->client && !st->ready_state) {
    ScrDyn *idle = scr_dyn_new_obj();
    scr_dyn_obj_set(idle, "state", 5, scr_dyn_new_num(1));
    scr_dyn_obj_set(idle, "weight", 6, scr_dyn_new_num(0));
    scr_dyn_obj_set(idle, "sumDependencyWeight", 18, scr_dyn_new_num(0));
    scr_dyn_obj_set(idle, "localClose", 10, scr_dyn_new_num(0));
    scr_dyn_obj_set(idle, "remoteClose", 11, scr_dyn_new_num(0));
    scr_dyn_obj_set(idle, "localWindowSize", 15, scr_dyn_new_num(0));
    return idle;
  }
  ScrDyn *obj = scr_dyn_new_obj();
  double state = 2; /* NGHTTP2_STREAM_STATE_OPEN */
  if (st->state == SCR_H2_S_CLOSED_LOCAL) state = 5;      /* HALF_CLOSED_LOCAL */
  else if (st->state == SCR_H2_S_CLOSED_REMOTE) state = 6; /* HALF_CLOSED_REMOTE */
  else if (st->state == SCR_H2_S_CLOSED) state = 7;        /* CLOSED */
  bool local_close = st->state == SCR_H2_S_CLOSED_LOCAL || st->state == SCR_H2_S_CLOSED;
  bool remote_close = st->end_recv || st->state == SCR_H2_S_CLOSED_REMOTE ||
                      st->state == SCR_H2_S_CLOSED;
  scr_dyn_obj_set(obj, "state", 5, scr_dyn_new_num(state));
  scr_dyn_obj_set(obj, "weight", 6, scr_dyn_new_num(16));
  scr_dyn_obj_set(obj, "sumDependencyWeight", 18, scr_dyn_new_num(0));
  scr_dyn_obj_set(obj, "localClose", 10, scr_dyn_new_num(local_close ? 1 : 0));
  scr_dyn_obj_set(obj, "remoteClose", 11, scr_dyn_new_num(remote_close ? 1 : 0));
  scr_dyn_obj_set(obj, "localWindowSize", 15, scr_dyn_new_num((double)st->recv_window));
  return obj;
}

bool scr_http2_stream_headers_sent(ScrH2Stream *st) {
  return st->sess->client || st->respond_sent;
}
bool scr_http2_stream_aborted(ScrH2Stream *st) { return st->aborted; }
/* Node: a request stream is `pending` until the connection it was created
 * on is established (the HEADERS wait in the socket buffer); a request the
 * peer's concurrency limit holds back reads pending false, as Node's does. */
bool scr_http2_stream_pending(ScrH2Stream *st) {
  return st->sess != NULL && st->sess->client && !st->sess->connected;
}
bool scr_http2_stream_end_after_headers(ScrH2Stream *st) { return st->end_after_headers; }

/* Http2Stream.bufferSize: the bytes buffered for the writable side (the
 * send buffer withheld by flow control). */
double scr_http2_stream_buffer_size(ScrH2Stream *st) { return (double)st->wbuf.len; }

/* Http2ServerRequest.authority/scheme: the request's pseudo-headers
 * (+1), NULL when the peer sent none. */
static ScrStr *scr_h2_req_pseudo(ScrHttpReq *r, const char *name, size_t len) {
  ScrStr *key = scr_str_new(name, len);
  ScrStr *value = scr_http_req_header(r, key);
  scr_str_release(key);
  /* Http2ServerRequest.authority/scheme are strings: a block without the
   * pseudo-header (CONNECT shapes) answers "". */
  return value != NULL ? value : scr_str_new("", 0);
}

ScrStr *scr_http2_req_authority(ScrHttpReq *r) {
  /* Node's getAuthority: :authority, else the host field. */
  ScrStr *authority = scr_h2_req_pseudo(r, ":authority", 10);
  if (authority->len > 0) return authority;
  scr_str_release(authority);
  return scr_h2_req_pseudo(r, "host", 4);
}
ScrStr *scr_http2_req_scheme(ScrHttpReq *r) { return scr_h2_req_pseudo(r, ":scheme", 7); }

ScrH2Session *scr_http2_stream_session(ScrH2Stream *st) {
  return scr_http2_session_retain(st->sess);
}

/* Http2ServerRequest.complete: Node answers true once the request was
 * aborted, was read to its end, or its stream closed or was destroyed.
 * A request that is not over a stream (the HTTP/1 arm of an allowHTTP1
 * server) keeps the HTTP/1 answer. */
bool scr_http2_req_complete(ScrHttpReq *r) {
  ScrH2Stream *st = scr_http_req_h2_stream(r);
  if (st == NULL) return scr_http_req_complete(r);
  /* The compatibility request answers through the request itself: the
   * stream's abort and close callbacks mark it over, and a message the
   * program destroyed stays incomplete until one of them runs. A session
   * close() is not the message finishing: a body still arriving keeps
   * complete false until its own end or close arrives. */
  scr_http2_stream_release(st);
  return scr_http_req_complete(r);
}

/* ── headers dispatch (both roles) ───────────────────────────────────── */

/* The fields Node keeps one value of when a header block repeats them
 * (kSingleValueFields, lib/internal/http2/util.js): the first one wins. */
static bool scr_h2_single_value_field(const ScrStr *name) {
  static const char *const fields[] = {
    ":status", ":method", ":authority", ":scheme", ":path", ":protocol",
    "access-control-allow-credentials", "access-control-max-age",
    "access-control-request-method", "age", "authorization", "content-encoding",
    "content-language", "content-length", "content-location", "content-md5",
    "content-range", "content-type", "date", "dnt", "etag", "expires", "from", "host",
    "if-match", "if-modified-since", "if-none-match", "if-range", "if-unmodified-since",
    "last-modified", "location", "max-forwards", "proxy-authorization", "range", "referer",
    "retry-after", "tk", "upgrade-insecure-requests", "user-agent", "x-content-type-options",
  };
  for (size_t i = 0; i < sizeof fields / sizeof *fields; i++) {
    if (scr_h2_name_is_ci(name, fields[i])) return true;
  }
  return false;
}

static bool scr_h2_name_is(const ScrStr *name, const char *text) {
  size_t n = strlen(text);
  return name->len == n && memcmp(name->data, text, n) == 0;
}

/* A received header block as the flat [name, value, ...] pairs the
 * listeners' headers object is built from, repeated fields combined the
 * way Node's toHeaderObject combines them: one value for the single-value
 * fields (the first), `cookie` joined with "; ", every other field joined
 * with ", " — and `set-cookie` left as one pair per field, because its
 * value is an array of them (scr_http2_pairs_values reads it). */
static ScrArr *scr_h2_headers_pairs(const ScrH2Headers *h, bool skip_status, double *status_out) {
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, h->n * 2);
  for (size_t i = 0; i < h->n; i++) {
    ScrStr *name = h->names[i];
    bool repeated = false;
    for (size_t j = 0; j < i && !repeated; j++) {
      repeated = h->names[j]->len == name->len && memcmp(h->names[j]->data, name->data, name->len) == 0;
    }
    if (skip_status && scr_h2_name_is(name, ":status")) {
      if (status_out && !repeated) {
        double v = 0;
        for (size_t k = 0; k < h->values[i]->len; k++) {
          char c = h->values[i]->data[k];
          if (c < '0' || c > '9') break;
          v = v * 10 + (c - '0');
        }
        *status_out = v;
      }
      continue;
    }
    if (repeated && !scr_h2_name_is(name, "set-cookie")) continue; /* joined at its first field */
    if (scr_h2_name_is(name, "set-cookie") || scr_h2_single_value_field(name)) {
      scr_arr_push_ref(pairs, scr_str_retain(name));
      scr_arr_push_ref(pairs, scr_str_retain(h->values[i]));
      continue;
    }
    const char *sep = scr_h2_name_is(name, "cookie") ? "; " : ", ";
    ScrH2Buf joined = {0};
    bool many = false;
    for (size_t j = i + 1; j < h->n; j++) {
      if (h->names[j]->len != name->len || memcmp(h->names[j]->data, name->data, name->len) != 0) continue;
      if (!many) scr_h2_buf_put(&joined, h->values[i]->data, h->values[i]->len);
      many = true;
      scr_h2_buf_put(&joined, sep, 2);
      scr_h2_buf_put(&joined, h->values[j]->data, h->values[j]->len);
    }
    scr_arr_push_ref(pairs, scr_str_retain(name));
    scr_arr_push_ref(pairs, many ? scr_str_new(joined.data, joined.len) : scr_str_retain(h->values[i]));
    free(joined.data);
  }
  return pairs;
}

/* Every value `name` has in a pairs array, in order: the string[] Node
 * gives a headers object's `set-cookie`. +1. */
ScrArr *scr_http2_pairs_values(ScrArr *pairs /*borrowed*/, ScrStr *name /*borrowed*/) {
  size_t n = (size_t)scr_arr_len(pairs);
  ScrArr *values = scr_arr_new(SCR_ELEM_STR, 1);
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *nm = scr_arr_get_ref(pairs, (double)i);
    bool hit = nm->len == name->len && memcmp(nm->data, name->data, name->len) == 0;
    scr_str_release(nm);
    if (hit) scr_arr_push_ref(values, scr_arr_get_ref(pairs, (double)(i + 1)));
  }
  return values;
}

/* Fire a 'stream'-shaped list: (stream +1, pairs +1, flags) per entry. */
static void scr_h2_fire_stream_list(ScrNetLs *ls, ScrH2Stream *st, ScrArr *pairs /*borrowed*/,
                                     double flags, void *self, ScrDynHandleTag tag) {
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(ls, &snap);
  scr_dyn_this_push(self, tag);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrH2StreamFn)snap[i].fn)(snap[i].cb, scr_http2_stream_retain(st), scr_arr_retain(pairs), flags);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* The :status a received header block carries, -1 when it has none (a
 * trailer block). */
static int scr_h2_headers_status(const ScrH2Headers *h) {
  for (size_t i = 0; i < h->n; i++) {
    if (h->names[i]->len == 7 && memcmp(h->names[i]->data, ":status", 7) == 0) {
      int v = 0;
      for (size_t k = 0; k < h->values[i]->len; k++) {
        char c = h->values[i]->data[k];
        if (c < '0' || c > '9') break;
        v = v * 10 + (c - '0');
      }
      return v;
    }
  }
  return -1;
}

/* Fire a (headers, flags) list: the client's 'headers'/'trailers' shapes. */
static void scr_h2_fire_pairs_list(ScrNetLs *ls, ScrH2Stream *st, ScrArr *pairs /*borrowed*/,
                                    double flags) {
  if (ls->n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(ls, &snap);
  scr_dyn_this_push(st, SCR_DYNH_H2_STREAM);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      /* A typed listener is the program-side (pairs, flags) adapter itself;
       * a dynamic one carries the dyn fire function. */
      if (snap[i].fn != NULL) {
        ((ScrH2PairsFn)snap[i].fn)(snap[i].cb, scr_arr_retain(pairs), flags);
      } else {
        ((void (*)(ScrClosure *, ScrArr *, double))snap[i].cb->fn)(
            snap[i].cb, scr_arr_retain(pairs), flags);
      }
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* Fire a received informational block: (headers, :status number, flags) —
 * Node's ClientHttp2Stream 'headers' record. */
static void scr_h2_fire_headers_list(ScrNetLs *ls, ScrH2Stream *st, ScrArr *pairs /*borrowed*/,
                                      double status, double flags) {
  if (ls->n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(ls, &snap);
  scr_dyn_this_push(st, SCR_DYNH_H2_STREAM);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      if (snap[i].fn != NULL) {
        ((ScrH2RespFn)snap[i].fn)(snap[i].cb, scr_arr_retain(pairs), status, flags);
      } else {
        ((void (*)(ScrClosure *, ScrArr *, double, double))snap[i].cb->fn)(
            snap[i].cb, scr_arr_retain(pairs), status, flags);
      }
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

/* A received request block's pseudo-headers, validated the way nghttp2 does
 * for Node's server: :method always; :scheme and :path for every method but
 * a plain CONNECT (which forbids both and requires :authority); :authority
 * or a host field for the non-CONNECT case; an extended CONNECT only when
 * the client enabled the connect protocol, and then with :scheme, :path and
 * :authority. Unknown and repeated pseudo-headers are malformed too.
 *
 * A malformed block is a stream protocol error that never reaches a
 * listener: without the :path rule a peer could hand a request with no url
 * (Node's undefined) to a router that assumed a string. */
/* A regular header field in a received block: field names are lowercase in
 * HTTP/2, the connection-specific fields are forbidden, and `te` may carry
 * nothing but "trailers" (nghttp2's HTTP-messaging rules; a mixed proxy
 * relies on them to keep request smuggling out). */
static bool scr_h2_regular_field_valid(const ScrStr *name, const ScrStr *value) {
  for (size_t k = 0; k < name->len; k++) {
    unsigned char c = (unsigned char)name->data[k];
    if (c >= 'A' && c <= 'Z') return false;
  }
  if (scr_h2_name_is(name, "connection") || scr_h2_name_is(name, "keep-alive") ||
      scr_h2_name_is(name, "proxy-connection") || scr_h2_name_is(name, "transfer-encoding") ||
      scr_h2_name_is(name, "upgrade")) {
    return false;
  }
  if (scr_h2_name_is(name, "te")) {
    static const char want[] = "trailers";
    if (value->len != sizeof want - 1) return false;
    for (size_t k = 0; k < value->len; k++) {
      char c = value->data[k];
      if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
      if (c != want[k]) return false;
    }
  }
  return true;
}

static bool scr_h2_request_block_valid(const ScrH2Session *s, const ScrH2Headers *h) {
  const ScrStr *method = NULL;
  const ScrStr *scheme = NULL;
  const ScrStr *path = NULL;
  const ScrStr *authority = NULL;
  const ScrStr *protocol = NULL;
  bool host = false;
  for (size_t i = 0; i < h->n; i++) {
    const ScrStr *name = h->names[i];
    const ScrStr *value = h->values[i];
    if (name->len == 0) return false;
    if (name->data[0] != ':') {
      if (!scr_h2_regular_field_valid(name, value)) return false;
      if (scr_h2_name_is(name, "host")) host = true;
      continue;
    }
    const ScrStr **slot;
    if (scr_h2_name_is(name, ":method")) {
      slot = &method;
    } else if (scr_h2_name_is(name, ":scheme")) {
      slot = &scheme;
    } else if (scr_h2_name_is(name, ":path")) {
      slot = &path;
    } else if (scr_h2_name_is(name, ":authority")) {
      slot = &authority;
    } else if (scr_h2_name_is(name, ":protocol")) {
      slot = &protocol;
    } else {
      return false; /* a pseudo-header the request may not carry */
    }
    if (*slot != NULL) return false; /* a field the block may carry once */
    *slot = value;
  }
  if (method == NULL || method->len == 0) return false;
  if (scr_h2_name_is(method, "CONNECT")) {
    if (protocol != NULL) {
      /* extended CONNECT: only when the client enabled the setting, and
       * with a non-empty :protocol, :scheme and :path */
      /* RFC 8441: the client may use :protocol only when the SERVER
       * advertised enableConnectProtocol (our local setting) — the
       * client's own SETTINGS says nothing about what it may send. */
      if (!scr_h2_session_submitted_settings(s)->enable_connect_protocol) return false;
      if (protocol->len == 0) return false;
      if (scheme == NULL || scheme->len == 0) return false;
      if (path == NULL || path->len == 0) return false;
      return authority != NULL;
    }
    if (authority == NULL) return false;
    return scheme == NULL && path == NULL;
  }
  if (protocol != NULL) return false; /* :protocol belongs to CONNECT alone */
  if (scheme == NULL || scheme->len == 0) return false;
  if (path == NULL || path->len == 0) return false;
  return authority != NULL || host;
}

/* A received trailer block: no pseudo-header field at all, and the regular
 * fields follow the same nghttp2 rules as a request block's. Node answers a
 * block that breaks them with RST_STREAM(PROTOCOL_ERROR); the request (or
 * response) still completes, so a handler never loses the message, and the
 * normalized trailers it sees are empty. */
static bool scr_h2_trailer_block_valid(const ScrH2Headers *h) {
  for (size_t i = 0; i < h->n; i++) {
    const ScrStr *name = h->names[i];
    if (name->len == 0 || name->data[0] == ':') return false;
    if (!scr_h2_regular_field_valid(name, h->values[i])) return false;
  }
  return true;
}

/* A received response block (the response itself or an informational one):
 * exactly one :status — three digits, 100 or more — and no other
 * pseudo-header, with the regular fields under the same rules. nghttp2
 * validates every received block, so the client rejects a malformed one
 * with RST_STREAM(PROTOCOL_ERROR) and reports ERR_HTTP2_STREAM_ERROR
 * instead of surfacing a response. */
static bool scr_h2_response_block_valid(const ScrH2Headers *h) {
  const ScrStr *status = NULL;
  for (size_t i = 0; i < h->n; i++) {
    const ScrStr *name = h->names[i];
    if (name->len == 0) return false;
    if (name->data[0] != ':') {
      if (!scr_h2_regular_field_valid(name, h->values[i])) return false;
      continue;
    }
    if (!scr_h2_name_is(name, ":status")) return false;
    if (status != NULL) return false;
    status = h->values[i];
  }
  if (status == NULL || status->len != 3) return false;
  unsigned v = 0;
  for (size_t i = 0; i < 3; i++) {
    char c = status->data[i];
    if (c < '0' || c > '9') return false;
    v = v * 10 + (unsigned)(c - '0');
  }
  return v >= 100;
}

/* Node's test for the Expect header: "100-continue", ASCII-insensitive. */
static bool scr_h2_expects_continue(const ScrStr *v) {
  static const char want[] = "100-continue";
  if (v->len != sizeof want - 1) return false;
  for (size_t i = 0; i < v->len; i++) {
    char c = v->data[i];
    if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
    if (c != want[i]) return false;
  }
  return true;
}

/* A received block that breaks RFC 9113's request rules: answer the peer
 * with RST_STREAM(PROTOCOL_ERROR) and settle the stream. Nothing is
 * dispatched, and no local 'error' fires — Node's server streams surface
 * the rejection to the peer alone. */
static void scr_h2_reject_protocol_error(ScrH2Session *s, ScrH2Stream *st, int32_t stream_id) {
  scr_h2_send_rst(s, stream_id, 1 /* NGHTTP2_PROTOCOL_ERROR */);
  st->rst_code = 1;
  st->suppress_rst_error = true;
  st->destroyed = true;
  scr_h2_stream_begin_close(st);
  scr_h2_stream_settle(st);
}

/* A rejected block on a stream the program already holds (a trailer): Node's
 * nghttp2 reports the protocol error to the raw stream before it closes, so
 * a listener sees ERR_HTTP2_STREAM_ERROR. A stream nobody listens on stays
 * silent (Node's session keeps an internal listener; ours must not treat
 * the rejection as an unhandled 'error'). */
static void scr_h2_reject_stream_error(ScrH2Session *s, ScrH2Stream *st, int32_t stream_id) {
  scr_h2_send_rst(s, stream_id, 1 /* NGHTTP2_PROTOCOL_ERROR */);
  st->rst_code = 1;
  st->destroyed = true;
  /* Node's order on the compat side: the request is marked aborted (its
   * 'aborted' event fires and its signal aborts) BEFORE the raw stream
   * reports the protocol error, and both before 'end' — the handler of a
   * request whose body never arrived never sees a clean success. */
  scr_h2_stream_begin_close(st);
  {
    /* Node's ERR_HTTP2_STREAM_ERROR message for the reset code. */
    const char *name = scr_h2_code_name(1);
    char msg[80];
    int n = snprintf(msg, sizeof msg, "Stream closed with error code %s",
                     name != NULL ? name : "NGHTTP2_PROTOCOL_ERROR");
    ScrStr *m = scr_str_new(msg, (size_t)n);
    scr_h2_iter_error(st, m);
    /* listeners, or — for a raw stream — Node's unhandled 'error'; an async
     * iterator is Node's internal listener while the loop reads */
    if (st->err_ls.n > 0 ||
        (st->compat_req == NULL && st->compat_res == NULL && st->iter == NULL)) {
      scr_net_fire_err_this(&st->err_ls, m, st, SCR_DYNH_H2_STREAM);
    }
    scr_str_release(m);
  }
  /* Reported above (or deliberately not: a compatibility stream swallows an
   * unlistened error, Node's compat layer listens). Either way the settle
   * below must not raise it again. */
  st->suppress_rst_error = true;
  /* Then it completes the request: the compat request's 'end' runs with no
   * trailers (nghttp2 closes the stream under it), so a handler never hangs
   * waiting for a body that cannot arrive. */
  if (!st->end_recv) {
    st->end_recv = true;
    scr_h2_stream_maybe_release_slot(st);
    st->end_emitted = true;
    if (st->compat_req != NULL) {
      scr_http_h2_req_end(st->compat_req);
    } else {
      scr_h2_stream_maybe_emit_end(st);
    }
  }
  scr_h2_stream_settle(st);
}

static void scr_h2_dispatch_headers(ScrH2Session *s, int32_t stream_id, uint8_t flags,
                                     ScrH2Headers *h) {
  bool end_stream = (flags & SCR_H2_FLAG_END_STREAM) != 0;
  double fl = (double)(flags & (SCR_H2_FLAG_END_STREAM | SCR_H2_FLAG_END_HEADERS));
  if (!s->client) {
    if (stream_id % 2 == 0) return; /* server streams are client-initiated (odd) */
    ScrH2Stream *st = scr_h2_find_stream(s, stream_id);
    if (st == NULL && stream_id <= s->max_created_stream_id) {
      /* a closed stream's late HEADERS: its id is already spent, so the
       * block opens nothing (frames on closed streams are dropped, as
       * nghttp2 drops them) */
      return;
    }
    if (st != NULL) {
      if (!end_stream) {
        /* RFC 9113: a stream's trailers are its FINAL HEADERS block, so a
         * non-terminal one is a protocol error. Rejecting it also keeps a
         * peer from appending header fields to one request without bound:
         * every accepted block would land in the request's trailer
         * storage, and nothing else limits how many arrive. */
        scr_h2_reject_stream_error(s, st, stream_id);
        return;
      }
      if (st->got_trailers || st->end_recv) {
        /* the trailer block already arrived: further HEADERS on the stream
         * are a protocol error, and accepting them would keep appending to
         * the request's trailer storage while the response is pending. */
        scr_h2_reject_stream_error(s, st, stream_id);
        return;
      }
      if (!scr_h2_trailer_block_valid(h)) {
        scr_h2_reject_stream_error(s, st, stream_id);
        return;
      }
      st->got_trailers = true;
      /* a second HEADERS block on an open server stream: the request's
       * trailers. They land in the compat request's trailer fields, fire
       * the stream's 'trailers' event, and END_STREAM ends the request. */
      ScrArr *tpairs = scr_h2_headers_pairs(h, false, NULL);
      if (st->compat_req != NULL) scr_http_h2_req_trailers(st->compat_req, tpairs);
      if (!scr_exc_pending()) scr_h2_fire_pairs_list(&st->trailers_ls, st, tpairs, fl);
      scr_arr_release(tpairs);
      if (scr_exc_pending()) return;
      if (end_stream) {
        st->end_recv = true;
        scr_h2_stream_maybe_release_slot(st);
        st->state = scr_h2_stream_local_closed(st) ? SCR_H2_S_CLOSED : SCR_H2_S_CLOSED_REMOTE;
        if (st->compat_req != NULL) {
          st->end_emitted = true;
          scr_http_h2_req_end(st->compat_req);
          if (scr_exc_pending()) return;
        } else {
          scr_h2_stream_maybe_emit_end(st);
          if (scr_exc_pending()) return;
          /* a trailer block ends the body too: wake a parked read */
          scr_h2_iter_notify_end(st);
          if (scr_exc_pending()) return;
        }
        if (st->state == SCR_H2_S_CLOSED && st->end_emitted) scr_h2_stream_settle(st);
      }
      return;
    }
    if (s->closed || s->goaway_sent) {
      scr_h2_send_rst(s, stream_id, 7 /* NGHTTP2_REFUSED_STREAM */);
      return;
    }
    /* A peer stream past the advertised MAX_CONCURRENT_STREAMS is refused
     * (RFC 9113 5.1.2), and the block opens nothing. */
    {
      uint32_t live_limit = s->local_settings.max_concurrent_streams;
      if (s->npending > 0) live_limit = s->pending[s->npending - 1].after.max_concurrent_streams;
      if (live_limit != 0xffffffffu && s->nstreams >= (size_t)live_limit) {
        scr_h2_send_rst(s, stream_id, 7 /* NGHTTP2_REFUSED_STREAM */);
        return;
      }
    }
    {
      size_t block_bytes = 0;
      for (size_t i = 0; i < h->n; i++)
        block_bytes += h->names[i]->len + h->values[i]->len + 32;
      /* A received header list past 65535 octets (name + value + 32 per
       * field) is refused on its own with REFUSED_STREAM: the fixed receive
       * bound Node 24 applies whatever the session's settings advertise,
       * answered by nghttp2 before any stream exists. */
      if (block_bytes > 65535) {
        scr_h2_send_rst(s, stream_id, 7 /* NGHTTP2_REFUSED_STREAM */);
        return;
      }
      /* The maxSessionMemory budget (megabytes, 10 by default): charging
       * this stream — its share plus its header block — has to leave the
       * session within the budget. Past it the stream is reset with
       * ENHANCE_YOUR_CALM: retrying cannot help, and the session plus its
       * live streams keep running. */
      if (s->mem_used + sizeof(ScrH2Stream) + block_bytes > s->max_session_memory) {
        scr_h2_send_rst(s, stream_id, 11 /* NGHTTP2_ENHANCE_YOUR_CALM */);
        return;
      }
      st = scr_h2_stream_new(s, stream_id);
      st->mem = sizeof(ScrH2Stream) + block_bytes;
      s->mem_used += st->mem;
    }
    s->max_created_stream_id = stream_id;
    /* goaway()'s default lastStreamID is the last PEER stream processed
     * (nghttp2's last_proc_stream_id): the peer's own ids — a client's
     * locally initiated requests do not count. */
    if (stream_id > s->last_proc_stream_id) s->last_proc_stream_id = stream_id;
    if (!scr_h2_request_block_valid(s, h)) {
      /* RFC 9113's malformed-request rule as nghttp2 applies it: a stream
       * protocol error, and the block reaches no listener at all. The
       * dispatcher's own reference (stream_new's +1) goes with it — the
       * settle dropped the session's. */
      scr_h2_reject_protocol_error(s, st, stream_id);
      scr_http2_stream_release(st);
      return;
    }
    if (end_stream) {
      st->end_recv = true;
      scr_h2_stream_maybe_release_slot(st);
      st->end_after_headers = true;
      st->state = SCR_H2_S_CLOSED_REMOTE;
    }
    bool connect_request = false;
    for (size_t i = 0; i < h->n; i++) {
      ScrStr *name = h->names[i];
      ScrStr *value = h->values[i];
      if (name->len == 7 && memcmp(name->data, ":method", 7) == 0) {
        if (value->len == 7 && memcmp(value->data, "CONNECT", 7) == 0) connect_request = true;
        /* Node flags a HEAD request on the stream (its respond() flags
         * report it, and the writable side ends at once). */
        if (value->len == 4 && memcmp(value->data, "HEAD", 4) == 0) st->head_request = true;
      }
    }
    ScrArr *pairs = scr_h2_headers_pairs(h, false, NULL);
    ScrNetServer *server = s->sock ? scr_net_sock_server(s->sock) : NULL;
    /* Node publishes created and start as the stream is constructed, before
     * the 'stream' listeners see it. */
    if (scr_h2_dc_active(SCR_H2_DC_SERVER_CREATED) || scr_h2_dc_active(SCR_H2_DC_SERVER_START)) {
      ScrDyn *hdom = scr_h2_pairs_to_dom(pairs, -1);
      scr_h2_dc_publish_headers(SCR_H2_DC_SERVER_CREATED, st, hdom);
      scr_h2_dc_publish_headers(SCR_H2_DC_SERVER_START, st, hdom);
      scr_dyn_release(hdom);
    }
    if (s->srv) {
      /* The server's 'stream' listeners in registration order, with the
       * compatibility dispatch at the place its listener holds among them
       * (after all of them when no 'request' listener placed it: the
       * 'connect'-only server). Both traditional and extended CONNECT emit
       * 'connect', never 'request'; ordinary methods take the request
       * path. */
      ScrH2SrvCtx *srv = scr_h2_srv_ctx_retain(s->srv);
      ScrNetLs *listeners = connect_request ? &srv->connect_ls : &srv->request_ls;
      /* Expect: 100-continue goes to a 'checkContinue' listener instead of
       * 'request'; with none the server answers 100 itself. */
      bool auto_continue = false;
      if (!connect_request && srv->compat_placed) {
        ScrStr *expect = NULL;
        for (size_t i = 0; i < h->n; i++) {
          ScrStr *name = h->names[i];
          if (name->len == 6 && memcmp(name->data, "expect", 6) == 0) {
            expect = h->values[i];
            break;
          }
        }
        if (expect != NULL && scr_h2_expects_continue(expect)) {
          /* A once registration mirrored into the HTTP/1 parser's list may
           * have been consumed there: its entry here is dead. Prune it (the
           * callback releases now) and route by the live listeners left —
           * with none the server answers 100 itself and the request takes
           * the normal path, as Node does. */
          scr_net_ls_prune(&srv->check_continue_ls);
          if (scr_net_ls_has_live(&srv->check_continue_ls)) {
            listeners = &srv->check_continue_ls;
          } else {
            auto_continue = true;
          }
        }
      }
      size_t split = srv->compat_placed && srv->compat_pos < srv->stream_ls.n
          ? srv->compat_pos
          : srv->stream_ls.n;
      /* once listeners ahead of the dispatch leave the list with this pass */
      size_t leaving = 0;
      for (size_t i = 0; i < split; i++) leaving += srv->stream_ls.ls[i].once ? 1 : 0;
      if (srv->compat_placed) srv->compat_pos = split - leaving;
      ScrNetL *snap;
      size_t n = scr_net_ls_snapshot(&srv->stream_ls, &snap);
      if (split > n) split = n;
      scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
      for (size_t i = 0; i <= n; i++) {
        if (i == split) {
          scr_dyn_this_pop();
          /* A compatibility server processes EVERY stream through the
           * compat layer, listener or not: Node's compat layer creates the
           * request/response pair for a CONNECT and answers 405 itself when
           * nobody listens, and that pair is also what keeps a peer reset
           * from surfacing as an unhandled stream error. */
          if (!scr_exc_pending() && !st->destroyed &&
              (srv->compat_placed || scr_net_ls_has_live(listeners))) {
            scr_h2_compat_dispatch(s, st, h, end_stream, listeners, auto_continue);
          }
          scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
        }
        if (i == n) break;
        if (!scr_exc_pending()) {
          ((ScrH2StreamFn)snap[i].fn)(snap[i].cb, scr_http2_stream_retain(st), scr_arr_retain(pairs), fl);
        }
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
      scr_h2_srv_ctx_release(srv);
    }
    if (!scr_exc_pending()) {
      scr_h2_fire_stream_list(&s->stream_ls, st, pairs, fl, s, SCR_DYNH_H2_SESSION);
    }
    scr_arr_release(pairs);
    scr_http2_stream_release(st);
    return;
  }
  /* client: response headers on a stream this session opened */
  ScrH2Stream *st = scr_h2_find_stream(s, stream_id);
  if (!st || st->destroyed) return;
  /* Every received block is validated before it reaches anything, as
   * nghttp2 does: the response (and each informational block) needs one
   * three-digit :status and no other pseudo-header, a trailer block needs
   * none, and both follow the regular field rules. A malformed block
   * resets the stream; the stream then reports ERR_HTTP2_STREAM_ERROR. */
  if (!(st->got_response ? scr_h2_trailer_block_valid(h)
                         : scr_h2_response_block_valid(h))) {
    scr_h2_send_rst(s, stream_id, 1 /* NGHTTP2_PROTOCOL_ERROR */);
    st->rst_code = 1;
    st->destroyed = true;
    scr_h2_stream_begin_close(st);
    scr_h2_stream_settle(st);
    return;
  }
  int block_status = scr_h2_headers_status(h);
  if (!st->got_response && block_status >= 100 && block_status < 200) {
    /* An informational response — never END_STREAM, never the response.
     * Node's stream emits 'continue' for a 100 from the listener it adds
     * before any program listener, so it runs first; the block's record
     * carries :status as a number (the pairs leave it out). */
    ScrArr *ipairs = scr_h2_headers_pairs(h, true, NULL);
    if (block_status == 100 && !scr_exc_pending()) {
      scr_net_fire0_this(&st->continue_ls, st, SCR_DYNH_H2_STREAM);
    }
    if (!scr_exc_pending()) {
      scr_h2_fire_headers_list(&st->headers_ls, st, ipairs, (double)block_status, fl);
    }
    scr_arr_release(ipairs);
    return;
  }
  if (st->got_response) {
    if (!end_stream) {
      /* the response's trailers are final (RFC 9113): a non-terminal
       * block is a protocol error, as on the server side. */
      scr_h2_send_rst(s, stream_id, 1 /* NGHTTP2_PROTOCOL_ERROR */);
      st->rst_code = 1;
      st->destroyed = true;
      scr_h2_stream_begin_close(st);
      scr_h2_stream_settle(st);
      return;
    }
    /* trailers after the response: a block with no fields is Node's
     * auto-sent empty one and reports nothing. */
    ScrArr *tpairs = scr_h2_headers_pairs(h, false, NULL);
    if (scr_arr_len(tpairs) > 0) scr_h2_fire_pairs_list(&st->trailers_ls, st, tpairs, fl);
    scr_arr_release(tpairs);
    if (scr_exc_pending()) return;
    if (end_stream) {
      st->end_recv = true;
      scr_h2_stream_maybe_release_slot(st);
      st->state = scr_h2_stream_local_closed(st) ? SCR_H2_S_CLOSED : SCR_H2_S_CLOSED_REMOTE;
      scr_h2_stream_maybe_emit_end(st);
      if (scr_exc_pending()) return;
      /* a response trailer block ends the body too: wake a parked read */
      scr_h2_iter_notify_end(st);
      if (scr_exc_pending()) return;
      if (st->state == SCR_H2_S_CLOSED && st->end_emitted) scr_h2_stream_settle(st);
    }
    return;
  }
  st->got_response = true;
  if (end_stream) {
    st->end_recv = true;
    scr_h2_stream_maybe_release_slot(st);
    st->state = scr_h2_stream_local_closed(st) ? SCR_H2_S_CLOSED : SCR_H2_S_CLOSED_REMOTE;
  }
  double status = 0;
  ScrArr *pairs = scr_h2_headers_pairs(h, true, &status);
  if (status == 421 && st->origin != NULL) {
    scr_h2_origin_set_init(s);
    scr_h2_origin_set_delete(s, st->origin, st->origin_len);
  }
  /* Node publishes the client's finish when the response head parses, ahead
   * of the 'response' listeners; `flags` is the block's frame flags. */
  if (scr_h2_dc_active(SCR_H2_DC_CLIENT_FINISH)) {
    ScrDyn *hdom = scr_h2_pairs_to_dom(pairs, status);
    scr_h2_dc_publish_finish(SCR_H2_DC_CLIENT_FINISH, st, hdom, (double)fl);
    scr_dyn_release(hdom);
  }
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&st->resp_ls, &snap);
  scr_dyn_this_push(st, SCR_DYNH_H2_STREAM);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrH2RespFn)snap[i].fn)(snap[i].cb, scr_arr_retain(pairs), status, fl);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
  scr_arr_release(pairs);
  if (scr_exc_pending()) return;
  if (end_stream) {
    scr_h2_stream_maybe_emit_end(st);
    if (scr_exc_pending()) return;
    /* the response's own END_STREAM ends an empty body: wake a parked read */
    scr_h2_iter_notify_end(st);
    if (scr_exc_pending()) return;
    if (st->state == SCR_H2_S_CLOSED && st->end_emitted) scr_h2_stream_settle(st);
  }
}

/* ── the compat layer (Http2ServerRequest/Http2ServerResponse) ─────────
 *
 * Node's http1-style API over h2 streams: the (req, res) pair ARE
 * scr_http.c's handles — the http/1 surface is the API template — and
 * this unit is the transport (HEADERS/DATA frames through the ops
 * vtable scr_http.c routes h2-backed responses through). A stream with
 * a compat req bound hands its READ side to the req (DATA frames feed
 * req 'data', END_STREAM fires req 'end'); settle releases the pair. */

static void scr_h2_compat_respond(void *p, double status, ScrStr *const *names,
                                   ScrStr *const *values, size_t nheaders, bool add_date) {
  ScrH2Stream *st = (ScrH2Stream *)p;
  ScrH2Session *s = st->sess;
  if (st->destroyed || st->respond_sent || !scr_h2_sock_alive(s)) return;
  st->respond_sent = true;
  /* Node's compat response always responds with waitForTrailers: true and
   * sends its collected block (empty when none) as the stream's trailer
   * block when 'wantTrailers' fires. */
  st->want_trailers = true;
  ScrH2Buf block = {0};
  char stbuf[16];
  int stn = snprintf(stbuf, sizeof stbuf, "%d", (int)status);
  scr_h2_hpack_encode(&block, ":status", 7, stbuf, (size_t)stn);
  /* The server's finish channel reports this response's header object, as
   * Node's compat layer builds one for the stream.respond() it performs. */
  ScrDyn *hdom = scr_h2_dc_active(SCR_H2_DC_SERVER_FINISH) ? scr_dyn_new_obj() : NULL;
  bool have_date = false;
  for (size_t i = 0; i < nheaders; i++) {
    const ScrStr *name = names[i];
    /* connection-specific headers never go on an h2 wire (Node's compat
     * drops them with a warning; the drop is the load-bearing half) */
    static const char *const conn_specific[] = {
      "connection", "keep-alive", "proxy-connection", "transfer-encoding",
      "upgrade", "http2-settings", NULL,
    };
    bool skip = false;
    for (size_t k = 0; conn_specific[k] != NULL && !skip; k++) {
      size_t cl = strlen(conn_specific[k]);
      if (name->len == cl) {
        bool eq = true;
        for (size_t j = 0; j < cl && eq; j++) {
          char c = name->data[j];
          if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
          eq = c == conn_specific[k][j];
        }
        skip = eq;
      }
    }
    if (skip) continue;
    if (name->len == 4) {
      bool is_date = true;
      for (size_t j = 0; j < 4 && is_date; j++) {
        char c = name->data[j];
        if (c >= 'A' && c <= 'Z') c = (char)(c + 32);
        is_date = c == "date"[j];
      }
      if (is_date) have_date = true;
    }
    scr_h2_encode_field(&block, &scr_h2_no_sensitive_names, name->data, name->len,
                        values[i]->data, values[i]->len);
    if (hdom != NULL) {
      /* the header map's keys are lower case, as Node's getHeaders reports */
      char lowered[64];
      size_t ln = name->len < sizeof lowered ? name->len : sizeof lowered;
      for (size_t j = 0; j < ln; j++) {
        char c = name->data[j];
        lowered[j] = c >= 'A' && c <= 'Z' ? (char)(c + 32) : c;
      }
      scr_dyn_obj_set(hdom, lowered, ln, scr_dyn_new_str((ScrStr *)values[i]));
    }
  }
  if (add_date && !have_date) scr_h2_encode_date(&block, &scr_h2_no_sensitive_names);
  scr_h2_send_headers(s, st->id, &block, false);
  free(block.data);
  if (hdom != NULL) {
    char ddate[40];
    size_t dn = scr_h2_date_text(ddate, sizeof ddate);
    scr_dyn_obj_set(hdom, ":status", 7, scr_dyn_new_num(status));
    if (add_date && !have_date) {
      ScrStr *date = scr_str_new(ddate, dn);
      scr_dyn_obj_set(hdom, "date", 4, scr_dyn_new_str(date));
      scr_str_release(date);
    }
    scr_h2_dc_publish_finish(SCR_H2_DC_SERVER_FINISH, st, hdom,
                             scr_h2_dc_server_flags(st));
    scr_dyn_release(hdom);
  }
}

static void scr_h2_compat_write(void *p, const char *data, size_t n) {
  scr_h2_stream_send((ScrH2Stream *)p, data, n);
}

static void scr_h2_compat_end(void *p, const char *data, size_t n) {
  ScrH2Stream *st = (ScrH2Stream *)p;
  if (st->destroyed || st->want_end || scr_h2_stream_local_closed(st)) return;
  if (n > 0) scr_h2_stream_wbuf_put(st, data, n);
  st->want_end = true;
  scr_h2_stream_flush(st);
}

static void scr_h2_compat_destroy(void *p) { scr_http2_stream_destroy((ScrH2Stream *)p); }

/* res.writeInformation/writeContinue/writeEarlyHints on an h2 response: a
 * 1xx block before the response starts. The compat caller has already
 * checked the status and the started state. */
/* The compat request consumed body bytes (delivered to its readers or
 * discarded): return the stream's receive credit. */
static void scr_h2_compat_consumed(void *p, size_t n) {
  scr_h2_stream_consume((ScrH2Stream *)p, n);
}

static bool scr_h2_compat_write_info(void *p, double status, ScrStr *const *names,
                                     ScrStr *const *values, size_t nheaders) {
  ScrH2Stream *st = (ScrH2Stream *)p;
  if (st->destroyed || st->close_queued || st->respond_sent ||
      scr_h2_stream_local_closed(st)) {
    return false;
  }
  ScrH2Buf block = {0};
  char stbuf[16];
  int stn = snprintf(stbuf, sizeof stbuf, "%d", (int)status);
  scr_h2_hpack_encode(&block, ":status", 7, stbuf, (size_t)stn);
  for (size_t i = 0; i < nheaders; i++) {
    ScrStr *name = names[i];
    ScrStr *value = values[i];
    if (name->len > 0 && name->data[0] != ':') {
      scr_h2_encode_field(&block, &scr_h2_no_sensitive_names, name->data, name->len, value->data,
                          value->len);
    }
  }
  scr_h2_send_headers(st->sess, st->id, &block, false);
  free(block.data);
  return true;
}

static const ScrHttpH2Ops scr_h2_compat_ops = {
  &scr_http2_stream_retain_v,
  &scr_http2_stream_release_v,
  &scr_h2_compat_respond,
  &scr_h2_compat_write,
  &scr_h2_compat_end,
  &scr_h2_compat_destroy,
  &scr_h2_compat_write_info,
  &scr_h2_regular_names_valid,
  &scr_h2_compat_consumed,
};

/* server.on("request", ...) routed here by scr_http.c when the server's
 * ctx carries the h2 proto tag (the compat registration seam). */
/* The first 'request' listener places the compat dispatch among the
 * 'stream' listeners registered so far. */
static void scr_h2_place_compat(ScrH2SrvCtx *srv) {
  if (srv->compat_placed) return;
  srv->compat_placed = true;
  srv->compat_pos = srv->stream_ls.n;
}

static void scr_h2_request_hook(void *ctx, ScrClosure *cb /*moves*/, void *fn, bool once) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  scr_h2_place_compat(srv);
  ScrNetOnce *shared_once = srv->http1_ctx != NULL && once ? scr_net_once_new() : NULL;
  if (srv->http1_ctx != NULL) {
    scr_http1_ctx_on_request(srv->http1_ctx, scr_closure_retain(cb), (ScrHttpReqFn)fn, once,
                             shared_once != NULL ? scr_net_once_retain(shared_once) : NULL);
  }
  if (shared_once != NULL) {
    scr_net_ls_add_shared_once(&srv->request_ls, cb, fn, shared_once);
  } else {
    scr_net_ls_add(&srv->request_ls, cb, fn, once);
  }
}

static void scr_h2_connect_hook(void *ctx, ScrClosure *cb /*moves*/,
                                void *h1_fn, void *h2_fn, bool once) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  bool have_h1 = srv->http1_ctx != NULL;
  bool have_h2 = h2_fn != NULL;
  ScrNetOnce *shared_once = have_h1 && have_h2 && once ? scr_net_once_new() : NULL;
  if (!have_h1 && !have_h2) {
    scr_closure_release(cb);
    return;
  }
  if (have_h1 && !have_h2) {
    scr_http1_ctx_on_connect(srv->http1_ctx, cb, (ScrHttpUpgradeFn)h1_fn, once, NULL);
    return;
  }
  if (srv->http1_ctx != NULL) {
    scr_http1_ctx_on_connect(srv->http1_ctx, scr_closure_retain(cb),
                             (ScrHttpUpgradeFn)h1_fn, once,
                             shared_once != NULL ? scr_net_once_retain(shared_once) : NULL);
  }
  if (shared_once != NULL) {
    scr_net_ls_add_shared_once(&srv->connect_ls, cb, h2_fn, shared_once);
  } else {
    scr_net_ls_add(&srv->connect_ls, cb, h2_fn, once);
  }
}

static void scr_h2_upgrade_hook(void *ctx, ScrClosure *cb /*moves*/, void *fn, bool once) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  if (srv->http1_ctx != NULL) {
    scr_http1_ctx_on_upgrade(srv->http1_ctx, cb, (ScrHttpUpgradeFn)fn, once);
  } else {
    scr_closure_release(cb);
  }
}

/* The checkContinue/checkExpectation registration under both entry points:
 * the h2 dispatch's list, and — on an allowHTTP1 server — the HTTP/1 parser's
 * list behind the same handle, with one shared once token so a once listener
 * fires for whichever protocol answers first (Node's single listener list).
 * checkExpectation has no h2 surface (Node's h2 compat answers other
 * expectations itself): it registers on the HTTP/1 parser alone. */
static void scr_h2_register_check(ScrH2SrvCtx *srv, ScrClosure *cb /*moves*/, ScrHttpReqFn fn,
                                  bool once, bool expectation) {
  bool have_h1 = srv->http1_ctx != NULL;
  ScrNetOnce *shared_once = have_h1 && !expectation && once ? scr_net_once_new() : NULL;
  if (have_h1) {
    scr_http1_ctx_on_check(srv->http1_ctx, scr_closure_retain(cb), fn, once, expectation,
                           shared_once != NULL ? scr_net_once_retain(shared_once) : NULL);
  }
  if (expectation) {
    scr_closure_release(cb);
    return;
  }
  if (shared_once != NULL) {
    scr_net_ls_add_shared_once(&srv->check_continue_ls, cb, (void *)fn, shared_once);
  } else {
    scr_net_ls_add(&srv->check_continue_ls, cb, (void *)fn, once);
  }
}

/* scr_http.c's h2 seam (scr_http_server_on_check on an h2-tagged ctx):
 * notify_new_listener already ran in the caller, as for 'request'. */
static void scr_h2_check_hook(void *ctx, ScrClosure *cb /*moves*/, void *fn, bool once,
                              bool expectation) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  if (srv == NULL || srv->proto != SCR_NET_PROTO_H2) {
    scr_closure_release(cb);
    return;
  }
  scr_h2_register_check(srv, cb, (ScrHttpReqFn)fn, once, expectation);
}

/* Build the (req, res) pair over a fresh server stream and fire the
 * 'request' listeners (this = the net server, the http/1 shape). */
static void scr_h2_compat_dispatch(ScrH2Session *s, ScrH2Stream *st, const ScrH2Headers *h,
                                    bool end_stream, ScrNetLs *listeners, bool auto_continue) {
  /* The compat pair's own events follow the stream's context. */
  ScrAlsCtx *prev = scr_als_dispatch_enter(st->als);
  ScrHttpReq *req = scr_http_h2_req_new(s->sock, st);
  bool path_seen = false;
  bool connect_request = false;
  for (size_t i = 0; i < h->n; i++) {
    ScrStr *name = h->names[i];
    ScrStr *value = h->values[i];
    if (name->len == 7 && memcmp(name->data, ":method", 7) == 0) {
      scr_http_h2_req_line(req, value, NULL);
      connect_request = value->len == 7 && memcmp(value->data, "CONNECT", 7) == 0;
    } else if (name->len == 5 && memcmp(name->data, ":path", 5) == 0) {
      scr_http_h2_req_line(req, NULL, value);
      path_seen = true;
    }
    /* EVERY pair — pseudo-headers included — lands in req.headers
     * (Node's compat shape: req.headers[':path'] answers). */
    scr_http_h2_req_header(req, name, value);
  }
  /* Node's compat request takes url from the frame's :path, so a CONNECT
   * block (which carries none; an extended CONNECT does) reads undefined. */
  if (!path_seen) scr_http_req_clear_url(req);
  ScrHttpRes *res = scr_http_h2_res_new(s->sock, st);
  scr_als_dispatch_leave(prev);
  scr_http_res_set_req(res, req); /* res.req — the compat pair's backref */
  st->compat_req = scr_http_req_retain(req);
  st->compat_res = scr_http_res_retain(res);
  /* No 'checkContinue' listener: the server answers Expect: 100-continue
   * itself, before the 'request' listeners run (Node's compat layer). */
  if (auto_continue && !st->destroyed && !st->respond_sent &&
      !scr_h2_stream_local_closed(st)) {
    ScrH2Buf block = {0};
    scr_h2_hpack_encode(&block, ":status", 7, "100", 3);
    scr_h2_send_headers(s, st->id, &block, false);
    free(block.data);
  }
  /* the req owns the READ side: the stream's own 'end' bookkeeping is
   * already satisfied (settle conditions see a delivered read side) */
  if (end_stream) st->end_emitted = true;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(listeners, &snap);
  ScrNetServer *server = s->sock ? scr_net_sock_server(s->sock) : NULL;
  scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrHttpReqFn)snap[i].fn)(snap[i].cb, scr_http_req_retain(req), scr_http_res_retain(res));
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
  /* Node's compat layer answers a CONNECT nobody listens to itself:
   * statusCode 405 and end(), no 'request' event. The pair above is what
   * receives it (and keeps a later peer reset from being unhandled). */
  if (connect_request && n == 0 && !scr_exc_pending() && !st->destroyed &&
      !st->respond_sent && !scr_h2_stream_local_closed(st)) {
    ScrArr *none = scr_arr_new(SCR_ELEM_STR, 0);
    scr_http_res_write_head_pairs(res, 405, none);
    scr_arr_release(none);
    scr_http_res_end(res);
  }
  /* a body-less request ends NOW — the handler's synchronous listeners
   * see 'end' right after it returns, the http/1 parser's order */
  if (!scr_exc_pending() && end_stream) scr_http_h2_req_end(req);
  scr_http_req_release(req);
  scr_http_res_release(res);
}

/* ── the h2c server ──────────────────────────────────────────────────── */

static void scr_h2_srv_ctx_free_v(void *p) { scr_h2_srv_ctx_release((ScrH2SrvCtx *)p); }

static void scr_h2_srv_ctx_settle(void *p) {
  ScrH2SrvCtx *ctx = (ScrH2SrvCtx *)p;
  /* a settled server keeps no listeners: a timeout callback that captures
   * its server would otherwise close a refcount cycle the collector cannot
   * trace */
  scr_net_ls_drop(&ctx->timeout_ls);
  scr_net_ls_drop(&ctx->unknown_protocol_ls);
  scr_net_ls_drop(&ctx->stream_ls);
  scr_net_ls_drop(&ctx->session_ls);
  scr_net_ls_drop(&ctx->request_ls);
  scr_net_ls_drop(&ctx->connect_ls);
  scr_net_ls_drop(&ctx->session_error_ls);
  scr_net_ls_drop(&ctx->check_continue_ls);
  if (ctx->http1_ctx != NULL) scr_http1_ctx_settle(ctx->http1_ctx);
}

static void scr_h2_fire_server_session(ScrH2Session *sess) {
  if (sess->destroyed || sess->srv == NULL) return;
  scr_http2_session_retain(sess); /* a listener may destroy the session */
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&sess->srv->session_ls, &snap);
  ScrNetServer *server = sess->sock ? scr_net_sock_server(sess->sock) : NULL;
  ScrAlsCtx *prev = scr_als_dispatch_enter(sess->als);
  scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrH2SessionFn)snap[i].fn)(snap[i].cb, scr_http2_session_retain(sess));
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  scr_als_dispatch_leave(prev);
  free(snap);
  scr_http2_session_release(sess);
}

/* The server-level idle timeout fired: the server's 'timeout' listeners
 * hear the SESSION (Node's Http2Server), and with none the session is
 * destroyed (Node's unhandled server timeout). Node's internal session
 * listener returns once the session is closed (a peer GOAWAY): forwarding
 * stops then, but the session's own 'timeout' event still fires. */
static void scr_h2_srv_fire_timeout(ScrH2Session *s) {
  if (s == NULL || s->destroyed || s->srv == NULL) return;
  if (s->srv_timeout_forward && !s->closed) {
    /* The server's idle timeout is one timer per session (Node fires it once
     * and does not re-arm): the decision is consumed here, so a timer the
     * SESSION arms afterwards (session.setTimeout) reaches only its own
     * listeners and never the server again. */
    s->srv_timeout_forward = false;
    s->srv_timeout_ms = 0;
    ScrH2SrvCtx *srv = s->srv;
    size_t n = srv->timeout_ls.n;
    if (n > 0) {
      ScrNetL *snap;
      size_t count = scr_net_ls_snapshot(&srv->timeout_ls, &snap);
      /* Node emits the event on the SERVER (a normal-function listener sees
       * the server as `this`) and hands it the session as the argument. */
      ScrNetServer *server = s->sock != NULL ? scr_net_sock_server(s->sock) : NULL;
      scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
      for (size_t i = 0; i < count; i++) {
        if (!scr_exc_pending())
          ((ScrH2SessionFn)snap[i].fn)(snap[i].cb, scr_http2_session_retain(s));
        scr_closure_release(snap[i].cb);
      }
      scr_dyn_this_pop();
      free(snap);
    }
    /* the count is the one taken before firing: a once listener that just ran
     * was a listener, so the timeout was handled (Node destroys only when no
     * listener exists) */
    if (!scr_exc_pending() && n == 0) scr_http2_session_destroy(s);
  }
#ifdef __APPLE__
  /* Darwin's server.timeout rides the runtime timer loop instead of the
   * net socket's idle timer, so deliver the session 'timeout' event here,
   * after the internal server decision (Node's sessionOnTimeout listener
   * runs first). When session.setTimeout armed the session's own loop timer
   * (sock_timeout_ms > 0), that timer already delivers the event: Node keeps
   * one socket timeout per session, so the server fire must not add a
   * second session 'timeout' for the same deadline. */
  if (!scr_exc_pending() && s->sock_timeout_ms <= 0)
    scr_net_fire0_this(&s->timeout_ls, s, SCR_DYNH_H2_SESSION);
#endif
}

static bool scr_h2_srv_socket_timeout(void *ctx) {
  /* The net layer's surface path asks on every socket timeout: answer
   * handled in each case so it never fires the socket payload or destroys
   * the socket itself. A timer the SESSION armed (session.setTimeout) is not
   * the server's: its own listeners fire below and the server does nothing. */
  scr_h2_srv_fire_timeout((ScrH2Session *)ctx);
  return true;
}

/* Darwin: a session's accepted socket arms its idle timeout through the
 * runtime's timer loop. The kqueue idle timer registered for the same socket
 * does not wake this loop while it sleeps, so the server-level timeout is
 * armed here instead; the net timer stays registered and harmless. */
static void scr_h2_srv_timeout_tick(ScrClosure *cb) {
  ScrH2Session *s = (ScrH2Session *)scr_box_get_ref(cb->caps[0]); /* +1 */
  s->srv_timeout_handle = 0;
  scr_h2_srv_fire_timeout(s);
  scr_http2_session_release(s);
}

static void scr_h2_srv_timeout_arm(ScrH2Session *s, double ms) {
#ifdef __APPLE__
  if (s->srv_timeout_handle > 0) {
    scr_clear_interval(s->srv_timeout_handle);
    s->srv_timeout_handle = 0;
  }
  s->srv_timeout_ms = ms > 0 ? ms : 0;
  if (!(ms > 0) || s->destroyed) return;
  ScrClosure *tick = scr_closure_new((void *)&scr_h2_srv_timeout_tick, 1);
  tick->caps[0] = scr_box_new_obj(scr_http2_session_retain_v, scr_http2_session_release_v, NULL);
  scr_box_set_ref(tick->caps[0], scr_http2_session_retain(s));
  double handle = scr_set_timeout_handle(tick, ms);
  if (handle > 0) {
    s->srv_timeout_handle = handle;
    scr_timer_unref(handle);
  }
#else
  (void)s;
  (void)ms;
#endif
}

/* A session socket's idle period. On Darwin the runtime's timer loop owns
 * the period: the socket's kqueue idle timer does not wake the loop, so it
 * stays disarmed. The negated value tells scr_net.c to keep socket.timeout's
 * answer without arming that timer. */
static void scr_h2_socket_set_timeout(ScrNetSocket *sock, double ms) {
#ifdef __APPLE__
  scr_net_sock_set_timeout(sock, ms > 0 ? -ms : 0);
#else
  scr_net_sock_set_timeout(sock, ms);
#endif
}

static void scr_h2_on_server_established(void *ctx) { scr_h2_fire_server_session(ctx); }

static void scr_h2_unknown_protocol(void *ctx, ScrNetSocket *sock);
static size_t scr_h2_settings_entry_write(const ScrH2SettingKey *entry, uint32_t value, ScrH2Settings *after,
                                          uint8_t *payload) {
  if (after != NULL) {
    switch (entry->id) {
    case 0x1: after->header_table_size = value; break;
    case 0x2: after->enable_push = value != 0; break;
    case 0x3: after->max_concurrent_streams = value; break;
    case 0x4: after->initial_window_size = value; break;
    case 0x5: after->max_frame_size = value; break;
    case 0x6: after->max_header_list_size = value; break;
    case 0x8: after->enable_connect_protocol = value != 0; break;
    }
  }
  payload[0] = (uint8_t)(entry->id >> 8);
  payload[1] = (uint8_t)entry->id;
  payload[2] = (uint8_t)(value >> 24);
  payload[3] = (uint8_t)(value >> 16);
  payload[4] = (uint8_t)(value >> 8);
  payload[5] = (uint8_t)value;
  return 6;
}


/* The frame the server's record names, in Node's id order, with maxHeaderSize
 * overriding maxHeaderListSize as a number. Answers the payload byte count. */
static size_t scr_h2_srv_settings_build(const ScrH2SrvCtx *srv, ScrH2Settings *after,
                                        uint8_t *payload) {
  size_t n = 0;
  for (size_t k = 0; k < SCR_H2_NSETTINGS; k++) {
    const ScrH2SettingKey *entry = &SCR_H2_SETTING_KEYS[k];
    const ScrH2SettingValue *slot = &srv->settings[k];
    if (entry->id == 0x6 && srv->settings[SCR_H2_NSETTINGS].present)
      slot = &srv->settings[SCR_H2_NSETTINGS];
    if (!slot->present) continue;
    n += scr_h2_settings_entry_write(entry, slot->value, after, payload + n);
  }
  return n;
}

/* Re-derive the cached frame and ACKed record from the server's settings. A
 * session that never exchanged a header list limit reports 4294967295 for it,
 * so the record starts where a fresh session's local settings do. */
static void scr_h2_srv_settings_refresh(ScrH2SrvCtx *srv) {
  scr_h2_settings_defaults(&srv->settings_after);
  srv->settings_after.max_header_list_size = 0xffffffffu;
  srv->settings_len = scr_h2_srv_settings_build(srv, &srv->settings_after, srv->settings_payload);
}

/* The one createServer knob this unit carries (settings.enableConnectProtocol)
 * seeds the record the server hands each session it accepts. */
static void scr_h2_srv_set_connect_protocol(ScrH2SrvCtx *srv, bool enabled) {
  for (size_t k = 0; k < SCR_H2_NSETTINGS; k++) {
    if (SCR_H2_SETTING_KEYS[k].id != 0x8) continue;
    srv->settings[k].present = enabled;
    srv->settings[k].value = enabled ? 1 : 0;
    scr_h2_srv_settings_refresh(srv);
    return;
  }
}

static void scr_h2_on_connection(void *ctx, ScrNetSocket *sock) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  ScrH2Session *sess = scr_h2_session_new(false); /* in the listen() context */
  sess->srv = scr_h2_srv_ctx_retain(srv);
  scr_h2_srv_track_session(srv, sess);
  sess->sock = scr_net_sock_retain(sock);
  sess->next_stream_id = 2; /* server-initiated ids are even (push, unused) */
  scr_net_sock_set_native_reader(sock, &scr_h2_on_data, &scr_h2_on_eof, &scr_h2_on_closed,
                                  sess, &scr_h2_session_ctx_free);
  scr_net_sock_set_native_events(sock, &scr_h2_on_timeout, &scr_h2_on_err);
  scr_net_sock_set_native_write_progress(sock, &scr_h2_on_write_progress);
  scr_net_sock_set_native_http_timeout(sock, &scr_h2_srv_socket_timeout);
  /* the server's own idle timeout (server.timeout / setTimeout) arms each
   * accepted session's socket, as Node's Http2Server applies it per session —
   * and the forwarding decision is captured here, as Node captures it */
  ScrNetServer *netsrv = scr_net_sock_server(sock);
  double server_idle_ms = netsrv != NULL ? scr_net_server_idle_ms(netsrv) : 0;
  sess->srv_timeout_forward = server_idle_ms > 0;
  if (server_idle_ms > 0) scr_h2_socket_set_timeout(sock, server_idle_ms);
  if (server_idle_ms > 0) scr_h2_srv_timeout_arm(sess, server_idle_ms);
  scr_net_sock_set_h2_bound(sock);
  scr_h2_settings_pending_push(sess, &srv->settings_after, NULL, NULL);
  scr_h2_send_frame(sess, SCR_H2_F_SETTINGS, 0, 0,
                    srv->settings_len > 0 ? srv->settings_payload : NULL, srv->settings_len);
  /* 'session' fires in the connection callback, before the connection's
   * first frame. Node's server listens to its own 'connection' (cleartext)
   * or 'secureConnection' (TLS) from its construction and creates the
   * session there: a cleartext session precedes a 'connection' listener the
   * program added, a TLS one follows the 'connection' the handshake
   * deferred — which the socket fires between this call and its
   * established hook. */
  if (scr_net_sock_encrypted(sock)) {
    scr_net_sock_set_native_established(sock, &scr_h2_on_server_established);
  } else {
    scr_h2_fire_server_session(sess);
  }
}

/* An accepted h2c connection: the socket's own events run with no store,
 * as an accepted net socket's do (a TLS server's sockets keep the listen()
 * context); the session keeps the listen() context the accept runs in. */
static void scr_h2_on_plain_connection(void *ctx, ScrNetSocket *sock) {
  scr_net_sock_set_context(sock, NULL);
  scr_h2_on_connection(ctx, sock);
}

ScrNetServer *scr_http2_create_server(void) {
  scr_http2_install();
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  ScrH2SrvCtx *ctx = calloc(1, sizeof *ctx);
  if (!ctx) scr_h2_oom();
  ctx->proto = SCR_NET_PROTO_H2;
  /* server.timeout / setTimeout arm each accepted session's socket through
   * the net layer's server-timeout path, whose payload this unit overrides
   * (the session, not the socket). */
  scr_net_server_enable_http_timeout_surface(s);
  ctx->rc = 1;
  scr_h2_srv_settings_refresh(ctx);
  scr_net_server_set_native_conn(s, &scr_h2_on_plain_connection, ctx, &scr_h2_srv_ctx_free_v);
  scr_net_server_set_http_ctx(s, ctx);
  scr_net_server_set_proto_settle(s, &scr_h2_srv_ctx_settle);
  scr_net_server_set_proto_close(s, &scr_h2_srv_close_sessions);
  return s;
}

/* http2.createServer(options[, handler]) when the options carry
 * settings.enableConnectProtocol: the server advertises RFC 8441 support
 * (the secure server's option takes the same path), so a default client may
 * send an extended CONNECT. Every other tuning knob stays at its default. */
ScrNetServer *scr_http2_create_server_opts(bool enable_connect_protocol) {
  ScrNetServer *s = scr_http2_create_server();
  ScrH2SrvCtx *ctx = (ScrH2SrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_H2) {
    scr_h2_srv_set_connect_protocol(ctx, enable_connect_protocol);
  }
  return s;
}

/* http2.createServer(handler): the eager (req, res) handler is the first
 * compat 'request' listener — Node's exact route (server.on("request")
 * appends through the scr_http.c hook). */
ScrNetServer *scr_http2_create_server_req(ScrClosure *handler /*moves*/, ScrHttpReqFn fn) {
  ScrNetServer *s = scr_http2_create_server();
  ScrH2SrvCtx *ctx = (ScrH2SrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_H2) {
    scr_h2_place_compat(ctx);
    scr_net_ls_add(&ctx->request_ls, handler, (void *)fn, false);
  } else {
    scr_closure_release(handler);
  }
  return s;
}

/* createServer(options, handler): the eager compat handler over the h2c
 * server that advertises the connect protocol. */
ScrNetServer *scr_http2_create_server_req_opts(ScrClosure *handler /*moves*/,
                                                ScrHttpReqFn fn, bool enable_connect_protocol) {
  ScrNetServer *s = scr_http2_create_server_opts(enable_connect_protocol);
  ScrH2SrvCtx *ctx = (ScrH2SrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx != NULL && ctx->proto == SCR_NET_PROTO_H2) {
    scr_h2_place_compat(ctx);
    scr_net_ls_add(&ctx->request_ls, handler, (void *)fn, false);
  } else {
    scr_closure_release(handler);
  }
  return s;
}

/* http2.createSecureServer({ cert, key }) — the REAL h2-over-TLS server:
 * the same h2c session machinery behind an mbedTLS handshake whose ALPN
 * advertises h2 alone. scr_tls.c owns the transport (the engine installs
 * per accepted socket) and calls back into scr_h2_on_connection at
 * establishment, so everything after the handshake is protocol-identical
 * to the h2c server — 'stream'/'session' listeners, multiplexing, flow
 * control, RST semantics. An http/1.1-only client fails the handshake
 * with no_application_protocol (Node's h2-only split); a no-ALPN client
 * tears down at establishment (Node parks it as 'unknownProtocol' and
 * destroys at the timeout — this surface destroys now). */
ScrNetServer *scr_http2_create_secure_server(const char *cert, size_t cert_len,
                                               const char *key, size_t key_len,
                                               bool enable_connect_protocol,
                                               double unknown_timeout) {
  scr_http2_install();
  ScrNetServer *s = scr_net_create_server(NULL, NULL);
  ScrH2SrvCtx *ctx = calloc(1, sizeof *ctx);
  if (!ctx) scr_h2_oom();
  ctx->proto = SCR_NET_PROTO_H2;
  ctx->rc = 1;
  scr_h2_srv_set_connect_protocol(ctx, enable_connect_protocol);
  ctx->unknown_protocol_timeout = unknown_timeout;
  scr_net_server_enable_http_timeout_surface(s);
  scr_net_server_set_http_ctx(s, ctx); /* borrowed alias: 'stream'/'session' registration */
  scr_net_server_set_proto_settle(s, &scr_h2_srv_ctx_settle);
  scr_net_server_set_proto_close(s, &scr_h2_srv_close_sessions);
  /* the TLS wrap owns the ctx reference (+1 moved in) and dispatches
   * established h2 connections back into scr_h2_on_connection */
  return scr_tls_server_wrap_h2(s, cert, cert_len, key, key_len, &scr_h2_on_connection, ctx,
                                &scr_h2_srv_ctx_free_v, &scr_h2_unknown_protocol, NULL, NULL);
}

ScrNetServer *scr_http2_create_secure_server_allow_http1(
    const char *cert, size_t cert_len, const char *key, size_t key_len,
    ScrClosure *handler /*moves, nullable*/, ScrHttpReqFn fn,
    ScrClosure *sni_cb /*moves, nullable*/, void *sni_answer_fn,
    bool enable_connect_protocol, double unknown_timeout) {
  scr_http2_install();
  ScrNetServer *s = scr_http_create_server(NULL, NULL);
  void *http1_ctx = scr_net_server_get_http_ctx(s);
  ScrH2SrvCtx *ctx = calloc(1, sizeof *ctx);
  if (!ctx) scr_h2_oom();
  ctx->proto = SCR_NET_PROTO_H2;
  ctx->rc = 1;
  ctx->http1_ctx = http1_ctx;
  scr_h2_srv_set_connect_protocol(ctx, enable_connect_protocol);
  ctx->unknown_protocol_timeout = unknown_timeout;
  scr_net_server_enable_http_timeout_surface(s);
  scr_net_server_set_http_ctx(s, ctx);
  scr_net_server_set_proto_settle(s, &scr_h2_srv_ctx_settle);
  scr_net_server_set_proto_close(s, &scr_h2_srv_close_sessions);
  if (handler != NULL) scr_h2_request_hook(ctx, handler, (void *)fn, false);
  return scr_tls_server_wrap_h2(s, cert, cert_len, key, key_len, &scr_h2_on_connection, ctx,
                                &scr_h2_srv_ctx_free_v, &scr_h2_unknown_protocol, sni_cb, sni_answer_fn);
}

/* The h2 ctx behind a net server handle; NULL when the server is not an
 * h2c server (the proto tag keeps scr_http.c's parser family apart). */
static ScrH2SrvCtx *scr_h2_server_ctx(ScrNetServer *s) {
  ScrH2SrvCtx *ctx = (ScrH2SrvCtx *)scr_net_server_get_http_ctx(s);
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_H2) return NULL;
  return ctx;
}

/* createSecureServer(options, handler): the eager COMPAT handler is the
 * first 'request' listener over the ALPN=h2 server — the
 * create_server_req route, secured. */
ScrNetServer *scr_http2_create_secure_server_req(const char *cert, size_t cert_len,
                                                   const char *key, size_t key_len,
                                                   ScrClosure *handler /*moves, nullable*/,
                                                   ScrHttpReqFn fn,
                                                   bool enable_connect_protocol,
                                                   double unknown_timeout) {
  ScrNetServer *s = scr_http2_create_secure_server(cert, cert_len, key, key_len,
                                                    enable_connect_protocol, unknown_timeout);
  if (handler != NULL) {
    ScrH2SrvCtx *ctx = s != NULL ? scr_h2_server_ctx(s) : NULL;
    if (ctx != NULL) {
      scr_h2_place_compat(ctx);
      scr_net_ls_add(&ctx->request_ls, handler, (void *)fn, false);
    } else {
      scr_closure_release(handler);
    }
  }
  return s;
}

/* createSecureServer with a RUNTIME options record (the divergence-66
 * stance): allowHTTP1 picks the flavor — truthy is the https/HTTP-1.1
 * compatibility server, absent or falsy the ALPN=h2 server — cert/key
 * ride the shared TLS server walk (scr_tls.c: out-of-bounds members
 * throw the catchable runtime fence), and the h2 session-tuning keys
 * drop exactly like the literal walk ignores them. NULL + pending
 * exception when the walk fences. */
static bool scr_h2_unknown_timeout_opt(const ScrDyn *opts, double *out) {
  if (opts == NULL) return true;
  if (opts->kind == SCR_DYN_TYPED_REF) {
    ScrDyn *plain = scr_dyn_typed_ref_materialize(opts);
    if (plain == NULL) return false;
    bool ok = scr_h2_unknown_timeout_opt(plain, out);
    scr_dyn_release(plain);
    return ok;
  }
  if (opts->kind != SCR_DYN_OBJ) return true;
  if (!scr_dyn_obj_enumerable(opts, "unknownProtocolTimeout", 22)) return true;
  ScrDyn *v = scr_dyn_obj_read(opts, "unknownProtocolTimeout", 22);
  if (v == NULL) return !scr_exc_pending();
  if (v->kind == SCR_DYN_UNDEF) {
    scr_dyn_release(v);
    return true;
  }
  if (v->kind != SCR_DYN_NUM) {
    scr_dyn_prop_type_fail("options.unknownProtocolTimeout", "of type number", v);
    scr_dyn_release(v);
    return false;
  }
  double n = v->v.num;
  scr_dyn_release(v);
  char recv[48], msg[192];
  if (!(isfinite(n) && trunc(n) == n)) {
    scr_num_received(n, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"options.unknownProtocolTimeout\" is out of range. It must "
                       "be an integer. Received %s",
                       recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  if (n < 0 || n > 4294967295.0) {
    scr_num_received(n, recv);
    int len = snprintf(msg, sizeof msg,
                       "The value of \"options.unknownProtocolTimeout\" is out of range. It must "
                       "be >= 0 && <= 4294967295. Received %s",
                       recv);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
    return false;
  }
  *out = n;
  return true;
}

ScrNetServer *scr_http2_create_secure_server_dyn(const ScrDyn *opts /*borrowed*/,
                                                  ScrClosure *handler /*moves, nullable*/,
                                                  ScrHttpReqFn fn) {
  bool allow_http1 = false;
  double unknown_timeout = 10000.0;
  if (!scr_h2_unknown_timeout_opt(opts, &unknown_timeout)) {
    scr_closure_release(handler);
    return NULL;
  }
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    for (size_t i = 0; i < scr_dyn_obj_count(opts); i++) {
      if (strcmp(scr_dyn_obj_prop_at(opts, i).key, "allowHTTP1") == 0) {
        allow_http1 = scr_dyn_truthy(scr_dyn_obj_value_at(opts, i));
      }
    }
  }
  ScrBytes *cert, *key;
  if (!scr_tls_srv_opts_walk(opts, "http2.createSecureServer", &cert, &key, NULL)) {
    scr_closure_release(handler);
    return NULL;
  }
  /* allowHTTP1 is Node's dual-ALPN server (h2 and HTTP/1.1 on one TLS
   * endpoint) — the same build the literal options take. An HTTP/1.1-only
   * server would refuse the h2 clients Node accepts. */
  ScrNetServer *s = allow_http1
      ? scr_http2_create_secure_server_allow_http1(
            (const char *)cert->data, cert->len, (const char *)key->data, key->len, handler, fn,
            NULL, NULL, false, unknown_timeout)
      : scr_http2_create_secure_server_req((const char *)cert->data, cert->len,
                                            (const char *)key->data, key->len, handler, fn,
                                            false, unknown_timeout);
  scr_bytes_release(cert);
  scr_bytes_release(key);
  return s;
}

static void scr_h2_unknown_destroy_tick(ScrClosure *cb) {
  scr_box_set_f64(cb->caps[1], 0);
  ScrNetSocket *sock = scr_box_get_ref(cb->caps[0]);
  if (sock == NULL) return;
  if (!scr_net_sock_destroyed(sock)) scr_net_sock_destroy(sock);
  scr_net_sock_release(sock);
}

static void scr_h2_unknown_error(ScrClosure *cb, ScrStr *msg) {
  (void)msg;
  ScrNetSocket *sock = scr_box_get_ref(cb->caps[0]);
  if (sock == NULL) return;
  if (!scr_net_sock_destroyed(sock)) scr_net_sock_destroy(sock);
  scr_net_sock_release(sock);
}

static void scr_h2_unknown_close(ScrClosure *cb) {
  double handle = scr_box_get_f64(cb->caps[1]);
  if (handle < 1) return;
  scr_box_set_f64(cb->caps[1], 0);
  scr_clear_interval(handle);
}

static void scr_h2_unknown_protocol(void *ctx, ScrNetSocket *sock) {
  ScrH2SrvCtx *srv = (ScrH2SrvCtx *)ctx;
  if (scr_net_sock_destroyed(sock)) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&srv->unknown_protocol_ls, &snap);
  if (n > 0) {
    ScrNetServer *server = scr_net_sock_server(sock);
    scr_dyn_this_push(server, SCR_DYNH_NET_SERVER);
    for (size_t i = 0; i < n; i++) {
      if (!scr_exc_pending()) ((ScrNetConnFn)snap[i].fn)(snap[i].cb, scr_net_sock_retain(sock));
      scr_closure_release(snap[i].cb);
    }
    scr_dyn_this_pop();
    free(snap);
    return;
  }
  free(snap);
  static const char text[] =
      "HTTP/1.0 403 Forbidden\r\n"
      "Content-Type: text/plain\r\n"
      "\r\n"
      "Missing ALPN Protocol, expected `h2` to be available.\n"
      "If this is a HTTP request: The server was not configured with the `allowHTTP1` "
      "option or a listener for the `unknownProtocol` event.\n";
  ScrClosure *on_error = scr_closure_new((void *)&scr_h2_unknown_error, 1);
  on_error->caps[0] = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(on_error->caps[0], scr_net_sock_retain(sock));
  scr_net_sock_on_error(sock, on_error, (ScrChildErrFn)&scr_h2_unknown_error, true);
  ScrStr *body = scr_str_new(text, sizeof text - 1);
  scr_net_sock_end_str(sock, body);
  scr_str_release(body);
  ScrClosure *tick = scr_closure_new((void *)&scr_h2_unknown_destroy_tick, 2);
  tick->caps[0] = scr_box_new_obj(&scr_net_sock_retain_v, &scr_net_sock_release_v, NULL);
  scr_box_set_ref(tick->caps[0], scr_net_sock_retain(sock));
  tick->caps[1] = scr_box_new(SCR_BOX_F64);
  ScrClosure *clear = scr_closure_new((void *)&scr_h2_unknown_close, 2);
  clear->caps[0] = scr_box_retain(tick->caps[0]);
  clear->caps[1] = scr_box_retain(tick->caps[1]);
  scr_net_sock_on_close(sock, clear, true);
  double handle = scr_set_timeout_handle(tick, srv->unknown_protocol_timeout);
  if (handle > 0) {
    scr_box_set_f64(tick->caps[1], handle);
    scr_timer_unref(handle);
  }
}

void scr_http2_server_on_unknown_protocol(ScrNetServer *s, ScrClosure *cb,
                                           ScrNetConnFn fn, bool once) {
  ScrH2SrvCtx *ctx = scr_h2_server_ctx(s);
  if (ctx == NULL || scr_net_server_settled(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->unknown_protocol_ls, cb, (void *)fn, once);
}

void scr_http2_server_on_stream(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrH2StreamFn fn,
                                 bool once) {
  ScrH2SrvCtx *ctx = scr_h2_server_ctx(s);
  if (ctx == NULL || scr_net_server_settled(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_server_notify_new_listener(s, "stream");
  if (scr_exc_pending()) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->stream_ls, cb, (void *)fn, once);
}

void scr_http2_server_on_session(ScrNetServer *s, ScrClosure *cb /*moves*/, ScrH2SessionFn fn,
                                  bool once) {
  ScrH2SrvCtx *ctx = scr_h2_server_ctx(s);
  if (ctx == NULL || scr_net_server_settled(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_server_notify_new_listener(s, "session");
  if (scr_exc_pending()) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->session_ls, cb, (void *)fn, once);
}

/* ── the h2c client (http2.connect) ──────────────────────────────────── */

static void scr_h2_on_established(void *ctx) {
  ScrH2Session *s = ctx;
  s->connected = true;
  /* Requests made while connecting initialize now, leaving IDLE; their
   * 'ready' events follow the session's 'connect' (Node's order). */
  for (size_t i = 0; i < s->nstreams; i++) s->streams[i]->ready_state = true;
  if (!s->destroyed && !s->connect_queued) {
    s->connect_queued = true;
    scr_h2_emit_push(SCR_H2_EMIT_SESSION_CONNECT, scr_http2_session_retain(s));
  }
  for (size_t i = 0; i < s->nstreams; i++) {
    if (!s->streams[i]->ready_emitted && !s->streams[i]->destroyed) {
      scr_h2_emit_push(SCR_H2_EMIT_STREAM_READY, scr_http2_stream_retain(s->streams[i]));
    }
  }
}

/* Defined after the session and stream code they walk; the handshake below
 * sends its options' record through them. */
static ScrDyn *scr_h2_settings_spread(const ScrDyn *settings);
static const ScrDyn *scr_h2_settings_view(const ScrDyn *record, ScrDyn **owned);
static bool scr_h2_settings_validate(const ScrDyn *settings);
static size_t scr_h2_settings_pack(const ScrDyn *settings, ScrH2Settings *after, uint8_t *payload);
static void scr_h2_received_text(char *out, size_t cap, const ScrDyn *value);
static void scr_h2_settings_type_error(const ScrDyn *value);
static bool scr_h2_settings_names_a_setting(const ScrDyn *source);

/* Sends this side's SETTINGS frame from a validated record (NULL leaves the
 * frame empty), recording the local record its ACK brings. */
static void scr_h2_send_settings_record(ScrH2Session *s, const ScrDyn *settings) {
  ScrH2Settings after = s->local_settings;
  uint8_t payload[SCR_H2_NSETTINGS * 6];
  /* A handshake record arrives as a spread copy, whose members are data
   * properties, so the packing read runs no getter and cannot throw. */
  size_t n = scr_h2_settings_pack(settings, &after, payload);
  scr_h2_settings_pending_push(s, &after, NULL, NULL);
  scr_h2_send_frame(s, SCR_H2_F_SETTINGS, 0, 0, n > 0 ? payload : NULL, n);
}

/* http2.performServerHandshake(socket[, options]): adopt an already
 * connected socket (ALPN h2 on TLS, prior knowledge on cleartext) as a
 * server session. The session has no owning server, so only the session's
 * own 'stream' listeners see its streams. `settings` is the options'
 * validated record (borrowed, nullable). */
static ScrH2Session *scr_h2_handshake_with(ScrNetSocket *sock /*borrowed*/,
                                              const ScrDyn *settings /*borrowed, nullable*/,
                                              size_t max_session_memory) {
  /* Node binds a socket to one session: a second handshake over it (or over
   * a socket a server or client session already owns) is SOCKET_BOUND rather
   * than two sessions reading one socket. A bound socket reports the binding
   * even after it closed, as Node's check does. */
  if (sock != NULL && scr_net_sock_h2_bound(sock)) {
    static const char text[] = "The socket is already bound to an Http2Session";
    scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_SOCKET_BOUND");
    return NULL;
  }
  if (sock == NULL || scr_net_sock_destroyed(sock)) {
    static const char text[] = "The \"socket\" argument must be an instance of net.Socket";
    scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_INVALID_ARG_TYPE");
    return NULL;
  }
  scr_http2_install();
  ScrH2Session *sess = scr_h2_session_new(false);
  /* the options' budget takes over the default 10 MB before any stream can
   * be admitted */
  sess->max_session_memory = max_session_memory;
  sess->sock = scr_net_sock_retain(sock);
  /* the socket may still own the parser's connection from an upgrade or
   * CONNECT handover: take it over and release that context */
  scr_net_sock_adopt_native_reader(sock, &scr_h2_on_data, &scr_h2_on_eof, &scr_h2_on_closed,
                                    sess, &scr_h2_session_ctx_free);
  /* the session's setTimeout rides the socket's idle timer: the handshake
   * path forwards its fire exactly as the accepted-connection and client
   * paths do */
  scr_net_sock_set_native_events(sock, &scr_h2_on_timeout, &scr_h2_on_err);
  scr_net_sock_set_native_write_progress(sock, &scr_h2_on_write_progress);
  scr_net_sock_set_native_http_timeout(sock, &scr_h2_srv_socket_timeout);
  /* the server's own idle timeout (server.timeout / setTimeout) arms each
   * accepted session's socket, as Node's Http2Server applies it per session —
   * and the forwarding decision is captured here, as Node captures it */
  ScrNetServer *netsrv = scr_net_sock_server(sock);
  double server_idle_ms = netsrv != NULL ? scr_net_server_idle_ms(netsrv) : 0;
  sess->srv_timeout_forward = server_idle_ms > 0;
  if (server_idle_ms > 0) scr_h2_socket_set_timeout(sock, server_idle_ms);
  if (server_idle_ms > 0) scr_h2_srv_timeout_arm(sess, server_idle_ms);
  scr_net_sock_set_h2_bound(sock);
  /* The options' settings record goes out with the first SETTINGS frame, so
   * the peer sees every configured limit; localSettings takes the record
   * when the peer ACKs the frame (the ACKED record is what Node answers),
   * and the receive limits apply from the pending frame's record. */
  scr_h2_send_settings_record(sess, settings);
  /* Node resumes the socket it takes over: a paused one would never read the
   * preface */
  scr_net_sock_release(scr_net_sock_resume(sock));
  /* The socket is already connected: Node fires the session's 'connect'
   * (session, socket) after this call returns, so listeners attached next
   * observe it (the deferred emit runs after the current work). */
  if (!sess->connect_queued && !sess->destroyed) {
    sess->connect_queued = true;
    scr_h2_emit_push(SCR_H2_EMIT_SESSION_CONNECT, scr_http2_session_retain(sess));
  }
  return scr_http2_session_retain(sess); /* the socket's ctx holds its own */
}

ScrH2Session *scr_http2_perform_server_handshake(ScrNetSocket *sock /*borrowed*/) {
  return scr_h2_handshake_with(sock, NULL, SCR_H2_DEFAULT_SESSION_MEMORY);
}

/* performServerHandshake(socket, options): the options' settings record is
 * the session's, so every setting it names goes out in the first SETTINGS
 * frame and takes effect when the peer ACKs it (the advertised limits are
 * what the peer sees; the receive limits of the session are the local
 * record), and maxSessionMemory (megabytes, Node's default 10) is the
 * budget the stream-admission checks count against, floored at one
 * megabyte. Invalid settings throw Node's error rather than being dropped. */
ScrH2Session *scr_http2_perform_server_handshake_opts(ScrNetSocket *sock /*borrowed*/,
                                                       const ScrDyn *opts /*borrowed*/) {
  size_t max_session_memory = SCR_H2_DEFAULT_SESSION_MEMORY;
  ScrDyn *settings = NULL;
  if (opts != NULL && opts->kind == SCR_DYN_OBJ) {
    /* Node spreads the options and then the settings before it reads them,
     * so an accessor is read through a property access here too. */
    ScrDyn *memory = scr_dyn_option_read(opts, "maxSessionMemory", 16); /* +1 */
    if (memory == NULL) return NULL; /* the getter threw */
    /* Node reads only a number here; any other value states nothing and the
     * default stands. */
    if (memory->kind == SCR_DYN_NUM) max_session_memory = scr_h2_memory_budget(memory->v.num);
    scr_dyn_release(memory);
    ScrDyn *record = scr_dyn_option_read(opts, "settings", 8); /* +1 */
    if (record == NULL) return NULL; /* the getter threw */
    if (record->kind != SCR_DYN_UNDEF) {
      settings = scr_h2_settings_spread(record); /* +1 */
      if (settings == NULL) { /* a settings getter threw while the record was copied */
        scr_dyn_release(record);
        return NULL;
      }
      if (settings->kind != SCR_DYN_OBJ && settings->kind != SCR_DYN_UNDEF) {
        char received[256];
        scr_h2_received_text(received, sizeof received, record);
        char text[512];
        int n = snprintf(text, sizeof text,
                         "The \"options.settings\" property must be of type object. Received %s",
                         received);
        scr_throw_error_msg_code(SCR_ERR_TYPE, text, (size_t)n, "ERR_INVALID_ARG_TYPE");
        scr_dyn_release(settings);
        scr_dyn_release(record);
        return NULL;
      }
      if (!scr_h2_settings_validate(settings)) {
        scr_dyn_release(settings);
        scr_dyn_release(record);
        return NULL;
      }
    }
    scr_dyn_release(record);
  }
  ScrH2Session *sess = scr_h2_handshake_with(sock, settings, max_session_memory);
  scr_dyn_release(settings);
  return sess;
}

/* ASCII case-insensitive compare of `n` bytes against a lowercase literal:
 * the URL parser lowercases the scheme before Node compares it, so
 * "HTTP://h" is an http authority. */
static bool scr_h2_scheme_is(const char *s, size_t n, const char *lit) {
  for (size_t i = 0; i < n; i++) {
    char ch = s[i];
    if (ch >= 'A' && ch <= 'Z') ch = (char)(ch + 32);
    if (ch != lit[i]) return false;
  }
  return lit[n] == '\0';
}

/* The URL parser's refusal for an authority it cannot hold: Node's bare
 * "Invalid URL" TypeError, thrown before any socket exists. */
static ScrH2Session *scr_h2_connect_invalid_url(ScrClosure *cb /*moves, nullable*/) {
  if (cb) scr_closure_release(cb);
  static const char text[] = "Invalid URL";
  scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_INVALID_URL");
  return NULL;
}

/* http2.connect(authority[, listener]): an http authority dials h2c
 * prior knowledge — the preface and SETTINGS go out immediately (the
 * socket buffers until the dial lands). An httpS authority dials the
 * TLS client transport with ALPN ["h2"] (scr_tls.c — linked whenever
 * this unit is): the same preface/SETTINGS buffer through the handshake
 * and everything after establishment is protocol-identical. `ca`
 * replaces the client trust anchors (NULL = none) and
 * reject_unauthorized false disables the verify gate — the local-CA
 * self-connect shapes. Throws catchably on unparsable input. */
ScrH2Session *scr_http2_connect(ScrStr *url /*borrowed*/, bool reject_unauthorized,
                                 const char *ca /*borrowed, NULL = none*/, size_t ca_len,
                                 ScrClosure *cb /*moves, nullable*/, ScrH2ConnectFn fn) {
  const char *p = url->data;
  const char *end = p + url->len;
  /* Node hands the authority to `new URL()` and dials what it parsed, so
   * WHATWG URL parsing decides what is a URL at all: leading and trailing C0
   * control or space are trimmed, the scheme is read and compared
   * lowercased, slashes and userinfo the authority carries are skipped, and
   * a port that is not digits below 65536 or a host the grammar cannot hold
   * is a bare "Invalid URL" TypeError before any socket exists. The dial's
   * own validation never decides for an unparsable authority. */
  while (p < end && (unsigned char)*p <= 0x20) p++;
  while (end > p && (unsigned char)end[-1] <= 0x20) end--;
  if (p == end) {
    return scr_h2_connect_invalid_url(cb);
  }
  const char *sep = NULL;
  for (const char *s = p; s + 2 < end; s++) {
    if (s[0] == ':' && s[1] == '/' && s[2] == '/') {
      sep = s;
      break;
    }
  }
  size_t scheme_len;
  const char *host;
  if (sep != NULL) {
    scheme_len = (size_t)(sep - p);
    host = sep + 3;
  } else {
    /* a scheme spelled without "//": "http:host" is the form the parser
     * completes to an authority, and "name:rest" under any other scheme is
     * Node's unsupported-protocol answer. */
    const char *colon = NULL;
    for (const char *s = p; s < end; s++) {
      if (*s == ':') {
        colon = s;
        break;
      }
    }
    if (colon == NULL) {
      return scr_h2_connect_invalid_url(cb);
    }
    scheme_len = (size_t)(colon - p);
    host = colon + 1;
  }
  /* the scheme grammar: a letter, then letters, digits, "+", "-" and "." */
  bool scheme_ok = scheme_len > 0;
  for (size_t i = 0; scheme_ok && i < scheme_len; i++) {
    char ch = p[i];
    bool alpha = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
    scheme_ok = alpha || (i > 0 && ((ch >= '0' && ch <= '9') || ch == '+' || ch == '-' ||
                                    ch == '.'));
  }
  if (!scheme_ok) {
    return scr_h2_connect_invalid_url(cb);
  }
  bool secure = scheme_len == 5 && scr_h2_scheme_is(p, scheme_len, "https");
  if (!secure && !(scheme_len == 4 && scr_h2_scheme_is(p, scheme_len, "http"))) {
    /* Node's ERR_HTTP2_UNSUPPORTED_PROTOCOL, the scheme as the parser
     * lowercases it: `protocol "ftp:" is unsupported.` */
    char lowered[41];
    size_t n = scheme_len > 40 ? 40 : scheme_len;
    for (size_t i = 0; i < n; i++) {
      char ch = p[i];
      lowered[i] = (ch >= 'A' && ch <= 'Z') ? (char)(ch + 32) : ch;
    }
    if (cb) scr_closure_release(cb);
    char msg[96];
    int m = snprintf(msg, sizeof msg, "protocol \"%.*s:\" is unsupported.", (int)n, lowered);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)m, "ERR_HTTP2_UNSUPPORTED_PROTOCOL");
    return NULL;
  }
  /* WHATWG runs over any "/" and "\" between the scheme and the authority:
   * "http:///h" names h. */
  while (host < end && (*host == '/' || *host == '\\')) host++;
  /* the authority ends at the path, query or fragment */
  const char *auth_end = host;
  while (auth_end < end && *auth_end != '/' && *auth_end != '\\' && *auth_end != '?' &&
         *auth_end != '#') {
    auth_end++;
  }
  /* userinfo ends at the authority's last "@" and is not dialed */
  const char *at = NULL;
  for (const char *s = host; s < auth_end; s++) {
    if (*s == '@') at = s;
  }
  if (at != NULL) host = at + 1;
  const char *host_end = host;
  while (host_end < auth_end && *host_end != ':') host_end++;
  size_t hlen = (size_t)(host_end - host);
  /* an empty host, or one carrying a character the URL host grammar cannot
   * hold (a space, a control character, or "#/?:<>@\^|"), is Invalid URL */
  bool host_ok = hlen > 0;
  for (size_t i = 0; host_ok && i < hlen; i++) {
    unsigned char ch = (unsigned char)host[i];
    if (ch <= 0x20 || ch == 0x7f) {
      host_ok = false;
    } else if (ch == '#' || ch == '/' || ch == ':' || ch == '<' || ch == '>' || ch == '?' ||
               ch == '@' || ch == '\\' || ch == '^' || ch == '|') {
      host_ok = false;
    }
  }
  if (!host_ok) {
    return scr_h2_connect_invalid_url(cb);
  }
  double default_port = secure ? 443 : 80;
  double port = default_port;
  if (host_end < auth_end && *host_end == ':') {
    /* a port is present: WHATWG URL rules — digits only, below 65536 */
    const char *q = host_end + 1;
    if (q < auth_end && *q >= '0' && *q <= '9') {
      double parsed = 0;
      while (q < auth_end && *q >= '0' && *q <= '9') {
        parsed = parsed * 10 + (*q - '0');
        q++;
      }
      if (parsed > 65535 || q != auth_end) {
        return scr_h2_connect_invalid_url(cb);
      }
      port = parsed;
    } else if (q != auth_end) {
      return scr_h2_connect_invalid_url(cb);
    }
  }
  ScrH2Session *s = scr_h2_session_new(true);
  ScrStr *host_str = scr_str_new(host, hlen);
  /* Resolve for the dial only (the http client's rule): the TLS wrap below
   * takes host_str, the NAME, because that is what SNI and verification
   * must see. */
  ScrStr *dial_addr = scr_net_blocking_lookup(host_str);
  ScrNetSocket *sock = scr_net_connect(port, dial_addr, NULL);
  scr_str_release(dial_addr);
  if (sock == NULL) {
    /* The dial failed with its own exception pending (a host that does not
     * resolve, a port the net layer refuses): there is no socket to install
     * the reader on, so the half-built session is released and the throw
     * reaches the caller like every other connect argument error. */
    scr_str_release(host_str);
    if (cb) scr_closure_release(cb);
    scr_http2_session_release(s);
    return NULL;
  }
  /* :authority — host[:port], the port elided when it is the default. The
   * port was range-checked by the parse above, so the cast to int never
   * sees an out-of-range value. */
  ScrH2Buf auth = {0};
  scr_h2_buf_put(&auth, host, hlen);
  if (port != default_port) {
    char pbuf[16];
    int n = snprintf(pbuf, sizeof pbuf, ":%d", (int)port);
    scr_h2_buf_put(&auth, pbuf, (size_t)n);
  }
  scr_h2_buf_u8(&auth, 0); /* NUL-terminate; len tracks the text */
  auth.len--;
  if (secure) scr_tls_h2_client_wrap(sock, host_str, reject_unauthorized, ca, ca_len);
  scr_str_release(host_str);
  s->sock = sock; /* scr_net_connect returned +1 — the session takes it */
  /* stash the authority in the session's hblock buf slot? No — its own
   * field: reuse rbuf? Neither: a dedicated malloc. */
  s->authority = auth.data;
  s->authority_len = auth.len;
  if (cb) scr_net_ls_add(&s->connect_ls, cb, (void *)fn, true);
  scr_net_sock_set_native_reader(sock, &scr_h2_on_data, &scr_h2_on_eof, &scr_h2_on_closed,
                                  s, &scr_h2_session_ctx_free);
  scr_net_sock_set_native_events(sock, &scr_h2_on_timeout, &scr_h2_on_err);
  scr_net_sock_set_native_write_progress(sock, &scr_h2_on_write_progress);
  scr_net_sock_set_h2_bound(sock);
  scr_net_sock_set_native_established(sock, &scr_h2_on_established);
  scr_net_sock_write_native(sock, SCR_H2_PREFACE, 24);
  scr_h2_send_settings(s, 0xffffffffu);
  /* TWO owners now: the socket's native ctx and the returned handle. */
  return scr_http2_session_retain(s);
}

/* client.request(headers?, { endStream? }): sends HEADERS now (requests
 * before the dial lands ride the socket's write buffer). end_stream:
 * -1 = default (END_STREAM iff the method carries no payload), 0/1
 * explicit. Returns the stream +1. */
static void scr_h2_stream_mark_ready_tick(ScrClosure *cb) {
  ScrH2Stream *st = (ScrH2Stream *)scr_box_get_ref(cb->caps[0]);
  st->ready_state = true;
  scr_http2_stream_release(st);
}

/* Send the requests a concurrency slot held back, in request order, while
 * the peer's maxConcurrentStreams allows (Node defers the HEADERS block and
 * fires 'ready' when it actually goes out). */
static void scr_h2_session_flush_deferred_mode(ScrH2Session *s, bool force) {
  while (s->ndeferred > 0 && !s->destroyed && (force || !s->closed)) {
    uint32_t limit = s->remote_settings.max_concurrent_streams;
    if (!force && limit != 0xffffffffu && s->client_live >= (size_t)limit) break;
    ScrH2Stream *st = s->deferred[0];
    memmove(s->deferred, s->deferred + 1, (s->ndeferred - 1) * sizeof *s->deferred);
    s->ndeferred--;
    st->deferred = false;
    st->id = s->next_stream_id;
    s->next_stream_id += 2;
    s->client_live++;
    st->slot_held = true;
    scr_h2_send_headers(s, st->id, &st->deferred_block, st->deferred_end);
    free(st->deferred_block.data);
    st->deferred_block.data = NULL;
    st->deferred_block.len = st->deferred_block.cap = 0;
    if (st->deferred_end) {
      scr_h2_stream_mark_local_closed(st);
    } else {
      /* a body the program wrote while the block was held back */
      scr_h2_stream_flush(st);
    }
    scr_h2_stream_maybe_release_slot(st);
    if (s->connected) {
      ScrClosure *mark = scr_closure_new((void *)&scr_h2_stream_mark_ready_tick, 1);
      mark->caps[0] = scr_box_new_obj(scr_http2_stream_retain_v, scr_http2_stream_release_v, NULL);
      scr_box_set_ref(mark->caps[0], scr_http2_stream_retain(st));
      scr_next_tick(mark);
    }
    scr_http2_stream_release(st); /* the queue's ref */
    if (scr_exc_pending()) break;
  }
}

static void scr_h2_session_flush_deferred(ScrH2Session *s) {
  scr_h2_session_flush_deferred_mode(s, false);
}

static void scr_h2_doomed_tick(ScrClosure *cb);

/* The header object Node's client exposes for a request: the caller's
 * headers with the pseudo set filled in from the session's defaults. It is
 * the `sentHeaders` readback and the `created` message's headers, and Node
 * uses the same object for a request whose session cannot open a stream. */
static ScrDyn *scr_h2_request_headers_dom(ScrH2Session *s, ScrArr *pairs /*borrowed, nullable*/) {
  ScrStr *method = scr_h2_pairs_pseudo(pairs, ":method");
  ScrStr *path = scr_h2_pairs_pseudo(pairs, ":path");
  ScrStr *scheme = scr_h2_pairs_pseudo(pairs, ":scheme");
  ScrStr *authority = scr_h2_pairs_pseudo(pairs, ":authority");
  ScrStr *protocol = scr_h2_pairs_pseudo(pairs, ":protocol");
  bool plain_connect = method != NULL && scr_h2_name_is(method, "CONNECT") && protocol == NULL;
  const char *def_scheme = s->sock != NULL && scr_net_sock_encrypted(s->sock) ? "https" : "http";
  ScrArr *sent = scr_arr_new(SCR_ELEM_STR, 8);
  scr_arr_push_ref(sent, scr_str_new(":method", 7));
  scr_arr_push_ref(sent, method != NULL ? scr_str_retain(method) : scr_str_new("GET", 3));
  scr_arr_push_ref(sent, scr_str_new(":authority", 10));
  scr_arr_push_ref(sent, authority != NULL
                            ? scr_str_retain(authority)
                            : scr_str_new(s->authority != NULL ? s->authority : "",
                                          s->authority_len));
  if (!plain_connect) {
    scr_arr_push_ref(sent, scr_str_new(":scheme", 7));
    scr_arr_push_ref(sent, scheme != NULL ? scr_str_retain(scheme)
                                          : scr_str_new(def_scheme, strlen(def_scheme)));
    scr_arr_push_ref(sent, scr_str_new(":path", 5));
    scr_arr_push_ref(sent, path != NULL ? scr_str_retain(path) : scr_str_new("/", 1));
  }
  size_t npairs = pairs != NULL ? (size_t)scr_arr_len(pairs) : 0;
  for (size_t i = 0; i < npairs; i++) scr_arr_push_ref(sent, scr_arr_get_ref(pairs, (double)i));
  ScrDyn *headers = scr_h2_pairs_to_dom(sent, 0);
  scr_arr_release(sent);
  if (method) scr_str_release(method);
  if (path) scr_str_release(path);
  if (scheme) scr_str_release(scheme);
  if (authority) scr_str_release(authority);
  if (protocol) scr_str_release(protocol);
  return headers;
}

static void scr_h2_stream_set_origin(ScrH2Stream *st) {
  const ScrDyn *scheme = scr_dyn_obj_get(st->sent_headers_dom, ":scheme", 7);
  const ScrDyn *authority = scr_dyn_obj_get(st->sent_headers_dom, ":authority", 10);
  if (scheme == NULL || authority == NULL || scheme->kind != SCR_DYN_STR ||
      authority->kind != SCR_DYN_STR) {
    return;
  }
  ScrH2Buf text = {0};
  scr_h2_buf_put(&text, scheme->v.str->data, scheme->v.str->len);
  scr_h2_buf_put(&text, "://", 3);
  scr_h2_buf_put(&text, authority->v.str->data, authority->v.str->len);
  free(st->origin);
  st->origin = text.data;
  st->origin_len = text.len;
}

/* A request a session that can no longer open streams answers on the
 * returned stream: Node keeps the session-state failure out of the call for
 * exactly this reason (a retry from a stream's error handler must not
 * throw), then destroys the stream on the next tick with the error and a
 * close at rst 2. */
static ScrH2Stream *scr_h2_request_doomed(ScrH2Session *s, bool destroyed,
                                           ScrArr *pairs /*borrowed, nullable*/) {
  ScrH2Stream *st = scr_h2_stream_new(s, 0);
  st->doomed = true;
  st->doomed_destroyed = destroyed;
  st->deferred = true; /* nothing of it reaches the wire */
  /* Node's request() publishes created at the end of the call even though
   * the session can no longer open a stream; the message carries the
   * caller's headers, and the destroy it schedules publishes close and
   * error. */
  ScrDyn *headers = scr_h2_request_headers_dom(s, pairs);
  scr_h2_dc_publish_headers(SCR_H2_DC_CLIENT_CREATED, st, headers);
  scr_dyn_release(headers);
  ScrClosure *cb = scr_closure_new((void *)&scr_h2_doomed_tick, 1);
  cb->caps[0] = scr_box_new_obj(scr_http2_stream_retain_v, scr_http2_stream_release_v, NULL);
  scr_box_set_ref(cb->caps[0], scr_http2_stream_retain(st));
  scr_next_tick(cb);
  return st;
}

static void scr_h2_doomed_tick(ScrClosure *cb) {
  /* scr_box_get_ref hands back a counted reference: every path releases it */
  ScrH2Stream *st = scr_box_get_ref(cb->caps[0]);
  if (st == NULL) return;
  if (st->destroyed || st->close_emitted) {
    scr_http2_stream_release(st);
    return;
  }
  bool destroyed = st->doomed_destroyed;
  const char *text = destroyed ? "The session has been destroyed"
                               : "New streams cannot be created after receiving a GOAWAY";
  const char *code = destroyed ? "ERR_HTTP2_INVALID_SESSION" : "ERR_HTTP2_GOAWAY_SESSION";
  ScrStr *m = scr_str_new(text, strlen(text));
  ScrError *e = scr_error_new(SCR_ERR_ERROR, m);
  scr_error_set_code(e, code);
  scr_h2_err_override = e;
  /* Node's destroy publishes the close channel as the close begins and the
   * error channel ahead of the 'error' listeners; this deferred destroy is
   * the whole of the stream's life, so it owes both. */
  scr_h2_dc_close(st);
  scr_h2_dc_publish_error(st, m);
  /* An async iterator is Node's internal error listener while the loop
   * reads, so a stream read with for await rejects its pending next()
   * instead of taking the unhandled 'error' path. This deferred error is
   * the one a request made on an already closed session carries, so it must
   * follow the same rule the stream's own error path does. */
  scr_h2_iter_error(st, m);
  if (st->err_ls.n > 0 ||
      (st->compat_req == NULL && st->compat_res == NULL && st->iter == NULL)) {
    scr_net_fire_err_this(&st->err_ls, m, st, SCR_DYNH_H2_STREAM);
  }
  scr_h2_err_override = NULL;
  scr_error_release(e);
  scr_str_release(m);
  st->rst_code = 2 /* NGHTTP2_INTERNAL_ERROR */;
  st->suppress_rst_error = true;
  scr_http2_stream_close(st, 2, NULL);
  scr_http2_stream_release(st);
}

ScrH2Stream *scr_http2_session_request(ScrH2Session *s, ScrArr *pairs /*borrowed, nullable*/,
                                        ScrArr *sensitive,
                                        bool sensitive_given, double end_stream,
                                        bool wait_trailers) {
  if (s->destroyed || s->closed || s->goaway_recv || !s->client) {
    if (!s->client) {
      scr_throw_error_msg_code(SCR_ERR_ERROR,
                               "New streams cannot be created after the session has been destroyed",
                               63, "ERR_HTTP2_INVALID_SESSION");
      return NULL;
    }
    /* Node destroys a closed session as soon as its last stream settles, so
     * a session whose streams are all gone reports the same state a
     * destroyed session does; one that still carries a stream is only
     * closed. */
    return scr_h2_request_doomed(s, s->destroyed || s->nstreams == 0, pairs);
  }
  if (!scr_h2_regular_names_valid(pairs)) return NULL; /* no stream was created */
  ScrStr *method = scr_h2_pairs_pseudo(pairs, ":method");
  ScrStr *path = scr_h2_pairs_pseudo(pairs, ":path");
  ScrStr *scheme = scr_h2_pairs_pseudo(pairs, ":scheme");
  ScrStr *authority = scr_h2_pairs_pseudo(pairs, ":authority");
  ScrStr *protocol = scr_h2_pairs_pseudo(pairs, ":protocol");
  /* Node's prepareRequestHeadersObject: a CONNECT without :protocol (an
   * extended CONNECT keeps the regular pseudo set) carries :authority and
   * neither :scheme nor :path, and each violation is a synchronous throw
   * before any stream exists. */
  bool plain_connect = method != NULL && scr_h2_name_is(method, "CONNECT") && protocol == NULL;
  if (plain_connect) {
    const char *code = NULL;
    const char *text = NULL;
    size_t text_len = 0;
    if (authority == NULL) {
      code = "ERR_HTTP2_CONNECT_AUTHORITY";
      text = ":authority header is required for CONNECT requests";
      text_len = sizeof(":authority header is required for CONNECT requests") - 1;
    } else if (scheme != NULL) {
      code = "ERR_HTTP2_CONNECT_SCHEME";
      text = "The :scheme header is forbidden for CONNECT requests";
      text_len = sizeof("The :scheme header is forbidden for CONNECT requests") - 1;
    } else if (path != NULL) {
      code = "ERR_HTTP2_CONNECT_PATH";
      text = "The :path header is forbidden for CONNECT requests";
      text_len = sizeof("The :path header is forbidden for CONNECT requests") - 1;
    }
    if (code != NULL) {
      scr_str_release(method);
      scr_str_release(path);
      scr_str_release(scheme);
      scr_str_release(authority);
      scr_throw_error_msg_code(SCR_ERR_ERROR, text, text_len, code);
      return NULL;
    }
  }
  /* The block is valid: the stream exists now. A request on a connected
   * session is initialized inside request(), so Node's 'ready' fires before
   * any listener can attach; a connecting session fires it on 'connect' (the
   * emit above). A rejected block above never reaches this point, so it
   * creates no stream. */
  /* The payload-meaningless default (Node's isPayloadMeaningless) and the
   * sent-header readback are both settled before the stream exists. */
  bool end;
  if (end_stream < 0) {
    /* Node's payload-meaningless default: GET/HEAD/DELETE end at HEADERS */
    end = method == NULL ||
          (method->len == 3 && memcmp(method->data, "GET", 3) == 0) ||
          (method->len == 4 && memcmp(method->data, "HEAD", 4) == 0) ||
          (method->len == 6 && memcmp(method->data, "DELETE", 6) == 0);
  } else {
    end = end_stream > 0;
  }
  /* Node defers the request's HEADERS while the peer's advertised
   * maxConcurrentStreams is reached: the stream has no id yet (the
   * `pending` getter still reports false, as Node's does) and its block
   * waits for a slot. */
  uint32_t live_limit = s->remote_settings.max_concurrent_streams;
  bool defer = live_limit != 0xffffffffu && s->client_live >= (size_t)live_limit;
  ScrDyn *sent_headers = scr_h2_request_headers_dom(s, pairs);
  if (!scr_h2_dom_set_sensitive(sent_headers, sensitive, sensitive_given)) {
    scr_dyn_release(sent_headers);
    if (method) scr_str_release(method);
    if (path) scr_str_release(path);
    if (scheme) scr_str_release(scheme);
    if (authority) scr_str_release(authority);
    if (protocol) scr_str_release(protocol);
    return NULL;
  }
  ScrH2Stream *st = scr_h2_stream_new(s, defer ? 0 : s->next_stream_id);
  /* Node submits from requestOnConnect before the stream initializes: the id
   * is taken and the HEADERS go out before anything program-visible runs, so
   * a start or bodySent subscriber that opens another request gets the next
   * id instead of reusing this one. */
  if (!defer) {
    s->next_stream_id += 2;
    s->client_live++;
    st->slot_held = true;
  }
  if (st->sent_headers_dom != NULL) scr_dyn_release(st->sent_headers_dom);
  st->sent_headers_dom = sent_headers;
  scr_h2_stream_set_origin(st);
  st->want_trailers = wait_trailers;
  ScrH2Buf block = {0};
  ScrH2Sensitive names;
  scr_h2_sensitive_init(&names, sensitive);
  {
    const char *text = method ? method->data : "GET";
    size_t text_len = method ? method->len : 3;
    bool never = scr_h2_field_never_indexed(&names, ":method", 7, text_len);
    scr_h2_hpack_encode_ex(&block, ":method", 7, text, text_len, never);
  }
  {
    const char *text = authority ? authority->data : (s->authority ? s->authority : "");
    size_t text_len = authority ? authority->len : s->authority_len;
    bool never = scr_h2_field_never_indexed(&names, ":authority", 10, text_len);
    scr_h2_hpack_encode_ex(&block, ":authority", 10, text, text_len, never);
  }
  if (!plain_connect) {
    /* the default :scheme follows the transport — https over TLS sessions
     * (Node derives it from the connect authority the same way) */
    const char *dscheme = s->sock != NULL && scr_net_sock_encrypted(s->sock) ? "https" : "http";
    const char *stext = scheme ? scheme->data : dscheme;
    size_t stext_len = scheme ? scheme->len : strlen(dscheme);
    bool snever = scr_h2_field_never_indexed(&names, ":scheme", 7, stext_len);
    scr_h2_hpack_encode_ex(&block, ":scheme", 7, stext, stext_len, snever);
    const char *ptext = path ? path->data : "/";
    size_t ptext_len = path ? path->len : 1;
    bool pnever = scr_h2_field_never_indexed(&names, ":path", 5, ptext_len);
    scr_h2_hpack_encode_ex(&block, ":path", 5, ptext, ptext_len, pnever);
  }
  scr_h2_encode_regulars(&block, pairs, &names);
  scr_h2_sensitive_free(&names);
  if (method) scr_str_release(method);
  if (path) scr_str_release(path);
  if (scheme) scr_str_release(scheme);
  if (authority) scr_str_release(authority);
  if (protocol) scr_str_release(protocol);
  if (defer) {
    st->deferred = true;
    st->deferred_end = end;
    st->deferred_block = block; /* the block moves to the stream */
    if (s->ndeferred == s->deferred_cap) {
      s->deferred_cap = s->deferred_cap ? s->deferred_cap * 2 : 4;
      s->deferred = realloc(s->deferred, s->deferred_cap * sizeof *s->deferred);
      if (!s->deferred) scr_h2_oom();
    }
    s->deferred[s->ndeferred++] = scr_http2_stream_retain(st);
  } else {
    scr_h2_send_headers(s, st->id, &block, end);
    free(block.data);
    if (end) {
      /* Node reports endAfterHeaders only on a server stream whose request
       * ended at its HEADERS block; a client stream always answers false. */
      scr_h2_stream_mark_local_closed(st);
    }
  }
  /* Node's request() ends the writable for an empty payload before the
   * stream initializes: bodySent then precedes start, and start precedes
   * created. */
  if (end) {
    st->dc_ended = true;
    if (s->connected) {
      st->dc_body_sent = true;
      scr_h2_dc_publish_stream(SCR_H2_DC_CLIENT_BODY_SENT, st);
    }
  }
  if (s->connected) scr_h2_stream_fire_ready(st);
  if (s->connected && !defer) {
    /* Node initializes a request stream on the next tick, so its state is
     * IDLE until then. A request the concurrency limit holds back stays
     * IDLE until its block actually goes out (flush_deferred marks it). */
    ScrClosure *mark = scr_closure_new((void *)&scr_h2_stream_mark_ready_tick, 1);
    mark->caps[0] = scr_box_new_obj(scr_http2_stream_retain_v, scr_http2_stream_release_v, NULL);
    scr_box_set_ref(mark->caps[0], scr_http2_stream_retain(st));
    scr_next_tick(mark);
  }
  /* Node publishes `created` at the end of request() — for a connecting
   * session before the stream's HEADERS are submitted, for a ready one
   * after start (which fire_ready published above). */
  if (st->sent_headers_dom != NULL) {
    scr_h2_dc_publish_headers(SCR_H2_DC_CLIENT_CREATED, st, st->sent_headers_dom);
  } else {
    scr_h2_dc_publish_stream(SCR_H2_DC_CLIENT_CREATED, st);
  }
  return st; /* the create ref moves out; the session's vector holds its own */
}

/* ── session events + props ──────────────────────────────────────────── */

void scr_http2_session_on_close(ScrH2Session *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->close_ls, cb, NULL, once);
}

/* The session's 'timeout': the underlying socket's idle timer fired (Node
 * forwards the socket's event; the listeners run with this === session). */
void scr_http2_session_on_timeout(ScrH2Session *s, ScrClosure *cb /*moves*/, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->timeout_ls, cb, NULL, once);
}

/* getTimerDuration(msecs, 'msecs'): Node checks the duration before it
 * touches the timer, so a negative or non-finite value throws
 * ERR_OUT_OF_RANGE and leaves the armed timer and its listeners alone. */
static bool scr_h2_timeout_msecs_valid(double msecs) {
  if (isfinite(msecs) && msecs >= 0) return true;
  char recv[48], msg[176];
  scr_num_received(msecs, recv);
  int len = snprintf(msg, sizeof msg,
                     "The value of \"msecs\" is out of range. It must be a non-negative finite number. Received %s",
                     recv);
  scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)len, "ERR_OUT_OF_RANGE");
  return false;
}

/* session.setTimeout(msecs[, callback]): the session socket's idle timer;
 * the callback is registered as a once 'timeout' listener, as Node does. */
/* Http2Server.timeout / setTimeout / on('timeout'): the value lives in the
 * net server (accepted sockets arm from it), the listeners in the h2 server
 * context so their payload is the session. */
double scr_http2_server_timeout_get(ScrNetServer *srv) { return scr_net_server_idle_ms(srv); }

void scr_http2_server_set_timeout_plain(ScrNetServer *srv, double ms) {
  scr_net_server_set_timeout_plain(srv, ms);
}

void scr_http2_server_on_timeout(ScrNetServer *srv, ScrClosure *cb /*moves*/, ScrH2SessionFn fn,
                                 bool once) {
  ScrH2SrvCtx *ctx = srv != NULL ? (ScrH2SrvCtx *)scr_net_server_get_http_ctx(srv) : NULL;
  if (ctx == NULL || ctx->proto != SCR_NET_PROTO_H2) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->timeout_ls, cb, (void *)fn, once);
}

void scr_http2_server_set_timeout_cb(ScrNetServer *srv, double ms, ScrClosure *cb /*moves*/,
                                     ScrH2SessionFn fn) {
  scr_net_server_set_timeout_plain(srv, ms);
  scr_http2_server_on_timeout(srv, cb, fn, false);
}

/* Darwin: the session socket's idle timeout runs on the runtime's timer
 * loop, for the same reason as the server-level timeout above. */
static void scr_h2_session_timeout_tick(ScrClosure *cb) {
  ScrH2Session *s = (ScrH2Session *)scr_box_get_ref(cb->caps[0]); /* +1 */
  s->sock_timeout_handle = 0;
  if (!s->destroyed && !s->close_emitted) {
    scr_http2_session_retain(s);
    scr_net_fire0_this(&s->timeout_ls, s, SCR_DYNH_H2_SESSION);
    scr_http2_session_release(s);
  }
  scr_http2_session_release(s);
}

static void scr_h2_session_timeout_arm(ScrH2Session *s, double ms) {
#ifdef __APPLE__
  if (s->sock_timeout_handle > 0) {
    scr_clear_interval(s->sock_timeout_handle);
    s->sock_timeout_handle = 0;
  }
  s->sock_timeout_ms = ms > 0 ? ms : 0;
  if (!(ms > 0) || s->destroyed || s->close_emitted) return;
  ScrClosure *tick = scr_closure_new((void *)&scr_h2_session_timeout_tick, 1);
  tick->caps[0] = scr_box_new_obj(scr_http2_session_retain_v, scr_http2_session_release_v, NULL);
  scr_box_set_ref(tick->caps[0], scr_http2_session_retain(s));
  double handle = scr_set_timeout_handle(tick, ms);
  if (handle > 0) {
    s->sock_timeout_handle = handle;
    scr_timer_unref(handle);
  }
#else
  (void)s;
  (void)ms;
#endif
}

/* One session timeout, two owners: a server session that inherited
 * server.timeout forwards the deadline to the server's 'timeout' handler
 * (and the default session destroy with no listener), while any other
 * session owns a plain socket timeout. Disabling with setTimeout(0) clears
 * the timer but keeps the inheritance; re-enabling re-arms the inherited
 * path at the new deadline instead of consuming it. On Darwin the server
 * timer also delivers the session 'timeout' event, so arming it alone keeps
 * one deadline where the session timer would add a second one. */
static void scr_h2_session_timeout_apply(ScrH2Session *s, double msecs) {
  if (msecs > 0 && !s->client && s->srv_timeout_forward && !s->closed) {
    scr_h2_session_timeout_arm(s, 0);
    scr_h2_srv_timeout_arm(s, msecs);
    return;
  }
  scr_h2_session_timeout_arm(s, msecs);
}

void scr_http2_session_set_timeout(ScrH2Session *s, double msecs) {
  if (s->destroyed || s->close_emitted) return;
  if (!scr_h2_timeout_msecs_valid(msecs)) return;
  /* on Darwin the runtime timer loop owns the period on this platform */
  if (s->sock != NULL) scr_h2_socket_set_timeout(s->sock, msecs);
  /* setTimeout(0) disables the inherited server timeout without consuming
   * the forwarding decision: a later positive setTimeout must reach the
   * server handler again. */
  if (msecs == 0) scr_h2_session_clear_srv_idle_timer(s);
  scr_h2_session_timeout_apply(s, msecs);
}

void scr_http2_session_set_timeout_cb(ScrH2Session *s, double msecs, ScrClosure *cb /*moves*/) {
  if (s->destroyed || s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  if (!scr_h2_timeout_msecs_valid(msecs)) {
    scr_closure_release(cb);
    return;
  }
  if (s->sock != NULL) scr_h2_socket_set_timeout(s->sock, msecs);
  /* setTimeout(0) disables the inherited server timeout without consuming
   * the forwarding decision; a later positive setTimeout reaches the
   * server handler again (both overloads share the apply path). */
  if (msecs == 0) scr_h2_session_clear_srv_idle_timer(s);
  scr_h2_session_timeout_apply(s, msecs);
  /* setTimeout(0, cb) disables the timer and does NOT register the
   * callback; a registration of that same function leaves with it
   * (Node's removeListener('timeout', callback)). */
  if (msecs == 0) {
    scr_net_ls_remove_last(&s->timeout_ls, cb);
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->timeout_ls, cb, NULL, true);
}

/* session.ref()/unref(): the underlying socket's loop reference. */
void scr_http2_session_set_ref(ScrH2Session *s, bool ref) {
  if (s->sock != NULL) scr_net_sock_set_ref(s->sock, ref);
}

void scr_http2_session_ref(ScrH2Session *s) { scr_http2_session_set_ref(s, true); }

void scr_http2_session_unref(ScrH2Session *s) { scr_http2_session_set_ref(s, false); }

/* session.goaway([code][, lastStreamID][, opaqueData]): an explicit GOAWAY
 * frame. A zero or negative lastStreamID is Node's default — the last
 * processed peer stream id; opaqueData appends to the frame. The session
 * refuses peer streams from here on (the session's goaway_sent gate). */
void scr_http2_session_goaway(ScrH2Session *s, double code, double last_stream_id,
                              ScrBytes *opaque /*borrowed, nullable*/) {
  if (s == NULL) return;
  if (s->destroyed) {
    /* Node's goaway() on a destroyed session throws its invalid-session
     * error (ping() and request() share it). */
    scr_throw_error_msg_code(SCR_ERR_ERROR, "The session has been destroyed", 30,
                             "ERR_HTTP2_INVALID_SESSION");
    return;
  }
  if (!scr_h2_sock_alive(s)) return;
  int32_t last = (int32_t)last_stream_id;
  if (last <= 0) last = s->last_proc_stream_id;
  uint32_t l32 = (uint32_t)last & 0x7fffffffu;
  uint32_t code32 = (uint32_t)(int64_t)code;
  size_t olen = opaque != NULL ? (size_t)opaque->len : 0;
  ScrH2Buf p = {0};
  uint8_t hdr[8] = { (uint8_t)(l32 >> 24), (uint8_t)(l32 >> 16), (uint8_t)(l32 >> 8),
                     (uint8_t)l32,          (uint8_t)(code32 >> 24), (uint8_t)(code32 >> 16),
                     (uint8_t)(code32 >> 8), (uint8_t)code32 };
  scr_h2_buf_put(&p, hdr, sizeof hdr);
  if (olen > 0) scr_h2_buf_put(&p, opaque->data, olen);
  scr_h2_send_frame(s, SCR_H2_F_GOAWAY, 0, 0, p.data, p.len);
  free(p.data);
  s->goaway_sent = true;
  s->goaway_code = code32;
  /* RFC 9113 6.8: a later GOAWAY must not increase the boundary, and the
   * graceful close's shutdown notice repeats it — record what went out. */
  s->goaway_last_stream_id = l32;
}

/* The socket's idle timer fired: first run the inherited server timeout's
 * decision when it is still forwarded (Node's internal session timeout
 * listener runs before the session's own listeners), then forward to the
 * session's listeners. */
static void scr_h2_on_timeout(void *ctx) {
  ScrH2Session *s = (ScrH2Session *)ctx;
  if (s == NULL || s->destroyed || s->close_emitted) return;
  scr_http2_session_retain(s);
  if (!s->client && s->srv_timeout_forward && !s->closed)
    scr_h2_srv_fire_timeout(s);
  scr_net_fire0_this(&s->timeout_ls, s, SCR_DYNH_H2_SESSION);
  scr_http2_session_release(s);
}

/* Node's util-style number spelling in its range messages (NaN, Infinity,
 * integers without a decimal point, everything else as the shortest form). */
static void scr_h2_fmt_number(double v, char *out, size_t cap) {
  if (v != v) {
    snprintf(out, cap, "NaN");
  } else if (v == (double)INFINITY) {
    snprintf(out, cap, "Infinity");
  } else if (v == -(double)INFINITY) {
    snprintf(out, cap, "-Infinity");
  } else if (floor(v) == v && v > -1e15 && v < 1e15) {
    snprintf(out, cap, "%.0f", v);
  } else {
    snprintf(out, cap, "%g", v);
  }
}

/* session.setLocalWindowSize(windowSize): Node validates the argument, then
 * applies no observable change in Node 24 — the local settings record and the
 * peer's remoteSettings stay as they were (verified against Node). */
void scr_http2_session_set_local_window_size(ScrH2Session *s, double window_size) {
  (void)s;
  char num[64];
  char msg[192];
  bool integral = window_size == window_size && floor(window_size) == window_size;
  if (!integral) {
    scr_h2_fmt_number(window_size, num, sizeof num);
    int n = snprintf(msg, sizeof msg,
                     "The value of \"windowSize\" is out of range. It must be an integer. Received %s",
                     num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
    return;
  }
  if (!(window_size >= 0 && window_size <= 2147483647.0)) {
    scr_h2_fmt_number(window_size, num, sizeof num);
    int n = snprintf(msg, sizeof msg,
                     "The value of \"windowSize\" is out of range. It must be >= 0 && <= "
                     "2147483647. Received %s",
                     num);
    scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
  }
}

void scr_http2_session_on_error(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrChildErrFn fn, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->err_ls, cb, (void *)fn, once);
}

/* server.on("checkContinue"): the Expect: 100-continue listeners. Node's
 * compatibility dispatch attaches from a 'request' listener alone; a
 * checkContinue-only server never dispatches (the request waits), so this
 * registration does not place it. On an allowHTTP1 server the listener also
 * lands in the HTTP/1 parser's list — the same handle serves HTTP/1.1. */
void scr_http2_server_on_check_continue(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                         ScrHttpReqFn fn, bool once) {
  ScrH2SrvCtx *ctx = scr_h2_server_ctx(s);
  if (ctx == NULL) {
    /* not an h2 ctx: an HTTP/1.1 parser behind the same handle takes the
     * listener through its own checkContinue hook (that path fires
     * newListener). */
    scr_http_server_on_check(s, cb, fn, once, false);
    return;
  }
  if (scr_net_server_settled(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_server_notify_new_listener(s, "checkContinue");
  if (scr_exc_pending()) {
    scr_closure_release(cb);
    return;
  }
  scr_h2_register_check(ctx, cb, fn, once, false);
}

void scr_http2_server_on_session_error(ScrNetServer *s, ScrClosure *cb /*moves*/,
                                        ScrH2SessionErrorFn fn, bool once) {
  ScrH2SrvCtx *ctx = scr_h2_server_ctx(s);
  if (ctx == NULL || scr_net_server_settled(s)) {
    scr_closure_release(cb);
    return;
  }
  scr_net_server_notify_new_listener(s, "sessionError");
  if (scr_exc_pending()) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&ctx->session_error_ls, cb, (void *)fn, once);
}

void scr_http2_session_error_thunk0(ScrClosure *cb, ScrStr *msg, ScrH2Session *session) {
  (void)msg;
  scr_http2_session_release(session);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* The error a session-failure listener sees: the coded payload the failure
 * set (Node's ERR_HTTP2_ERROR), else the bare message. +1. */
static ScrError *scr_h2_session_error_new(ScrStr *msg) {
  if (scr_event_error_payload != NULL) return scr_error_retain(scr_event_error_payload);
  return scr_error_new(0, msg);
}

void scr_http2_session_error_thunk1(ScrClosure *cb, ScrStr *msg, ScrH2Session *session) {
  scr_http2_session_release(session);
  ScrError *err = scr_h2_session_error_new(msg);
  ((void (*)(ScrClosure *, ScrError *))cb->fn)(cb, err);
}

void scr_http2_session_error_thunk2(ScrClosure *cb, ScrStr *msg, ScrH2Session *session) {
  ScrError *err = scr_h2_session_error_new(msg);
  ((void (*)(ScrClosure *, ScrError *, ScrH2Session *))cb->fn)(cb, err, session);
}

void scr_http2_session_on_connect(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2ConnectFn fn, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->connect_ls, cb, (void *)fn, once);
}

void scr_http2_session_on_stream(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2StreamFn fn, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->stream_ls, cb, (void *)fn, once);
}

void scr_http2_session_on_goaway(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2GoawayFn fn, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->goaway_ls, cb, (void *)fn, once);
}

/* ── the settings surface ────────────────────────────────────────────── */

/* Node's argument assertion on a settings record: a non-null object that is
 * not an array. A typed reference is scriptc's record object; null, a
 * primitive, a function, and an array are not. */
static bool scr_h2_settings_is_record(const ScrDyn *value) {
  while (value != NULL && value->kind == SCR_DYN_PROXY)
    value = scr_dyn_proxy_target(value, "IsArray");
  if (value == NULL) return false;
  return scr_dyn_is_object(value) && value->kind != SCR_DYN_NULL && value->kind != SCR_DYN_ARR;
}

/* Whether a key the snapshot named is still an own enumerable property: the
 * copy reads it only then, the spec's [[GetOwnProperty]] step, so a getter
 * that deletes a later key keeps it out of the copy rather than copying
 * undefined. */
static bool scr_h2_settings_key_copyable(const ScrDyn *source, const ScrStr *key) {
  if (source->kind == SCR_DYN_OBJ) return scr_dyn_obj_enumerable(source, key->data, key->len);
  ScrDyn *descriptor = scr_dyn_own_descriptor(source, key);
  if (descriptor == NULL) return false;
  const ScrDyn *enumerable = descriptor->kind == SCR_DYN_UNDEF
                                  ? NULL
                                  : scr_dyn_obj_get(descriptor, "enumerable", 10);
  bool copyable = enumerable != NULL && scr_dyn_truthy(enumerable);
  scr_dyn_release(descriptor);
  return copyable;
}

/* The record's own string keys for the copy: a plain object's, a typed
 * record's or a proxy's from own_key_strs_all, and a typed array's indices
 * and named members from the shared own-property-name walk. */
static ScrArr *scr_h2_settings_key_snapshot(const ScrDyn *source) {
  ScrArr *names = scr_dyn_own_key_strs_all(source);
  if (names != NULL || scr_exc_pending()) return names;
  ScrArr *out = scr_arr_new(SCR_ELEM_STR, 0);
  if (source->kind != SCR_DYN_BYTES) {
    if (scr_h2_settings_names_a_setting(source)) {
      scr_arr_release(out);
      scr_h2_settings_type_error(source);
      return NULL;
    }
    return out;
  }
  ScrDyn *keys = scr_dyn_get_own_property_names(source); /* +1 */
  if (keys == NULL) return out;
  for (size_t i = 0; i < keys->v.arr.len; i++) {
    const ScrDyn *key = keys->v.arr.items[i];
    if (key->kind == SCR_DYN_STR) scr_arr_push_ref(out, scr_str_retain(key->v.str));
  }
  scr_dyn_release(keys);
  return out;
}

static ScrDyn *scr_h2_settings_member_read(const ScrDyn *settings, const char *key, size_t key_len) {
  if (settings->kind != SCR_DYN_BYTES) return scr_dyn_option_read(settings, key, key_len);
  ScrStr *name = scr_str_new(key, key_len);
  ScrDyn *value = scr_dyn_bytes_key_get(settings, name);
  scr_str_release(name);
  return value;
}

static bool scr_h2_settings_names_a_setting(const ScrDyn *source) {
  static const char *const extra[] = {"maxHeaderSize", "customSettings"};
  for (size_t i = 0; i < SCR_H2_NSETTINGS; i++) {
    ScrDyn *value = scr_h2_settings_member_read(source, SCR_H2_SETTING_KEYS[i].key,
                                                strlen(SCR_H2_SETTING_KEYS[i].key));
    bool named = value != NULL && value->kind != SCR_DYN_UNDEF;
    scr_dyn_release(value);
    if (named) return true;
  }
  for (size_t i = 0; i < sizeof extra / sizeof *extra; i++) {
    ScrDyn *value = scr_h2_settings_member_read(source, extra[i], strlen(extra[i]));
    bool named = value != NULL && value->kind != SCR_DYN_UNDEF;
    scr_dyn_release(value);
    if (named) return true;
  }
  return false;
}

/* A settings record as a plain dynamic object, the way Node's object spread
 * makes one: the record's own enumerable string keys are copied in its own
 * key order and each value is read through a property access (an accessor
 * runs once, and an unknown member's getter runs too). The handshake path
 * spreads the options' record before validating it; session.settings() and
 * getPackedSettings() spread it after validating and pack the copy. Either
 * way a member the spread drops (a non-enumerable or inherited one) is not
 * packed, exactly as in Node. +1, or NULL with the exception pending when a
 * getter threw. */
static ScrDyn *scr_h2_settings_spread(const ScrDyn *settings) {
  if (settings == NULL) return NULL;
  const ScrDyn *source = settings;
  ScrDyn *view = NULL;
  if (settings->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize((ScrDyn *)settings);
    if (view == NULL) return NULL;
    source = view;
  }
  bool record = scr_h2_settings_is_record(source);
  if (scr_exc_pending()) {
    scr_dyn_release(view);
    return NULL;
  }
  if (!record) {
    ScrDyn *out = scr_dyn_retain((ScrDyn *)source);
    scr_dyn_release(view);
    return out;
  }
  ScrArr *names = scr_h2_settings_key_snapshot(source); /* +1 */
  if (names == NULL) {
    scr_dyn_release(view);
    return NULL;
  }
  ScrDyn *copy = scr_dyn_new_obj();
  size_t count = (size_t)scr_arr_len(names);
  for (size_t i = 0; i < count; i++) {
    ScrStr *key = scr_arr_get_ref(names, (double)i); /* +1 */
    if (scr_h2_settings_key_copyable(source, key)) {
      ScrDyn *value = scr_h2_settings_member_read(source, key->data, key->len); /* +1 */
      if (value == NULL || scr_exc_pending()) {
        if (value != NULL) scr_dyn_release(value);
        scr_str_release(key);
        break;
      }
      scr_dyn_obj_set(copy, key->data, key->len, value); /* takes the reference */
    }
    scr_str_release(key);
    if (scr_exc_pending()) break;
  }
  ScrDyn *symbols = source->kind != SCR_DYN_OBJ || scr_exc_pending()
                        ? NULL
                        : scr_dyn_get_own_property_symbols(source); /* +1 */
  for (size_t i = 0; symbols != NULL && symbols->kind == SCR_DYN_ARR && i < symbols->v.arr.len; i++) {
    const ScrDyn *symbol = symbols->v.arr.items[i];
    ScrDynProp prop;
    if (symbol == NULL || !scr_dyn_own_symbol_prop(source, symbol, &prop) || !prop.enumerable)
      continue;
    ScrDyn *value = scr_dyn_symbol_key_get(source, symbol, false); /* +1 */
    if (value == NULL) break;
    scr_dyn_release(value);
  }
  scr_dyn_release(symbols);
  scr_arr_release(names);
  scr_dyn_release(view);
  if (scr_exc_pending()) {
    scr_dyn_release(copy);
    return NULL;
  }
  return copy;
}

/* A settings record's own view: a typed record arrives as a typed reference
 * and its fields live on the materialized view; every other value is its own
 * view. *owned is that view (+1) when one was made, else NULL and `record`
 * answers borrowed. NULL with the exception pending when the view could not
 * be built. */
static const ScrDyn *scr_h2_settings_view(const ScrDyn *record, ScrDyn **owned) {
  *owned = NULL;
  if (record == NULL || record->kind != SCR_DYN_TYPED_REF) return record;
  ScrDyn *view = scr_dyn_typed_ref_materialize((ScrDyn *)record);
  if (view == NULL) return NULL;
  *owned = view;
  return view;
}

/* Node's ERR_INVALID_ARG_TYPE "Received" text for a value. */
static void scr_h2_received_text(char *out, size_t cap, const ScrDyn *value) {
  if (value == NULL) {
    snprintf(out, cap, "undefined");
    return;
  }
  switch (value->kind) {
  case SCR_DYN_UNDEF: snprintf(out, cap, "undefined"); break;
  case SCR_DYN_NULL: snprintf(out, cap, "null"); break;
  case SCR_DYN_BOOL:
    snprintf(out, cap, "type boolean (%s)", value->v.b ? "true" : "false");
    break;
  case SCR_DYN_NUM: {
    ScrStr *text = scr_f64_to_scrstr(value->v.num);
    if (text == NULL) {
      snprintf(out, cap, "type number");
      break;
    }
    snprintf(out, cap, "type number (%.*s)", (int)text->len, text->data);
    scr_str_release(text);
    break;
  }
  case SCR_DYN_STR:
    snprintf(out, cap, "type string ('%.*s')", (int)value->v.str->len, value->v.str->data);
    break;
  case SCR_DYN_ARR: snprintf(out, cap, "an instance of Array"); break;
  case SCR_DYN_FUNC: snprintf(out, cap, "function"); break;
  default: snprintf(out, cap, "an instance of Object"); break;
  }
}

static void scr_h2_setting_invalid(int kind, const char *key, const ScrDyn *value) {
  ScrStr *text = value->kind == SCR_DYN_NUM ? scr_f64_to_scrstr(value->v.num) : scr_dyn_string_coerce_js(value);
  if (text == NULL) return; /* the coercion threw */
  ScrH2Buf msg = {0};
  scr_h2_buf_put(&msg, "Invalid value for setting \"", 27);
  scr_h2_buf_put(&msg, key, strlen(key));
  scr_h2_buf_put(&msg, "\": ", 3);
  scr_h2_buf_put(&msg, text->data, text->len);
  scr_throw_error_msg_code(kind, msg.data, msg.len, "ERR_HTTP2_INVALID_SETTING_VALUE");
  free(msg.data);
  scr_str_release(text);
}

/* An unsupported extension payload is refused rather than dropped: extension
 * settings are not packed or sent here, so a record whose customSettings reads
 * as a defined payload throws SC2020. An own enumerable customSettings that
 * reads as undefined names nothing, and Node packs zero bytes for it, so it is
 * accepted. Node's validateSettings reads the member twice — once for its
 * object assertion and once for the undefined test — and reads it a third time
 * only when that value is defined, to enumerate the payload. The helper
 * performs both of the reads every record makes before it decides SC2020, so a
 * getter that answers a defined payload to the first and throws from the
 * second propagates that throw, as Node's second read does, rather than the
 * refusal. A defined payload on either read refuses the record. Like every
 * other known member it reads the property through an ordinary Get, so a
 * non-enumerable or inherited accessor runs (and can throw or answer a defined
 * payload) here too; the spread still carries only an own enumerable member.
 * False with the exception pending (a getter threw, or the payload is
 * defined). */
static bool scr_h2_settings_custom_settings(const ScrDyn *settings) {
  bool defined = false;
  for (int read = 0; read < 2; read++) {
    ScrDyn *custom = scr_h2_settings_member_read(settings, "customSettings", 14); /* +1 */
    if (custom == NULL) return false; /* a getter threw */
    if (custom->kind != SCR_DYN_UNDEF) defined = true;
    scr_dyn_release(custom);
  }
  if (!defined) return true;
  static const char text[] = "HTTP/2 customSettings are not supported yet";
  scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "SC2020");
  return false;
}

/* Node's validateSettings: each known member is read from the record through
 * an ordinary property Get — an own data property, an own accessor with the
 * record as receiver, or an inherited member on its prototype chain — in
 * Node's order, so an invalid value throws even when the member is one the
 * packed frame will not carry (a non-enumerable or inherited one). Node's
 * boolean check reads a defined flag twice (once for the undefined test, once
 * for the typeof test), and the error message reads it a third time, so an
 * accessor on a flag runs that many times here too. A number outside its
 * range is a RangeError, a flag that is not a boolean a TypeError, both
 * ERR_HTTP2_INVALID_SETTING_VALUE. False with the exception pending. */
static bool scr_h2_settings_validate(const ScrDyn *settings) {
  if (settings == NULL || !scr_h2_settings_is_record(settings)) return true;
  if (!scr_h2_settings_custom_settings(settings)) return false;
  size_t order = sizeof SCR_H2_SETTING_VALIDATE_ORDER / sizeof *SCR_H2_SETTING_VALIDATE_ORDER;
  for (size_t i = 0; i < order; i++) {
    const ScrH2SettingKey *entry = scr_h2_setting_by_id(SCR_H2_SETTING_VALIDATE_ORDER[i]);
    size_t key_len = strlen(entry->key);
    ScrDyn *v = scr_h2_settings_member_read(settings, entry->key, key_len); /* +1 */
    if (v == NULL) return false; /* a getter threw */
    if (v->kind == SCR_DYN_UNDEF) {
      scr_dyn_release(v);
    } else if (entry->boolean) {
      ScrDyn *second = scr_h2_settings_member_read(settings, entry->key, key_len); /* +1 */
      scr_dyn_release(v);
      if (second == NULL) return false;
      if (second->kind != SCR_DYN_BOOL) {
        ScrDyn *shown = scr_h2_settings_member_read(settings, entry->key, key_len); /* +1 */
        if (shown == NULL) {
          scr_dyn_release(second);
          return false;
        }
        scr_h2_setting_invalid(SCR_ERR_TYPE, entry->key, shown);
        scr_dyn_release(shown);
        scr_dyn_release(second);
        return false;
      }
      scr_dyn_release(second);
    } else {
      double min = entry->id == 0x5 ? 16384 : 0;
      bool ok = v->kind == SCR_DYN_NUM && !(v->v.num < min) && !(v->v.num > entry->max);
      if (!ok) scr_h2_setting_invalid(SCR_ERR_RANGE, entry->key, v);
      scr_dyn_release(v);
      if (!ok) return false;
    }
    if (entry->id == 0x6) {
      /* maxHeaderSize names the same setting and Node checks it right after
       * maxHeaderListSize, before the flags. */
      ScrDyn *alias = scr_h2_settings_member_read(settings, "maxHeaderSize", 13); /* +1 */
      if (alias == NULL) return false;
      if (alias->kind != SCR_DYN_UNDEF &&
          (alias->kind != SCR_DYN_NUM || alias->v.num < 0 || alias->v.num > 4294967295.0)) {
        scr_h2_setting_invalid(SCR_ERR_RANGE, "maxHeaderSize", alias);
        scr_dyn_release(alias);
        return false;
      }
      scr_dyn_release(alias);
    }
  }
  return true;
}

/* The six-byte entries of a validated settings record's spread copy, in
 * SETTINGS id order. The copy's members are data properties, so this pass
 * runs no getter and cannot throw: Node validates the record, spreads it once
 * (every own enumerable member read in the record's own key order, unknown
 * members included), and only then walks the recognized settings in this
 * order to serialize them. A number is written through ToUint32, a flag as
 * Number(bool); any other value kind names nothing. `after`, when given,
 * takes the same values. Answers the byte count. */
static size_t scr_h2_settings_pack(const ScrDyn *settings, ScrH2Settings *after, uint8_t *payload) {
  if (settings == NULL || settings->kind != SCR_DYN_OBJ) return 0;
  size_t n = 0;
  for (size_t k = 0; k < SCR_H2_NSETTINGS; k++) {
    const ScrH2SettingKey *entry = &SCR_H2_SETTING_KEYS[k];
    const ScrDyn *v = scr_dyn_obj_get(settings, entry->key, strlen(entry->key));
    if (entry->id == 0x6) {
      /* maxHeaderSize names the same setting and, when it carries a number,
       * overwrites maxHeaderListSize, as Node's updateSettingsBuffer does. */
      const ScrDyn *alias = scr_dyn_obj_get(settings, "maxHeaderSize", 13);
      if (alias != NULL && alias->kind == SCR_DYN_NUM) v = alias;
    }
    if (v == NULL) continue;
    uint32_t value;
    if (entry->boolean) {
      if (v->kind != SCR_DYN_BOOL) continue;
      value = v->v.b ? 1 : 0;
    } else {
      if (v->kind != SCR_DYN_NUM) continue;
      value = scr_to_uint32(v->v.num);
    }
    n += scr_h2_settings_entry_write(entry, value, after, payload + n);
  }
  return n;
}

/* The spread copy's own customSettings member, once validation has passed:
 * the member the frame will actually carry must not name a defined extension
 * payload. Validation reads the member twice on the record, but a getter may
 * answer undefined to both reads and a defined payload to the spread's single
 * read; the spread then snapshots that payload, and packing would silently
 * drop it where Node packs its bytes. The copy's member is a data property,
 * so this guard runs no getter. False with SC2020 pending for a defined
 * payload, even when validation accepted the record itself. */
static bool scr_h2_settings_guard_snapshot(const ScrDyn *spread) {
  if (spread == NULL || spread->kind != SCR_DYN_OBJ) return true;
  const ScrDyn *custom = scr_dyn_obj_get(spread, "customSettings", 14);
  if (custom == NULL || custom->kind == SCR_DYN_UNDEF) return true;
  static const char text[] = "HTTP/2 customSettings are not supported yet";
  scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "SC2020");
  return false;
}

/* Node's ERR_INVALID_ARG_TYPE for a settings argument that is not an object. */
static void scr_h2_settings_type_error(const ScrDyn *value) {
  if (scr_exc_pending()) return;
  char received[256];
  scr_h2_received_text(received, sizeof received, value);
  char text[512];
  int n = snprintf(text, sizeof text,
                   "The \"settings\" argument must be of type object. Received %s", received);
  scr_throw_error_msg_code(SCR_ERR_TYPE, text, (size_t)n, "ERR_INVALID_ARG_TYPE");
}

/* session.settings(settings[, cb]): the validated keys go on a SETTINGS
 * frame now; the local record takes them, and the callback (if any) runs,
 * when the peer acknowledges that frame. Node validates the record, spreads
 * it into a plain copy in its own key order, and submits that copy: so
 * validation reads every known member through a property Get (an accessor or
 * an inherited member included), and the spread then reads every own
 * enumerable member once, unknown members included, while the frame carries
 * only the recognized ones. A getter may issue a nested settings call, so the
 * spread happens before the pending queue is read and the frame's `after`
 * state is derived. */
void scr_http2_session_settings(ScrH2Session *s, const ScrDyn *record /*borrowed, nullable*/,
                                 ScrClosure *cb /*moves, nullable*/, ScrH2SettingsFn cbfn) {
  ScrDyn *owned = NULL;
  const ScrDyn *settings = scr_h2_settings_view(record, &owned);
  if (settings == NULL && record != NULL) {
    if (cb != NULL) scr_closure_release(cb);
    return; /* a settings getter threw while the record was viewed */
  }
  /* A typed reference is checked once it is materialized, so a record that
   * stands for an array is refused as the array Node refuses. */
  if (record != NULL && record->kind != SCR_DYN_UNDEF && !scr_h2_settings_is_record(settings)) {
    scr_h2_settings_type_error(settings); /* Node asserts the type before any member is read */
    if (cb != NULL) scr_closure_release(cb);
    scr_dyn_release(owned);
    return;
  }
  if (!scr_h2_settings_validate(settings)) {
    if (cb != NULL) scr_closure_release(cb);
    scr_dyn_release(owned);
    return;
  }
  /* Node's spread: every own enumerable member read once, in own-key order.
   * It happens before the queue is read because a getter may have called
   * settings() itself, pushing its frame ahead of this one. */
  ScrDyn *spread = scr_h2_settings_spread(settings); /* +1 */
  if (spread == NULL && settings != NULL) { /* a getter threw during the spread */
    if (cb != NULL) scr_closure_release(cb);
    scr_dyn_release(owned);
    return;
  }
  /* The frame carries the spread copy, so validate that snapshot too: a
   * getter that answered undefined to both validation reads and a defined
   * payload to the spread's read would otherwise pack part of an unsupported
   * extension and silently drop the rest. */
  if (!scr_h2_settings_guard_snapshot(spread)) {
    scr_dyn_release(spread);
    if (cb != NULL) scr_closure_release(cb);
    scr_dyn_release(owned);
    return;
  }
  /* each frame changes the record the previous unacknowledged one leaves */
  ScrH2Settings after = s->npending > 0 ? s->pending[s->npending - 1].after : s->local_settings;
  uint8_t payload[SCR_H2_NSETTINGS * 6];
  size_t n = scr_h2_settings_pack(spread, &after, payload);
  scr_dyn_release(spread);
  scr_dyn_release(owned);
  scr_h2_settings_pending_push(s, &after, cb, cbfn);
  scr_h2_send_frame(s, SCR_H2_F_SETTINGS, 0, 0, payload, n);
}

/* Lay one spread copy's recognized members over the server's settings: a
 * member the copy names takes its packed value (a flag as 0/1, a number
 * through ToUint32), or drops out of the frame when the value cannot be
 * packed (undefined, the only kind validation lets through); a member the
 * copy does not name keeps the value the server already had. */
static void scr_h2_srv_merge_settings(ScrH2SettingValue *slots, const ScrDyn *spread) {
  for (size_t k = 0; k <= SCR_H2_NSETTINGS; k++) {
    const char *key = k < SCR_H2_NSETTINGS ? SCR_H2_SETTING_KEYS[k].key : "maxHeaderSize";
    bool boolean = k < SCR_H2_NSETTINGS && SCR_H2_SETTING_KEYS[k].boolean;
    const ScrDyn *value = scr_dyn_obj_get(spread, key, strlen(key));
    if (value == NULL) continue;
    ScrH2SettingValue *slot = &slots[k];
    if (boolean && value->kind == SCR_DYN_BOOL) {
      slot->present = true;
      slot->value = value->v.b ? 1 : 0;
    } else if (!boolean && value->kind == SCR_DYN_NUM) {
      slot->present = true;
      slot->value = scr_to_uint32(value->v.num);
    } else {
      slot->present = false;
    }
  }
}

/* server.updateSettings([settings]): validate the record, then lay it over the
 * one the server's options installed for the next accepted session. The merged
 * settings replace the installed ones only after the copy is complete. */
void scr_http2_server_update_settings(ScrNetServer *srv, const ScrDyn *record) {
  ScrH2SrvCtx *ctx = scr_h2_server_ctx(srv);
  if (ctx == NULL) return;
  ScrDyn *owned = NULL;
  const ScrDyn *settings = scr_h2_settings_view(record, &owned);
  if (settings == NULL && record != NULL) return;
  if (record != NULL && record->kind != SCR_DYN_UNDEF && !scr_h2_settings_is_record(settings)) {
    scr_h2_settings_type_error(settings);
    scr_dyn_release(owned);
    return;
  }
  if (!scr_h2_settings_validate(settings)) {
    scr_dyn_release(owned);
    return;
  }
  ScrH2SettingValue merged[SCR_H2_NSETTINGS + 1];
  memcpy(merged, ctx->settings, sizeof merged);
  ScrDyn *spread = scr_h2_settings_spread(settings);
  scr_dyn_release(owned);
  if (spread == NULL && settings != NULL) return;
  if (!scr_h2_settings_guard_snapshot(spread)) {
    scr_dyn_release(spread);
    return;
  }
  if (spread != NULL && spread->kind == SCR_DYN_OBJ) scr_h2_srv_merge_settings(merged, spread);
  scr_dyn_release(spread);
  memcpy(ctx->settings, merged, sizeof merged);
  scr_h2_srv_settings_refresh(ctx);
}

void scr_http2_server_update_settings0(ScrNetServer *srv) {
  scr_http2_server_update_settings(srv, NULL);
}

/* http2.getPackedSettings([settings]): the SETTINGS payload of a record, a
 * Buffer. Normalized like session.settings(): validation reads every known
 * member through a property Get, then the spread reads every own enumerable
 * member once in its own key order and the frame carries only the recognized
 * ones. +1, or NULL with the exception pending. */
ScrBytes *scr_http2_get_packed_settings(const ScrDyn *record /*borrowed, nullable*/) {
  ScrDyn *owned = NULL;
  const ScrDyn *settings = scr_h2_settings_view(record, &owned);
  if (settings == NULL && record != NULL) return NULL; /* a getter threw */
  /* A typed reference is checked once it is materialized, so a record that
   * stands for an array is refused as the array Node refuses. */
  if (record != NULL && record->kind != SCR_DYN_UNDEF && !scr_h2_settings_is_record(settings)) {
    scr_h2_settings_type_error(settings);
    scr_dyn_release(owned);
    return NULL;
  }
  if (!scr_h2_settings_validate(settings)) {
    scr_dyn_release(owned);
    return NULL;
  }
  ScrDyn *spread = scr_h2_settings_spread(settings); /* +1 */
  if (spread == NULL && settings != NULL) { /* a getter threw during the spread */
    scr_dyn_release(owned);
    return NULL;
  }
  /* Validate the copy that is actually packed, so a getter that answered
   * undefined during validation and a defined payload during the spread
   * cannot slip an unsupported extension payload past the only SC2020 check. */
  if (!scr_h2_settings_guard_snapshot(spread)) {
    scr_dyn_release(spread);
    scr_dyn_release(owned);
    return NULL;
  }
  uint8_t payload[SCR_H2_NSETTINGS * 6];
  size_t n = scr_h2_settings_pack(spread, NULL, payload);
  scr_dyn_release(spread);
  scr_dyn_release(owned);
  ScrBytes *out = scr_bytes_new(SCR_BYTES_U8, (double)n);
  out->is_buffer = true;
  memcpy(out->data, payload, n);
  return out;
}

/* http2.getUnpackedSettings(buf): the record a SETTINGS payload names, in
 * the payload's order; an unknown id lands in customSettings. +1, or NULL
 * with the exception pending. */
ScrDyn *scr_http2_get_unpacked_settings(ScrBytes *buf /*borrowed*/) {
  SCR_BYTES_SNAPSHOT(buf);
  size_t n = (size_t)(buf->len * scr_bytes_elem_size(buf->elem));
  if (n % 6 != 0) {
    static const char text[] = "Packed settings length must be a multiple of six";
    scr_throw_error_msg_code(SCR_ERR_RANGE, text, sizeof text - 1,
                             "ERR_HTTP2_INVALID_PACKED_SETTINGS_LENGTH");
    return NULL;
  }
  const uint8_t *p = (const uint8_t *)buf->data;
  ScrDyn *obj = scr_dyn_new_obj();
  ScrDyn *custom = NULL;
  for (size_t off = 0; off < n; off += 6) {
    uint16_t id = (uint16_t)((p[off] << 8) | p[off + 1]);
    double value = (double)(((uint32_t)p[off + 2] << 24) | ((uint32_t)p[off + 3] << 16) |
                            ((uint32_t)p[off + 4] << 8) | p[off + 5]);
    switch (id) {
    case 0x1: scr_dyn_obj_set(obj, "headerTableSize", 15, scr_dyn_new_num(value)); break;
    case 0x2: scr_dyn_obj_set(obj, "enablePush", 10, scr_dyn_new_bool(value != 0)); break;
    case 0x3: scr_dyn_obj_set(obj, "maxConcurrentStreams", 20, scr_dyn_new_num(value)); break;
    case 0x4: scr_dyn_obj_set(obj, "initialWindowSize", 17, scr_dyn_new_num(value)); break;
    case 0x5: scr_dyn_obj_set(obj, "maxFrameSize", 12, scr_dyn_new_num(value)); break;
    case 0x6:
      scr_dyn_obj_set(obj, "maxHeaderSize", 13, scr_dyn_new_num(value));
      scr_dyn_obj_set(obj, "maxHeaderListSize", 17, scr_dyn_new_num(value));
      break;
    case 0x8: scr_dyn_obj_set(obj, "enableConnectProtocol", 21, scr_dyn_new_bool(value != 0)); break;
    default: {
      if (custom == NULL) {
        custom = scr_dyn_new_obj();
        scr_dyn_obj_set(obj, "customSettings", 14, custom);
      }
      char key[8];
      int kn = snprintf(key, sizeof key, "%u", (unsigned)id);
      scr_dyn_obj_set(custom, key, (size_t)kn, scr_dyn_new_num(value));
      break;
    }
    }
  }
  return obj;
}

void scr_http2_session_on_settings(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2SettingsFn fn,
                                    bool once, bool local) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(local ? &s->local_settings_ls : &s->remote_settings_ls, cb, (void *)fn, once);
}

ScrDyn *scr_http2_session_settings_get(ScrH2Session *s, bool local) {
  /* Node's getters answer an EMPTY record while the client session is still
   * connecting; the real records appear once it is established (and stay
   * readable after a destroy). */
  if (s->client && !s->connected) return scr_dyn_new_obj();
  return scr_h2_settings_dom(local ? &s->local_settings : &s->remote_settings, false);
}

bool scr_http2_session_pending_settings_ack(ScrH2Session *s) { return s->npending > 0; }

ScrDyn *scr_http2_session_state(ScrH2Session *s) {
  ScrDyn *obj = scr_dyn_new_obj();
  if (s->destroyed || scr_http2_session_connecting(s)) return obj;
  scr_dyn_obj_set(obj, "effectiveLocalWindowSize", 24,
                  scr_dyn_new_num((double)SCR_H2_DEFAULT_WINDOW));
  scr_dyn_obj_set(obj, "effectiveRecvDataLength", 23, scr_dyn_new_num((double)s->recv_credited));
  scr_dyn_obj_set(obj, "nextStreamID", 12, scr_dyn_new_num((double)s->next_stream_id));
  scr_dyn_obj_set(obj, "localWindowSize", 15,
                  scr_dyn_new_num((double)(SCR_H2_DEFAULT_WINDOW - s->recv_credited)));
  scr_dyn_obj_set(obj, "lastProcStreamID", 16, scr_dyn_new_num((double)s->last_proc_stream_id));
  scr_dyn_obj_set(obj, "remoteWindowSize", 16, scr_dyn_new_num((double)s->send_window));
  scr_dyn_obj_set(obj, "outboundQueueSize", 17, scr_dyn_new_num(0));
  scr_dyn_obj_set(obj, "deflateDynamicTableSize", 23, scr_dyn_new_num(0));
  scr_dyn_obj_set(obj, "inflateDynamicTableSize", 23, scr_dyn_new_num((double)s->dec_table.size));
  return obj;
}

ScrDyn *scr_http2_session_origin_set(ScrH2Session *s) {
  if (scr_http2_session_connecting(s) || s->destroyed) return scr_dyn_undefined();
  if (!scr_http2_session_encrypted(s)) return scr_dyn_undefined();
  scr_h2_origin_set_init(s);
  ScrDyn *list = scr_dyn_new_arr();
  for (size_t i = 0; i < s->norigin_set; i++) {
    ScrStr *origin = scr_str_new(s->origin_set[i], s->origin_set_len[i]);
    scr_dyn_arr_push(list, scr_dyn_new_str(origin));
    scr_str_release(origin);
  }
  return list;
}

/* http2.getDefaultSettings() — the constant defaults record. +1. */
ScrDyn *scr_http2_get_default_settings(void) {
  ScrH2Settings d;
  scr_h2_settings_defaults(&d);
  return scr_h2_settings_dom(&d, true);
}

/* The fixed passthrough for emitted settings adapters, and the zero-arg
 * flavor session.settings(_, cb) callbacks ride. */
void scr_http2_settings_thunk(ScrClosure *cb, ScrDyn *settings) {
  ((void (*)(ScrClosure *, ScrDyn *))cb->fn)(cb, settings);
}

void scr_http2_settings_thunk0(ScrClosure *cb, ScrDyn *settings) {
  scr_dyn_release(settings);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* The typed lane's DYN spellings (session receivers with mustCall-style
 * callbacks): the raw dyn function crosses the lib boundary and fires
 * through the same runtime-built listener closures the dyn handle ops
 * use — Node's exact payload shapes. */
static void scr_h2_dyn_fire_settings(ScrClosure *cb, ScrDyn *settings /*+1*/);
static void scr_h2_dyn_fire_settings_cb(ScrClosure *cb, ScrDyn *settings /*+1*/);

void scr_http2_session_settings_dyncb(ScrH2Session *s, const ScrDyn *settings /*borrowed*/,
                                       const ScrDyn *cb /*borrowed*/) {
  scr_dyn_check_listener(cb, "callback");
  if (scr_exc_pending()) return;
  scr_http2_session_settings(s, settings,
                             scr_dyn_listener_closure_fn(cb, (void *)&scr_h2_dyn_fire_settings_cb),
                             (ScrH2SettingsFn)&scr_h2_dyn_fire_settings_cb);
}

void scr_http2_session_on_settings_dyn(ScrH2Session *s, const ScrDyn *cb /*borrowed*/,
                                        bool once, bool local) {
  scr_dyn_check_listener(cb, "listener");
  if (scr_exc_pending()) return;
  scr_http2_session_on_settings(s, scr_dyn_listener_closure_fn(cb, (void *)&scr_h2_dyn_fire_settings),
                                 (ScrH2SettingsFn)&scr_h2_dyn_fire_settings, once, local);
}

/* What ping() answers. Node returns nothing for a session that is still
 * connecting or already closed (the callback is cancelled on a later
 * tick), and its binding's boolean otherwise: true for a PING that left,
 * false for one over the limit of unanswered pings. */
typedef enum {
  SCR_H2_PING_THREW,      /* an exception is pending */
  SCR_H2_PING_SENT,       /* true */
  SCR_H2_PING_OVER_LIMIT, /* false: not sent, the callback was cancelled */
  SCR_H2_PING_NOT_OPEN,   /* undefined: connecting or closed */
} ScrH2PingAnswer;

/* session.ping([payload, ]callback): a PING with the given eight bytes, or
 * with the time it left. The callback gets (null, duration, payload) at the
 * peer's answer, or ERR_HTTP2_PING_CANCEL when none can come. */
static ScrH2PingAnswer scr_h2_session_ping(ScrH2Session *s, ScrBytes *payload /*borrowed, nullable*/,
                                           const ScrDyn *cb /*borrowed*/) {
  if (s->destroyed) {
    scr_throw_error_msg_code(SCR_ERR_ERROR, "The session has been destroyed", 30,
                             "ERR_HTTP2_INVALID_SESSION");
    return SCR_H2_PING_THREW;
  }
  if (payload != NULL && (size_t)(payload->len * scr_bytes_elem_size(payload->elem)) != 8) {
    scr_throw_error_msg_code(SCR_ERR_RANGE, "HTTP2 ping payload must be 8 bytes", 34,
                             "ERR_HTTP2_PING_LENGTH");
    return SCR_H2_PING_THREW;
  }
  scr_dyn_check_listener(cb, "callback");
  if (scr_exc_pending()) return SCR_H2_PING_THREW;
  /* Node keeps at most ten pings unanswered (maxOutstandingPings): one
   * more is not sent, and its callback gets the cancel error at once. */
  size_t open = 0;
  for (size_t i = 0; i < s->npings; i++) open += s->pings[i].cancelled ? 0 : 1;
  if (open >= 10) {
    static const uint8_t none[8] = { 0 };
    ScrClosure *closure = scr_dyn_listener_closure_fn(cb, (void *)&scr_h2_dyn_fire_ping);
    scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
    scr_h2_dyn_fire_ping(closure, false, 0, none);
    scr_dyn_this_pop();
    scr_closure_release(closure);
    return scr_exc_pending() ? SCR_H2_PING_THREW : SCR_H2_PING_OVER_LIMIT;
  }
  if (s->npings == s->pings_cap) {
    s->pings_cap = s->pings_cap ? s->pings_cap * 2 : 2;
    s->pings = realloc(s->pings, s->pings_cap * sizeof *s->pings);
    if (!s->pings) scr_h2_oom();
  }
  ScrH2Ping *ping = &s->pings[s->npings++];
  ping->sent = scr_perf_now();
  ping->cancelled = (s->client && !s->connected) || s->closed;
  ping->cb = scr_dyn_listener_closure_fn(cb, (void *)&scr_h2_dyn_fire_ping);
  if (payload != NULL) {
    SCR_BYTES_SNAPSHOT(payload);
    memcpy(ping->payload, payload->data, 8);
  } else {
    uint64_t stamp = (uint64_t)(ping->sent * 1000.0);
    for (int i = 0; i < 8; i++) ping->payload[i] = (uint8_t)(stamp >> (8 * i));
  }
  if (ping->cancelled) {
    scr_h2_session_queue_pings(s);
    return SCR_H2_PING_NOT_OPEN;
  }
  scr_h2_send_frame(s, SCR_H2_F_PING, 0, 0, ping->payload, 8);
  return SCR_H2_PING_SENT;
}

/* The compiled call: a statement, so the answer is not read (the lowering
 * refuses a use of the result). */
void scr_http2_session_ping(ScrH2Session *s, ScrBytes *payload /*borrowed, nullable*/,
                            const ScrDyn *cb /*borrowed*/) {
  (void)scr_h2_session_ping(s, payload, cb);
}

void scr_http2_session_on_ping(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrNetDataFn fn, bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->ping_ls, cb, (void *)fn, once);
}

/* True until a client session's transport is up; a server session starts
 * connected. */
bool scr_http2_session_connecting(ScrH2Session *s) { return s->client && !s->connected; }

bool scr_http2_session_closed(ScrH2Session *s) { return s->closed; }
bool scr_http2_session_destroyed(ScrH2Session *s) { return s->destroyed; }
bool scr_http2_session_encrypted(ScrH2Session *s) {
  return s->sock != NULL && scr_net_sock_encrypted(s->sock); /* true on the TLS arm */
}
double scr_http2_session_type(ScrH2Session *s) { return s->client ? 1 : 0; }

ScrStr *scr_http2_session_alpn(ScrH2Session *s) {
  /* TLS sessions negotiated h2; cleartext sessions answer Node's h2c */
  return scr_http2_session_encrypted(s) ? scr_str_new("h2", 2) : scr_str_new("h2c", 3);
}

ScrNetSocket *scr_http2_session_socket(ScrH2Session *s) {
  return s->sock ? scr_net_sock_retain(s->sock) : NULL;
}

/* ── the emitted-adapter thunks ──────────────────────────────────────── */

/* 'stream'/'session'-shaped payloads pass through whole; the EMITTED
 * adapter closure owns arity (it releases what it drops) and builds the
 * headers record from the pairs. */
void scr_http2_stream_thunk(ScrClosure *cb, ScrH2Stream *st, ScrArr *pairs, double flags) {
  ((void (*)(ScrClosure *, ScrH2Stream *, ScrArr *, double))cb->fn)(cb, st, pairs, flags);
}

void scr_http2_resp_thunk(ScrClosure *cb, ScrArr *pairs, double status, double flags) {
  ((void (*)(ScrClosure *, ScrArr *, double, double))cb->fn)(cb, pairs, status, flags);
}

/* A stream that closed with a nonzero code: Node raises an Error whose
 * code is ERR_HTTP2_STREAM_ERROR and whose message carries the code name
 * ("Stream closed with error code NGHTTP2_PROTOCOL_ERROR"). */
void scr_http2_stream_err_thunk(ScrClosure *cb, ScrStr *msg) {
  ScrError *error = scr_h2_stream_error(msg);
  ((void (*)(ScrClosure *, ScrError *))cb->fn)(cb, error);
}

void scr_http2_session_thunk(ScrClosure *cb, ScrH2Session *sess) {
  ((void (*)(ScrClosure *, ScrH2Session *))cb->fn)(cb, sess);
}

void scr_http2_session_thunk0(ScrClosure *cb, ScrH2Session *sess) {
  scr_http2_session_release(sess);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* The 'connect' adapters: (session, socket), and every shorter prefix.
 * Both arrive +1 (socket may be NULL after teardown); unused ones
 * release here. */
void scr_http2_connect_thunk2(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock) {
  ((void (*)(ScrClosure *, ScrH2Session *, ScrNetSocket *))cb->fn)(cb, sess, sock);
}

void scr_http2_connect_thunk1(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock) {
  if (sock) scr_net_sock_release(sock);
  ((void (*)(ScrClosure *, ScrH2Session *))cb->fn)(cb, sess);
}

void scr_http2_connect_thunk0(ScrClosure *cb, ScrH2Session *sess, ScrNetSocket *sock) {
  if (sock) scr_net_sock_release(sock);
  scr_http2_session_release(sess);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_http2_goaway_thunk3(ScrClosure *cb, double code, double last, ScrBytes *opaque) {
  ((void (*)(ScrClosure *, double, double, ScrBytes *))cb->fn)(
      cb, code, last, opaque != NULL ? scr_bytes_retain(opaque) : NULL);
}

void scr_http2_goaway_thunk2(ScrClosure *cb, double code, double last, ScrBytes *opaque) {
  (void)opaque;
  ((void (*)(ScrClosure *, double, double))cb->fn)(cb, code, last);
}

void scr_http2_goaway_thunk1(ScrClosure *cb, double code, double last, ScrBytes *opaque) {
  (void)last;
  (void)opaque;
  ((void (*)(ScrClosure *, double))cb->fn)(cb, code);
}

void scr_http2_goaway_thunk0(ScrClosure *cb, double code, double last, ScrBytes *opaque) {
  (void)code;
  (void)last;
  (void)opaque;
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

/* ── the checked-dynamic handle surface (SCR_DYNH_H2_SESSION/STREAM) ───
 *
 * Boxed h2 handles reaching dynamic code (a mustCall-wrapped listener's
 * parameter, or a handle stored in an untyped binding) dispatch their
 * members here, the scr_http.c req/res ops precedent: `.on(...)` wires a
 * runtime-built listener closure over the dyn callback, header events
 * build a dyn headers object from the pairs, method calls decode dyn
 * args onto the static entry points, and property reads box the scalar
 * answers. Real-but-unmodeled members take the "not supported yet" error
 * path; names the surface never had throw Node's "<x> is not a function". */

static ScrDyn *scr_h2_pairs_to_dom(ScrArr *pairs /*borrowed*/, double status) {
  ScrDyn *obj = scr_dyn_new_obj();
  size_t n = pairs != NULL ? (size_t)scr_arr_len(pairs) : 0;
  for (size_t i = 0; i + 1 < n; i += 2) {
    ScrStr *name = (ScrStr *)scr_arr_get_ref(pairs, (double)i);
    ScrStr *value = (ScrStr *)scr_arr_get_ref(pairs, (double)(i + 1));
    ScrDyn *existing = scr_dyn_obj_get(obj, name->data, name->len);
    if (scr_h2_name_is(name, "set-cookie")) {
      /* an array of every field, also when there is one */
      if (existing == NULL) {
        existing = scr_dyn_new_arr();
        scr_dyn_obj_set(obj, name->data, name->len, existing);
      }
      scr_dyn_arr_push(existing, scr_dyn_new_str(value));
    } else if (existing == NULL) {
      scr_dyn_obj_set(obj, name->data, name->len, scr_dyn_new_str(value));
    }
    scr_str_release(name);
    scr_str_release(value);
  }
  if (status > 0) {
    scr_dyn_obj_set(obj, ":status", 7, scr_dyn_new_num(status));
  }
  return obj;
}

/* Header event fire thunks (the tuple this unit alone can box). */
static void scr_h2_dyn_fire_stream(ScrClosure *cb, ScrH2Stream *st, ScrArr *pairs, double flags) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *hstream = scr_dyn_new_handle(st, SCR_DYNH_H2_STREAM);
  ScrDyn *hdrs = scr_h2_pairs_to_dom(pairs, 0);
  ScrDyn *fl = scr_dyn_new_num(flags);
  ScrDyn *args[3] = { hstream, hdrs, fl };
  ScrDyn *r = scr_dyn_call(fn, args, 3, "listener");
  scr_dyn_release(r);
  scr_dyn_release(fl);
  scr_dyn_release(hdrs);
  scr_dyn_release(hstream);
  scr_dyn_release(fn);
  scr_http2_stream_release(st);
  scr_arr_release(pairs);
}

/* A stream error for a dyn listener: Node's ERR_HTTP2_STREAM_ERROR. */
static void scr_h2_dyn_fire_stream_err(ScrClosure *cb, ScrStr *msg) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrError *e = scr_h2_stream_error(msg);
  ScrDyn *arg = scr_dyn_from_error(e);
  ScrDyn *args[1] = { arg };
  ScrDyn *r = scr_dyn_call(fn, args, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(arg);
  scr_error_release(e);
  scr_dyn_release(fn);
}

static void scr_h2_dyn_fire_resp(ScrClosure *cb, ScrArr *pairs, double status, double flags) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *hdrs = scr_h2_pairs_to_dom(pairs, status);
  ScrDyn *fl = scr_dyn_new_num(flags);
  ScrDyn *args[2] = { hdrs, fl };
  ScrDyn *r = scr_dyn_call(fn, args, 2, "listener");
  scr_dyn_release(r);
  scr_dyn_release(fl);
  scr_dyn_release(hdrs);
  scr_dyn_release(fn);
  scr_arr_release(pairs);
}

/* The (headers, flags) events ('headers'/'trailers') through the response
 * adapter with no status to inject. */
static void scr_h2_dyn_fire_pairs(ScrClosure *cb, ScrArr *pairs, double flags) {
  scr_h2_dyn_fire_resp(cb, pairs, 0, flags);
}

static void scr_h2_dyn_fire_connect(ScrClosure *cb, ScrH2Session *s, ScrNetSocket *sock) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *hs = scr_dyn_new_handle(s, SCR_DYNH_H2_SESSION);
  ScrDyn *hsock = sock ? scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET) : scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *args[2] = { hs, hsock };
  ScrDyn *r = scr_dyn_call(fn, args, 2, "listener");
  scr_dyn_release(r);
  scr_dyn_release(hsock);
  scr_dyn_release(hs);
  scr_dyn_release(fn);
  scr_http2_session_release(s);
  if (sock) scr_net_sock_release(sock);
}

static void scr_h2_dyn_fire_settings(ScrClosure *cb, ScrDyn *settings /*+1*/) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *args[1] = { settings };
  ScrDyn *r = scr_dyn_call(fn, args, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(fn);
  scr_dyn_release(settings);
}

/* The settings(obj, cb) CALLBACK shape: (err = null, settings, duration). */
static void scr_h2_dyn_fire_settings_cb(ScrClosure *cb, ScrDyn *settings /*+1*/) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *err = scr_dyn_new_null();
  ScrDyn *dur = scr_dyn_new_num(0);
  ScrDyn *args[3] = { err, settings, dur };
  ScrDyn *r = scr_dyn_call(fn, args, 3, "listener");
  scr_dyn_release(r);
  scr_dyn_release(dur);
  scr_dyn_release(err);
  scr_dyn_release(fn);
  scr_dyn_release(settings);
}

static void scr_h2_dyn_fire_altsvc(ScrClosure *cb, ScrStr *alt, ScrStr *origin,
                                    double stream_id) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *dalt = scr_dyn_new_str(alt); /* boxing retains; the callback's ref drops below */
  ScrDyn *dorigin = scr_dyn_new_str(origin);
  ScrDyn *did = scr_dyn_new_num(stream_id);
  ScrDyn *args[3] = { dalt, dorigin, did };
  ScrDyn *r = scr_dyn_call(fn, args, 3, "listener");
  scr_dyn_release(r);
  scr_dyn_release(did);
  scr_dyn_release(dorigin);
  scr_dyn_release(dalt);
  scr_dyn_release(fn);
  scr_str_release(alt);
  scr_str_release(origin);
}

static void scr_h2_dyn_fire_origin(ScrClosure *cb, ScrArr *origins) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *list = scr_dyn_new_arr();
  size_t n = (size_t)scr_arr_len(origins);
  for (size_t i = 0; i < n; i++) {
    ScrStr *origin = scr_arr_get_ref(origins, (double)i); /* +1 */
    scr_dyn_arr_push(list, scr_dyn_new_str(origin));      /* boxing retains it */
    scr_str_release(origin);
  }
  ScrDyn *args[1] = { list };
  ScrDyn *r = scr_dyn_call(fn, args, 1, "listener");
  scr_dyn_release(r);
  scr_dyn_release(list);
  scr_dyn_release(fn);
  scr_arr_release(origins);
}

static void scr_h2_dyn_fire_goaway(ScrClosure *cb, double code, double last, ScrBytes *opaque) {
  ScrDyn *fn = scr_dyn_listener_fn(cb);
  ScrDyn *a0 = scr_dyn_new_num(code);
  ScrDyn *a1 = scr_dyn_new_num(last);
  ScrDyn *a2 = opaque != NULL ? scr_dyn_new_bytes(opaque) : scr_dyn_retain(scr_dyn_undefined());
  ScrDyn *args[3] = { a0, a1, a2 };
  ScrDyn *r = scr_dyn_call(fn, args, 3, "listener");
  scr_dyn_release(r);
  scr_dyn_release(a2);
  scr_dyn_release(a1);
  scr_dyn_release(a0);
  scr_dyn_release(fn);
}

static bool scr_h2_dom_headers_like(const ScrDyn *v) {
  return v->kind == SCR_DYN_OBJ || v->kind == SCR_DYN_PROXY || v->kind == SCR_DYN_TYPED_REF;
}

/* Flatten a dyn headers object into the flat pairs array (numbers via
 * String(n); the :status/:method/... pseudo-headers pass through). */
static ScrArr *scr_h2_dom_to_pairs(const ScrDyn *headers) {
  ScrDyn *view = NULL;
  if (headers->kind == SCR_DYN_TYPED_REF) {
    view = scr_dyn_typed_ref_materialize((ScrDyn *)headers);
    if (view == NULL) return NULL;
    headers = view;
  }
  ScrDyn *keys = scr_dyn_obj_keys(headers);
  if (keys == NULL) {
    scr_dyn_release(view);
    return NULL;
  }
  size_t nkeys = keys->kind == SCR_DYN_ARR ? keys->v.arr.len : 0;
  ScrArr *pairs = scr_arr_new(SCR_ELEM_STR, nkeys * 2);
  for (size_t i = 0; i < nkeys; i++) {
    const ScrDyn *key = keys->v.arr.items[i];
    if (key->kind != SCR_DYN_STR) continue;
    ScrDyn *owned = scr_dyn_obj_read(headers, key->v.str->data, key->v.str->len);
    if (owned == NULL) {
      scr_dyn_release(keys);
      scr_arr_release(pairs);
      scr_dyn_release(view);
      return NULL;
    }
    const ScrDyn *v = owned;
    const char *e_key = key->v.str->data;
    const size_t e_key_len = key->v.str->len;
    ScrStr *vs;
    if (v->kind == SCR_DYN_STR || v->kind == SCR_DYN_NUM) {
      vs = v->kind == SCR_DYN_STR ? scr_str_retain(v->v.str) : scr_f64_to_scrstr(v->v.num);
      scr_arr_push_ref(pairs, scr_str_new(e_key, e_key_len));
      scr_arr_push_ref(pairs, vs);
    } else if (v->kind == SCR_DYN_ARR || v->kind == SCR_DYN_TYPED_REF) {
      /* An array-valued header is one field per element (Node's header
       * lists repeat the name; 'set-cookie' relies on it). A compiled
       * array literal arrives as a typed capsule; materializing it gives
       * the element list. */
      ScrDyn *view = v->kind == SCR_DYN_TYPED_REF ? scr_dyn_typed_ref_materialize(v)
                                                  : scr_dyn_retain((ScrDyn *)v);
      if (view != NULL && view->kind == SCR_DYN_ARR) {
        for (size_t k = 0; k < view->v.arr.len; k++) {
          const ScrDyn *item = view->v.arr.items[k];
          if (item->kind == SCR_DYN_STR) vs = scr_str_retain(item->v.str);
          else if (item->kind == SCR_DYN_NUM) vs = scr_f64_to_scrstr(item->v.num);
          else continue;
          scr_arr_push_ref(pairs, scr_str_new(e_key, e_key_len));
          scr_arr_push_ref(pairs, vs);
        }
      }
      if (view != NULL) scr_dyn_release(view);
    } /* undefined/null header: dropped, Node's stance */
    scr_dyn_release(owned);
  }
  scr_dyn_release(keys);
  scr_dyn_release(view);
  return pairs;
}

/* endStream from a dyn options object ({ endStream: true }); default d. */
static void scr_h2_dyn_fire_pairs(ScrClosure *cb, ScrArr *pairs, double flags);

static bool scr_h2_dyn_bool_opt(const ScrDyn *opts, const char *key, bool dflt, bool *ok) {
  ScrDyn *v = scr_dyn_option_read(opts, key, strlen(key));
  if (v == NULL) {
    *ok = !scr_exc_pending();
    return dflt;
  }
  bool value = v->kind == SCR_DYN_BOOL ? v->v.b : dflt;
  scr_dyn_release(v);
  *ok = true;
  return value;
}

static int scr_h2_dyn_end_opt(const ScrDyn *opts, bool *ok) {
  ScrDyn *v = scr_dyn_option_read(opts, "endStream", 9);
  if (v == NULL) {
    *ok = !scr_exc_pending();
    return -1;
  }
  int value = -1;
  if (v->kind != SCR_DYN_UNDEF) value = scr_dyn_truthy(v) ? 1 : 0;
  scr_dyn_release(v);
  *ok = true;
  return value;
}

/* A documented data member this unit does not model: refused by name
 * rather than read as undefined. */
static void scr_h2_dyn_refuse_read(const char *key, const char *const *names, const char *cls) {
  for (size_t i = 0; names[i] != NULL; i++) {
    if (strcmp(key, names[i]) != 0) continue;
    char msg[128];
    int n = snprintf(msg, sizeof msg, "reading '%s' from an %s is not supported yet", key, cls);
    scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
    return;
  }
}

static void scr_h2_dyn_refuse_call(const char *method, const char *cls) {
  char msg[128];
  int n = snprintf(msg, sizeof msg, "'%s' on an %s is not supported yet", method, cls);
  scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
}

static void scr_h2_dyn_not_a_fn(const char *what) {
  char msg[160];
  int n = snprintf(msg, sizeof msg, "%s is not a function", what);
  scr_throw_error_msg(SCR_ERR_TYPE, msg, (size_t)n);
}

/* Node's assertIsObject(name, types): undefined passes; null, a primitive
 * or an array raises ERR_INVALID_ARG_TYPE. */
static bool scr_h2_dyn_object_arg(const ScrDyn *v, const char *name, const char *types,
                                  bool arrays) {
  if (v == NULL || v->kind == SCR_DYN_UNDEF) return true;
  if (v->kind == SCR_DYN_OBJ || v->kind == SCR_DYN_TYPED_REF || v->kind == SCR_DYN_PROXY ||
      v->kind == SCR_DYN_HANDLE || (arrays && v->kind == SCR_DYN_ARR)) {
    return true;
  }
  scr_dyn_arg_type_fail(name, types, v);
  return false;
}

/* Node's `typeof <member> !== 'number'` option check (ERR_INVALID_ARG_VALUE
 * names the dotted member a property). +1 value, or NULL for one the options
 * do not carry; *ok is false with the exception pending. */
static ScrDyn *scr_h2_dyn_number_opt(const ScrDyn *opts, const char *key, bool *ok) {
  ScrDyn *v = scr_dyn_option_read(opts, key, strlen(key));
  if (v == NULL) {
    *ok = !scr_exc_pending();
    return NULL;
  }
  if (v->kind != SCR_DYN_UNDEF && v->kind != SCR_DYN_NUM) {
    char name[32];
    snprintf(name, sizeof name, "options.%s", key);
    scr_dyn_arg_value_fail(name, NULL, v);
    scr_dyn_release(v);
    *ok = false;
    return NULL;
  }
  *ok = true;
  return v;
}

/* respondWithFD(fd[, headers[, options]]) and respondWithFile(path[, ...]):
 * Node's argument ladder, then the file source every caller shares. */
static ScrDyn *scr_h2_dyn_stream_respond_source(ScrH2Stream *st, bool fd_form,
                                                 ScrDyn *const *args, size_t argc) {
  if (!scr_h2_source_guard(st)) return NULL;
  const ScrDyn *opts = argc > 2 ? args[2] : NULL;
  if (!scr_h2_dyn_object_arg(opts, "options", "of type object", false)) return NULL;
  bool has_opts = opts != NULL && opts->kind != SCR_DYN_UNDEF;
  bool ok = true;
  ScrDyn *offset = has_opts ? scr_h2_dyn_number_opt(opts, "offset", &ok) : NULL;
  ScrDyn *length = ok && has_opts ? scr_h2_dyn_number_opt(opts, "length", &ok) : NULL;
  ScrDyn *check = NULL;
  ScrDyn *on_error = NULL;
  if (ok && has_opts) {
    check = scr_dyn_option_read(opts, "statCheck", 9);
    if (check == NULL) ok = !scr_exc_pending();
  }
  if (ok && has_opts && check != NULL && check->kind != SCR_DYN_UNDEF &&
      check->kind != SCR_DYN_FUNC &&
      !(check->kind == SCR_DYN_TYPED_REF && scr_dyn_ref_typeof_is(check, "function"))) {
    scr_dyn_arg_value_fail("options.statCheck", NULL, check);
    ok = false;
  }
  if (ok && has_opts) {
    on_error = scr_dyn_option_read(opts, "onError", 7);
    if (on_error == NULL) ok = !scr_exc_pending();
  }
  bool wait = ok && has_opts ? scr_h2_dyn_bool_opt(opts, "waitForTrailers", false, &ok) : false;
  double off = offset != NULL && offset->kind == SCR_DYN_NUM ? offset->v.num : -1;
  double len = length != NULL && length->kind == SCR_DYN_NUM ? length->v.num : -1;
  bool has_offset = offset != NULL && offset->kind == SCR_DYN_NUM;
  bool has_length = length != NULL && length->kind == SCR_DYN_NUM;
  scr_dyn_release(length);
  scr_dyn_release(offset);
  if (!ok) {
    if (check != NULL) scr_dyn_release(check);
    if (on_error != NULL) scr_dyn_release(on_error);
    return NULL;
  }
  const ScrDyn *source = argc > 0 ? args[0] : NULL;
  ScrDyn *fd_value = NULL;
  ScrStr *path = NULL;
  if (fd_form) {
    if (source != NULL && source->kind == SCR_DYN_HANDLE &&
        source->v.handle.tag == SCR_DYNH_FILE_HANDLE) {
      fd_value = scr_dyn_option_read(source, "fd", 2);
      if (fd_value == NULL) goto cleanup;
    } else if (source != NULL && source->kind == SCR_DYN_NUM) {
      fd_value = scr_dyn_retain((ScrDyn *)source);
    } else {
      scr_dyn_arg_type_fail("fd", "of type number or an instance of FileHandle", source);
      goto cleanup;
    }
    if (fd_value->kind != SCR_DYN_NUM) {
      scr_dyn_arg_type_fail("fd", "of type number or an instance of FileHandle", fd_value);
      goto cleanup;
    }
  } else if (source != NULL && source->kind == SCR_DYN_STR) {
    path = scr_str_retain(source->v.str);
  } else if (source != NULL && source->kind == SCR_DYN_BYTES) {
    path = scr_bytes_string(source->v.bytes, 0, source->v.bytes->len);
  } else if (source != NULL && scr_dyn_native_url_is(source)) {
    path = scr_url_to_path(source->v.handle.ptr);
    if (path == NULL) goto cleanup;
  } else {
    scr_dyn_arg_type_fail("path", "of type string or an instance of Buffer or URL", source);
    goto cleanup;
  }
  const ScrDyn *headers = argc > 1 ? args[1] : NULL;
  if (!scr_h2_dyn_object_arg(headers, "headers", "an instance of Array or Object", true))
    goto cleanup;
  {
    ScrArr *pairs = headers == NULL || headers->kind == SCR_DYN_UNDEF
                        ? NULL
                        : scr_h2_dom_to_pairs(headers);
    if (scr_exc_pending()) goto cleanup;
    ScrArr *owned = pairs;
    if (owned == NULL) {
      owned = scr_arr_new(SCR_ELEM_STR, 2);
      pairs = owned;
    }
    if (!scr_h2_source_ready(st, pairs)) {
      scr_arr_release(owned);
      goto cleanup;
    }
    if (fd_form && check != NULL && check->kind != SCR_DYN_UNDEF &&
        !scr_bytes_validate_off("fd", fd_value->v.num, 2147483647.0)) {
      scr_arr_release(owned);
      goto cleanup;
    }
    ScrArr *sensitive = headers == NULL ? NULL : scr_h2_dom_sensitive(headers, NULL);
    if (scr_exc_pending()) {
      if (sensitive) scr_arr_release(sensitive);
      scr_arr_release(owned);
      goto cleanup;
    }
    if (fd_form) {
      scr_http2_stream_respond_with_fd(st, fd_value->v.num, owned, sensitive, sensitive != NULL, off, len,
                                       has_offset, has_length, wait, check, on_error);
    } else {
      scr_http2_stream_respond_with_file(st, path, owned, sensitive, sensitive != NULL, off, len,
                                         has_offset, has_length, wait, check, on_error);
    }
    if (sensitive) scr_arr_release(sensitive);
    scr_arr_release(owned);
  }
cleanup:
  if (path != NULL) scr_str_release(path);
  if (fd_value != NULL) scr_dyn_release(fd_value);
  scr_dyn_release(on_error);
  scr_dyn_release(check);
  return NULL;
}

/* ── stream ops ──────────────────────────────────────────────────────── */

static ScrDyn *scr_h2_dynh_stream_invoke(void *h, ScrDyn *self, const char *method,
                                          ScrDyn *const *args, size_t argc, const char *what) {
  ScrH2Stream *st = (ScrH2Stream *)h;
  if (strcmp(method, "respond") == 0) {
    ScrArr *pairs = argc > 0 && scr_h2_dom_headers_like(args[0]) ? scr_h2_dom_to_pairs(args[0]) : NULL;
    ScrArr *sensitive = argc > 0 ? scr_h2_dom_sensitive(args[0], NULL) : NULL;
    const ScrDyn *opts = argc > 1 ? args[1] : NULL;
    bool ok = true;
    bool end = false, wait = false;
    if (scr_exc_pending()) goto respond_done;
    end = scr_h2_dyn_end_opt(opts, &ok) == 1;
    wait = ok ? scr_h2_dyn_bool_opt(opts, "waitForTrailers", false, &ok) : false;
    if (ok) scr_http2_stream_respond_wait(st, pairs, sensitive, sensitive != NULL, end, wait);
  respond_done:
    if (sensitive) scr_arr_release(sensitive);
    if (pairs) scr_arr_release(pairs);
    return scr_exc_pending() ? NULL : scr_dyn_undefined();
  }
  if (strcmp(method, "additionalHeaders") == 0) {
    /* the informational block; the argument checks throw Node's errors */
    ScrArr *pairs = argc > 0 && scr_h2_dom_headers_like(args[0]) ? scr_h2_dom_to_pairs(args[0]) : NULL;
    ScrArr *sensitive = argc > 0 ? scr_h2_dom_sensitive(args[0], NULL) : NULL;
    if (scr_exc_pending()) goto headers_done;
    scr_http2_stream_additional_headers(st, pairs, sensitive, sensitive != NULL);
  headers_done:
    if (sensitive) scr_arr_release(sensitive);
    if (pairs) scr_arr_release(pairs);
    return scr_exc_pending() ? NULL : scr_dyn_undefined();
  }
  if (strcmp(method, "sendTrailers") == 0) {
    ScrArr *pairs = argc > 0 && scr_h2_dom_headers_like(args[0]) ? scr_h2_dom_to_pairs(args[0]) : NULL;
    ScrArr *sensitive = argc > 0 ? scr_h2_dom_sensitive(args[0], NULL) : NULL;
    if (scr_exc_pending()) goto trailers_done;
    scr_http2_stream_send_trailers(st, pairs, sensitive, sensitive != NULL);
  trailers_done:
    if (sensitive) scr_arr_release(sensitive);
    if (pairs) scr_arr_release(pairs);
    return scr_exc_pending() ? NULL : scr_dyn_undefined();
  }
  if (strcmp(method, "write") == 0 || strcmp(method, "end") == 0) {
    bool end = method[0] == 'e';
    const ScrDyn *data = argc > 0 ? args[0] : NULL;
    if (data && data->kind == SCR_DYN_STR) {
      if (end) scr_http2_stream_end_str(st, data->v.str);
      else scr_http2_stream_write_str(st, data->v.str);
    } else if (data && data->kind == SCR_DYN_BYTES) {
      if (end) scr_http2_stream_end_bytes(st, data->v.bytes);
      else scr_http2_stream_write_bytes(st, data->v.bytes);
    } else if (end) {
      scr_http2_stream_end(st);
    }
    return scr_dyn_undefined();
  }
  if (strcmp(method, "close") == 0) {
    double code = argc > 0 && args[0]->kind == SCR_DYN_NUM ? args[0]->v.num : 0;
    ScrClosure *cb = argc > 1 && args[1]->kind == SCR_DYN_FUNC ? scr_dyn_listener_closure0(args[1]) : NULL;
    scr_http2_stream_close(st, code, cb);
    return scr_dyn_undefined();
  }
  if (strcmp(method, "destroy") == 0) { scr_http2_stream_destroy(st); return scr_dyn_undefined(); }
  if (strcmp(method, "setEncoding") == 0) {
    if (argc > 0 && args[0]->kind == SCR_DYN_STR) scr_http2_stream_set_encoding(st, args[0]->v.str);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "resume") == 0) { scr_http2_stream_resume(st); return scr_dyn_retain(self); }
  if (strcmp(method, "pause") == 0) { scr_http2_stream_pause(st); return scr_dyn_retain(self); }
  if (strcmp(method, "setTimeout") == 0) {
    /* Node's Http2Stream.setTimeout: a callback argument registers a once
     * 'timeout' listener, the same as the typed lowering's two shapes */
    double msecs = argc > 0 && args[0]->kind == SCR_DYN_NUM ? args[0]->v.num : 0;
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      scr_http2_stream_set_timeout_cb(st, msecs, scr_dyn_listener_closure0(args[1]));
    } else {
      scr_http2_stream_set_timeout(st, msecs);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "on") == 0 || strcmp(method, "once") == 0 || strcmp(method, "addListener") == 0) {
    bool once = method[0] == 'o' && method[1] == 'n' && method[2] == 'c';
    if (argc < 2 || args[0]->kind != SCR_DYN_STR) { scr_dyn_check_listener(argc > 1 ? args[1] : scr_dyn_undefined(), "listener"); return NULL; }
    scr_dyn_check_listener(args[1], "listener");
    const char *ev = args[0]->v.str->data;
    if (strcmp(ev, "data") == 0) {
      scr_http2_stream_on_data(st, scr_dyn_listener_closure_data(args[1]), (ScrNetDataFn)&scr_dyn_listener_fire_data, once);
    } else if (strcmp(ev, "end") == 0) {
      scr_http2_stream_on_end(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "close") == 0) {
      scr_http2_stream_on_close(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "aborted") == 0) {
      scr_http2_stream_on_aborted(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "error") == 0) {
      scr_http2_stream_on_error(st, scr_dyn_listener_closure_err(args[1]), (ScrChildErrFn)&scr_h2_dyn_fire_stream_err, once);
    } else if (strcmp(ev, "response") == 0) {
      scr_http2_stream_on_response(st, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_resp), (ScrH2RespFn)&scr_h2_dyn_fire_resp, once);
    } else if (strcmp(ev, "trailers") == 0 || strcmp(ev, "headers") == 0) {
      void *fire = ev[0] == 't' ? (void *)&scr_h2_dyn_fire_pairs : (void *)&scr_h2_dyn_fire_resp;
      ScrClosure *clo = scr_dyn_listener_closure_fn(args[1], fire);
      if (ev[0] == 't') {
        scr_http2_stream_on_trailers(st, clo, once);
      } else {
        scr_http2_stream_on_headers(st, clo, once);
      }
    } else if (strcmp(ev, "wantTrailers") == 0) {
      scr_http2_stream_on_want_trailers(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "continue") == 0) {
      scr_http2_stream_on_continue(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "timeout") == 0) {
      scr_http2_stream_on_timeout(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "ready") == 0) {
      scr_http2_stream_on_ready(st, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "frameError") == 0) {
      /* never raised here: no frame this runtime sends fails to send */
    } else {
      char msg[128];
      int n = snprintf(msg, sizeof msg, "listening for '%s' on an Http2Stream is not supported yet", ev);
      scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "respondWithFD") == 0 || strcmp(method, "respondWithFile") == 0) {
    scr_h2_dyn_stream_respond_source(st, method[12] == 'D', args, argc);
    return scr_exc_pending() ? NULL : scr_dyn_undefined();
  }
  if (strcmp(method, "priority") == 0) {
    scr_http2_stream_priority(st, argc > 0 ? args[0] : NULL);
    if (st->destroyed) {
      static const char text[] = "The stream has been destroyed";
      scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_INVALID_STREAM");
      return NULL;
    }
    return scr_dyn_undefined();
  }
  static const char *const unmodeled[] = {
    "pushStream", NULL,
  };
  for (size_t i = 0; unmodeled[i] != NULL; i++) {
    if (strcmp(method, unmodeled[i]) == 0) {
      scr_h2_dyn_refuse_call(method, "Http2Stream");
      return NULL;
    }
  }
  scr_h2_dyn_not_a_fn(what);
  return NULL;
}

static ScrDyn *scr_h2_dynh_stream_get(void *h, const char *key, size_t key_len) {
  ScrH2Stream *st = (ScrH2Stream *)h;
  (void)key_len;
  if (strcmp(key, "id") == 0) {
    /* a request the peer's concurrency limit holds back has no id yet */
    if (st->deferred) return scr_dyn_undefined();
    return scr_dyn_new_num(scr_http2_stream_id(st));
  }
  if (strcmp(key, "rstCode") == 0) return scr_dyn_new_num(scr_http2_stream_rst_code(st));
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http2_stream_destroyed(st));
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(scr_http2_stream_closed(st));
  if (strcmp(key, "aborted") == 0) return scr_dyn_new_bool(scr_http2_stream_aborted(st));
  if (strcmp(key, "pending") == 0) return scr_dyn_new_bool(scr_http2_stream_pending(st));
  if (strcmp(key, "headersSent") == 0) return scr_dyn_new_bool(scr_http2_stream_headers_sent(st));
  if (strcmp(key, "session") == 0) return scr_dyn_new_handle(st->sess, SCR_DYNH_H2_SESSION);
  static const char *const unmodeled[] = {
    "bufferSize", "endAfterHeaders", "sentHeaders", "sentInfoHeaders", "sentTrailers", "state",
    "pushAllowed", NULL,
  };
  scr_h2_dyn_refuse_read(key, unmodeled, "Http2Stream");
  return NULL;
}

static bool scr_h2_dynh_stream_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

/* Symbol.asyncIterator: the stream is a Duplex, so `for await` and the
 * protocol's own open (dyn.asyncIteratorOpen) find the iterator here. */
static ScrDyn *scr_h2_dynh_stream_symbol_get(void *h, const ScrDyn *key) {
  (void)h;
  if (!scr_dyn_is_async_iterator_symbol(key)) return NULL;
  return scr_dyn_new_func(scr_closure_new(NULL, 0), scr_h2_stream_async_iterator_thunk, 0, "",
                          "[Symbol.asyncIterator]");
}

/* ── session ops ─────────────────────────────────────────────────────── */

/* altsvc()/origin() validate and send their frames (ALTSVC and ORIGIN
 * below); the handle dispatcher takes the dynamic entry points. */
static ScrDyn *scr_h2_session_altsvc_dyn(ScrH2Session *s, ScrDyn *const *args, size_t argc);
static ScrDyn *scr_h2_session_origin_dyn(ScrH2Session *s, ScrDyn *const *args, size_t argc);

static ScrDyn *scr_h2_dynh_session_invoke(void *h, ScrDyn *self, const char *method,
                                           ScrDyn *const *args, size_t argc, const char *what) {
  ScrH2Session *s = (ScrH2Session *)h;
  if (strcmp(method, "request") == 0) {
    ScrArr *pairs = argc > 0 && scr_h2_dom_headers_like(args[0]) ? scr_h2_dom_to_pairs(args[0]) : NULL;
    if (scr_exc_pending()) return NULL;
    const ScrDyn *opts = argc > 1 ? args[1] : NULL;
    bool ok = true;
    int end_flag = scr_h2_dyn_end_opt(opts, &ok);
    bool wait = ok ? scr_h2_dyn_bool_opt(opts, "waitForTrailers", false, &ok) : false;
    if (!ok) {
      if (pairs) scr_arr_release(pairs);
      return NULL;
    }
    double end = (double)end_flag;
    ScrArr *sensitive = argc > 0 ? scr_h2_dom_sensitive(args[0], NULL) : NULL;
    if (scr_exc_pending()) {
      if (sensitive) scr_arr_release(sensitive);
      if (pairs) scr_arr_release(pairs);
      return NULL;
    }
    ScrH2Stream *st = scr_http2_session_request(s, pairs, sensitive, sensitive != NULL, end, wait);
    if (sensitive) scr_arr_release(sensitive);
    if (pairs) scr_arr_release(pairs);
    if (st == NULL) return NULL; /* pending exception */
    ScrDyn *d = scr_dyn_new_handle(st, SCR_DYNH_H2_STREAM);
    scr_http2_stream_release(st); /* the box holds its own +1 */
    return d;
  }
  if (strcmp(method, "close") == 0) {
    ScrClosure *cb = argc > 0 && args[0]->kind == SCR_DYN_FUNC ? scr_dyn_listener_closure0(args[0]) : NULL;
    scr_http2_session_close(s, cb);
    return scr_dyn_undefined();
  }
  if (strcmp(method, "destroy") == 0) { scr_http2_session_destroy(s); return scr_dyn_undefined(); }
  if (strcmp(method, "on") == 0 || strcmp(method, "once") == 0 || strcmp(method, "addListener") == 0) {
    bool once = method[0] == 'o' && method[1] == 'n' && method[2] == 'c';
    if (argc < 2 || args[0]->kind != SCR_DYN_STR) { scr_dyn_check_listener(argc > 1 ? args[1] : scr_dyn_undefined(), "listener"); return NULL; }
    scr_dyn_check_listener(args[1], "listener");
    const char *ev = args[0]->v.str->data;
    if (strcmp(ev, "close") == 0) {
      scr_http2_session_on_close(s, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "error") == 0) {
      scr_http2_session_on_error(s, scr_dyn_listener_closure_err(args[1]), (ScrChildErrFn)&scr_dyn_listener_fire_err, once);
    } else if (strcmp(ev, "connect") == 0) {
      scr_http2_session_on_connect(s, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_connect), (ScrH2ConnectFn)&scr_h2_dyn_fire_connect, once);
    } else if (strcmp(ev, "stream") == 0) {
      scr_http2_session_on_stream(s, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_stream), (ScrH2StreamFn)&scr_h2_dyn_fire_stream, once);
    } else if (strcmp(ev, "goaway") == 0) {
      scr_http2_session_on_goaway(s, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_goaway), (ScrH2GoawayFn)&scr_h2_dyn_fire_goaway, once);
    } else if (strcmp(ev, "localSettings") == 0 || strcmp(ev, "remoteSettings") == 0) {
      scr_http2_session_on_settings(s, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_settings), (ScrH2SettingsFn)&scr_h2_dyn_fire_settings, once, ev[0] == 'l');
    } else if (strcmp(ev, "altsvc") == 0) {
      scr_http2_session_on_altsvc(s, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_altsvc), (ScrH2AltsvcFn)&scr_h2_dyn_fire_altsvc, once);
    } else if (strcmp(ev, "origin") == 0) {
      scr_http2_session_on_origin(s, scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_origin), (ScrH2OriginFn)&scr_h2_dyn_fire_origin, once);
    } else if (strcmp(ev, "ping") == 0) {
      scr_http2_session_on_ping(s, scr_dyn_listener_closure_data(args[1]), (ScrNetDataFn)&scr_dyn_listener_fire_data, once);
    } else if (strcmp(ev, "timeout") == 0) {
      scr_http2_session_on_timeout(s, scr_dyn_listener_closure0(args[1]), once);
    } else if (strcmp(ev, "frameError") == 0) {
      /* never raised here: no frame this runtime sends fails to send */
    } else {
      char msg[128];
      int n = snprintf(msg, sizeof msg, "listening for '%s' on an Http2Session is not supported yet", ev);
      scr_throw_error_msg_code(SCR_ERR_ERROR, msg, (size_t)n, "SC2020");
      return NULL;
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "settings") == 0) {
    /* Pass the argument through whatever its kind: the runtime call asserts
     * Node's object type, so a primitive, array, null, or function throws
     * ERR_INVALID_ARG_TYPE instead of sending an empty SETTINGS frame. NULL
     * means the argument was omitted. */
    const ScrDyn *settings = argc > 0 ? args[0] : NULL;
    ScrClosure *cb = argc > 1 && args[1]->kind == SCR_DYN_FUNC
        ? scr_dyn_listener_closure_fn(args[1], (void *)&scr_h2_dyn_fire_settings_cb)
        : NULL;
    scr_http2_session_settings(s, settings, cb, (ScrH2SettingsFn)&scr_h2_dyn_fire_settings_cb);
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "ref") == 0) return scr_dyn_retain(self); /* a session holds the loop already */
  if (strcmp(method, "ping") == 0) {
    bool has_payload = argc > 1 || (argc == 1 && args[0]->kind != SCR_DYN_FUNC);
    const ScrDyn *payload = has_payload ? args[0] : NULL;
    const ScrDyn *cb = argc > (has_payload ? 1u : 0u) ? args[has_payload ? 1 : 0] : scr_dyn_undefined();
    if (payload != NULL && payload->kind != SCR_DYN_BYTES && payload->kind != SCR_DYN_UNDEF) {
      char received[256];
      scr_h2_received_text(received, sizeof received, payload);
      char text[512];
      int n = snprintf(text, sizeof text,
                       "The \"payload\" argument must be an instance of Buffer, TypedArray, or "
                       "DataView. Received %s",
                       received);
      scr_throw_error_msg_code(SCR_ERR_TYPE, text, (size_t)n, "ERR_INVALID_ARG_TYPE");
      return NULL;
    }
    ScrH2PingAnswer answer =
        scr_h2_session_ping(s, payload != NULL && payload->kind == SCR_DYN_BYTES ? payload->v.bytes : NULL, cb);
    if (answer == SCR_H2_PING_THREW || scr_exc_pending()) return NULL;
    if (answer == SCR_H2_PING_NOT_OPEN) return scr_dyn_undefined();
    return scr_dyn_new_bool(answer == SCR_H2_PING_SENT);
  }
  if (strcmp(method, "altsvc") == 0) return scr_h2_session_altsvc_dyn(s, args, argc);
  if (strcmp(method, "origin") == 0) return scr_h2_session_origin_dyn(s, args, argc);
  if (strcmp(method, "setTimeout") == 0) {
    /* Node's Http2Session.setTimeout from a checked-dynamic session: the
     * same two shapes as the typed lowering (msecs alone, or a callback that
     * registers a once listener, with setTimeout(0, cb) cancelling) */
    double msecs = argc > 0 && args[0]->kind == SCR_DYN_NUM ? args[0]->v.num : 0;
    if (argc > 1 && args[1]->kind == SCR_DYN_FUNC) {
      scr_http2_session_set_timeout_cb(s, msecs, scr_dyn_listener_closure0(args[1]));
    } else {
      scr_http2_session_set_timeout(s, msecs);
    }
    return scr_dyn_retain(self);
  }
  if (strcmp(method, "unref") == 0 || strcmp(method, "goaway") == 0 ||
      strcmp(method, "setLocalWindowSize") == 0) {
    scr_h2_dyn_refuse_call(method, "Http2Session");
    return NULL;
  }
  scr_h2_dyn_not_a_fn(what);
  return NULL;
}

static ScrDyn *scr_h2_dynh_session_get(void *h, const char *key, size_t key_len) {
  ScrH2Session *s = (ScrH2Session *)h;
  (void)key_len;
  if (strcmp(key, "closed") == 0) return scr_dyn_new_bool(scr_http2_session_closed(s));
  if (strcmp(key, "destroyed") == 0) return scr_dyn_new_bool(scr_http2_session_destroyed(s));
  if (strcmp(key, "encrypted") == 0) return scr_dyn_new_bool(scr_http2_session_encrypted(s));
  if (strcmp(key, "type") == 0) return scr_dyn_new_num(scr_http2_session_type(s));
  if (strcmp(key, "alpnProtocol") == 0) {
    ScrStr *a = scr_http2_session_alpn(s);
    ScrDyn *d = scr_dyn_new_str(a);
    scr_str_release(a);
    return d;
  }
  if (strcmp(key, "pendingSettingsAck") == 0) {
    return scr_dyn_new_bool(scr_http2_session_pending_settings_ack(s));
  }
  if (strcmp(key, "localSettings") == 0) return scr_http2_session_settings_get(s, true);
  if (strcmp(key, "remoteSettings") == 0) return scr_http2_session_settings_get(s, false);
  if (strcmp(key, "socket") == 0) {
    ScrNetSocket *sock = scr_http2_session_socket(s);
    if (sock == NULL) return NULL;
    ScrDyn *d = scr_dyn_new_handle(sock, SCR_DYNH_NET_SOCKET);
    scr_net_sock_release(sock);
    return d;
  }
  if (strcmp(key, "connecting") == 0) return scr_dyn_new_bool(scr_http2_session_connecting(s));
  if (strcmp(key, "state") == 0) return scr_http2_session_state(s);
  if (strcmp(key, "originSet") == 0) return scr_http2_session_origin_set(s);
  return NULL;
}

static bool scr_h2_dynh_session_set(void *h, const char *key, size_t key_len, const ScrDyn *value) {
  (void)h; (void)key; (void)key_len; (void)value;
  return false;
}

static const ScrDynHandleOps scr_h2_dynh_stream_ops = {
  "Http2Stream", &scr_http2_stream_retain_v, &scr_http2_stream_release_v,
  &scr_h2_dynh_stream_invoke, &scr_h2_dynh_stream_get, &scr_h2_dynh_stream_set, NULL,
  .symbol_get = scr_h2_dynh_stream_symbol_get,
};

static const ScrDynHandleOps scr_h2_dynh_session_ops = {
  "Http2Session", &scr_http2_session_retain_v, &scr_http2_session_release_v,
  &scr_h2_dynh_session_invoke, &scr_h2_dynh_session_get, &scr_h2_dynh_session_set, NULL,
};

/* ── ALTSVC and ORIGIN (RFC 7838, RFC 8336) ─────────────────────────── */

/* Node's ALTSVC and ORIGIN frames cap at kMaxALTSVC = 2^14 - 2 bytes. */
#define SCR_H2_MAX_ALTSVC (16382.0)

/* Node's getURLOrigin: `new URL(value).origin`. Path, query, userinfo, a
 * mixed-case host and default ports all canonicalize away; an unparsable
 * string throws ERR_INVALID_URL and an opaque origin answers "null". +1,
 * NULL with the exception pending. */
static ScrStr *scr_h2_origin_canonical(ScrStr *origin /*borrowed*/) {
  ScrDyn *parsed = scr_url_parse(origin); /* +1; the null kind for an invalid URL */
  if (parsed->kind == SCR_DYN_NULL) {
    scr_dyn_release(parsed);
    static const char text[] = "Invalid URL";
    scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_INVALID_URL");
    return NULL;
  }
  ScrStr *canonical = scr_url_origin((ScrUrl *)parsed->v.handle.ptr);
  scr_dyn_release(parsed);
  return canonical;
}

static bool scr_h2_origin_is_null(const ScrStr *origin) {
  return origin->len == 4 && memcmp(origin->data, "null", 4) == 0;
}

static bool scr_h2_origin_set_has(const ScrH2Session *s, const char *origin, size_t len) {
  for (size_t i = 0; i < s->norigin_set; i++) {
    if (s->origin_set_len[i] == len && memcmp(s->origin_set[i], origin, len) == 0) return true;
  }
  return false;
}

static void scr_h2_origin_set_push(ScrH2Session *s, const char *origin, size_t len) {
  if (s->norigin_set == s->origin_set_cap) {
    size_t cap = s->origin_set_cap ? s->origin_set_cap * 2 : 4;
    char **grown = realloc(s->origin_set, cap * sizeof *grown);
    if (grown == NULL) scr_h2_oom();
    s->origin_set = grown;
    size_t *lens = realloc(s->origin_set_len, cap * sizeof *lens);
    if (lens == NULL) scr_h2_oom();
    s->origin_set_len = lens;
    s->origin_set_cap = cap;
  }
  char *copy = malloc(len + 1);
  if (copy == NULL) scr_h2_oom();
  if (len != 0) memcpy(copy, origin, len);
  copy[len] = 0;
  s->origin_set[s->norigin_set] = copy;
  s->origin_set_len[s->norigin_set] = len;
  s->norigin_set++;
}

static bool scr_h2_origin_set_add(ScrH2Session *s, const char *origin, size_t len) {
  if (s->norigin_set >= SCR_H2_MAX_ORIGIN_SET) return false;
  if (!scr_h2_origin_set_has(s, origin, len)) scr_h2_origin_set_push(s, origin, len);
  return true;
}

static void scr_h2_origin_set_delete(ScrH2Session *s, const char *origin, size_t len) {
  for (size_t i = 0; i < s->norigin_set; i++) {
    if (s->origin_set_len[i] == len && memcmp(s->origin_set[i], origin, len) == 0) {
      free(s->origin_set[i]);
      memmove(s->origin_set + i, s->origin_set + i + 1,
              (s->norigin_set - i - 1) * sizeof *s->origin_set);
      memmove(s->origin_set_len + i, s->origin_set_len + i + 1,
              (s->norigin_set - i - 1) * sizeof *s->origin_set_len);
      s->norigin_set--;
      return;
    }
  }
}

static ScrStr *scr_h2_conn_origin(ScrH2Session *s) {
  if (s->sock == NULL) return NULL;
  ScrStr *host = scr_net_sock_servername(s->sock);
  bool v6 = false;
  if (host == NULL) {
    host = scr_net_sock_remote_address(s->sock);
    if (host == NULL) return NULL;
    ScrStr *family = scr_net_sock_remote_family(s->sock);
    v6 = family != NULL && family->len == 4 && memcmp(family->data, "IPv6", 4) == 0;
    scr_str_release(family);
  }
  double port = scr_net_sock_remote_port(s->sock);
  ScrH2Buf text = {0};
  scr_h2_buf_put(&text, "https://", 8);
  if (v6) scr_h2_buf_put(&text, "[", 1);
  scr_h2_buf_put(&text, host->data, host->len);
  if (v6) scr_h2_buf_put(&text, "]", 1);
  if (port == port) {
    char digits[16];
    int n = snprintf(digits, sizeof digits, ":%d", (int)port);
    scr_h2_buf_put(&text, digits, (size_t)n);
  }
  scr_str_release(host);
  ScrStr *raw = scr_str_new(text.data, text.len);
  free(text.data);
  ScrDyn *parsed = scr_url_parse(raw);
  scr_str_release(raw);
  if (parsed->kind == SCR_DYN_NULL) {
    scr_dyn_release(parsed);
    return NULL;
  }
  ScrStr *canonical = scr_url_origin((ScrUrl *)parsed->v.handle.ptr);
  scr_dyn_release(parsed);
  return canonical;
}

static void scr_h2_origin_set_init(ScrH2Session *s) {
  if (s->origin_set_ready) return;
  s->origin_set_ready = true;
  if (!scr_http2_session_encrypted(s)) return;
  ScrStr *own = scr_h2_conn_origin(s);
  if (own == NULL) return;
  scr_h2_origin_set_push(s, own->data, own->len);
  scr_str_release(own);
}

/* The "origin" member of an object argument (a URL answers its origin
 * getter); NULL when the value is not an object. +1; *temp carries the
 * materialized value for a typed reference (+1, nullable). */
static ScrDyn *scr_h2_origin_member(const ScrDyn *value, ScrDyn **temp) {
  *temp = NULL;
  if (value->kind == SCR_DYN_TYPED_REF) {
    *temp = scr_dyn_typed_ref_materialize(value);
    if (*temp == NULL) return NULL;
    value = *temp;
  }
  switch (value->kind) {
  case SCR_DYN_OBJ:
  case SCR_DYN_ARR:
  case SCR_DYN_HANDLE:
  case SCR_DYN_PROXY:
    return scr_dyn_obj_read(value, "origin", 6);
  default:
    return NULL;
  }
}

/* The validated origin a session.origin() argument names: a string goes
 * through the URL parser, an object (URL included) contributes its "origin"
 * member verbatim. +1, NULL with the exception pending. */
static ScrStr *scr_h2_origin_value(const ScrDyn *value /*borrowed*/) {
  if (value->kind == SCR_DYN_STR) return scr_h2_origin_canonical(value->v.str);
  if (value->kind == SCR_DYN_NULL) {
    scr_dyn_arg_type_fail("origin", "of type string", value);
    return NULL;
  }
  ScrDyn *temp = NULL;
  ScrDyn *member = scr_h2_origin_member(value, &temp);
  if (member == NULL) {
    if (temp != NULL) scr_dyn_release(temp);
    scr_dyn_arg_type_fail("origin", "of type string", value);
    return NULL;
  }
  ScrStr *origin = NULL;
  if (member->kind == SCR_DYN_STR) {
    origin = scr_str_retain(member->v.str);
  } else {
    scr_dyn_arg_type_fail("origin", "of type string", member);
  }
  scr_dyn_release(member);
  if (temp != NULL) scr_dyn_release(temp);
  return origin;
}

static void scr_h2_throw_invalid_session(void) {
  static const char text[] = "The session has been destroyed";
  scr_throw_error_msg_code(SCR_ERR_ERROR, text, sizeof text - 1, "ERR_HTTP2_INVALID_SESSION");
}

static void scr_h2_throw_altsvc_invalid_origin(void) {
  static const char text[] = "HTTP/2 ALTSVC frames require a valid origin";
  scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1,
                           "ERR_HTTP2_ALTSVC_INVALID_ORIGIN");
}

static void scr_h2_throw_origin_invalid(void) {
  static const char text[] = "HTTP/2 ORIGIN frames require a valid origin";
  scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_HTTP2_INVALID_ORIGIN");
}

/* altsvc()'s originOrStream once validated: an origin string (+1) or a
 * stream id. */
typedef struct ScrH2AltSvcArg {
  ScrStr *origin;
  double stream_id;
} ScrH2AltSvcArg;

/* Node's altsvc() originOrStream rules: a string canonicalizes and needs a
 * non-opaque origin, a number is a stream id in (0, 2^32), undefined sends
 * no origin, and an object (URL included) contributes its "origin" member
 * verbatim. false with the exception pending. */
static bool scr_h2_altsvc_origin_arg(const ScrDyn *value /*borrowed*/, ScrH2AltSvcArg *out) {
  out->origin = NULL;
  out->stream_id = 0;
  switch (value->kind) {
  case SCR_DYN_STR: {
    ScrStr *canonical = scr_h2_origin_canonical(value->v.str);
    if (canonical == NULL) return false;
    if (scr_h2_origin_is_null(canonical)) {
      scr_str_release(canonical);
      scr_h2_throw_altsvc_invalid_origin();
      return false;
    }
    out->origin = canonical;
    return true;
  }
  case SCR_DYN_NUM: {
    double stream_id = value->v.num;
    if (!(stream_id == stream_id && stream_id > 0 && stream_id < 4294967296.0 &&
          stream_id == (double)(uint32_t)stream_id)) {
      ScrStr *received = scr_num_to_string_radix_f64(stream_id, 10);
      char msg[192];
      int n = snprintf(msg, sizeof msg,
                       "The value of \"originOrStream\" is out of range. It must be > 0 && < "
                       "4294967296. Received %s",
                       received->data);
      scr_str_release(received);
      scr_throw_error_msg_code(SCR_ERR_RANGE, msg, (size_t)n, "ERR_OUT_OF_RANGE");
      return false;
    }
    out->stream_id = stream_id;
    return true;
  }
  case SCR_DYN_UNDEF:
    return true;
  default: {
    ScrDyn *temp = NULL;
    ScrDyn *member = scr_h2_origin_member(value, &temp);
    if (member == NULL || member->kind != SCR_DYN_STR) {
      if (member != NULL) scr_dyn_release(member);
      if (temp != NULL) scr_dyn_release(temp);
      scr_dyn_arg_type_fail("originOrStream", "of type string, number, URL, or object", value);
      return false;
    }
    if (scr_h2_origin_is_null(member->v.str) || member->v.str->len == 0) {
      scr_dyn_release(member);
      if (temp != NULL) scr_dyn_release(temp);
      scr_h2_throw_altsvc_invalid_origin();
      return false;
    }
    out->origin = scr_str_retain(member->v.str);
    scr_dyn_release(member);
    if (temp != NULL) scr_dyn_release(temp);
    return true;
  }
  }
}

/* The ALTSVC payload once both arguments validate: the alt string is a
 * quoted-string body and both fit the frame cap. `origin` moves. */
static void scr_h2_altsvc_send(ScrH2Session *s, ScrStr *alt /*borrowed*/, double stream_id,
                                ScrStr *origin /*+1, moved*/) {
  for (size_t i = 0; i < alt->len; i++) {
    unsigned char c = (unsigned char)alt->data[i];
    if (c == 0x09 || (c >= 0x20 && c <= 0x5b) || (c >= 0x5d && c <= 0x7e) || c >= 0x80) continue;
    if (origin != NULL) scr_str_release(origin);
    static const char text[] = "Invalid character in alt";
    scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_INVALID_CHAR");
    return;
  }
  size_t olen = origin != NULL ? origin->len : 0;
  if ((double)(alt->len + olen) > SCR_H2_MAX_ALTSVC) {
    if (origin != NULL) scr_str_release(origin);
    static const char text[] = "HTTP/2 ALTSVC frames are limited to 16382 bytes";
    scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_HTTP2_ALTSVC_LENGTH");
    return;
  }
  ScrH2Buf payload = {0};
  uint8_t head[2] = { (uint8_t)(olen >> 8), (uint8_t)olen };
  scr_h2_buf_put(&payload, head, 2);
  if (olen > 0) scr_h2_buf_put(&payload, origin->data, olen);
  scr_h2_buf_put(&payload, alt->data, alt->len);
  int32_t id = stream_id > 0 && stream_id <= 0x7fffffffu ? (int32_t)(uint32_t)stream_id : 0;
  scr_h2_send_frame(s, SCR_H2_F_ALTSVC, 0, id, payload.data, payload.len);
  free(payload.data);
  if (origin != NULL) scr_str_release(origin);
}

void scr_http2_session_altsvc(ScrH2Session *s, ScrStr *alt /*borrowed*/,
                               const ScrDyn *origin_or_stream /*borrowed*/) {
  if (s->destroyed) {
    scr_h2_throw_invalid_session();
    return;
  }
  if (scr_exc_pending()) return;
  ScrH2AltSvcArg arg;
  const ScrDyn *value = origin_or_stream != NULL ? origin_or_stream : scr_dyn_undefined();
  if (!scr_h2_altsvc_origin_arg(value, &arg)) return;
  scr_h2_altsvc_send(s, alt, arg.stream_id, arg.origin);
}

/* Node's origin() validates every argument, then sends one ORIGIN frame. */
static void scr_h2_session_origin_args(ScrH2Session *s, ScrDyn *const *args, size_t argc) {
  if (s->destroyed) {
    scr_h2_throw_invalid_session();
    return;
  }
  if (scr_exc_pending() || argc == 0) return;
  ScrStr **list = (ScrStr **)calloc(argc, sizeof *list);
  size_t total = 0;
  bool ok = true;
  for (size_t i = 0; i < argc; i++) {
    ScrStr *origin = scr_h2_origin_value(args[i]); /* +1, NULL keeps the error pending */
    if (origin == NULL) {
      ok = false;
      break;
    }
    if (scr_h2_origin_is_null(origin)) {
      scr_str_release(origin);
      scr_h2_throw_origin_invalid();
      ok = false;
      break;
    }
    total += origin->len;
    list[i] = origin;
  }
  if (ok && (double)total > SCR_H2_MAX_ALTSVC) {
    static const char text[] = "HTTP/2 ORIGIN frames are limited to 16382 bytes";
    scr_throw_error_msg_code(SCR_ERR_TYPE, text, sizeof text - 1, "ERR_HTTP2_ORIGIN_LENGTH");
    ok = false;
  }
  if (ok) {
    ScrH2Buf payload = {0};
    for (size_t i = 0; i < argc; i++) {
      ScrStr *origin = list[i];
      uint8_t head[2] = { (uint8_t)(origin->len >> 8), (uint8_t)origin->len };
      scr_h2_buf_put(&payload, head, 2);
      scr_h2_buf_put(&payload, origin->data, origin->len);
    }
    if (payload.len > 0) scr_h2_send_frame(s, SCR_H2_F_ORIGIN, 0, 0, payload.data, payload.len);
    free(payload.data);
  }
  for (size_t i = 0; i < argc; i++) {
    if (list[i] != NULL) scr_str_release(list[i]);
  }
  free(list);
}

/* The dynamic handle entries: the argument kinds and order are Node's. */
static ScrDyn *scr_h2_session_altsvc_dyn(ScrH2Session *s, ScrDyn *const *args, size_t argc) {
  if (s->destroyed) {
    scr_h2_throw_invalid_session();
    return NULL;
  }
  if (scr_exc_pending()) return NULL;
  const ScrDyn *alt = argc > 0 ? args[0] : scr_dyn_undefined();
  const ScrDyn *origin = argc > 1 ? args[1] : scr_dyn_undefined();
  ScrH2AltSvcArg arg;
  if (!scr_h2_altsvc_origin_arg(origin, &arg)) return NULL;
  if (alt->kind != SCR_DYN_STR) {
    if (arg.origin != NULL) scr_str_release(arg.origin);
    scr_dyn_arg_type_fail("alt", "of type string", alt);
    return NULL;
  }
  scr_h2_altsvc_send(s, alt->v.str, arg.stream_id, arg.origin);
  return scr_exc_pending() ? NULL : scr_dyn_undefined();
}

static ScrDyn *scr_h2_session_origin_dyn(ScrH2Session *s, ScrDyn *const *args, size_t argc) {
  scr_h2_session_origin_args(s, args, argc);
  return scr_exc_pending() ? NULL : scr_dyn_undefined();
}

void scr_http2_session_origin(ScrH2Session *s, ScrArr *origins /*borrowed*/) {
  size_t n = origins != NULL ? (size_t)scr_arr_len(origins) : 0;
  ScrDyn **args = n > 0 ? (ScrDyn **)calloc(n, sizeof *args) : NULL;
  for (size_t i = 0; i < n; i++) {
    ScrStr *origin = scr_arr_get_ref(origins, (double)i); /* +1 */
    args[i] = scr_dyn_new_str(origin);                    /* boxing retains it */
    scr_str_release(origin);
  }
  scr_h2_session_origin_args(s, args, n);
  for (size_t i = 0; i < n; i++) scr_dyn_release(args[i]);
  free(args);
}

/* Fire the ALTSVC list: (alt +1, origin +1, streamId). */
static void scr_h2_fire_altsvc(ScrH2Session *s, ScrStr *alt, ScrStr *origin, double stream_id) {
  if (s->altsvc_ls.n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&s->altsvc_ls, &snap);
  scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrH2AltsvcFn)snap[i].fn)(snap[i].cb, scr_str_retain(alt), scr_str_retain(origin),
                                   stream_id);
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

static void scr_h2_fire_origin(ScrH2Session *s, ScrArr *origins) {
  if (s->origin_ls.n == 0) return;
  ScrNetL *snap;
  size_t n = scr_net_ls_snapshot(&s->origin_ls, &snap);
  scr_dyn_this_push(s, SCR_DYNH_H2_SESSION);
  for (size_t i = 0; i < n; i++) {
    if (!scr_exc_pending()) {
      ((ScrH2OriginFn)snap[i].fn)(snap[i].cb, scr_arr_retain(origins));
    }
    scr_closure_release(snap[i].cb);
  }
  scr_dyn_this_pop();
  free(snap);
}

void scr_http2_session_on_altsvc(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2AltsvcFn fn,
                                  bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->altsvc_ls, cb, (void *)fn, once);
}

void scr_http2_session_on_origin(ScrH2Session *s, ScrClosure *cb /*moves*/, ScrH2OriginFn fn,
                                  bool once) {
  if (s->close_emitted) {
    scr_closure_release(cb);
    return;
  }
  scr_net_ls_add(&s->origin_ls, cb, (void *)fn, once);
}

/* The typed-listener thunks: Node passes (alt, origin, streamId) and an
 * origins string[]; a shorter listener releases the values it does not
 * take, a zero-argument one releases all of them. */
void scr_http2_altsvc_thunk3(ScrClosure *cb, ScrStr *alt, ScrStr *origin, double stream_id) {
  ((void (*)(ScrClosure *, ScrStr *, ScrStr *, double))cb->fn)(cb, alt, origin, stream_id);
}

void scr_http2_altsvc_thunk2(ScrClosure *cb, ScrStr *alt, ScrStr *origin, double stream_id) {
  (void)stream_id;
  ((void (*)(ScrClosure *, ScrStr *, ScrStr *))cb->fn)(cb, alt, origin);
}

void scr_http2_altsvc_thunk1(ScrClosure *cb, ScrStr *alt, ScrStr *origin, double stream_id) {
  (void)stream_id;
  scr_str_release(origin);
  ((void (*)(ScrClosure *, ScrStr *))cb->fn)(cb, alt);
}

void scr_http2_altsvc_thunk0(ScrClosure *cb, ScrStr *alt, ScrStr *origin, double stream_id) {
  (void)stream_id;
  scr_str_release(alt);
  scr_str_release(origin);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}

void scr_http2_origin_thunk(ScrClosure *cb, ScrArr *origins) {
  ((void (*)(ScrClosure *, ScrArr *))cb->fn)(cb, origins);
}

void scr_http2_origin_thunk0(ScrClosure *cb, ScrArr *origins) {
  scr_arr_release(origins);
  ((void (*)(ScrClosure *))cb->fn)(cb);
}
/* Http2ServerResponse.statusMessage is always "" and a read or write emits
 * Node's one-time UnsupportedWarning (RFC 7540 has no reason phrase). The
 * report runs on the next tick, as process.emitWarning's listeners do. */
static void scr_h2_status_msg_warn_tick(ScrClosure *cb) {
  (void)cb;
  static const char text[] = "Status message is not supported by HTTP/2 (RFC7540 8.1.2.4)";
  ScrStr *message = scr_str_new(text, sizeof text - 1);
  if (scr_warning_emit_hook) {
    scr_warning_emit_hook("UnsupportedWarning", NULL, message);
  } else {
    scr_stdout_settle();
    fflush(stdout);
#ifdef _WIN32
    long pid = (long)_getpid();
#else
    long pid = (long)getpid();
#endif
    fprintf(stderr, "(node:%ld) UnsupportedWarning: %.*s\n", pid, (int)message->len,
            message->data);
    if (!scr_warning_trace_hint_shown) {
      scr_warning_trace_hint_shown = true;
      fputs("(Use `node --trace-warnings ...` to show where the warning was created)\n", stderr);
    }
  }
  scr_str_release(message);
}

static SCR_TL bool scr_h2_status_msg_warned = false;

static void scr_h2_status_msg_schedule(void) {
  if (scr_h2_status_msg_warned) return;
  scr_h2_status_msg_warned = true;
  scr_next_tick(scr_closure_new((void *)&scr_h2_status_msg_warn_tick, 0));
}

void scr_http2_status_message_unsupported(ScrHttpRes *res, const ScrDyn *value) {
  (void)res;
  (void)value;
  scr_h2_status_msg_schedule();
}

void scr_http2_status_message_read(ScrHttpRes *res) {
  (void)res;
  scr_h2_status_msg_schedule();
}

void scr_http2_dyn_install(void) {
  scr_dyn_handle_install(SCR_DYNH_H2_STREAM, &scr_h2_dynh_stream_ops);
  scr_dyn_handle_install(SCR_DYNH_H2_SESSION, &scr_h2_dynh_session_ops);
}
