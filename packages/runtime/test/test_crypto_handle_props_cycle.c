/* The own-property tables of crypto handles are traced with the handle: an
 * expando whose value refers back to its own cipher, DiffieHellman or ECDH
 * instance is reclaimed by a collection pass instead of keeping the instance
 * alive for the thread's lifetime. Built with ASan and UBSan by
 * crypto-handle-props-cycle.test.ts. */
#include "scr_runtime.h"

#include <stdio.h>
#include <string.h>

extern ScrDyn *scr_crypto_cipher_new(bool decrypt, ScrDyn *cipher, ScrDyn *key, ScrDyn *iv, ScrDyn *options);
extern ScrDyn *scr_crypto_dh_new(ScrDyn *size_or_key, ScrDyn *key_encoding, ScrDyn *generator,
                                 ScrDyn *generator_encoding);
extern ScrDyn *scr_crypto_ecdh_new(ScrDyn *curve);
extern void scr_dyn_handle_props_install(double child);

static long total = 0, failed = 0;

static void check(bool ok, const char *what) {
  total++;
  if (!ok) {
    failed++;
    fprintf(stderr, "FAIL: %s\n", what);
  }
}

static ScrDyn *str(const char *text) {
  ScrStr *s = scr_str_new(text, strlen(text));
  ScrDyn *d = scr_dyn_new_str(s);
  scr_str_release(s);
  return d;
}

static ScrDyn *buffer(size_t len, unsigned char fill) {
  ScrBytes *b = scr_bytes_new(SCR_BYTES_U8, (double)len);
  b->is_buffer = true;
  memset(b->data, fill, len);
  ScrDyn *d = scr_dyn_new_buffer(b);
  scr_bytes_release(b);
  return d;
}

/* `value.owner = handle`, then `handle.holder = value`: the handle's table
 * holds a value that holds the handle. */
static ScrDyn *expando_cycle(ScrDyn *handle) {
  ScrDyn *value = scr_dyn_new_obj();
  scr_dyn_obj_set(value, "owner", 5, scr_dyn_retain(handle));
  ScrStr *key = scr_str_new("holder", 6);
  scr_dyn_key_set(handle, key, value);
  scr_str_release(key);
  return value;
}

/* With the table traced, dropping both references lets one pass reclaim the
 * handle, its table and the value; without that the heap keeps all three. */
static void check_expando_cycle(ScrDyn *handle, const char *what) {
  ScrDyn *value = expando_cycle(handle);
  check(!scr_exc_pending(), what);
  scr_collect_cycles();
  size_t before = scr_cyc_live;
  scr_dyn_release(value);
  scr_dyn_release(handle);
  scr_collect_cycles();
  total++;
  if (scr_cyc_live >= before) {
    failed++;
    fprintf(stderr, "FAIL: %s (%zu objects live, %zu before)\n", what, scr_cyc_live, before);
  }
}

static ScrDyn *cipher_handle(bool decrypt) {
  ScrDyn *name = str("aes-128-cbc"), *key = buffer(16, 1), *iv = buffer(16, 2);
  ScrDyn *handle = scr_crypto_cipher_new(decrypt, name, key, iv, scr_dyn_undefined());
  scr_dyn_release(name);
  scr_dyn_release(key);
  scr_dyn_release(iv);
  return handle;
}

static ScrDyn *dh_handle(void) {
  ScrDyn *size = scr_dyn_new_num(512);
  ScrDyn *handle = scr_crypto_dh_new(size, scr_dyn_undefined(), scr_dyn_undefined(), scr_dyn_undefined());
  scr_dyn_release(size);
  return handle;
}

static ScrDyn *ecdh_handle(void) {
  ScrDyn *curve = str("prime256v1");
  ScrDyn *handle = scr_crypto_ecdh_new(curve);
  scr_dyn_release(curve);
  return handle;
}

/* A value the program still holds keeps the pair across a pass. */
static void check_reachable_expando_survives(void) {
  ScrDyn *cipher = cipher_handle(false);
  check(cipher != NULL && !scr_exc_pending(), "createCipheriv handle");
  if (!cipher) return;
  ScrDyn *value = expando_cycle(cipher);
  ScrDyn *root = scr_dyn_new_obj();
  scr_dyn_obj_set(root, "keep", 4, scr_dyn_retain(value));
  scr_dyn_release(value);
  scr_dyn_release(cipher);
  scr_collect_cycles();
  size_t kept = scr_cyc_live;
  check(kept > 0, "a reachable expando survives the pass");
  scr_dyn_release(root);
  scr_collect_cycles();
  total++;
  if (scr_cyc_live >= kept) {
    failed++;
    fprintf(stderr, "FAIL: the dropped expando was not collected (%zu objects live, %zu before)\n",
            scr_cyc_live, kept);
  }
}

static void check_handle(ScrDyn *handle, const char *name, const char *what) {
  check(handle != NULL && !scr_exc_pending(), name);
  if (handle) check_expando_cycle(handle, what);
}

int main(void) {
  scr_init();
  scr_dyn_handle_props_install(0.0);
  check_handle(cipher_handle(false), "createCipheriv handle",
               "cipher expando that refers back is collected");
  check_handle(cipher_handle(true), "createDecipheriv handle",
               "decipher expando that refers back is collected");
  check_handle(dh_handle(), "createDiffieHellman handle",
               "DiffieHellman expando that refers back is collected");
  check_handle(ecdh_handle(), "createECDH handle", "ECDH expando that refers back is collected");
  check_reachable_expando_survives();
  fprintf(stderr, "%ld/%ld cases passed\n", total - failed, total);
  return failed == 0 ? 0 : 1;
}
