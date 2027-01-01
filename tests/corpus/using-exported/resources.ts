export class Resource {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
    console.log("acquire " + name);
  }
  [Symbol.dispose](): void {
    console.log("dispose " + this.name);
  }
  async [Symbol.asyncDispose](): Promise<void> {
    await null;
    console.log("async dispose " + this.name);
  }
}

using first = new Resource("first"), second = new Resource("second");
using third = new Resource("third");

export { first };
export { second as renamed };
export function acquired(): string {
  return third.name;
}
