// A closed interface with one implementing class stores the class itself.
// A call checked against the interface may supply parameters the class
// method does not declare: JavaScript evaluates them, the method ignores
// them, and the call still reaches the class directly.
interface Runner {
  run(packet: number, note: string): number;
}

class Zero implements Runner {
  run(): number {
    return 1;
  }
}

interface Adder {
  add(left: number, right: number): number;
}

class First implements Adder {
  add(left: number): number {
    return left;
  }
}

function positional(runner: Runner): number {
  return runner.run(7, "note");
}

function spread(runner: Runner, args: [number, string]): number {
  return runner.run(...args);
}

const args: [number, string] = [7, "note"];
console.log(positional(new Zero()), spread(new Zero(), args));

function firstPositional(adder: Adder): number {
  return adder.add(5, 6);
}

function firstSpread(adder: Adder, pair: [number, number]): number {
  return adder.add(...pair);
}

const pair: [number, number] = [5, 6];
console.log(firstPositional(new First()), firstSpread(new First(), pair));

// The receiver and every argument evaluate exactly once, left to right.
let log = "";
function note(n: number): number {
  log += String(n);
  return n;
}
function first(): First {
  log += "r";
  return new First();
}
const adder: Adder = first();
console.log(adder.add(note(5), note(6)), log);
