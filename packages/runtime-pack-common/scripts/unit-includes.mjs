/* Which vendored library each runtime unit compiles against. One table for
 * both the pack build and the relocated-header check, so the check cannot
 * drift from the build it mirrors (the check once missed the zlib include
 * for scr_webstream_compress.c). Keys name a vendor include root; the caller
 * resolves them to directories. */

export const UNIT_VENDOR_INCLUDES = {
  "scr_regex.c": ["quickjs"],
  "scr_tls.c": ["mbedtls"],
  "scr_cipher.c": ["mbedtls"],
  "scr_ecdh.c": ["mbedtls"],
  "scr_dh.c": ["mbedtls"],
  "scr_pki.c": ["mbedtls"],
  "scr_webcrypto_aes.c": ["mbedtls"],
  "scr_zlib.c": ["zlib"],
  "scr_fetch.c": ["zlib"],
  "scr_webstream_compress.c": ["zlib"],
  "scr_brotli.c": ["brotli"],
  "scr_zstd.c": ["zstd"],
  "scr_sqlite.c": ["sqlite"],
  "scr_intl.c": ["icu"],
  "scr_intl_icu_system.c": ["icu"],
};

/** The vendor include keys a runtime source needs, in flag order. */
export function unitVendorIncludes(source) {
  return UNIT_VENDOR_INCLUDES[source] ?? [];
}
