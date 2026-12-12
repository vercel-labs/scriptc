// A for-of over a holey array binds undefined for each hole; the value
// reaches typed callees and must observe undefined exactly as Node does.
export {}

function units(count: number): string {
  return `units=${count}`
}

function doubled(count: number): number {
  return count * 2
}

function present(count: number): boolean {
  return count !== undefined
}

const xs = [1]
xs[2] = 3
for (const x of xs) {
  console.log("value", x, units(x), doubled(x), present(x))
}
