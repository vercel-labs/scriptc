// An optional read off the global object is the plain read: the global
// object is never nullish, so the `?.` guard can never short-circuit.
// smithy's checksum modules spell WebCrypto exactly this way.
const { digest } = globalThis?.crypto?.subtle ?? ({} as { digest?: unknown });
console.log("digest", typeof digest);
console.log("direct", typeof globalThis?.crypto);
console.log("subtle", typeof globalThis?.crypto?.subtle);
console.log("identity", globalThis?.crypto === globalThis.crypto);
console.log("process", typeof globalThis?.process?.env);
console.log("env", typeof globalThis?.process?.env?.PATH);
console.log("plainEnv", typeof globalThis.process.env.PATH);
