// The receiver of a bracket accessor update runs once, as Node evaluates the
// reference once: `pick()["value"]++` reads and writes the same instance.
class Box {
  private _n = 0;
  get value(): number {
    return this._n;
  }
  set value(v: number) {
    this._n = v;
  }
  snapshot(): number {
    return this._n;
  }
}

const boxes = [new Box(), new Box()];
for (const box of boxes) {
  Object.defineProperty(box, "value", {
    configurable: true,
    get() {
      return 10;
    },
    set(v: number) {
      this._n = v;
    },
  });
}

let picks = 0;
function pick(): Box {
  picks++;
  return boxes[picks - 1]!;
}

pick()["value"]++;
console.log("picks=" + picks + " n0=" + boxes[0]!.snapshot() + " n1=" + boxes[1]!.snapshot());

function missing(): Box | undefined {
  picks++;
  return undefined;
}
try {
  missing()!["value"]++;
  console.log("wrote");
} catch (error) {
  console.log("refused " + (error as Error).name);
}
