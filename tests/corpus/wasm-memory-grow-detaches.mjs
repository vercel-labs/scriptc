// A non-shared WebAssembly memory's growth detaches every ArrayBuffer it
// handed out: the old view reads length 0, the old buffer reports byteLength
// 0, and memory.buffer is a new buffer. The module exports one page of
// memory, a grow function (memory.grow 1) and an 8-bit load.
// The exports are fetched through computed keys so the program never names a
// mutable-buffer member: naming the WebAssembly global alone must arm the
// buffers registry.
const module = new WebAssembly.Module(Buffer.from('AGFzbQEAAAABCgJgAAF/YAF/AX8DAwIAAQUEAQEBAwcYAwZtZW1vcnkCAARncm93AAAEbG9hZAABChACBgBBAUAACwcAIAAtAAAL', 'base64'))
const instance = new WebAssembly.Instance(module)
const memory = instance.exports.memory
const grow = instance.exports[['gr', 'ow'].join('')]
const load = instance.exports[['loa', 'd'].join('')]
const old = new Uint8Array(memory.buffer)
const before = memory.buffer
console.log(old.byteLength, old.buffer === memory.buffer, before.byteLength)
console.log(grow())
console.log(old.byteLength, old.buffer === memory.buffer, memory.buffer.byteLength)
console.log(before.byteLength, memory.buffer === before)
console.log(before.detached, before.byteLength)
try {
  new Uint8Array(before)
  console.log("constructed")
} catch (e) {
  console.log(e.name, e.message)
}
const fresh = new Uint8Array(memory.buffer)
fresh.set(new Uint8Array([42]), 65536)
console.log(load(65536))
