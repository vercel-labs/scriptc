// A native arm may declare fewer parameters than the interface method: the
// call's extra arguments are evaluated and ignored, as in JavaScript.
interface Runner {
  run(packet: number): number;
}

class Zero implements Runner {
  run(): number {
    return 1;
  }
}

class One implements Runner {
  run(packet: number): number {
    return packet + 1;
  }
}

class Holder {
  runner: Runner;
  constructor(runner: Runner) {
    this.runner = runner;
  }
  go(n: number): number {
    return this.runner.run(n);
  }
}

console.log(new Holder(new Zero()).go(5), new Holder(new One()).go(5));

const runners: Runner[] = [new Zero(), new One()];
let total = 0;
for (const runner of runners) total += runner.run(7);
console.log(total);
