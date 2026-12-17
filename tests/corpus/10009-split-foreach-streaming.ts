// `.split(...).forEach(cb)` walks the split pieces directly: the source is
// never turned into an array. Callbacks taking (value) or (value, index)
// stream; a callback that names the array argument, or a thisArg, keeps the
// ordinary array helper.

function counted(text: string): string {
  const counts = new Map<string, number>();
  text.split(" ").forEach((word) => counts.set(word, (counts.get(word) ?? 0) + 1));
  return counts.size + ":" + counts.get("a") + ":" + counts.get("b");
}

function indexed(text: string): string {
  let out = "";
  text.split(",").forEach((piece, index) => {
    out += index + "=" + piece + ";";
  });
  return out;
}

function noArgs(text: string): number {
  let n = 0;
  text.split(" ").forEach(() => {
    n++;
  });
  return n;
}

function limited(text: string): string {
  let out = "";
  text.split(",", 2).forEach((piece) => {
    out += "[" + piece + "]";
  });
  return out;
}

function units(text: string): string {
  let out = "";
  text.split("").forEach((unit) => {
    out += unit.charCodeAt(0) + " ";
  });
  return out;
}

function throwing(text: string): string {
  let out = "";
  try {
    text.split(" ").forEach((word) => {
      if (word === "stop") throw new Error("hit " + word);
      out += word;
    });
  } catch (error) {
    out += "|" + (error as Error).message;
  }
  return out;
}

function withThis(text: string): string {
  const sink = { all: [] as string[] };
  text.split(" ").forEach(function (this: typeof sink, word: string) {
    this.all.push(word);
  }, sink);
  return sink.all.join("-");
}

function arrayArgNames(text: string): string {
  let out = "";
  text.split(" ").forEach((word, index, all) => {
    out += all.length + ":" + index + ":" + word + ";";
  });
  return out;
}

function ordinaryArray(): string {
  const xs = [1, 2, 3];
  let out = "";
  xs.forEach((x) => {
    out += x;
  });
  return out;
}

console.log(counted("a b a c b a"));
console.log(indexed("p,q,,r"));
console.log(noArgs("a bb ccc"));
console.log(limited("p,q,r,s"));
console.log(units("aé😀"));
console.log(throwing("a stop b"));
console.log(withThis("north south"));
console.log(arrayArgNames("a bb"));
console.log(ordinaryArray());
