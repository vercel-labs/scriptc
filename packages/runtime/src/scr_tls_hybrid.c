/* ML-KEM-768, the post-quantum half of the X25519MLKEM768 TLS group
 * (draft-ietf-tls-ecdhe-mlkem), for the vendored TLS engine. The engine's
 * patched TLS 1.3 key exchange calls these entry points; the X25519 half
 * stays in the engine's own key agreement. The core is the vendored
 * mlkem-native archive, which the compiler builds once per parameter set.
 * A program that never uses TLS compiles and links none of this unit. */
#include "scr_runtime.h"

/* FIPS 203 ML-KEM-768 sizes, which the engine's ssl_misc.h spells the same
 * way (MBEDTLS_SSL_SCR_MLKEM768_*): the encapsulation key a client sends
 * (1184 bytes), the ciphertext a server answers with (1088), the secret key
 * its owner keeps (2400), and the 32-byte secret both sides derive. The
 * engine owns those lengths; a mismatch here fails the handshake, and the
 * engine's interop test pins it. */

/* The vendored API, namespaced per parameter set (numeric level); the
 * deterministic entry points take the coins the runtime draws itself. */
int PQCP_MLKEM_NATIVE_MLKEM768_keypair_derand(uint8_t *pk, uint8_t *sk,
                                              const uint8_t coins[64]);
int PQCP_MLKEM_NATIVE_MLKEM768_enc_derand(uint8_t *ct, uint8_t *ss, const uint8_t *pk,
                                          const uint8_t coins[32]);
int PQCP_MLKEM_NATIVE_MLKEM768_dec(uint8_t *ss, const uint8_t *ct, const uint8_t *sk);

/* The client's key pair: the encapsulation key goes on the wire and the
 * secret key stays in the handshake. */
int scr_tls_mlkem768_keypair(unsigned char *ek, unsigned char *sk) {
  uint8_t coins[64];
  arc4random_buf(coins, sizeof coins);
  int rc = PQCP_MLKEM_NATIVE_MLKEM768_keypair_derand(ek, sk, coins);
  memset(coins, 0, sizeof coins);
  return rc;
}

/* The server's encapsulation to the client's key: a ciphertext for the wire
 * and the secret the key schedule mixes with the X25519 one. */
int scr_tls_mlkem768_encaps(unsigned char *ct, unsigned char *ss, const unsigned char *ek) {
  uint8_t coins[32];
  arc4random_buf(coins, sizeof coins);
  int rc = PQCP_MLKEM_NATIVE_MLKEM768_enc_derand(ct, ss, ek, coins);
  memset(coins, 0, sizeof coins);
  return rc;
}

/* The client's side of the encapsulation. */
int scr_tls_mlkem768_decaps(unsigned char *ss, const unsigned char *ct, const unsigned char *sk) {
  return PQCP_MLKEM_NATIVE_MLKEM768_dec(ss, ct, sk);
}
