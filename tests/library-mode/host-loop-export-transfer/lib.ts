// A host-loop export returns a Uint8Array and queues a microtask that moves
// its backing ArrayBuffer. The export-return checkpoint runs that microtask
// before the host reads the bytes, so the pointer the host receives must
// survive the transfer (a snapshot), not alias the moved storage.
export function leak(): Uint8Array {
  const buffer = new ArrayBuffer(8, { maxByteLength: 16 });
  const bytes = new Uint8Array(buffer);
  bytes[0] = 42;
  bytes[7] = 7;
  queueMicrotask(() => {
    // The object-model runtime build references scr_dyn_invoke.c; a
    // dynamic define selects that unit too, so the archive links.
    const target: any = {};
    Object.defineProperty(target, "x", { value: 1 });
    buffer.transfer();
  });
  return bytes;
}
