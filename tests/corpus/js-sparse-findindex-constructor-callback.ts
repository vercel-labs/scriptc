class Finder<T> {
  label: T;
  constructor(items: string[], predicate: (value: string) => boolean, label: T) {
    this.label = label;
    console.log(items.findIndex(predicate), label);
  }
}
new Finder<number>([, "a"] as string[], (value) => value === undefined, 1);
