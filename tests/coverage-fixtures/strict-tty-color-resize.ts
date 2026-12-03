// getColorDepth/hasColors and 'resize' listeners on process stream values
// compile to the static tier under --strict.
const out = process.stdout
const err = process.stderr

export function depth(): number { return out.getColorDepth() }
export function colors(): boolean { return out.hasColors(16) }
export function depthEnv(): number { return out.getColorDepth({ TERM: "xterm-256color" }) }
export function colorsEnv(): boolean { return out.hasColors(256, { TERM: "xterm-256color" }) }
export function optionalDepth(): number | undefined { return out.getColorDepth?.() }
export function optionalColors(): boolean | undefined { return err.hasColors?.() }
export function resize(): void { out.on("resize", () => {}) }
export function resizeOnce(): void { err.once("resize", () => {}) }

depth()
colors()
depthEnv()
colorsEnv()
optionalDepth()
optionalColors()
resize()
resizeOnce()
