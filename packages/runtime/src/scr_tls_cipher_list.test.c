/* The TLS cipher-string parser against OpenSSL's own rules. Prints the
 * parsed TLS 1.2 suite order (OpenSSL's spellings), the @SECLEVEL the string
 * carries, and how many of OpenSSL's table suites that level leaves active, or
 * "error <code>" for a refused string. The runner
 * compares the order with `openssl ciphers -v` and the refusal with
 * OpenSSL's invalid-command error. A rule with a '+' is compared the same
 * way, so the suites the intersection selects -- and the rules that follow
 * it -- have to match OpenSSL's.
 *
 * Only the parser is linked: function sections drop the rest of the TLS
 * unit, and the mbedTLS suite lookup (which the parser falls back to its own
 * table for) is stubbed here, so the test needs the vendored headers but no
 * mbedTLS library. */
#include "scr_runtime.h"

#include <mbedtls/ssl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

const mbedtls_ssl_ciphersuite_t *mbedtls_ssl_ciphersuite_from_string(const char *name) {
  (void)name;
  return NULL;
}

/* The real profile lives in the mbedtls library, which this test does not
 * link. Level 0 takes its curve and public-key sets from it. */
const mbedtls_x509_crt_profile mbedtls_x509_crt_profile_default = {
  MBEDTLS_X509_ID_FLAG(MBEDTLS_MD_SHA256) | MBEDTLS_X509_ID_FLAG(MBEDTLS_MD_SHA384) |
    MBEDTLS_X509_ID_FLAG(MBEDTLS_MD_SHA512),
  0xFFFFFFF,
  MBEDTLS_X509_ID_FLAG(MBEDTLS_ECP_DP_SECP256R1) |
    MBEDTLS_X509_ID_FLAG(MBEDTLS_ECP_DP_SECP384R1) |
    MBEDTLS_X509_ID_FLAG(MBEDTLS_ECP_DP_SECP521R1),
  0,
};

bool scr_tls_cipher_list_test(const char *text, size_t len, int **ids, size_t *n, int *level,
                              size_t *open_suites);
void scr_tls_level_policy_test(int level, mbedtls_x509_crt_profile *profile,
                               const uint16_t **groups, const uint16_t **sig_algs);
const char *scr_tls_negotiated_cipher_test(int id, const char **version);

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

static bool has_md(uint32_t mds, int id) { return (mds & MBEDTLS_X509_ID_FLAG(id)) != 0; }
static bool has_group(const uint16_t *groups, uint16_t id) {
  if (groups == NULL) return false;
  for (size_t i = 0; groups[i] != 0; i++)
    if (groups[i] == id) return true;
  return false;
}
/* No installed list leaves the engine defaults, which carry the SHA-256
 * algorithms this probe asks about. */
static bool has_sig(const uint16_t *sig_algs, uint16_t id) {
  if (sig_algs == NULL) return true;
  for (size_t i = 0; sig_algs[i] != 0; i++)
    if (sig_algs[i] == id) return true;
  return false;
}

/* The suites getCipher() must name: the cipher-suite table's rows the engine
 * offers (their mbedTLS ids), then the TLS 1.2 CBC suites mbedTLS negotiates
 * while the parser table keeps them id-less, then an id no suite has.
 * Prints "<OpenSSL name> <OpenSSL version>" per id. */
static const int GET_CIPHER_IDS[] = {
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
  MBEDTLS_TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256,
  MBEDTLS_TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256,
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
  MBEDTLS_TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA,
  MBEDTLS_TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA,
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA,
  MBEDTLS_TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA,
  MBEDTLS_TLS_RSA_WITH_AES_256_GCM_SHA384,
  MBEDTLS_TLS_RSA_WITH_AES_128_GCM_SHA256,
  MBEDTLS_TLS_RSA_WITH_AES_256_CBC_SHA,
  MBEDTLS_TLS_RSA_WITH_AES_128_CBC_SHA,
  MBEDTLS_TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256,
  MBEDTLS_TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA384,
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA256,
  MBEDTLS_TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA384,
  0,
};

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  if (strcmp(argv[1], "--get-cipher") == 0) {
    for (size_t i = 0; i < sizeof GET_CIPHER_IDS / sizeof *GET_CIPHER_IDS; i++) {
      const char *version = NULL;
      const char *name = scr_tls_negotiated_cipher_test(GET_CIPHER_IDS[i], &version);
      printf("%s %s\n", name != NULL ? name : "unmapped", version != NULL ? version : "-");
    }
    return 0;
  }
  if (strcmp(argv[1], "--policy") == 0 && argc >= 3) {
    mbedtls_x509_crt_profile profile;
    const uint16_t *groups = NULL;
    const uint16_t *sig_algs = NULL;
    scr_tls_level_policy_test(atoi(argv[2]), &profile, &groups, &sig_algs);
    printf("sig installed %d\n", sig_algs != NULL);
    printf("sig rsa_pkcs1_sha256 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_RSA_PKCS1_SHA256));
    printf("sig rsa_pkcs1_sha384 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_RSA_PKCS1_SHA384));
    printf("sig rsa_pkcs1_sha512 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_RSA_PKCS1_SHA512));
    printf("sig ecdsa_secp256r1_sha256 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_ECDSA_SECP256R1_SHA256));
    printf("sig ecdsa_secp384r1_sha384 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_ECDSA_SECP384R1_SHA384));
    printf("sig ecdsa_secp521r1_sha512 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_ECDSA_SECP521R1_SHA512));
    printf("sig ed25519 %d\n", has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_ED25519));
    printf("sig ed448 %d\n", has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_ED448));
    printf("sig rsa_pss_rsae_sha384 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_RSA_PSS_RSAE_SHA384));
    printf("sig rsa_pss_rsae_sha512 %d\n",
           has_sig(sig_algs, MBEDTLS_TLS1_3_SIG_RSA_PSS_RSAE_SHA512));
    printf("rsa_min %u\n", (unsigned)profile.rsa_min_bitlen);
    printf("md sha1 %d\n", has_md(profile.allowed_mds, MBEDTLS_MD_SHA1));
    printf("md sha256 %d\n", has_md(profile.allowed_mds, MBEDTLS_MD_SHA256));
    printf("md sha384 %d\n", has_md(profile.allowed_mds, MBEDTLS_MD_SHA384));
    printf("md sha512 %d\n", has_md(profile.allowed_mds, MBEDTLS_MD_SHA512));
    printf("group x25519 %d\n", has_group(groups, MBEDTLS_SSL_IANA_TLS_GROUP_X25519));
    printf("group secp256r1 %d\n", has_group(groups, MBEDTLS_SSL_IANA_TLS_GROUP_SECP256R1));
    printf("group secp384r1 %d\n", has_group(groups, MBEDTLS_SSL_IANA_TLS_GROUP_SECP384R1));
    printf("group secp521r1 %d\n", has_group(groups, MBEDTLS_SSL_IANA_TLS_GROUP_SECP521R1));
    printf("group x448 %d\n", has_group(groups, MBEDTLS_SSL_IANA_TLS_GROUP_X448));
    return 0;
  }
  int *ids = NULL;
  size_t n = 0, open_suites = 0;
  int level = -1;
  if (!scr_tls_cipher_list_test(argv[1], strlen(argv[1]), &ids, &n, &level, &open_suites)) {
    ScrExcCell *cell = scr_exc_current_cell();
    printf("error");
    if (cell != NULL && cell->kind == SCR_EXC_OBJ) {
      ScrError *e = (ScrError *)cell->payload;
      if (e->code != NULL) printf(" %s", e->code->data);
    }
    printf("\n");
    return 0;
  }
  printf("level %d open %zu\n", level, open_suites);
  for (size_t i = 0; i < n; i++) {
    const char *name = NULL;
    for (size_t k = 0; k < sizeof NAMES / sizeof *NAMES; k++)
      if (NAMES[k].id == ids[i]) name = NAMES[k].name;
    printf("%s\n", name != NULL ? name : "?");
  }
  free(ids);
  return 0;
}
