// `instanceof` over a union whose arms include a compiled Date: the scalar
// date kind can never be an instance of a program class, so the class
// prototype test answers false for it and the other arms keep their tests.
class Stamp {
  value: number;
  constructor(value: number) { this.value = value; }
}
class Mark extends Stamp {
  label: string;
  constructor(value: number, label: string) { super(value); this.label = label; }
}
function kind(input: number | Date | Stamp | string): string {
  if (input instanceof Mark) return `mark:${input.label}`;
  if (input instanceof Stamp) return `stamp:${input.value}`;
  if (input instanceof Date) return `date:${input.getTime()}`;
  return `${typeof input}:${input}`;
}
const values: (number | Date | Stamp | string)[] = [new Mark(2, "m"), new Stamp(3), new Date(0), 9, "x"];
for (const value of values) console.log(kind(value));
