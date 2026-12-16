/* The URLPattern tokenizer (scr_urlpattern.c) at token width: a pattern
 * splits into one TK_CHAR or TK_ESCAPED_CHAR per UTF-8 code point, whatever
 * its byte length, and the syntax that follows a code point keeps its own
 * token. "$" is a name code point wherever it appears in a :name group. A
 * truncated sequence takes the bytes that are there, and a byte no canonical
 * sequence lead starts (an overlong lead, a stray continuation byte) stands
 * for itself. Each case prints "<label>: TOKEN(bytes) ..." for the driver
 * (scr_urlpattern.test.ts) to compare. */
#undef NDEBUG
#include "scr_runtime.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

/* The tokenizer and its token kinds are file-local, so the fixture compiles
 * the unit into this translation unit rather than linking it. */
#include "scr_urlpattern.c"

static const char *token_name(int type) {
  switch (type) {
  case TK_CHAR: return "CHAR";
  case TK_ESCAPED_CHAR: return "ESCAPED_CHAR";
  case TK_NAME: return "NAME";
  case TK_REGEXP: return "REGEXP";
  case TK_ASTERISK: return "ASTERISK";
  case TK_OTHER_MODIFIER: return "OTHER_MODIFIER";
  case TK_OPEN: return "OPEN";
  case TK_CLOSE: return "CLOSE";
  case TK_INVALID_CHAR: return "INVALID_CHAR";
  case TK_END: return "END";
  }
  return "UNKNOWN";
}

static void dump(const char *label, const char *bytes, size_t len) {
  ScrStr *input = scr_str_new(bytes, len);
  WsTokens tokens;
  bool ok = ws_tokenize(input, false, &tokens);
  assert(ok);
  printf("%s:", label);
  for (size_t i = 0; i < tokens.len; i++) {
    const WsToken *token = &tokens.items[i];
    printf(" %s(", token_name(token->type));
    for (size_t b = 0; b < token->value->len; b++)
      printf("%02x", (unsigned char)token->value->data[b]);
    printf(")");
  }
  printf("\n");
  ws_tokens_free(&tokens);
  scr_str_release(input);
}

int main(void) {
  /* "$" is a name code point, so a name keeps it wherever it appears. */
  dump("dollar-in-name", "/:foo$bar", 9);
  dump("dollar-first", "/:$a", 4);
  /* One token per code point, whatever the sequence's byte length. */
  dump("two-byte", "/\xc3\xa9", 3);
  dump("three-byte", "/\xe2\x82\xac", 4);
  dump("four-byte", "/\xf0\x9f\x98\x80", 5);
  /* The syntax after a code point is a token of its own. */
  dump("two-byte-then-name", "/\xc3\xa9:ab", 6);
  dump("three-byte-then-asterisk", "\xe2\x82\xac*", 4);
  dump("four-byte-then-modifier", "/\xf0\x9f\x98\x80?", 6);
  /* An escape keeps the whole code point it escapes. */
  dump("escaped-two-byte", "/\\\xc3\xa9", 4);
  dump("escaped-three-byte", "\\\xe2\x82\xac{", 5);
  dump("escaped-four-byte", "\\\xf0\x9f\x98\x80+", 6);
  dump("escaped-ascii", "\\.*", 3);
  /* A sequence cut short by the end of the input takes what is there. */
  dump("truncated-escape", "\\\xe2\x82", 3);
  dump("truncated-char", "/\xf0\x9f", 3);
  /* No canonical lead starts a sequence with these bytes. */
  dump("overlong-lead", "\xc0\xa9*", 3);
  dump("stray-continuation", "\xa9z", 2);
  dump("lead-past-f4", "\xf5*", 2);
  printf("one token per UTF-8 code point\n");
  return 0;
}
