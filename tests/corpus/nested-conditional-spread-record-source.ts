// A nested conditional spread whose leaves are record-valued expressions
// (not fresh literals) stays one record source and copies through the field
// desugar. The enclosing record carries an fs.Stats instance, which a
// checked-dynamic fallback cannot validate, so this shape must keep the
// record-source path.
import { statSync, type Stats } from "node:fs";
interface Row {
  label: string;
  stat: Stats;
  note?: string;
}
function pick(mode: number, a: Row, b: Row, base: Stats): Row {
  return {
    label: "x",
    stat: base,
    ...(mode === 0 ? {} : mode === 1 ? a : b),
  };
}
const a: Row = { label: "a", stat: statSync("."), note: "left" };
const b: Row = { label: "b", stat: statSync("/"), note: "right" };
const base = statSync(".");
for (let mode = 0; mode <= 2; mode++) {
  const r = pick(mode, a, b, base);
  console.log(mode, r.label, r.note ?? "-", r.stat.size > 0, typeof r.stat.mtime);
}
