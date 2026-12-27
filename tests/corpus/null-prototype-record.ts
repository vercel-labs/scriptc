function build(): Record<string, number> {
  const values = Object.create(null) as Record<string, number>;
  values.one = 1;
  values.two = 2;
  return values;
}

const made = build();
console.log(Object.getPrototypeOf(made) === null, made.one + made.two, "toString" in made);
const direct: Record<string, number> = Object.create(null);
direct.three = 3;
console.log(Object.getPrototypeOf(direct) === null, direct.three);
