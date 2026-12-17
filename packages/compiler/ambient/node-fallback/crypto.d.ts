/// <reference path="./stream.d.ts" />
/// <reference path="./tls.d.ts" />

/* node:crypto: the static hashing/MAC/random/key-derivation utility slice. */
declare module "crypto" {
  import { Transform, Writable } from "stream";
  export type KeyObjectType = "secret" | "public" | "private";
  export interface JsonWebKey {
    crv?: string;
    d?: string;
    dp?: string;
    dq?: string;
    e?: string;
    k?: string;
    kty?: string;
    n?: string;
    p?: string;
    q?: string;
    qi?: string;
    x?: string;
    y?: string;
    [key: string]: unknown;
  }
  export interface JwkKeyExportOptions {
    format: "jwk";
  }
  export interface KeyExportOptions {
    format?: "buffer" | undefined;
  }
  export type KeyFormat = "pem" | "der" | "jwk";
  export interface AsymmetricKeyExportOptions<T extends KeyFormat> {
    type: "pkcs1" | "spki" | "pkcs8" | "sec1";
    format: T;
    cipher?: string | undefined;
    passphrase?: string | Buffer | undefined;
  }
  export interface AsymmetricKeyDetails {
    modulusLength?: number;
    publicExponent?: bigint;
    namedCurve?: string;
  }
  /* Secret keys, and RSA and EC private and public keys. */
  export class KeyObject {
    private constructor();
    type: KeyObjectType;
    symmetricKeySize?: number;
    asymmetricKeyType?: string;
    asymmetricKeyDetails?: AsymmetricKeyDetails;
    export(options: AsymmetricKeyExportOptions<"pem">): string | Buffer;
    export(options: AsymmetricKeyExportOptions<"der">): Buffer;
    export(options?: KeyExportOptions): Buffer;
    export(options: JwkKeyExportOptions): JsonWebKey;
    equals(otherKeyObject: KeyObject): boolean;
    toCryptoKey(
      algorithm:
        | string
        | webcrypto.Algorithm
        | webcrypto.HmacImportParams
        | webcrypto.EcKeyImportParams
        | webcrypto.RsaHashedImportParams,
      extractable: boolean,
      keyUsages: readonly webcrypto.KeyUsage[],
    ): webcrypto.CryptoKey;
    static from(key: webcrypto.CryptoKey): KeyObject;
  }
  export interface PrivateKeyInput {
    key: string | Buffer;
    format?: "pem" | "der" | undefined;
    type?: "pkcs1" | "pkcs8" | "sec1" | undefined;
    encoding?: string | undefined;
    passphrase?: string | Buffer | undefined;
  }
  export interface PublicKeyInput {
    key: string | Buffer;
    format?: "pem" | "der" | undefined;
    type?: "pkcs1" | "spki" | undefined;
    encoding?: string | undefined;
  }
  export interface JsonWebKeyInput {
    key: JsonWebKey;
    format: "jwk";
  }
  export interface Argon2Parameters {
    message: string | ArrayBuffer | ArrayBufferView;
    nonce: string | ArrayBuffer | ArrayBufferView;
    parallelism: number;
    tagLength: number;
    memory: number;
    passes: number;
    secret?: string | ArrayBuffer | ArrayBufferView;
    associatedData?: string | ArrayBuffer | ArrayBufferView;
  }
  export function argon2Sync(algorithm: string, parameters: Argon2Parameters): Buffer;
  export function argon2(
    algorithm: string,
    parameters: Argon2Parameters,
    callback: (error: Error | null, result?: Buffer) => void,
  ): void;
  export function createPrivateKey(
    key: PrivateKeyInput | string | Buffer | JsonWebKeyInput,
  ): KeyObject;
  export function createPublicKey(
    key: PublicKeyInput | string | Buffer | KeyObject | JsonWebKeyInput,
  ): KeyObject;
  export interface ParsePKCS12Options {
    passphrase?: string | ArrayBuffer | ArrayBufferView | undefined;
  }
  export interface ParsedPKCS12 {
    privateKey: KeyObject | null;
    certificate: X509Certificate | null;
    additionalCertificates: X509Certificate[];
  }
  export function parsePKCS12(
    bundle: ArrayBuffer | ArrayBufferView,
    options?: ParsePKCS12Options,
  ): ParsedPKCS12;
  export interface KeyPairKeyObjectResult {
    publicKey: KeyObject;
    privateKey: KeyObject;
  }
  export interface KeyPairSyncResult<T1 extends string | Buffer, T2 extends string | Buffer> {
    publicKey: T1;
    privateKey: T2;
  }
  export interface RSAKeyPairKeyObjectOptions {
    modulusLength: number;
    publicExponent?: number | undefined;
  }
  export interface ECKeyPairKeyObjectOptions {
    namedCurve: string;
  }
  export interface RSAKeyPairOptions<PubF extends KeyFormat, PrivF extends KeyFormat> {
    modulusLength: number;
    publicExponent?: number | undefined;
    publicKeyEncoding: { type: "pkcs1" | "spki"; format: PubF };
    privateKeyEncoding: {
      type: "pkcs1" | "pkcs8";
      format: PrivF;
      cipher?: string | undefined;
      passphrase?: string | undefined;
    };
  }
  export interface RSAPSSKeyPairKeyObjectOptions {
    modulusLength: number;
    publicExponent?: number | undefined;
    hashAlgorithm?: string | undefined;
    mgf1HashAlgorithm?: string | undefined;
    /* Node validates a number ("options.saltLength" must be of type number),
       where @types/node declares a string. */
    saltLength?: number | undefined;
  }
  export interface RSAPSSKeyPairOptions<PubF extends KeyFormat, PrivF extends KeyFormat> {
    modulusLength: number;
    publicExponent?: number | undefined;
    hashAlgorithm?: string | undefined;
    mgf1HashAlgorithm?: string | undefined;
    saltLength?: number | undefined;
    publicKeyEncoding: { type: "pkcs1" | "spki"; format: PubF };
    privateKeyEncoding: {
      type: "pkcs1" | "pkcs8";
      format: PrivF;
      cipher?: string | undefined;
      passphrase?: string | undefined;
    };
  }
  export interface ECKeyPairOptions<PubF extends KeyFormat, PrivF extends KeyFormat> {
    namedCurve: string;
    publicKeyEncoding: { type: "pkcs1" | "spki"; format: PubF };
    privateKeyEncoding: {
      type: "sec1" | "pkcs8";
      format: PrivF;
      cipher?: string | undefined;
      passphrase?: string | undefined;
    };
  }
  export function generateKeyPairSync(
    type: "rsa",
    options: RSAKeyPairOptions<"pem", "pem">,
  ): KeyPairSyncResult<string, string>;
  export function generateKeyPairSync(
    type: "rsa",
    options: RSAKeyPairOptions<"der", "der">,
  ): KeyPairSyncResult<Buffer, Buffer>;
  export function generateKeyPairSync(
    type: "rsa",
    options: RSAKeyPairKeyObjectOptions,
  ): KeyPairKeyObjectResult;
  export function generateKeyPairSync(
    type: "rsa-pss",
    options: RSAPSSKeyPairOptions<"pem", "pem">,
  ): KeyPairSyncResult<string, string>;
  export function generateKeyPairSync(
    type: "rsa-pss",
    options: RSAPSSKeyPairOptions<"der", "der">,
  ): KeyPairSyncResult<Buffer, Buffer>;
  export function generateKeyPairSync(
    type: "rsa-pss",
    options: RSAPSSKeyPairKeyObjectOptions,
  ): KeyPairKeyObjectResult;
  export function generateKeyPairSync(
    type: "ec",
    options: ECKeyPairOptions<"pem", "pem">,
  ): KeyPairSyncResult<string, string>;
  export function generateKeyPairSync(
    type: "ec",
    options: ECKeyPairOptions<"der", "der">,
  ): KeyPairSyncResult<Buffer, Buffer>;
  export function generateKeyPairSync(
    type: "ec",
    options: ECKeyPairKeyObjectOptions,
  ): KeyPairKeyObjectResult;
  export interface ED25519KeyPairOptions<PubF extends KeyFormat, PrivF extends KeyFormat> {
    publicKeyEncoding: { type: "spki"; format: PubF };
    privateKeyEncoding: {
      type: "pkcs8";
      format: PrivF;
      cipher?: string | undefined;
      passphrase?: string | undefined;
    };
  }
  export function generateKeyPairSync(
    type: "ed25519",
    options: ED25519KeyPairOptions<"pem", "pem">,
  ): KeyPairSyncResult<string, string>;
  export function generateKeyPairSync(
    type: "ed25519",
    options: ED25519KeyPairOptions<"der", "der">,
  ): KeyPairSyncResult<Buffer, Buffer>;
  export function generateKeyPairSync(type: "ed25519", options?: {}): KeyPairKeyObjectResult;
  export interface X25519KeyPairOptions<PubF extends KeyFormat, PrivF extends KeyFormat> {
    publicKeyEncoding: { type: "spki"; format: PubF };
    privateKeyEncoding: {
      type: "pkcs8";
      format: PrivF;
      cipher?: string | undefined;
      passphrase?: string | undefined;
    };
  }
  export function generateKeyPairSync(
    type: "x25519",
    options: X25519KeyPairOptions<"pem", "pem">,
  ): KeyPairSyncResult<string, string>;
  export function generateKeyPairSync(
    type: "x25519",
    options: X25519KeyPairOptions<"der", "der">,
  ): KeyPairSyncResult<Buffer, Buffer>;
  export function generateKeyPairSync(type: "x25519", options?: {}): KeyPairKeyObjectResult;
  export interface X448KeyPairOptions<PubF extends KeyFormat, PrivF extends KeyFormat> {
    publicKeyEncoding: { type: "spki"; format: PubF };
    privateKeyEncoding: {
      type: "pkcs8";
      format: PrivF;
      cipher?: string | undefined;
      passphrase?: string | undefined;
    };
  }
  export function generateKeyPairSync(
    type: "x448",
    options: X448KeyPairOptions<"pem", "pem">,
  ): KeyPairSyncResult<string, string>;
  export function generateKeyPairSync(
    type: "x448",
    options: X448KeyPairOptions<"der", "der">,
  ): KeyPairSyncResult<Buffer, Buffer>;
  export function generateKeyPairSync(type: "x448", options?: {}): KeyPairKeyObjectResult;
  export function generateKeyPairSync(
    type: "ml-kem-512" | "ml-kem-768" | "ml-kem-1024",
    options?: {},
  ): KeyPairKeyObjectResult;
  export interface DhKeyPairKeyObjectOptions {
    group?: string | undefined;
    prime?: Buffer | undefined;
    primeLength?: number | undefined;
    generator?: number | undefined;
  }
  export function generateKeyPairSync(
    type: "dh",
    options: DhKeyPairKeyObjectOptions,
  ): KeyPairKeyObjectResult;
  export function generateKeyPair(
    type: "x25519",
    options: {} | undefined,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  export function generateKeyPair(
    type: "ed25519",
    options: {} | undefined,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  export function generateKeyPair(
    type: "x448",
    options: {} | undefined,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  export function generateKeyPair(
    type: "ml-kem-512" | "ml-kem-768" | "ml-kem-1024",
    options: {} | undefined,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  export function generateKeyPair(
    type: "dh",
    options: DhKeyPairKeyObjectOptions,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  /* crypto.encapsulate/decapsulate: the KEM wrappers over ML-KEM, raw RSA
   * and DHKEM (the EC curves, X25519, X448). A key that is not a KeyObject
   * goes through createPublicKey/createPrivateKey. */
  export function encapsulate(key: KeyLike | PublicKeyInput | JsonWebKeyInput): {
    sharedKey: Buffer;
    ciphertext: Buffer;
  };
  export function encapsulate(
    key: KeyLike | PublicKeyInput | JsonWebKeyInput,
    callback: (error: Error | null, result: { sharedKey: Buffer; ciphertext: Buffer }) => void,
  ): void;
  export function decapsulate(
    key: KeyLike | PrivateKeyInput | JsonWebKeyInput,
    ciphertext: ArrayBuffer | ScriptcBufferView,
  ): Buffer;
  export function decapsulate(
    key: KeyLike | PrivateKeyInput | JsonWebKeyInput,
    ciphertext: ArrayBuffer | ScriptcBufferView,
    callback: (error: Error | null, sharedKey: Buffer) => void,
  ): void;
  export function generateKeyPair(
    type: "rsa",
    options: RSAKeyPairKeyObjectOptions,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  export function generateKeyPair(
    type: "ec",
    options: ECKeyPairKeyObjectOptions,
    callback: (err: Error | null, publicKey: KeyObject, privateKey: KeyObject) => void,
  ): void;
  export interface SigningOptions {
    padding?: number | undefined;
    saltLength?: number | undefined;
    dsaEncoding?: "der" | "ieee-p1363" | undefined;
    context?: ScriptcBufferView | undefined;
  }
  export interface SignPrivateKeyInput extends PrivateKeyInput, SigningOptions {}
  export interface SignKeyObjectInput extends SigningOptions {
    key: KeyObject;
  }
  export interface VerifyPublicKeyInput extends PublicKeyInput, SigningOptions {}
  export interface VerifyKeyObjectInput extends SigningOptions {
    key: KeyObject;
  }
  export function diffieHellman(options: { privateKey: KeyObject; publicKey: KeyObject }): Buffer;
  export function diffieHellman(
    options: { privateKey: KeyObject; publicKey: KeyObject },
    callback: (err: Error | null, secret: Buffer) => void,
  ): void;
  export function sign(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
  ): Buffer;
  export function sign(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
    callback: (err: Error | null, signature: Buffer) => void,
  ): void;
  // Node reads a callback that is undefined at run time as no callback and
  // answers synchronously, where @types/node's signatures make the call
  // untyped; the value it answers is the signature Buffer.
  export function sign(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
    callback: undefined,
  ): Buffer;
  export function sign(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
    callback: ((err: Error | null, signature: Buffer) => void) | undefined,
  ): Buffer | void;
  // Node evaluates every argument the call supplies and ignores the ones
  // past the last it declares, so a longer call still answers: the
  // synchronous result when the callback position holds no function, and
  // undefined when the job is deferred to it.
  export function sign(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
    ...surplus: unknown[]
  ): Buffer | void;
  export function verify(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
    signature: ScriptcBufferView,
  ): boolean;
  export function verify(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
    signature: ScriptcBufferView,
    callback: (err: Error | null, result: boolean) => void,
  ): void;
  // As with sign: an undefined callback at run time answers the verdict
  // synchronously.
  export function verify(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
    signature: ScriptcBufferView,
    callback: undefined,
  ): boolean;
  export function verify(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
    signature: ScriptcBufferView,
    callback: ((err: Error | null, result: boolean) => void) | undefined,
  ): boolean | void;
  // As with sign: a call with more arguments than the shapes above name
  // ignores what it supplies past the callback position and still answers
  // the synchronous verdict.
  export function verify(
    algorithm: string | null | undefined,
    data: ScriptcBufferView,
    key: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
    signature: ScriptcBufferView,
    ...surplus: unknown[]
  ): boolean | void;
  /* RSA's public-key operations. The key is key material, a KeyObject, or
   * an options object whose own `key` is either, with the padding and OAEP
   * options beside it. */
  export type KeyLike = string | Buffer | KeyObject;
  export interface RsaPublicKey {
    key: KeyLike;
    padding?: number | undefined;
  }
  export interface RsaPrivateKey {
    key: KeyLike;
    passphrase?: string | undefined;
    oaepHash?: string | undefined;
    oaepLabel?: ScriptcBufferView | undefined;
    padding?: number | undefined;
  }
  export function publicEncrypt(
    key: RsaPublicKey | RsaPrivateKey | KeyLike,
    buffer: ScriptcBufferView | string,
  ): Buffer;
  export function publicDecrypt(
    key: RsaPublicKey | RsaPrivateKey | KeyLike,
    buffer: ScriptcBufferView | string,
  ): Buffer;
  export function privateDecrypt(
    privateKey: RsaPrivateKey | KeyLike,
    buffer: ScriptcBufferView | string,
  ): Buffer;
  export function privateEncrypt(
    privateKey: RsaPrivateKey | KeyLike,
    buffer: ScriptcBufferView | string,
  ): Buffer;
  /* Sign and Verify are Writables: each write goes through update(), and
   * ending finishes them. */
  export class Sign extends Writable {
    private constructor();
    update(data: string | ScriptcBufferView): this;
    update(data: string, inputEncoding: Encoding): this;
    sign(
      privateKey: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
    ): Buffer;
    sign(
      privateKey: KeyObject | string | Buffer | SignKeyObjectInput | SignPrivateKeyInput,
      outputFormat: BinaryToTextEncoding,
    ): string;
  }
  export class Verify extends Writable {
    private constructor();
    update(data: string | ScriptcBufferView): this;
    update(data: string, inputEncoding: Encoding): this;
    verify(
      object: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
      signature: ScriptcBufferView,
    ): boolean;
    verify(
      object: KeyObject | string | Buffer | VerifyKeyObjectInput | VerifyPublicKeyInput,
      signature: string,
      signatureEncoding?: BinaryToTextEncoding,
    ): boolean;
  }
  export function createSign(algorithm: string, options?: import("stream").WritableOptions): Sign;
  export function createVerify(
    algorithm: string,
    options?: import("stream").WritableOptions,
  ): Verify;
  export function createSecretKey(key: ScriptcBufferView | ArrayBufferLike): KeyObject;
  export function createSecretKey(key: string, encoding?: BufferEncoding): KeyObject;
  export function generateKeySync(type: "hmac" | "aes", options: { length: number }): KeyObject;
  export function generateKey(
    type: "hmac" | "aes",
    options: { length: number },
    callback: (err: Error | null, key: KeyObject) => void,
  ): void;
  export interface RandomUUIDOptions {
    disableEntropyCache?: boolean | undefined;
  }
  export function randomUUID(options?: RandomUUIDOptions): string;
  /* crypto.secureHeapUsed(): a compiled binary has no --secure-heap, so
   * every field is Node's answer for a process without one. */
  export interface SecureHeapUsage {
    total: number;
    used: number;
    utilization: number;
    min: number;
  }
  export function secureHeapUsed(): SecureHeapUsage;
  export function randomUUIDv7(options?: RandomUUIDOptions): string;
  export function randomBytes(size: number): Buffer;
  export type BinaryToTextEncoding = "base64" | "base64url" | "hex" | "latin1" | "binary";
  export type CharacterEncoding = "utf8" | "utf-8" | "utf16le" | "utf-16le" | "latin1";
  export type LegacyCharacterEncoding = "ascii" | "binary" | "ucs2" | "ucs-2";
  export type Encoding = BinaryToTextEncoding | CharacterEncoding | LegacyCharacterEncoding;
  export interface HashOptions {
    outputLength?: number | undefined;
  }
  /* Hash and Hmac are Transforms: written chunks update the digest, which
   * the readable side delivers once the writable side ends. */
  export interface Hash extends Transform {
    copy(options?: HashOptions): Hash;
    update(data: string | ScriptcBufferView): Hash;
    update(data: string, inputEncoding: Encoding): Hash;
    /* A digest is Buffer.toString(encoding): Node answers every Buffer
     * encoding, the character and legacy ones included (a hash's bytes are
     * arbitrary, so utf8 spells the undecodable sequences U+FFFD).
     * @types/node narrows this parameter to BinaryToTextEncoding (a cast
     * there); the runtime decodes each spelling listed in Encoding and no
     * other, so the parameter admits exactly that set. */
    digest(): Buffer;
    digest(encoding: Encoding): string;
  }
  export interface Hmac extends Transform {
    update(data: string | ScriptcBufferView): Hmac;
    update(data: string, inputEncoding: Encoding): Hmac;
    digest(): Buffer;
    digest(encoding: Encoding): string;
  }
  export function createHash(algorithm: string, options?: HashOptions): Hash;
  export function createHmac(
    algorithm: string,
    key: BinaryLike | KeyObject,
    options?: { encoding?: BufferEncoding | undefined },
  ): Hmac;
  /* createMac's Mac: Node 24's provider-MAC handle. Of the algorithms
   * getMacs() lists, only "hmac" has a native implementation; the Mac
   * supports update() and final(), not the Transform surface. */
  export interface Mac {
    update(data: string | ScriptcBufferView): Mac;
    update(data: string, inputEncoding: Encoding): Mac;
    final(): Buffer;
    final(outputEncoding: Encoding): string;
  }
  export interface MacOptions {
    digest?: string | undefined;
    cipher?: string | undefined;
    iv?: ArrayBuffer | ScriptcBufferView | undefined;
    customization?: ArrayBuffer | ScriptcBufferView | undefined;
    salt?: ArrayBuffer | ScriptcBufferView | undefined;
    outputLength?: number | undefined;
  }
  export function createMac(
    algorithm: string,
    key: ArrayBuffer | ScriptcBufferView | KeyObject,
    options?: MacOptions,
  ): Mac;
  /* crypto.hash's output encoding is the same Buffer conversion digest()
   * makes, so it takes the same Encoding set. */
  export interface OneShotDigestOptions {
    outputEncoding?: Encoding | "buffer" | undefined;
    outputLength?: number | undefined;
  }
  export interface OneShotDigestOptionsWithStringEncoding extends OneShotDigestOptions {
    outputEncoding?: Encoding | undefined;
  }
  export interface OneShotDigestOptionsWithBufferEncoding extends OneShotDigestOptions {
    outputEncoding: "buffer";
  }
  export function hash(
    algorithm: string,
    data: string | ScriptcBufferView,
    options?: OneShotDigestOptionsWithStringEncoding | Encoding,
  ): string;
  export function hash(
    algorithm: string,
    data: string | ScriptcBufferView,
    options: OneShotDigestOptionsWithBufferEncoding | "buffer",
  ): Buffer;
  export function hash(
    algorithm: string,
    data: string | ScriptcBufferView,
    options: OneShotDigestOptions | Encoding | "buffer",
  ): string | Buffer;
  export function timingSafeEqual(
    a: ScriptcBufferView | ArrayBufferLike,
    b: ScriptcBufferView | ArrayBufferLike,
  ): boolean;
  /* WebCrypto's getRandomValues (also the webcrypto object's): integer
   * typed arrays, filled in place and returned. */
  type RandomValuesArray =
    | Int8Array
    | Uint8Array
    | Uint8ClampedArray
    | Int16Array
    | Uint16Array
    | Int32Array
    | Uint32Array
    | BigInt64Array
    | BigUint64Array;
  export function getRandomValues<T extends RandomValuesArray>(typedArray: T): T;
  /* The WebCrypto global's object and its SubtleCrypto. */
  export const webcrypto: Crypto;
  /* The WebCrypto type names under the spelling @types/node gives them
   * (`webcrypto.CryptoKey`, `webcrypto.AesKeyAlgorithm`): each is the
   * global interface of the same name, so a program typed either way
   * names the same type. */
  export namespace webcrypto {
    type Algorithm = globalThis.Algorithm;
    type AlgorithmIdentifier = globalThis.AlgorithmIdentifier;
    type HashAlgorithmIdentifier = globalThis.HashAlgorithmIdentifier;
    type KeyUsage = globalThis.KeyUsage;
    type KeyType = globalThis.KeyType;
    type KeyFormat = globalThis.KeyFormat;
    type KeyAlgorithm = globalThis.KeyAlgorithm;
    type AesKeyAlgorithm = globalThis.AesKeyAlgorithm;
    type HmacKeyAlgorithm = globalThis.HmacKeyAlgorithm;
    type EcKeyAlgorithm = globalThis.EcKeyAlgorithm;
    type RsaHashedKeyAlgorithm = globalThis.RsaHashedKeyAlgorithm;
    type HmacImportParams = globalThis.HmacImportParams;
    type HmacKeyGenParams = globalThis.HmacKeyGenParams;
    type AesKeyGenParams = globalThis.AesKeyGenParams;
    type AesGcmParams = globalThis.AesGcmParams;
    type AesCbcParams = globalThis.AesCbcParams;
    type AesCtrParams = globalThis.AesCtrParams;
    type AesDerivedKeyParams = globalThis.AesDerivedKeyParams;
    type Pbkdf2Params = globalThis.Pbkdf2Params;
    type HkdfParams = globalThis.HkdfParams;
    type EcKeyGenParams = globalThis.EcKeyGenParams;
    type EcKeyImportParams = globalThis.EcKeyImportParams;
    type EcdsaParams = globalThis.EcdsaParams;
    type RsaHashedKeyGenParams = globalThis.RsaHashedKeyGenParams;
    type RsaHashedImportParams = globalThis.RsaHashedImportParams;
    type RsaPssParams = globalThis.RsaPssParams;
    type Argon2Params = globalThis.Argon2Params;
    type CShakeParams = globalThis.CShakeParams;
    type ContextParams = globalThis.ContextParams;
    type EcdhKeyDeriveParams = globalThis.EcdhKeyDeriveParams;
    type KangarooTwelveParams = globalThis.KangarooTwelveParams;
    type KmacImportParams = globalThis.KmacImportParams;
    type KmacKeyAlgorithm = globalThis.KmacKeyAlgorithm;
    type KmacKeyGenParams = globalThis.KmacKeyGenParams;
    type KmacParams = globalThis.KmacParams;
    type RsaOaepParams = globalThis.RsaOaepParams;
    type TurboShakeParams = globalThis.TurboShakeParams;
    type JsonWebKey = globalThis.JsonWebKey;
    type CryptoKey = globalThis.CryptoKey;
    type CryptoKeyPair = globalThis.CryptoKeyPair;
    type EncapsulatedBits = globalThis.EncapsulatedBits;
    type EncapsulatedKey = globalThis.EncapsulatedKey;
    type MlKemParams = globalThis.MlKemParams;
    type SubtleCrypto = globalThis.SubtleCrypto;
    type Crypto = globalThis.Crypto;
    type BufferSource = globalThis.BufferSource;
  }
  export const subtle: SubtleCrypto;
  export function randomFillSync<T extends ScriptcBufferView | ArrayBufferLike>(
    buffer: T,
    offset?: number,
    size?: number,
  ): T;
  export function randomFill<T extends ScriptcBufferView | ArrayBufferLike>(
    buffer: T,
    callback: (err: Error | null, buf: T) => void,
  ): void;
  export function randomFill<T extends ScriptcBufferView | ArrayBufferLike>(
    buffer: T,
    offset: number,
    callback: (err: Error | null, buf: T) => void,
  ): void;
  export function randomFill<T extends ScriptcBufferView | ArrayBufferLike>(
    buffer: T,
    offset: number,
    size: number,
    callback: (err: Error | null, buf: T) => void,
  ): void;
  export function randomInt(max: number): number;
  export function randomInt(min: number, max: number): number;
  export function randomInt(
    max: number,
    callback: (err: Error | null, value: number) => void,
  ): void;
  export function randomInt(
    min: number,
    max: number,
    callback: (err: Error | null, value: number) => void,
  ): void;
  export function pbkdf2Sync(
    password: string | Uint8Array,
    salt: string | Uint8Array,
    iterations: number,
    keylen: number,
    digest: string,
  ): Buffer;
  export function pbkdf2(
    password: string | Uint8Array,
    salt: string | Uint8Array,
    iterations: number,
    keylen: number,
    digest: string,
    callback: (error: Error | null, derivedKey: Buffer) => void,
  ): void;
  export function randomBytes(
    size: number,
    callback: (error: Error | null, buffer: Buffer) => void,
  ): void;
  export type BinaryLike = string | ArrayBuffer | ScriptcBufferView;
  /* Cipheriv/Decipheriv: aes-128/192/256 in cbc, ctr, gcm, ccm, ecb, cfb,
   * cfb8, cfb1, and ofb modes and their key wraps, des-ede3 and des-ede,
   * chacha20, and chacha20-poly1305. Both are Transforms: written chunks go
   * through update(), and the end pushes final(). */
  export type CipherCCMTypes = "aes-128-ccm" | "aes-192-ccm" | "aes-256-ccm";
  export type CipherGCMTypes = "aes-128-gcm" | "aes-192-gcm" | "aes-256-gcm";
  export type CipherChaCha20Poly1305Types = "chacha20-poly1305";
  export type CipherKey = BinaryLike | KeyObject;
  export interface CipherCCMOptions {
    authTagLength: number;
  }
  export interface CipherGCMOptions {
    authTagLength?: number;
  }
  export interface CipherChaCha20Poly1305Options {
    authTagLength?: number;
  }
  export interface Cipheriv extends Transform {
    update(data: string | ScriptcBufferView): Buffer;
    update(data: string, inputEncoding: BufferEncoding): Buffer;
    update(
      data: ScriptcBufferView,
      inputEncoding: undefined,
      outputEncoding: BufferEncoding,
    ): string;
    update(
      data: string,
      inputEncoding: BufferEncoding | undefined,
      outputEncoding: BufferEncoding,
    ): string;
    final(): Buffer;
    final(outputEncoding: BufferEncoding): string;
    setAutoPadding(autoPadding?: boolean): this;
  }
  export interface CipherCCM extends Cipheriv {
    setAAD(buffer: ScriptcBufferView, options: { plaintextLength: number }): this;
    getAuthTag(): Buffer;
  }
  export interface CipherGCM extends Cipheriv {
    setAAD(buffer: ScriptcBufferView, options?: { plaintextLength: number }): this;
    getAuthTag(): Buffer;
  }
  export interface CipherChaCha20Poly1305 extends Cipheriv {
    setAAD(buffer: ScriptcBufferView, options?: { plaintextLength: number }): this;
    getAuthTag(): Buffer;
  }
  export interface Decipheriv extends Transform {
    update(data: ScriptcBufferView): Buffer;
    update(data: string, inputEncoding: BufferEncoding): Buffer;
    update(
      data: ScriptcBufferView,
      inputEncoding: undefined,
      outputEncoding: BufferEncoding,
    ): string;
    update(
      data: string,
      inputEncoding: BufferEncoding | undefined,
      outputEncoding: BufferEncoding,
    ): string;
    final(): Buffer;
    final(outputEncoding: BufferEncoding): string;
    setAutoPadding(autoPadding?: boolean): this;
  }
  export interface DecipherCCM extends Decipheriv {
    setAuthTag(buffer: ScriptcBufferView): this;
    setAAD(buffer: ScriptcBufferView, options: { plaintextLength: number }): this;
  }
  export interface DecipherGCM extends Decipheriv {
    setAuthTag(buffer: ScriptcBufferView): this;
    setAAD(buffer: ScriptcBufferView, options?: { plaintextLength: number }): this;
  }
  export interface DecipherChaCha20Poly1305 extends Decipheriv {
    setAuthTag(buffer: ScriptcBufferView): this;
    setAAD(buffer: ScriptcBufferView, options?: { plaintextLength: number }): this;
  }
  export function createCipheriv(
    algorithm: CipherCCMTypes,
    key: CipherKey,
    iv: BinaryLike,
    options: CipherCCMOptions,
  ): CipherCCM;
  export function createCipheriv(
    algorithm: CipherGCMTypes,
    key: CipherKey,
    iv: BinaryLike,
    options?: CipherGCMOptions,
  ): CipherGCM;
  export function createCipheriv(
    algorithm: CipherChaCha20Poly1305Types,
    key: CipherKey,
    iv: BinaryLike,
    options?: CipherChaCha20Poly1305Options,
  ): CipherChaCha20Poly1305;
  export function createCipheriv(
    algorithm: string,
    key: CipherKey,
    iv: BinaryLike | null,
    options?: { authTagLength?: number },
  ): Cipheriv;
  export function createDecipheriv(
    algorithm: CipherCCMTypes,
    key: CipherKey,
    iv: BinaryLike,
    options: CipherCCMOptions,
  ): DecipherCCM;
  export function createDecipheriv(
    algorithm: CipherGCMTypes,
    key: CipherKey,
    iv: BinaryLike,
    options?: CipherGCMOptions,
  ): DecipherGCM;
  export function createDecipheriv(
    algorithm: CipherChaCha20Poly1305Types,
    key: CipherKey,
    iv: BinaryLike,
    options?: CipherChaCha20Poly1305Options,
  ): DecipherChaCha20Poly1305;
  export function createDecipheriv(
    algorithm: string,
    key: CipherKey,
    iv: BinaryLike | null,
    options?: { authTagLength?: number },
  ): Decipheriv;
  export type ECDHKeyFormat = "compressed" | "uncompressed" | "hybrid";
  /* Node answers every key result through its internal encode(): a falsy
   * encoding and the string "buffer" answer the bytes themselves, and any
   * other encoding answers buffer.toString(encoding). Each encoding-taking
   * member therefore has a Buffer form for null, undefined, "" and
   * "buffer", a string form for the spellings in Encoding, and a
   * `Buffer | string` form for an encoding whose type is not known to be
   * one of those (a union, or the encoding a variable holds).
   * @types/node declares fewer forms, and declares computeSecret's view
   * form with an output encoding where Node reads the second argument as
   * the key's input encoding. */
  export class ECDH {
    private constructor();
    static convertKey(
      key: BinaryLike,
      curve: string,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: Encoding | "" | "buffer" | null,
      format?: ECDHKeyFormat,
    ): Buffer | string;
    generateKeys(): Buffer;
    generateKeys(encoding: Encoding, format?: ECDHKeyFormat): string;
    generateKeys(encoding: null | undefined | "" | "buffer", format?: ECDHKeyFormat): Buffer;
    generateKeys(
      encoding?: Encoding | "" | "buffer" | null,
      format?: ECDHKeyFormat,
    ): Buffer | string;
    /* computeSecret(key, inputEncoding, outputEncoding): a string key is
     * read through inputEncoding (undefined, null and "" read utf8) and a
     * view key ignores it, so a two-argument call answers a Buffer for
     * either. */
    computeSecret(otherPublicKey: ScriptcBufferView): Buffer;
    computeSecret(otherPublicKey: string): Buffer;
    computeSecret(otherPublicKey: string, inputEncoding: Encoding | ""): Buffer;
    computeSecret(
      otherPublicKey: ScriptcBufferView,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: null,
    ): Buffer;
    computeSecret(
      otherPublicKey: ScriptcBufferView,
      inputEncoding: Encoding | "" | null | undefined,
      outputEncoding: Encoding,
    ): string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding: Encoding | "" | null | undefined,
      outputEncoding: Encoding,
    ): string;
    computeSecret(
      otherPublicKey: ScriptcBufferView,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: Encoding | "" | "buffer" | null,
    ): Buffer | string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: Encoding | "" | "buffer" | null,
    ): Buffer | string;
    getPrivateKey(): Buffer;
    getPrivateKey(encoding: Encoding): string;
    getPrivateKey(encoding: null | undefined | "" | "buffer"): Buffer;
    getPrivateKey(encoding?: Encoding | "" | "buffer" | null): Buffer | string;
    getPublicKey(encoding?: null | "" | "buffer", format?: ECDHKeyFormat): Buffer;
    getPublicKey(encoding: Encoding, format?: ECDHKeyFormat): string;
    getPublicKey(
      encoding?: Encoding | "" | "buffer" | null,
      format?: ECDHKeyFormat,
    ): Buffer | string;
    setPrivateKey(privateKey: ScriptcBufferView): void;
    setPrivateKey(privateKey: string, encoding?: Encoding | "" | null): void;
  }
  export function createECDH(curveName: string): ECDH;
  /* The same encode() reading as ECDH above; DiffieHellmanGroup is this
   * class without the key setters. */
  export class DiffieHellman {
    private constructor();
    generateKeys(): Buffer;
    generateKeys(encoding: Encoding): string;
    generateKeys(encoding: null | undefined | "" | "buffer"): Buffer;
    generateKeys(encoding?: Encoding | "" | "buffer" | null): Buffer | string;
    computeSecret(otherPublicKey: ScriptcBufferView): Buffer;
    computeSecret(otherPublicKey: string): Buffer;
    computeSecret(
      otherPublicKey: string,
      inputEncoding: Encoding | "",
      outputEncoding?: null,
    ): Buffer;
    computeSecret(
      otherPublicKey: ScriptcBufferView,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: null,
    ): Buffer;
    computeSecret(
      otherPublicKey: ScriptcBufferView,
      inputEncoding: Encoding | "" | null | undefined,
      outputEncoding: Encoding,
    ): string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding: Encoding | "" | null | undefined,
      outputEncoding: Encoding,
    ): string;
    computeSecret(
      otherPublicKey: ScriptcBufferView,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: Encoding | "" | "buffer" | null,
    ): Buffer | string;
    computeSecret(
      otherPublicKey: string,
      inputEncoding?: Encoding | "" | null,
      outputEncoding?: Encoding | "" | "buffer" | null,
    ): Buffer | string;
    getPrime(): Buffer;
    getPrime(encoding: Encoding): string;
    getPrime(encoding: null | undefined | "" | "buffer"): Buffer;
    getPrime(encoding?: Encoding | "" | "buffer" | null): Buffer | string;
    getGenerator(): Buffer;
    getGenerator(encoding: Encoding): string;
    getGenerator(encoding: null | undefined | "" | "buffer"): Buffer;
    getGenerator(encoding?: Encoding | "" | "buffer" | null): Buffer | string;
    getPublicKey(): Buffer;
    getPublicKey(encoding: Encoding): string;
    getPublicKey(encoding: null | undefined | "" | "buffer"): Buffer;
    getPublicKey(encoding?: Encoding | "" | "buffer" | null): Buffer | string;
    getPrivateKey(): Buffer;
    getPrivateKey(encoding: Encoding): string;
    getPrivateKey(encoding: null | undefined | "" | "buffer"): Buffer;
    getPrivateKey(encoding?: Encoding | "" | "buffer" | null): Buffer | string;
    setPublicKey(publicKey: ScriptcBufferView): void;
    setPublicKey(publicKey: string, encoding?: Encoding | "" | null): void;
    setPrivateKey(privateKey: ScriptcBufferView): void;
    setPrivateKey(privateKey: string, encoding?: Encoding | "" | null): void;
    verifyError: number;
  }
  export type DiffieHellmanGroup = Omit<DiffieHellman, "setPublicKey" | "setPrivateKey">;
  export function createDiffieHellman(primeLength: number, generator?: number): DiffieHellman;
  export function createDiffieHellman(
    prime: ArrayBuffer | ScriptcBufferView,
    generator?: number | ArrayBuffer | ScriptcBufferView,
  ): DiffieHellman;
  export function createDiffieHellman(
    prime: ArrayBuffer | ScriptcBufferView,
    generator: string,
    generatorEncoding: BinaryToTextEncoding,
  ): DiffieHellman;
  export function createDiffieHellman(
    prime: string,
    primeEncoding: BinaryToTextEncoding,
    generator?: number | ArrayBuffer | ScriptcBufferView,
  ): DiffieHellman;
  export function createDiffieHellman(
    prime: string,
    primeEncoding: BinaryToTextEncoding,
    generator: string,
    generatorEncoding: BinaryToTextEncoding,
  ): DiffieHellman;
  export function getDiffieHellman(groupName: string): DiffieHellmanGroup;
  export function createDiffieHellmanGroup(name: string): DiffieHellmanGroup;
  export type LargeNumberLike = ScriptcBufferView | SharedArrayBuffer | ArrayBuffer | bigint;
  export interface GeneratePrimeOptions {
    add?: LargeNumberLike | undefined;
    rem?: LargeNumberLike | undefined;
    safe?: boolean | undefined;
    bigint?: boolean | undefined;
  }
  export interface GeneratePrimeOptionsBigInt extends GeneratePrimeOptions {
    bigint: true;
  }
  export interface GeneratePrimeOptionsArrayBuffer extends GeneratePrimeOptions {
    bigint?: false | undefined;
  }
  export function generatePrime(
    size: number,
    callback: (err: Error | null, prime: ArrayBuffer) => void,
  ): void;
  export function generatePrime(
    size: number,
    options: GeneratePrimeOptionsBigInt,
    callback: (err: Error | null, prime: bigint) => void,
  ): void;
  export function generatePrime(
    size: number,
    options: GeneratePrimeOptionsArrayBuffer,
    callback: (err: Error | null, prime: ArrayBuffer) => void,
  ): void;
  export function generatePrime(
    size: number,
    options: GeneratePrimeOptions,
    callback: (err: Error | null, prime: ArrayBuffer | bigint) => void,
  ): void;
  export function generatePrimeSync(size: number): ArrayBuffer;
  export function generatePrimeSync(size: number, options: GeneratePrimeOptionsBigInt): bigint;
  export function generatePrimeSync(
    size: number,
    options: GeneratePrimeOptionsArrayBuffer,
  ): ArrayBuffer;
  export function generatePrimeSync(
    size: number,
    options: GeneratePrimeOptions,
  ): ArrayBuffer | bigint;
  export interface CheckPrimeOptions {
    checks?: number | undefined;
  }
  export function checkPrime(
    value: LargeNumberLike,
    callback: (err: Error | null, result: boolean) => void,
  ): void;
  export function checkPrime(
    value: LargeNumberLike,
    options: CheckPrimeOptions,
    callback: (err: Error | null, result: boolean) => void,
  ): void;
  export function checkPrimeSync(candidate: LargeNumberLike, options?: CheckPrimeOptions): boolean;
  export interface ScryptOptions {
    N?: number;
    r?: number;
    p?: number;
    cost?: number;
    blockSize?: number;
    parallelization?: number;
    maxmem?: number;
  }
  export function scryptSync(
    password: BinaryLike,
    salt: BinaryLike,
    keylen: number,
    options?: ScryptOptions,
  ): Buffer;
  export function scrypt(
    password: BinaryLike,
    salt: BinaryLike,
    keylen: number,
    callback: (error: Error | null, derivedKey: Buffer) => void,
  ): void;
  export function scrypt(
    password: BinaryLike,
    salt: BinaryLike,
    keylen: number,
    options: ScryptOptions,
    callback: (error: Error | null, derivedKey: Buffer) => void,
  ): void;
  export function hkdfSync(
    digest: string,
    ikm: BinaryLike | KeyObject,
    salt: BinaryLike,
    info: BinaryLike,
    keylen: number,
  ): ArrayBuffer;
  export function hkdf(
    digest: string,
    ikm: BinaryLike | KeyObject,
    salt: BinaryLike,
    info: BinaryLike,
    keylen: number,
    callback: (error: Error | null, derivedKey: ArrayBuffer) => void,
  ): void;
  /* The lowered X509Certificate surface is the data-record slice: the
   * fields below, all computed at construction (raw decodes the input,
   * and the others read raw). validFrom/validTo are Node's
   * ASN1_TIME_print strings ("Jul  1 00:00:00 2026 GMT"). Unparseable
   * input throws Node's ERR_OSSL_PEM_NO_START_LINE Error. */
  export class X509Certificate {
    constructor(buffer: Uint8Array | string);
    readonly ca: boolean;
    readonly fingerprint: string;
    readonly fingerprint256: string;
    readonly fingerprint512: string;
    readonly subject: string;
    readonly subjectAltName: string | undefined;
    readonly infoAccess: string | undefined;
    /* undefined when the certificate carries no extended key usage
     * extension (Node answers undefined there, though @types/node declares
     * the member non-optional). */
    readonly keyUsage: string[] | undefined;
    readonly issuer: string;
    /* the issuer certificate Node's TLS layer attaches to a peer's
     * certificate; undefined for a certificate the program built from PEM
     * or DER, and for one a socket handed over (scriptc's certificates
     * carry no issuer chain) */
    readonly issuerCertificate: X509Certificate | undefined;
    readonly raw: Buffer;
    readonly serialNumber: string;
    readonly signatureAlgorithm: string | undefined;
    readonly signatureAlgorithmOid: string;
    readonly validFrom: string;
    readonly validFromDate: Date;
    readonly validTo: string;
    readonly validToDate: Date;
    /* the certificate's public key; every read answers the same KeyObject */
    readonly publicKey: KeyObject;
    verify(publicKey: KeyObject): boolean;
    checkPrivateKey(privateKey: KeyObject): boolean;
    checkIssued(otherCert: X509Certificate): boolean;
    checkHost(name: string, options?: X509CheckOptions): string | undefined;
    checkEmail(email: string, options?: X509CheckOptions): string | undefined;
    checkIP(ip: string): string | undefined;
    toLegacyObject(): import("tls").PeerCertificate;
    /* The certificate's PEM encoding; toJSON answers the same string. */
    toString(): string;
    toJSON(): string;
  }
  export interface X509CheckOptions {
    subject?: "always" | "default" | "never";
    wildcards?: boolean;
    partialWildcards?: boolean;
    multiLabelWildcards?: boolean;
    singleLabelSubdomains?: boolean;
  }
  /* The SPKAC class. Node's instance carries no state — every method reads
   * its argument — so the class lowers to the empty record; the methods
   * take the base64 SPKAC text (a string decodes with the optional
   * encoding as Buffer.from does, views and ArrayBuffers are their bytes)
   * and answer Node's Buffer, or an empty Buffer for input no SPKAC
   * decoder accepts (Node answers an empty string there). */
  export class Certificate {
    static exportChallenge(spkac: BinaryLike, encoding?: string): Buffer;
    static exportPublicKey(spkac: BinaryLike, encoding?: string): Buffer;
    static verifySpkac(spkac: BinaryLike): boolean;
    exportChallenge(spkac: BinaryLike, encoding?: string): Buffer;
    exportPublicKey(spkac: BinaryLike, encoding?: string): Buffer;
    verifySpkac(spkac: BinaryLike): boolean;
  }
  /* The crypto introspection statics: getFips() answers 0 (a compiled
   * binary is never a FIPS build), the three name lists bake as fresh
   * string[] literals of Node v24 answers, and constants (below) bakes
   * per member like http2.constants. */
  export function getFips(): 1 | 0;
  /* Deprecated alias of getFips() (Node answers the number 0 here); each
   * process reports DEP0093 once, on the first read. The exports object
   * owns it as a getter, so only require() and a default import see it. */
  export const fips: 0 | 1;
  /* OpenSSL 3 registers only the "dynamic" engine in a compiled binary:
   * that id is accepted, and every other id is Node's
   * ERR_CRYPTO_ENGINE_UNKNOWN. `flags` is Node's method mask. */
  export function setEngine(engine: string, flags?: number): void;
  export function getCiphers(): string[];
  export type CipherMode =
    | "cbc"
    | "ccm"
    | "cfb"
    | "ctr"
    | "ecb"
    | "gcm"
    | "ocb"
    | "ofb"
    | "stream"
    | "wrap"
    | "xts";
  export interface CipherInfoOptions {
    keyLength?: number | undefined;
    ivLength?: number | undefined;
  }
  export interface CipherInfo {
    name: string;
    nid: number;
    blockSize?: number | undefined;
    ivLength?: number | undefined;
    keyLength: number;
    mode: CipherMode;
  }
  export function getCipherInfo(
    nameOrNid: string | number,
    options?: CipherInfoOptions,
  ): CipherInfo | undefined;
  export function getHashes(): string[];
  export function getCurves(): string[];
  export function getMacs(): string[];
  /* Node v24 crypto.constants, literal-typed (the Http2Constants
   * stance). Every ACCESS bakes as its literal at lowering; a program
   * that reads the object whole gets the module's singleton record,
   * built from the same table. */
  export interface CryptoConstants {
    readonly OPENSSL_VERSION_NUMBER: 810549392;
    readonly SSL_OP_ALL: 2147485776;
    readonly SSL_OP_ALLOW_NO_DHE_KEX: 1024;
    readonly SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION: 262144;
    readonly SSL_OP_CIPHER_SERVER_PREFERENCE: 4194304;
    readonly SSL_OP_CISCO_ANYCONNECT: 32768;
    readonly SSL_OP_COOKIE_EXCHANGE: 8192;
    readonly SSL_OP_CRYPTOPRO_TLSEXT_BUG: 2147483648;
    readonly SSL_OP_DONT_INSERT_EMPTY_FRAGMENTS: 2048;
    readonly SSL_OP_LEGACY_SERVER_CONNECT: 4;
    readonly SSL_OP_NO_COMPRESSION: 131072;
    readonly SSL_OP_NO_ENCRYPT_THEN_MAC: 524288;
    readonly SSL_OP_NO_QUERY_MTU: 4096;
    readonly SSL_OP_NO_RENEGOTIATION: 1073741824;
    readonly SSL_OP_NO_SESSION_RESUMPTION_ON_RENEGOTIATION: 65536;
    readonly SSL_OP_NO_SSLv2: 0;
    readonly SSL_OP_NO_SSLv3: 33554432;
    readonly SSL_OP_NO_TICKET: 16384;
    readonly SSL_OP_NO_TLSv1: 67108864;
    readonly SSL_OP_NO_TLSv1_1: 268435456;
    readonly SSL_OP_NO_TLSv1_2: 134217728;
    readonly SSL_OP_NO_TLSv1_3: 536870912;
    readonly SSL_OP_PRIORITIZE_CHACHA: 2097152;
    readonly SSL_OP_TLS_ROLLBACK_BUG: 8388608;
    readonly ENGINE_METHOD_RSA: 1;
    readonly ENGINE_METHOD_DSA: 2;
    readonly ENGINE_METHOD_DH: 4;
    readonly ENGINE_METHOD_RAND: 8;
    readonly ENGINE_METHOD_EC: 2048;
    readonly ENGINE_METHOD_CIPHERS: 64;
    readonly ENGINE_METHOD_DIGESTS: 128;
    readonly ENGINE_METHOD_PKEY_METHS: 512;
    readonly ENGINE_METHOD_PKEY_ASN1_METHS: 1024;
    readonly ENGINE_METHOD_ALL: 65535;
    readonly ENGINE_METHOD_NONE: 0;
    readonly DH_CHECK_P_NOT_SAFE_PRIME: 2;
    readonly DH_CHECK_P_NOT_PRIME: 1;
    readonly DH_UNABLE_TO_CHECK_GENERATOR: 4;
    readonly DH_NOT_SUITABLE_GENERATOR: 8;
    readonly RSA_PKCS1_PADDING: 1;
    readonly RSA_SSLV23_PADDING: 2;
    readonly RSA_NO_PADDING: 3;
    readonly RSA_PKCS1_OAEP_PADDING: 4;
    readonly RSA_X931_PADDING: 5;
    readonly RSA_PKCS1_PSS_PADDING: 6;
    readonly RSA_PSS_SALTLEN_DIGEST: -1;
    readonly RSA_PSS_SALTLEN_MAX_SIGN: -2;
    readonly RSA_PSS_SALTLEN_AUTO: -2;
    readonly defaultCoreCipherList: "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA";
    readonly TLS1_VERSION: 769;
    readonly TLS1_1_VERSION: 770;
    readonly TLS1_2_VERSION: 771;
    readonly TLS1_3_VERSION: 772;
    readonly POINT_CONVERSION_COMPRESSED: 2;
    readonly POINT_CONVERSION_UNCOMPRESSED: 4;
    readonly POINT_CONVERSION_HYBRID: 6;
    readonly defaultCipherList: "TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-AES256-GCM-SHA384:DHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:DHE-RSA-AES128-SHA256:ECDHE-RSA-AES256-SHA384:DHE-RSA-AES256-SHA384:ECDHE-RSA-AES256-SHA256:DHE-RSA-AES256-SHA256:HIGH:!aNULL:!eNULL:!EXPORT:!DES:!RC4:!MD5:!PSK:!SRP:!CAMELLIA";
  }
  export const constants: CryptoConstants;
}

declare module "node:crypto" {
  export * from "crypto";
}
