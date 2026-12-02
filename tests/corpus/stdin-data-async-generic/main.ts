// An async stdin data listener inside a generic function: the listener's
// signature does not mention the type parameter, so both instantiations share
// one thunk (a duplicate function name used to fail the build).
function attach<T>(value: T): void {
  process.stdin.on("data", async (chunk: Uint8Array) => {
    await Promise.resolve();
    console.log("seen", value, chunk.length);
  });
}

attach(1);
attach("two");
