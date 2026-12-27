/* The x86 default NaN 0xfff8000000000000 that `inf - inf`, `0 / 0` and
 * `inf * 0` make is below the jsval double limit 0xfff9000000000000, which is
 * the undefined word, so untyped arithmetic skips canonicalization without
 * ever storing undefined. Operands come from Math.random so the compiler
 * cannot fold the results into a canonical NaN. */
function report(label: string, value: any): void {
  console.log(
    label,
    typeof value,
    value === undefined,
    Number.isNaN(value as number),
    value !== value,
  );
}

const seed: any = Math.trunc(Math.random() * 1000) + 2;
const zero: any = seed - seed;
const inf: any = seed / zero;
const negInf: any = zero - inf;
const nan: any = zero / zero;

report("inf - inf", inf - inf);
report("0 / 0", zero / zero);
report("inf * 0", inf * zero);
report("inf / inf", inf / inf);
report("inf + -inf", inf + negInf);
report("1 % 0", seed % zero);
report("(-1) ** 0.5", (zero - seed) ** (zero + 0.5));
report("NaN + 1", nan + seed);
report("NaN * 2", nan * 2);
report("NaN - 2", nan - seed);
report("finite + 1", seed + 1);
report("finite / 2", seed / 2);
