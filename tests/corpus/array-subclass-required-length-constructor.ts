// A class that extends Array whose constructor's length parameter is
// required has no no-argument form the compiler can build: a call without
// arguments would pass the number parameter undefined. The class must still
// compile, and every Array method that constructs its result with a length
// (map, filter, slice, concat, flatMap, splice) builds it through the
// constructor.
// The without-length branch throws; only Array.from on the subclass reaches
// it.
class Sized extends Array<number> {
  constructor(length: number) {
    super(length);
  }
}

const sized = new Sized(3).fill(0);
sized[0] = 1;
sized[1] = 2;
sized[2] = 3;
console.log(sized instanceof Sized, sized.length, sized.join(","));

const doubled = sized.map((value) => value * 2);
console.log(doubled instanceof Sized, doubled.length, doubled.join(","));

const kept = sized.filter((value) => value > 1);
console.log(kept instanceof Sized, kept.join(","));

const part = sized.slice(1);
console.log(part instanceof Sized, part.join(","));

const joined = sized.concat([4, 5]);
console.log(joined instanceof Sized, joined.join(","));

const flattened = sized.flatMap((value) => [value, value + 10]);
console.log(flattened instanceof Sized, flattened.join(","));

const empty = new Sized(0);
empty.push(sized.reduce((total, value) => total + value, 0));
console.log(empty instanceof Sized, empty.join(","));

// A trailing optional parameter takes its default in the species call, as
// Node's constructor call with only the length does.
class Tagged extends Array<string> {
  tag: string;
  constructor(length: number, tag = "none") {
    super(length);
    this.tag = tag;
  }
}

const tagged = new Tagged(2, "kept").fill("");
tagged[0] = "a";
tagged[1] = "b";
console.log(tagged instanceof Tagged, tagged.tag, tagged.join(","));

const upper = tagged.map((value) => value.toUpperCase());
console.log(upper instanceof Tagged, (upper as Tagged).tag, upper.join(","));

const removed = tagged.splice(0, 1);
console.log(removed instanceof Tagged, (removed as Tagged).tag, removed.join(","), tagged.join(","));
