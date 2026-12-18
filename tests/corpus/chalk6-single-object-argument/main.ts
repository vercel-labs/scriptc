// A single object argument to a chalk 6 style runs through `'' + value`:
// ToPrimitive with the default hint, so valueOf comes before toString, a
// Symbol throws Node's TypeError, and a valueOf that answers an object falls
// through to toString. Two or more arguments keep chalk's template/join
// conversion (the string hint). The real package on Node and scriptc's
// built-in implementation must print the same text.
import chalk from "chalk";

chalk.level = 3;

const both = {
  valueOf(): string {
    return "VALUE-OF";
  },
  toString(): string {
    return "TO-STRING";
  },
};
console.log(JSON.stringify(chalk.red(both)));

const valueOfObject = {
  valueOf(): object {
    return { not: "primitive" };
  },
  toString(): string {
    return "FELL-THROUGH";
  },
};
console.log(JSON.stringify(chalk.blue(valueOfObject)));

try {
  chalk.green(Symbol("sym"));
} catch (error) {
  console.log((error as Error).name + ": " + (error as Error).message);
}

const throwingValueOf = {
  valueOf(): string {
    throw new RangeError("valueOf boom");
  },
  toString(): string {
    return "UNREACHED";
  },
};
try {
  chalk.yellow(throwingValueOf);
} catch (error) {
  console.log((error as Error).name + ": " + (error as Error).message);
}

console.log(JSON.stringify(chalk.red(both, "two")));
console.log(JSON.stringify(chalk.red(both, valueOfObject, 3)));
