/* The TLS cipher-string parser against OpenSSL's own rules. Prints the
 * parsed TLS 1.2 suite order (OpenSSL's spellings) and the @SECLEVEL the
 * string carries, or "error <code>" for a refused string. The runner
 * compares the order with `openssl ciphers -v` and the refusal with
 * OpenSSL's invalid-command error.
 *
 * Only the parser is linked: function sections drop the rest of the TLS
 * unit, and the mbedTLS suite lookup (which the parser falls back to its own
 * table for) is stubbed here, so the test needs the vendored headers but no
 * mbedTLS library. */
#include "scr_runtime.h"

#include <mbedtls/ssl.h>
#include <stdio.h>
#include <string.h>

const mbedtls_ssl_ciphersuite_t *mbedtls_ssl_ciphersuite_from_string(const char *name) {
  (void)name;
  return NULL;
}

bool scr_tls_cipher_list_test(const char *text, size_t len, int **ids, size_t *n, int *level);

static const struct {
  int id;
  const char *name;
} NAMES[] = {
  {MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, "ECDHE-ECDSA-AES256-GCM-SHA384"},
  {MBEDTLS_TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384, "ECDHE-RSA-AES256-GCM-SHA384"},
  {MBEDTLS_TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256, "ECDHE-ECDSA-CHACHA20-POLY1305"},
  {MBEDTLS_TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256, "ECDHE-RSA-CHACHA20-POLY1305"},
  {MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256, "ECDHE-ECDSA-AES128-GCM-SHA256"},
  {MBEDTLS_TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256, "ECDHE-RSA-AES128-GCM-SHA256"},
  {MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA, "ECDHE-ECDSA-AES256-SHA"},
  {MBEDTLS_TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA, "ECDHE-RSA-AES256-SHA"},
  {MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA, "ECDHE-ECDSA-AES128-SHA"},
  {MBEDTLS_TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA, "ECDHE-RSA-AES128-SHA"},
  {MBEDTLS_TLS_RSA_WITH_AES_256_GCM_SHA384, "AES256-GCM-SHA384"},
  {MBEDTLS_TLS_RSA_WITH_AES_128_GCM_SHA256, "AES128-GCM-SHA256"},
  {MBEDTLS_TLS_RSA_WITH_AES_256_CBC_SHA, "AES256-SHA"},
  {MBEDTLS_TLS_RSA_WITH_AES_128_CBC_SHA, "AES128-SHA"},
};

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  int *ids = NULL;
  size_t n = 0;
  int level = -1;
  if (!scr_tls_cipher_list_test(argv[1], strlen(argv[1]), &ids, &n, &level)) {
    ScrExcCell *cell = scr_exc_current_cell();
    printf("error");
    if (cell != NULL && cell->kind == SCR_EXC_OBJ) {
      ScrError *e = (ScrError *)cell->payload;
      if (e->code != NULL) printf(" %s", e->code->data);
    }
    printf("\n");
    return 0;
  }
  printf("level %d\n", level);
  for (size_t i = 0; i < n; i++) {
    const char *name = NULL;
    for (size_t k = 0; k < sizeof NAMES / sizeof *NAMES; k++)
      if (NAMES[k].id == ids[i]) name = NAMES[k].name;
    printf("%s\n", name != NULL ? name : "?");
  }
  free(ids);
  return 0;
}
