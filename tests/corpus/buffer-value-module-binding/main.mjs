// The portable Buffer fallback a runtime installs when the host has none:
// the constructor reaches this module as an exported mutable value, so the
// importer's reads and static calls go through checked-dynamic storage
// instead of a runtime SC2020 fence (#5704).
import { BufferRuntime } from './buffer-runtime.mjs'

console.log(BufferRuntime.from('aGk=', 'base64').toString('utf8'))
console.log(BufferRuntime.isBuffer(Buffer.from('x')))
console.log(BufferRuntime.isBuffer(new Uint8Array(0)))
console.log(BufferRuntime.concat([Buffer.from('a'), Buffer.from('b')]).toString('utf8'))
