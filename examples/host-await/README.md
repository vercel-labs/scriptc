# Host-driven await prototype

This example compiles a TypeScript handler that awaits one host operation. It uses ordinary `async` and `await` on Node.js. The native build splits the same source into two ScriptC library exports. The Rust host owns each suspended frame and may resume requests in any order. The application resumes after the suspension point, so it evaluates each part of the function once.

The prototype admits one top-level `await` against the handler's string-to-string host operation. It supports string locals and a final return expression. Rejection and cancellation terminate the example request at the host boundary. A compiler implementation would resume rejection through the TypeScript control flow and run `finally` on cancellation according to its documented task contract.

## Run the example

From the repository root, install the workspace dependencies. Set `SCRIPTC` to the absolute path of a ScriptC executable and run the following commands with the Rust toolchain on `PATH`.

```sh
example=examples/host-await
build=$(mktemp -d)
node "$example/lower.mjs" "$example/handler.mts" "$build"
"$SCRIPTC" build --lib --profile "$build/profile.json" -o "$build/libhost_await.a"
SCRIPTC_EXAMPLE_ARCHIVE="$build/libhost_await.a" CARGO_TARGET_DIR="$build/cargo" \
  cargo build --locked --manifest-path "$example/Cargo.toml"
for scenario in success reject cancel; do
  node "$example/oracle.mjs" "$scenario" > "$build/node-$scenario"
  "$build/cargo/debug/scriptc-host-await-example" "$scenario" > "$build/native-$scenario"
  diff -u "$build/node-$scenario" "$build/native-$scenario"
done
```

## Proposed compiler integration

Make host suspension opt-in in a library profile. Declare host imports with their existing ABI types and let the compiler resolve the awaited symbol using normal module binding. Lower eligible `await` expressions using the compiler's coroutine machinery. Emit an opaque task with start, resume, and cancellation operations. The host supplies completion on the owning library instance after the native call returns. The profile should continue rejecting undeclared asynchronous surfaces and should report the original call site when a task cannot compile.

The serialized frames in this example demonstrate the lifecycle across the existing library ABI. A compiler-owned frame can store typed values, track liveness, and release values on every terminal path. The compiler integration needs tests for nested calls, rejection through `try` and `finally`, cancellation during a pending operation, duplicate completion, and isolation between library instances before adopting the ABI.
