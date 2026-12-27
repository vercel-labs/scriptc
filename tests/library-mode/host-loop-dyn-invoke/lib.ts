// The checked-dynamic invoke unit without any dynamic promise, combined with
// the mutable-buffer surface: selecting both must still leave the sanitized
// host-loop archive linkable.
export function define(): void {
  const buffer = new ArrayBuffer(8, { maxByteLength: 16 });
  const target: any = {};
  Object.defineProperty(target, "x", { value: 1 });
  buffer.resize(8);
}
