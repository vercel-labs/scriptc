// A regex result's non-participating capture groups are a fact about that
// match array, not about every array of its element type. The unrelated
// module's regex use must not widen this forEach over a plain string[] into
// an optional value: that used to widen the NoThrow callee's parameter and
// fail the build.
import type { NoThrow } from "@scriptc/types"
import { scanKeys } from "./scan.ts"

function widthOf(text: string): NoThrow<number> {
  return text.length
}

function truncate(text: string, columns: number): string {
  return widthOf(text) <= columns ? text : ""
}

const state = { keys: [] as string[] }
state.keys.push("alpha", "beta", "gamma")
const recent = state.keys.slice(-3)
recent.forEach((name, index) => {
  console.log(index, truncate(name, 3))
})
console.log(scanKeys(["name:alpha", "name:beta"]).join(","))
