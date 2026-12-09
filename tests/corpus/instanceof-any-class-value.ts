class Animal {}
class Dog extends Animal {}

function describe(value: unknown, ctor: any): string {
  return value instanceof ctor ? "yes" : "no";
}

const dog = new Dog();
console.log(describe(dog, Animal), describe(dog, Dog), describe({}, Animal));
const anyCtor = Animal as any;
console.log({} instanceof anyCtor, dog instanceof anyCtor);

class Even {
  static [Symbol.hasInstance](value: any): boolean {
    return typeof value === "number" && value % 2 === 0;
  }
}
const hook: any = Even;
console.log((4 as any) instanceof hook, (3 as any) instanceof hook);
