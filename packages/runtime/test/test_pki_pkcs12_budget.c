/* A PKCS#12 bundle's key-derivation work is budgeted per parse, not only per
 * derivation: the MAC, every encrypted SafeContents, every encrypted private
 * key, the bags nested inside those and both password forms draw from one
 * total (SP_P12_MAX_TOTAL_ITERATIONS). Each derivation is bounded on its own,
 * so a bundle of many bags that are each acceptable would otherwise choose its
 * own amount of hashing. A derivation is charged by the digest blocks it
 * produces and by the password and salt material it mixes on every iteration,
 * both of which a bundle controls the length of.
 *
 * A parse also remembers the shrouded bags it decrypted: the first private key
 * is the one it keeps, so a repeat of a bag it already decrypted answers a
 * plaintext the parse discards, and decrypting it again would only spend
 * another derivation. The cases below pin the charge arithmetic, the shared
 * total across the MAC, encrypted SafeContents, nested bags and the second
 * password form, and the repeat handling. The cases that exhaust the total ask
 * for long salts, which reach it in bytes of hashing rather than in hashing
 * calls, so they stay cheap. */
#undef NDEBUG
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mbedtls/cipher.h"
#include "mbedtls/md.h"
#include "mbedtls/pkcs5.h"

#include "../src/scr_pki.c"

/* The passphrase every case is sealed with. */
static const unsigned char pass[] = "budget";
enum { PASS_LEN = 6 };

/* The DER the fixture builds comes from one arena, reset per case: a long-salt
 * bundle is megabytes, and a fixed buffer per element would not fit the
 * stack. */
static unsigned char *g_arena;
static size_t g_arena_cap, g_arena_used;

static void arena_reset(void) { g_arena_used = 0; }

typedef struct {
  unsigned char *data;
  size_t cap;
  size_t len;
} Der;

/* A writable element of `cap` bytes from the arena. */
static Der der_take(size_t cap) {
  if (!g_arena) {
    g_arena_cap = 64 * 1024 * 1024;
    g_arena = malloc(g_arena_cap);
    assert(g_arena != NULL);
  }
  assert(g_arena_used + cap <= g_arena_cap);
  Der d = {g_arena + g_arena_used, cap, 0};
  g_arena_used += cap;
  return d;
}

static void der_bytes(Der *d, const unsigned char *p, size_t n) {
  assert(d->len + n <= d->cap);
  memcpy(d->data + d->len, p, n);
  d->len += n;
}

/* Appends `tag` and the DER length of `body->len`, then the body. */
static void der_tlv(Der *out, unsigned char tag, const Der *body) {
  unsigned char head[8];
  size_t h = 0;
  head[h++] = tag;
  size_t n = body->len;
  if (n < 0x80) {
    head[h++] = (unsigned char)n;
  } else {
    size_t octets = 0;
    for (size_t v = n; v; v >>= 8) octets++;
    head[h++] = (unsigned char)(0x80 | octets);
    for (size_t i = 0; i < octets; i++)
      head[h++] = (unsigned char)(n >> (8 * (octets - 1 - i)));
  }
  der_bytes(out, head, h);
  der_bytes(out, body->data, body->len);
}

/* `body` wrapped in a SEQUENCE. */
static Der der_seq(const Der *body) {
  Der out = der_take(body->len + 6);
  der_tlv(&out, 0x30, body);
  return out;
}

/* An OBJECT IDENTIFIER of `len` content bytes. */
static Der der_oid(const unsigned char *oid, size_t len) {
  Der body = der_take(len);
  der_bytes(&body, oid, len);
  Der out = der_take(len + 6);
  der_tlv(&out, 0x06, &body);
  return out;
}

/* The smallest two's-complement encoding of a positive `value`. */
static Der der_int(unsigned value) {
  unsigned char bytes[5];
  size_t n = 0;
  for (unsigned v = value; v; v >>= 8) n++;
  if (n == 0) n = 1;
  for (size_t i = 0; i < n; i++) bytes[n - 1 - i] = (unsigned char)(value >> (8 * i));
  Der body = der_take(n + 1);
  if (bytes[0] & 0x80) der_bytes(&body, (const unsigned char *)"\0", 1);
  der_bytes(&body, bytes, n);
  Der out = der_take(n + 7);
  der_tlv(&out, 0x02, &body);
  return out;
}

static Der der_octets(const unsigned char *p, size_t n) {
  Der body = der_take(n ? n : 1);
  der_bytes(&body, p, n);
  Der out = der_take(n + 6);
  der_tlv(&out, 0x04, &body);
  return out;
}

static Der der_null(void) {
  Der empty = der_take(1);
  Der out = der_take(2);
  der_tlv(&out, 0x05, &empty);
  return out;
}

/* The cipher table's entry named `name`. */
static const SpKeyCipher *cipher_by_name(const char *name) {
  for (size_t i = 0; i < sizeof sp_key_ciphers / sizeof sp_key_ciphers[0]; i++)
    if (strcmp(sp_key_ciphers[i].name, name) == 0) return &sp_key_ciphers[i];
  assert(!"no such cipher");
  return NULL;
}

/* A salt of `len` bytes whose first byte moves with `variant`. */
static void salt_of(unsigned char *out, size_t len, unsigned variant) {
  for (size_t i = 0; i < len; i++) out[i] = (unsigned char)(1 + i + variant * 7);
}

/* The plaintext every shrouded bag holds: opaque bytes the parse copies out as
 * the bundle's private key. */
static const unsigned char key_plain[] = {
  0x30, 0x0a, 0x02, 0x01, 0x00, 0x04, 0x05, 'k', 'e', 'y', '!', '?',
};

/* PBES1 3DES ciphertext of `plain` under `salt` and `iterations`, with the
 * passphrase in the form `terminate` selects: the standard form carries the
 * KDF's trailing zero unit and the NULL-password form does not. */
static size_t seal_pbes1(const unsigned char *salt, size_t salt_len, int iterations,
                         const unsigned char *secret, size_t secret_len, bool terminate,
                         const unsigned char *plain, size_t plain_len, unsigned char *out) {
  unsigned char key[24], iv[8];
  bool derived = sp_pkcs12_kdf(secret, secret_len, salt, salt_len, 1, (unsigned)iterations,
                               terminate, key, sizeof key) &&
                 sp_pkcs12_kdf(secret, secret_len, salt, salt_len, 2, (unsigned)iterations,
                               terminate, iv, sizeof iv);
  assert(derived);
  size_t out_len = 0;
  unsigned char *cipher =
    sp_key_cipher_run(&sp_pbes1_3des, true, key, iv, plain, plain_len, &out_len);
  assert(cipher != NULL);
  memcpy(out, cipher, out_len);
  mbedtls_platform_zeroize(cipher, out_len);
  free(cipher);
  return out_len;
}

/* PBES2 ciphertext of `plain` under the named AES cipher, PBKDF2-HMAC-SHA1 over
 * `salt` and `iterations`. */
static size_t seal_pbes2(const char *cipher_name, const unsigned char *salt, size_t salt_len,
                         int iterations, const unsigned char *iv, const unsigned char *plain,
                         size_t plain_len, unsigned char *out) {
  const SpKeyCipher *ci = cipher_by_name(cipher_name);
  unsigned char key[32];
  assert(ci->key_len <= sizeof key);
  assert(mbedtls_pkcs5_pbkdf2_hmac_ext(MBEDTLS_MD_SHA1, pass, PASS_LEN, salt, salt_len,
                                       (unsigned)iterations, (uint32_t)ci->key_len, key) == 0);
  size_t out_len = 0;
  unsigned char *cipher = sp_key_cipher_run(ci, true, key, iv, plain, plain_len, &out_len);
  assert(cipher != NULL);
  memcpy(out, cipher, out_len);
  mbedtls_platform_zeroize(key, sizeof key);
  mbedtls_platform_zeroize(cipher, out_len);
  free(cipher);
  return out_len;
}

/* Appends one pkcs8ShroudedKeyBag holding PBES1 3DES over the fixed plaintext,
 * sealed with the passphrase form `terminate` selects. */
static void add_shrouded_bag(Der *safe_contents, const unsigned char *salt, size_t salt_len,
                             int iterations, bool terminate, const unsigned char *secret,
                             size_t secret_len) {
  unsigned char cipher[4096];
  size_t cipher_len = seal_pbes1(salt, salt_len, iterations, secret, secret_len, terminate,
                                 key_plain, sizeof key_plain, cipher);
  /* AlgorithmIdentifier { pbeWithSHAAnd3-KeyTripleDES-CBC, SEQUENCE { salt, count } } */
  Der salt_octets = der_octets(salt, salt_len);
  Der count = der_int((unsigned)iterations);
  Der pbe_params = der_take(salt_octets.len + count.len);
  der_bytes(&pbe_params, salt_octets.data, salt_octets.len);
  der_bytes(&pbe_params, count.data, count.len);
  Der pbe = der_seq(&pbe_params);
  Der alg = der_take(pbe.len + 16);
  Der alg_oid = der_oid(sp_pbes1_3des_oid, sizeof sp_pbes1_3des_oid);
  der_bytes(&alg, alg_oid.data, alg_oid.len);
  der_bytes(&alg, pbe.data, pbe.len);
  Der alg_tlv = der_seq(&alg);
  /* EncryptedPrivateKeyInfo { AlgorithmIdentifier, OCTET STRING cipher } */
  Der epki = der_take(alg_tlv.len + cipher_len + 12);
  der_bytes(&epki, alg_tlv.data, alg_tlv.len);
  Der cipher_octets = der_octets(cipher, cipher_len);
  der_bytes(&epki, cipher_octets.data, cipher_octets.len);
  Der epki_tlv = der_seq(&epki);
  /* SafeBag { OID pkcs8ShroudedKeyBag, [0] EXPLICIT epki } */
  Der bag = der_take(epki_tlv.len + 24);
  Der bag_oid = der_oid(sp_p12_oid_shrouded, sizeof sp_p12_oid_shrouded);
  der_bytes(&bag, bag_oid.data, bag_oid.len);
  Der explicit = der_take(epki_tlv.len + 6);
  der_tlv(&explicit, 0xA0, &epki_tlv);
  der_bytes(&bag, explicit.data, explicit.len);
  Der bag_tlv = der_seq(&bag);
  der_bytes(safe_contents, bag_tlv.data, bag_tlv.len);
}

/* Appends one safeContentsBag holding the plaintext SafeContents `inner`. */
static void add_nested_contents(Der *safe_contents, const Der *inner_body) {
  Der inner = der_seq(inner_body);
  Der bag = der_take(inner.len + 32);
  Der bag_oid = der_oid(sp_p12_oid_safe_contents_bag, sizeof sp_p12_oid_safe_contents_bag);
  der_bytes(&bag, bag_oid.data, bag_oid.len);
  Der explicit = der_take(inner.len + 6);
  der_tlv(&explicit, 0xA0, &inner);
  der_bytes(&bag, explicit.data, explicit.len);
  Der bag_tlv = der_seq(&bag);
  der_bytes(safe_contents, bag_tlv.data, bag_tlv.len);
}

/* Appends the ContentInfo a plaintext SafeContents is carried in. */
static void add_data_content_info(Der *auth_safe, const Der *safe_contents_body) {
  Der safe = der_seq(safe_contents_body);
  Der ci = der_take(safe.len + 24);
  Der ci_oid = der_oid(sp_p12_oid_data, sizeof sp_p12_oid_data);
  der_bytes(&ci, ci_oid.data, ci_oid.len);
  Der octets = der_octets(safe.data, safe.len);
  Der explicit = der_take(octets.len + 6);
  der_tlv(&explicit, 0xA0, &octets);
  der_bytes(&ci, explicit.data, explicit.len);
  Der ci_tlv = der_seq(&ci);
  der_bytes(auth_safe, ci_tlv.data, ci_tlv.len);
}

/* Appends the ContentInfo an encrypted SafeContents is carried in: PBES1 3DES
 * when `cipher_name` is NULL, else the named AES cipher under PBES2. */
static void add_encrypted_content_info(Der *auth_safe, const Der *safe_contents_body,
                                       const char *cipher_name, const unsigned char *salt,
                                       size_t salt_len, int iterations) {
  static const unsigned char pbes2_oid[] = {0x2a, 0x86, 0x48, 0x86, 0xf7,
                                            0x0d, 0x01, 0x05, 0x0d};
  static const unsigned char pbkdf2_oid[] = {0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x05, 0x0c};
  unsigned char iv[16];
  for (size_t i = 0; i < sizeof iv; i++) iv[i] = (unsigned char)(0x40 + i);
  Der plain = der_seq(safe_contents_body);
  static unsigned char cipher[1024 * 1024];
  size_t cipher_len;
  Der alg;
  if (cipher_name == NULL) {
    cipher_len =
      seal_pbes1(salt, salt_len, iterations, pass, PASS_LEN, true, plain.data, plain.len, cipher);
    assert(cipher_len <= sizeof cipher);
    Der pbe_params = der_take(salt_len + 20);
    Der salt_octets = der_octets(salt, salt_len);
    der_bytes(&pbe_params, salt_octets.data, salt_octets.len);
    Der count = der_int((unsigned)iterations);
    der_bytes(&pbe_params, count.data, count.len);
    Der pbe = der_seq(&pbe_params);
    Der oid = der_oid(sp_pbes1_3des_oid, sizeof sp_pbes1_3des_oid);
    alg = der_take(oid.len + pbe.len + 20);
    der_bytes(&alg, oid.data, oid.len);
    der_bytes(&alg, pbe.data, pbe.len);
  } else {
    const SpKeyCipher *ci = cipher_by_name(cipher_name);
    cipher_len =
      seal_pbes2(cipher_name, salt, salt_len, iterations, iv, plain.data, plain.len, cipher);
    assert(cipher_len <= sizeof cipher);
    /* PBES2 { PBKDF2 { salt, count }, scheme { iv } } */
    Der kdf_params = der_take(salt_len + 20);
    Der kdf_salt = der_octets(salt, salt_len);
    der_bytes(&kdf_params, kdf_salt.data, kdf_salt.len);
    Der kdf_count = der_int((unsigned)iterations);
    der_bytes(&kdf_params, kdf_count.data, kdf_count.len);
    Der kdf_params_tlv = der_seq(&kdf_params);
    Der kdf = der_take(kdf_params_tlv.len + 16);
    Der kdf_oid = der_oid(pbkdf2_oid, sizeof pbkdf2_oid);
    der_bytes(&kdf, kdf_oid.data, kdf_oid.len);
    der_bytes(&kdf, kdf_params_tlv.data, kdf_params_tlv.len);
    Der kdf_tlv = der_seq(&kdf);
    Der scheme = der_take(ci->iv_len + 32);
    Der scheme_oid = der_oid((const unsigned char *)ci->oid, ci->oid_len);
    der_bytes(&scheme, scheme_oid.data, scheme_oid.len);
    Der scheme_iv = der_octets(iv, ci->iv_len);
    der_bytes(&scheme, scheme_iv.data, scheme_iv.len);
    Der scheme_tlv = der_seq(&scheme);
    Der pbes2_params = der_take(kdf_tlv.len + scheme_tlv.len + 8);
    der_bytes(&pbes2_params, kdf_tlv.data, kdf_tlv.len);
    der_bytes(&pbes2_params, scheme_tlv.data, scheme_tlv.len);
    Der pbes2_params_tlv = der_seq(&pbes2_params);
    Der pbes2_alg_oid = der_oid(pbes2_oid, sizeof pbes2_oid);
    alg = der_take(pbes2_alg_oid.len + pbes2_params_tlv.len + 8);
    der_bytes(&alg, pbes2_alg_oid.data, pbes2_alg_oid.len);
    der_bytes(&alg, pbes2_params_tlv.data, pbes2_params_tlv.len);
  }
  Der alg_tlv = der_seq(&alg);
  /* EncryptedData { version 0, ContentInfo { OID data, alg, [0] cipher } } */
  Der inner = der_take(alg_tlv.len + cipher_len + 24);
  Der data_oid = der_oid(sp_p12_oid_data, sizeof sp_p12_oid_data);
  der_bytes(&inner, data_oid.data, data_oid.len);
  der_bytes(&inner, alg_tlv.data, alg_tlv.len);
  Der ct = der_take(cipher_len);
  der_bytes(&ct, cipher, cipher_len);
  Der ct_tagged = der_take(cipher_len + 6);
  der_tlv(&ct_tagged, 0x80, &ct);
  der_bytes(&inner, ct_tagged.data, ct_tagged.len);
  Der inner_tlv = der_seq(&inner);
  Der encrypted = der_take(inner_tlv.len + 8);
  Der version = der_int(0);
  der_bytes(&encrypted, version.data, version.len);
  der_bytes(&encrypted, inner_tlv.data, inner_tlv.len);
  Der ed = der_seq(&encrypted);
  Der content_info = der_take(ed.len + 24);
  Der ci_oid = der_oid(sp_p12_oid_encrypted_data, sizeof sp_p12_oid_encrypted_data);
  der_bytes(&content_info, ci_oid.data, ci_oid.len);
  Der explicit = der_take(ed.len + 6);
  der_tlv(&explicit, 0xA0, &ed);
  der_bytes(&content_info, explicit.data, explicit.len);
  Der ci_tlv = der_seq(&content_info);
  der_bytes(auth_safe, ci_tlv.data, ci_tlv.len);
}

/* The MacData over an AuthenticatedSafe's octets: the PKCS#12 KDF's id-3 run
 * with the MacData digest keys an HMAC over them, as PKCS12_verify_mac
 * checks. */
static Der build_mac(const unsigned char *auth_safe_der, size_t auth_safe_len,
                     const unsigned char *salt, size_t salt_len, int iterations) {
  static const unsigned char sha256_oid[] = {0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01};
  const mbedtls_md_info_t *info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  assert(info != NULL);
  size_t md_len = (size_t)mbedtls_md_get_size(info);
  unsigned char key[64], mac[64];
  assert(sp_pkcs12_kdf_digest(info, sp_md_block_size(MBEDTLS_MD_SHA256), pass, PASS_LEN, salt,
                              salt_len, 3, (unsigned)iterations, true, key, md_len));
  assert(mbedtls_md_hmac(info, key, md_len, auth_safe_der, auth_safe_len, mac) == 0);
  /* DigestInfo { AlgorithmIdentifier { OID sha-256, NULL }, OCTET STRING mac } */
  Der alg = der_take(32);
  Der md_oid = der_oid(sha256_oid, sizeof sha256_oid);
  der_bytes(&alg, md_oid.data, md_oid.len);
  Der null_params = der_null();
  der_bytes(&alg, null_params.data, null_params.len);
  Der alg_tlv = der_seq(&alg);
  Der digest_info = der_take(alg_tlv.len + md_len + 8);
  der_bytes(&digest_info, alg_tlv.data, alg_tlv.len);
  Der mac_octets = der_octets(mac, md_len);
  der_bytes(&digest_info, mac_octets.data, mac_octets.len);
  Der digest_info_tlv = der_seq(&digest_info);
  /* MacData { DigestInfo, OCTET STRING salt, INTEGER iterations } */
  Der mac_data = der_take(digest_info_tlv.len + salt_len + 24);
  der_bytes(&mac_data, digest_info_tlv.data, digest_info_tlv.len);
  Der salt_octets = der_octets(salt, salt_len);
  der_bytes(&mac_data, salt_octets.data, salt_octets.len);
  Der count = der_int((unsigned)iterations);
  der_bytes(&mac_data, count.data, count.len);
  Der out = der_take(mac_data.len + 6);
  der_tlv(&out, 0x30, &mac_data);
  return out;
}

/* The AuthenticatedSafe `body` describes, as the octets its MAC covers. */
static Der build_auth_safe(const Der *body) { return der_seq(body); }

/* A whole PFX: version 3, one data ContentInfo whose authSafe holds the
 * ContentInfos `body` describes, and `mac` when it is not NULL. */
static Der build_pfx(const Der *body, const Der *mac) {
  Der auth_safe = build_auth_safe(body);
  Der pfx_body = der_take(auth_safe.len + (mac ? mac->len : 0) + 40);
  Der version = der_int(3);
  der_bytes(&pfx_body, version.data, version.len);
  Der outer = der_take(auth_safe.len + 24);
  Der data_oid = der_oid(sp_p12_oid_data, sizeof sp_p12_oid_data);
  der_bytes(&outer, data_oid.data, data_oid.len);
  Der octets = der_octets(auth_safe.data, auth_safe.len);
  Der explicit = der_take(octets.len + 6);
  der_tlv(&explicit, 0xA0, &octets);
  der_bytes(&outer, explicit.data, explicit.len);
  Der outer_tlv = der_seq(&outer);
  der_bytes(&pfx_body, outer_tlv.data, outer_tlv.len);
  if (mac != NULL) der_bytes(&pfx_body, mac->data, mac->len);
  Der out = der_take(pfx_body.len + 6);
  der_tlv(&out, 0x30, &pfx_body);
  return out;
}

static int parse_pfx(SpP12Contents *c, const Der *bundle, const unsigned char *secret,
                     size_t secret_len) {
  memset(c, 0, sizeof *c);
  return sp_p12_parse(c, bundle->data, bundle->len, secret, secret_len);
}

/* A bundle of `count` PBES1 bags at `iterations` over salts of `salt_len`
 * bytes, `stride` 0 repeating one identical bag, sealed with the passphrase
 * form `terminate` selects. The caller resets the arena between cases, so the
 * bundle lives as long as the case that built it. */
static Der bundle_of_bags(int count, int iterations, size_t salt_len, unsigned stride,
                          bool terminate, const unsigned char *secret, size_t secret_len) {
  Der contents = der_take(512 * 1024);
  unsigned char salt[16 * 1024];
  assert(salt_len <= sizeof salt);
  for (int i = 0; i < count; i++) {
    salt_of(salt, salt_len, (unsigned)(i * stride));
    add_shrouded_bag(&contents, salt, salt_len, iterations, terminate, secret, secret_len);
  }
  Der body = der_take(contents.len + 256);
  add_data_content_info(&body, &contents);
  return build_pfx(&body, NULL);
}

/* Parses `bundle` with the passphrase every case is sealed with, checking the
 * key it answers. */
static void expect_key(SpP12Contents *c, const Der *bundle) {
  assert(parse_pfx(c, bundle, pass, PASS_LEN) == SP_P12_OK);
  assert(c->key != NULL && c->key_len == sizeof key_plain);
  assert(memcmp(c->key, key_plain, sizeof key_plain) == 0);
}

int main(void) {
  enum { ITERATIONS = 50000 };
  SpP12Contents c;
  Der bundle;

  /* One bag at 50,000 iterations with a 10-byte salt: three digest blocks of
   * key material (a 24-byte key and an 8-byte IV over a 20-byte digest), each
   * pass mixing one password block and one salt block. */
  bundle = bundle_of_bags(1, ITERATIONS, 10, 1, true, pass, PASS_LEN);
  expect_key(&c, &bundle);
  size_t one_bag_work = c.budget.work;
  assert(one_bag_work == (size_t)ITERATIONS * 3 * (1 + 1 + 1));
  sp_p12_free(&c);

  /* The same bag 24 times: the parse decrypts the first and recognizes the
   * rest, so it spends what the single bag did. */
  arena_reset();
  bundle = bundle_of_bags(24, ITERATIONS, 10, 0, true, pass, PASS_LEN);
  expect_key(&c, &bundle);
  assert(c.budget.work == one_bag_work);
  sp_p12_free(&c);

  /* Different bags are all decrypted, so the work follows their count. */
  arena_reset();
  bundle = bundle_of_bags(3, ITERATIONS, 10, 1, true, pass, PASS_LEN);
  expect_key(&c, &bundle);
  assert(c.budget.work == 3 * one_bag_work);
  sp_p12_free(&c);

  /* A longer salt multiplies every pass, so it is charged for it: 1,024 bytes
   * of salt is sixteen blocks, not one. */
  arena_reset();
  bundle = bundle_of_bags(1, 1000, 1024, 1, true, pass, PASS_LEN);
  expect_key(&c, &bundle);
  assert(c.budget.work == 1000 * 3 * (1 + 1 + 16));
  sp_p12_free(&c);

  /* A derivation whose material the budget cannot pay for is refused before
   * any hashing starts. */
  arena_reset();
  bundle = bundle_of_bags(1, 500000, 8192, 1, true, pass, PASS_LEN);
  assert(parse_pfx(&c, &bundle, pass, PASS_LEN) == SP_P12_TOO_MANY_ITERATIONS);
  assert(c.budget.work == SP_P12_MAX_TOTAL_ITERATIONS);
  sp_p12_free(&c);

  /* The total bounds their sum: sixteen long-salt bags spend most of it, and
   * the seventeenth is refused. */
  arena_reset();
  bundle = bundle_of_bags(20, 10000, 8192, 1, true, pass, PASS_LEN);
  assert(parse_pfx(&c, &bundle, pass, PASS_LEN) == SP_P12_TOO_MANY_ITERATIONS);
  assert(c.budget.work == SP_P12_MAX_TOTAL_ITERATIONS);
  sp_p12_free(&c);

  /* A MAC draws from the same budget as the bags it covers. */
  arena_reset();
  {
    unsigned char salt[10];
    salt_of(salt, sizeof salt, 1);
    Der contents = der_take(4096);
    add_shrouded_bag(&contents, salt, sizeof salt, ITERATIONS, true, pass, PASS_LEN);
    Der body = der_take(8192);
    add_data_content_info(&body, &contents);
    Der auth_safe = build_auth_safe(&body);
    Der mac = build_mac(auth_safe.data, auth_safe.len, salt, sizeof salt, ITERATIONS);
    bundle = build_pfx(&body, &mac);
    expect_key(&c, &bundle);
    /* The MAC's id-3 run is one digest block of key, charged on top of the
     * bag: 50,000 iterations mixing the 10-byte salt and the 14-byte
     * passphrase form. */
    size_t mac_work = (size_t)ITERATIONS * 1 * (1 + 1 + 1);
    assert(c.budget.work == mac_work + one_bag_work);
    sp_p12_free(&c);
  }

  /* An encrypted SafeContents draws from it too, and the bags it carries add
   * to it. */
  arena_reset();
  {
    unsigned char salt[10];
    salt_of(salt, sizeof salt, 1);
    Der contents = der_take(4096);
    add_shrouded_bag(&contents, salt, sizeof salt, ITERATIONS, true, pass, PASS_LEN);
    Der body = der_take(8192);
    add_encrypted_content_info(&body, &contents, NULL, salt, sizeof salt, ITERATIONS);
    bundle = build_pfx(&body, NULL);
    expect_key(&c, &bundle);
    assert(c.budget.work == 2 * one_bag_work);
    sp_p12_free(&c);
  }

  /* PBES2 is charged per digest block of key it produces: the same encrypted
   * SafeContents under AES-256 costs twice what AES-128 does, since PBKDF2
   * with HMAC-SHA1 needs two blocks for 32 bytes and one for 16. */
  arena_reset();
  {
    unsigned char salt[10];
    salt_of(salt, sizeof salt, 1);
    Der empty = der_take(16);
    Der body_128 = der_take(4096);
    add_encrypted_content_info(&body_128, &empty, "aes-128-cbc", salt, sizeof salt, ITERATIONS);
    bundle = build_pfx(&body_128, NULL);
    assert(parse_pfx(&c, &bundle, pass, PASS_LEN) == SP_P12_OK);
    size_t work_128 = c.budget.work;
    sp_p12_free(&c);
    Der body_256 = der_take(4096);
    add_encrypted_content_info(&body_256, &empty, "aes-256-cbc", salt, sizeof salt, ITERATIONS);
    bundle = build_pfx(&body_256, NULL);
    assert(parse_pfx(&c, &bundle, pass, PASS_LEN) == SP_P12_OK);
    assert(c.budget.work == 2 * work_128);
    sp_p12_free(&c);
  }

  /* A bag nested in a safeContentsBag is walked to and decrypted once. */
  arena_reset();
  {
    unsigned char salt[10];
    salt_of(salt, sizeof salt, 1);
    Der inner = der_take(4096);
    add_shrouded_bag(&inner, salt, sizeof salt, ITERATIONS, true, pass, PASS_LEN);
    Der contents = der_take(8192);
    add_nested_contents(&contents, &inner);
    Der body = der_take(16384);
    add_data_content_info(&body, &contents);
    bundle = build_pfx(&body, NULL);
    expect_key(&c, &bundle);
    assert(c.budget.work == one_bag_work);
    sp_p12_free(&c);
  }

  /* The second pass over the other password form shares the total: a bundle
   * sealed without the KDF's trailing zero unit, parsed with no passphrase,
   * cannot be decrypted by the first pass, so that attempt is charged and the
   * decryptions of the second pass are charged on the same counter. */
  arena_reset();
  {
    bundle = bundle_of_bags(3, ITERATIONS, 10, 1, false, NULL, 0);
    /* The standard form mixes 14 bytes of passphrase material, the
     * NULL-password form none. */
    size_t failed = (size_t)ITERATIONS * 3 * (1 + 1 + 1);
    size_t retried = 3 * (size_t)ITERATIONS * 3 * (1 + 1);
    assert(parse_pfx(&c, &bundle, NULL, 0) == SP_P12_OK);
    assert(c.key != NULL && c.key_len == sizeof key_plain);
    assert(memcmp(c.key, key_plain, sizeof key_plain) == 0);
    assert(c.budget.work == failed + retried);
    sp_p12_free(&c);
    /* The same bags in the standard form with the passphrase succeed in one
     * pass, and that pass costs the second half of the sum above. */
    arena_reset();
    bundle = bundle_of_bags(3, ITERATIONS, 10, 1, true, pass, PASS_LEN);
    expect_key(&c, &bundle);
    assert(c.budget.work == 3 * (size_t)ITERATIONS * 3 * (1 + 1 + 1));
    sp_p12_free(&c);
  }

  printf("pkcs12 derivation work is budgeted per parse and a repeated bag costs one\n");
  return 0;
}
