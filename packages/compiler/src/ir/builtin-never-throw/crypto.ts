import type { IrLibFn } from "../builtin-signatures.js";

/** The builtins in the crypto module decided never to throw. */
export const cryptoNeverThrow: readonly IrLibFn[] = [
  // scr_crypto_x509_key_usage reads the certificate's extended key usage
  // extension: a certificate without one answers undefined and a malformed
  // extension is skipped, so no program-visible error is raised.
  "crypto.x509KeyUsage",
  // scr_crypto_x509_dyn copies the record's DER into a dynamic handle whose
  // property table starts empty: it parses no certificate and raises no
  // program-visible error.
  "crypto.x509Dyn",
  // scr_crypto_x509_is_dyn compares the handle's kind and tag; it runs no
  // program code and raises nothing.
  "crypto.x509IsDyn",
  // parsePKCS12's parts accessors read the handle the parse itself built:
  // an absent key or certificate answers null or empty bytes, and an index
  // past the additional certificates answers empty bytes.
  "crypto.pkcs12Key",
  "crypto.pkcs12Der",
  "crypto.pkcs12Count",
];
