const { digest } = globalThis?.crypto?.subtle ?? ({} as { digest?: unknown });
console.log("digest", typeof digest);
console.log("direct", typeof globalThis?.crypto);
console.log("uuid", typeof globalThis?.crypto?.randomUUID);
console.log("process", typeof process?.env);
