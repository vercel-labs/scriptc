// Built without strictNullChecks: its own tsc accepts a body that can
// complete without returning, and Node returns undefined when it does.
export function endsEarly(flag: boolean): string {
  if (flag) {
    return "x";
  }
}
