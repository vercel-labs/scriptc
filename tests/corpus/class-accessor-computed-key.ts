class Holder {
  static value = 0;
  static get size(): number {
    return this.value;
  }
  static set size(next: number) {
    this.value = next;
  }
  #n = 0;
  get n(): number {
    return this.#n;
  }
  set n(next: number) {
    this.#n = next;
  }
}

let calls = 0;
function key(): "size" {
  calls++;
  return "size";
}
function instanceKey(): "n" {
  calls++;
  return "n";
}

Holder[key()] += 2;
console.log(Holder.size, calls);
Holder[key()] = 7;
console.log(Holder.size, calls);
const holder = new Holder();
holder[instanceKey()] += 3;
console.log(holder.n, calls);
holder[instanceKey()]++;
console.log(holder.n, calls);

function denied(): "size" {
  throw new Error("denied");
}
try {
  Holder[denied()] += 1;
} catch (error) {
  console.log("caught", (error as Error).message);
}
console.log(Holder.size);
