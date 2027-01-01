// The portable fallback: the host's Buffer when there is one, a small
// object with the same statics otherwise. `globalThis.Buffer ??` is the
// arm pair the binding has to hold as a checked value.
const portableBuffer = {
  from(input, encoding) {
    return typeof input === 'string'
      ? new Uint8Array(Buffer.from(input, encoding ?? 'utf8'))
      : new Uint8Array(input)
  },
  concat(chunks) {
    return Buffer.concat(chunks)
  },
  isBuffer(value) {
    return value instanceof Uint8Array
  },
}

export let BufferRuntime = globalThis.Buffer ?? portableBuffer
