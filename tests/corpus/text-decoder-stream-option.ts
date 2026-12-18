// TextDecoder.decode's `stream` option from an object literal is a static
// ToBoolean (only the conversion waits for the call), so splitting a
// multibyte character across two decodes stays in the static tier. A
// non-literal option object still reads at run time.
const decoder = new TextDecoder()
const euro = new Uint8Array([0xe2, 0x82, 0xac])
console.log("split", JSON.stringify(decoder.decode(euro.subarray(0, 2), { stream: true })))
console.log("rest", JSON.stringify(decoder.decode(euro.subarray(2), { stream: true })))
console.log("final", JSON.stringify(decoder.decode(new Uint8Array(), { stream: false })))

const options: { stream?: boolean } = { stream: true }
console.log("dynamic option", JSON.stringify(decoder.decode(euro.subarray(0, 2), options)))
console.log("true/false", JSON.stringify(decoder.decode(euro, { stream: false })))
