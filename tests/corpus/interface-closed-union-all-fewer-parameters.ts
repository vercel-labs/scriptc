// Every implementation declares fewer parameters than the interface
// method. The interface call still evaluates its arguments and each arm
// ignores them, as JavaScript does.
interface Runner {
  run(packet: number): number;
}

class Zero implements Runner {
  run(): number {
    return 1;
  }
}

class AlsoZero implements Runner {
  run(): number {
    return 2;
  }
}

class Holder {
  runner: Runner;
  constructor(runner: Runner) {
    this.runner = runner;
  }
  go(): number {
    return this.runner.run(7);
  }
}

console.log(new Holder(new Zero()).go(), new Holder(new AlsoZero()).go());

const runners: Runner[] = [new Zero(), new AlsoZero()];
let total = 0;
for (const runner of runners) total += runner.run(9);
console.log(total);
