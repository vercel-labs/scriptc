// Node's ToString asks an object's own Symbol.toPrimitive first, with the
// "string" hint, before toString or valueOf. Templates, String() and a value
// held as unknown all run that protocol, and a non-primitive answer is the
// spec's TypeError.

function attempt(label: string, run: () => string): void {
  try {
    console.log(label, run());
  } catch (error) {
    console.log(label, "error", (error as Error).message);
  }
}

const words = {
  [Symbol.toPrimitive](hint: string): string {
    return `word:${hint}`;
  },
};

const number = {
  [Symbol.toPrimitive](hint: string): number {
    return hint === "string" ? 42 : 7;
  },
};

const objectAnswer = {
  [Symbol.toPrimitive](): object {
    return {};
  },
};

const plainSource = {
  toString() {
    return "plain";
  },
};
const plain: any = plainSource;

class Named {
  [Symbol.toPrimitive](hint: string): string {
    return `named:${hint}`;
  }
}

const asAny: any = words;

console.log(`template ${words}`);
console.log(String(number));
console.log(`dyn ${asAny}`);
console.log(`plain ${plain}`);
console.log(`class ${new Named()}`);
attempt("object answer", () => `${objectAnswer}`);
