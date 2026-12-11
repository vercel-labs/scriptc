export function split(bytes: Uint8Array, decoder: TextDecoder): string {
  return decoder.decode(bytes, { stream: true })
}
export function whole(bytes: Uint8Array, decoder: TextDecoder): string {
  return decoder.decode(bytes, { stream: false })
}
export function option(bytes: Uint8Array, decoder: TextDecoder): string {
  const options: { stream?: boolean } = { stream: true }
  return decoder.decode(bytes, options)
}
const decoder = new TextDecoder()
split(new Uint8Array([0xe2]), decoder)
whole(new Uint8Array([0xac]), decoder)
option(new Uint8Array(), decoder)
