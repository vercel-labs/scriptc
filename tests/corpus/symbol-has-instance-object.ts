// `instanceof` reads the right-hand side's Symbol.hasInstance before it
// requires a callable: a class's static hook and a plain object's hook both
// answer, and a hook that throws propagates its own error.
class Even {
  static [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === "number" && value % 2 === 0;
  }
}
const two: any = 2;
const three: any = 3;
console.log(two instanceof Even, three instanceof Even);

const textHook = {
  [Symbol.hasInstance](value: any): boolean {
    return value === "yes";
  },
};
const yes: any = "yes";
const no: any = "no";
console.log(yes instanceof (textHook as any), no instanceof (textHook as any));

const throwing = {
  [Symbol.hasInstance](): boolean {
    throw new RangeError("hook failed");
  },
};
try {
  (1 as any) instanceof (throwing as any);
} catch (error) {
  console.log((error as Error).name, (error as Error).message);
}
console.log(({} as any) instanceof (textHook as any));
