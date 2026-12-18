// Unary plus is ToNumber while Number() converts: a class conversion that
// answers a BigInt throws Node's TypeError under unary plus and converts
// under Number(). Other primitive answers convert as before.
class Big {
  valueOf(): bigint {
    return 123n;
  }
}
class Hinted {
  [Symbol.toPrimitive](hint: string): bigint {
    return hint === "number" ? 45n : 0n;
  }
}
class Mixed {
  value: bigint | string;
  constructor(value: bigint | string) {
    this.value = value;
  }
  valueOf(): bigint | string {
    return this.value;
  }
}
console.log("Number:", Number(new Big()), Number(new Hinted()));
try {
  console.log(+new Big());
} catch (error) {
  console.log("plus bigint:", (error as Error).name, (error as Error).message);
}
try {
  console.log(+new Hinted());
} catch (error) {
  console.log("plus hinted:", (error as Error).name, (error as Error).message);
}
console.log("union Number:", Number(new Mixed(7n)), Number(new Mixed("2.5")));
try {
  console.log(+new Mixed(7n));
} catch (error) {
  console.log("union plus bigint:", (error as Error).name, (error as Error).message);
}
console.log("union plus string:", +new Mixed("2.5"));
