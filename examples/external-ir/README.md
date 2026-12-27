# External IR: a toy language

A producer for another language emits scriptc IR and gets a native binary. This example is a small producer for a toy language with four programs: arithmetic, a counted loop, string concatenation, and a struct.

```console
$ node --import tsx examples/external-ir/build.ts
arithmetic	examples/external-ir/out/arithmetic
loop	        examples/external-ir/out/loop
strings	        examples/external-ir/out/strings
struct	        examples/external-ir/out/struct
$ ./examples/external-ir/out/arithmetic
7
```

`producer.ts` is the producer: it lowers the toy programs to `IrModule` values and uses only the public IR types. `build.ts` wraps each module in an envelope, states the capabilities the module uses, and calls `buildFromIr` from `@scriptc/experimental/ir`. The compiler validates the module before any code was generated, then links the binary.

A refusal has one shape. The result is `{ ok: false, diagnostics }`, and each diagnostic carries the format's code (`SC3010`–`SC3014`), the rule that failed, the JSON path when the failure has one, and the IR source location when the node carries one. Nothing is thrown and no artifact is written.

```ts
const result = await buildFromIr(text, { outPath: "out/program" });
if (!result.ok) {
  for (const d of result.diagnostics)
    console.error(`${d.code}: ${d.message}${d.irPath ? ` (at ${d.irPath})` : ""}`);
}
```

The same entry is on the command line:

```console
$ scriptc build-ir envelope.json -o out/program
$ scriptc build-ir envelope.json --emit=obj -o out/program.o
```

The format is documented in [IR Input Format](../../docs/content/docs/ir-format.mdx). This example is type-checked in CI, but it is not built in CI: producing a binary needs this host's native toolchain.
