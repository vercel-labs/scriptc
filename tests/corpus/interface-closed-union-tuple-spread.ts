// A fixed tuple spread through a closed interface: the tuple names every
// interface parameter at compile time, and each implementation may declare
// fewer. The extra values are evaluated and ignored, as in JavaScript, and
// the call stays on the native union dispatch.
interface Runner {
  run(packet: number, note: string): number;
}

class Zero implements Runner {
  run(): number {
    return 1;
  }
}

class One implements Runner {
  run(packet: number): number {
    return packet;
  }
}

function go(runner: Runner, args: [number, string]): number {
  return runner.run(...args);
}

const args: [number, string] = [7, "note"];
console.log(go(new Zero(), args), go(new One(), args));

// Every implementation declares no parameters: the tuple still supplies
// both interface arguments, and each implementation ignores them.
interface Both {
  twice(left: number, right: number): number;
}

class Neither implements Both {
  twice(): number {
    return 3;
  }
}

class AlsoNeither implements Both {
  twice(): number {
    return 4;
  }
}

function both(runner: Both, pair: [number, number]): number {
  return runner.twice(...pair);
}

const pair: [number, number] = [5, 6];
console.log(both(new Neither(), pair), both(new AlsoNeither(), pair));
