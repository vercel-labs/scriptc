// Static-tier stdio aliases: geometry, the read side, raw mode, string and
// byte writes compile with no dynamic operation under --strict.
const output = process.stdout
const input = process.stdin

export function cols(): number { return output.columns || 80 }
export function rows(): number { return output.rows || 24 }
export function raw(): void {
  if (input.isTTY) input.setRawMode(false)
}
export function setRaw(): void { input.setRawMode(false) }
export function pause(): void { input.pause() }
export function resume(): void { input.resume() }
export function paused(): boolean { return input.isPaused() }
export function buffered(): number { return input.readableLength }
export function readOne(): Uint8Array | null { return input.read() }
export function enc(): void { input.setEncoding("utf8") }
export function data(): void { input.on("data", (chunk: Uint8Array) => { void chunk }) }
export function end(): void { input.on("end", () => {}) }
export function wrb(chunk: Uint8Array | string): boolean { return output.write(chunk) }
export function fd(): number { return input.fd }

cols()
rows()
raw()
setRaw()
pause()
resume()
paused()
buffered()
readOne()
enc()
data()
end()
wrb(new Uint8Array())
fd()
