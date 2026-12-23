/* Oracle test for the util.inspect runtime engine (scr_inspect.c).
 * Reads case lines ("<op>\t<arg-hex>\t<expected-hex>\n" — see
 * gen-inspect-cases.mjs) from argv[1] and asserts byte equality against
 * what Node's util.inspect produced: numbers, the string quoting ladder,
 * the layout engine (driven through scr_insp_dyn over parsed JSON —
 * frames, break length, grid grouping, depth placeholders), and Buffer's
 * hex form. Exit 0 = all pass; prints each mismatch (capped) otherwise. */
#include "../src/scr_runtime.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_FIELD (1 << 16)

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static size_t hex_decode(const char *hex, char *out) {
  if (strcmp(hex, "-") == 0) return 0;
  size_t n = strlen(hex);
  if (n % 2 != 0 || n / 2 > MAX_FIELD) return (size_t)-1;
  for (size_t i = 0; i < n; i += 2) {
    int hi = hex_val(hex[i]), lo = hex_val(hex[i + 1]);
    if (hi < 0 || lo < 0) return (size_t)-1;
    out[i / 2] = (char)((hi << 4) | lo);
  }
  return n / 2;
}

static long total = 0, failed = 0;

static void check(const char *op, const char *arg, size_t arg_len, ScrStr *got,
                  const char *expected, size_t expected_len) {
  total++;
  if (got->len == expected_len && memcmp(got->data, expected, expected_len) == 0) return;
  failed++;
  if (failed <= 25) {
    fprintf(stderr, "MISMATCH %s(%.*s)\n  expected=%.*s\n  got=%.*s\n", op, (int)(arg_len > 200 ? 200 : arg_len),
            arg, (int)expected_len, expected, (int)got->len, got->data);
  }
}


/* A native-handle view whose entries are sorted by a comparator that throws:
 * the failed render answers NULL with the exception pending, so the console
 * boundary throws it instead of crashing on the NULL. The callbacks build is
 * the only one that runs a comparator at all, which is why a program whose
 * only console use is a detached member now links it. */
#ifdef SCR_INSPECT_CALLBACKS
static ScrDyn *url_throwing_comparator(ScrClosure *clo, ScrDyn *const *args, size_t argc) {
  (void)clo;
  (void)args;
  (void)argc;
  scr_throw_str(scr_str_new("boom from the comparator", 24));
  return NULL;
}

static void url_throwing_sorted_case(void) {
  total++;
  ScrStr *text = scr_str_new("https://example.com/a?b=c", 26);
  ScrDyn *url = scr_url_parse(text);
  scr_str_release(text);
  ScrDyn *options = scr_dyn_new_obj();
  ScrStr *key = scr_str_new("sorted", 6);
  ScrDyn *comparator =
      scr_dyn_new_func(scr_closure_new(NULL, 0), url_throwing_comparator, 2, "(any, any) => number", "sorted");
  scr_dyn_key_set(options, key, comparator);
  scr_str_release(key);
  scr_dyn_release(comparator);
  ScrInspFormatOptions o;
  scr_insp_format_defaults(&o, "console.log");
  bool read = scr_insp_format_read_options(options, &o);
  ScrDyn *const args[1] = {url};
  ScrStr *out = read ? scr_insp_format(args, 1, &o) : NULL;
  if (!read || out != NULL || !scr_exc_pending()) {
    failed++;
    fprintf(stderr, "FAIL: a URL rendered through a throwing sorted comparator answers NULL with the "
                    "exception pending (read=%d out=%s pending=%d)\n",
            (int)read, out == NULL ? "NULL" : "string", (int)scr_exc_pending());
  }
  scr_exc_clear();
  scr_str_release(out);
  scr_insp_format_options_release(&o);
  scr_dyn_release(options);
  scr_dyn_release(url);
}
#endif

int main(int argc, char **argv) {
  /* The oracle case file is optional: the callbacks build runs only its own
   * case, which needs no Node-recorded cases. */
  FILE *f = NULL;
  if (argc >= 2) {
    f = fopen(argv[1], "r");
    if (!f) {
      perror("fopen");
      return 2;
    }
  }
  static char line[MAX_FIELD * 4 + 64];
  static char argbuf[MAX_FIELD];
  static char expbuf[MAX_FIELD];
  while (f != NULL && fgets(line, sizeof line, f)) {
    size_t linelen = strlen(line);
    while (linelen > 0 && (line[linelen - 1] == '\n' || line[linelen - 1] == '\r')) {
      line[--linelen] = 0;
    }
    if (linelen == 0) continue;
    char *fields[3];
    int nfields = 0;
    char *cursor = line;
    while (nfields < 3) {
      fields[nfields++] = cursor;
      char *tab = strchr(cursor, '\t');
      if (!tab) break;
      *tab = 0;
      cursor = tab + 1;
    }
    if (nfields != 3) {
      fprintf(stderr, "bad line: %s\n", line);
      return 2;
    }
    const char *op = fields[0];
    size_t arg_len = hex_decode(fields[1], argbuf);
    size_t exp_len = hex_decode(fields[2], expbuf);
    if (arg_len == (size_t)-1 || exp_len == (size_t)-1) {
      fprintf(stderr, "bad hex: %s\n", line);
      return 2;
    }

    ScrStr *result = NULL;
    if (strcmp(op, "f64") == 0) {
      argbuf[arg_len] = 0;
      result = scr_insp_f64(strtod(argbuf, NULL));
    } else if (strcmp(op, "str") == 0) {
      ScrStr *s = scr_str_new(argbuf, arg_len);
      result = scr_insp_str(s);
      scr_str_release(s);
    } else if (strcmp(op, "json") == 0) {
      ScrStr *text = scr_str_new(argbuf, arg_len);
      ScrDyn *d = scr_json_parse(text);
      scr_str_release(text);
      if (!d) {
        fprintf(stderr, "json parse failed: %.*s\n", (int)arg_len, argbuf);
        return 2;
      }
      result = scr_insp_dyn(d, 0, 2);
      scr_dyn_release(d);
    } else if (strcmp(op, "buffer") == 0) {
      ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)arg_len);
      memcpy(b->data, argbuf, arg_len);
      result = scr_insp_buffer(b);
      scr_bytes_release(b);
    } else {
      fprintf(stderr, "unknown op: %s\n", op);
      return 2;
    }
    check(op, argbuf, arg_len, result, expbuf, exp_len);
    scr_str_release(result);
  }
  if (f != NULL) fclose(f);
#ifdef SCR_INSPECT_CALLBACKS
  url_throwing_sorted_case();
#endif
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed ? 1 : 0;
}
