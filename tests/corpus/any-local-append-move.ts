// `out += x` on an `any` local that the suffix cannot touch moves the
// binding's reference into the add, so a string head nobody else holds
// takes the suffix in its own block and an append loop stays linear.
// Aliases keep their value, numbers still add, objects run their
// conversions, a throwing suffix or conversion leaves the binding
// unchanged, and captured or self-reading updates keep the general path.
// Output must match Node.

function loop(n: number): any {
  let out: any = "";
  for (let i = 0; i < n; i++) out += "x" + (i % 10);
  return out;
}

function primitives(): any {
  let out: any = "p";
  out += 1.5;
  out += -0;
  out += 1e21;
  out += NaN;
  out += true;
  out += null;
  out += undefined;
  const cell: any = JSON.parse('{"s":"cell","n":42}');
  out += cell.s;
  out += cell.n;
  return out;
}

function numbers(): any {
  let out: any = 0;
  for (let i = 0; i < 10; i++) out += i * 0.5;
  out += NaN;
  let inf: any = Infinity;
  inf += -Infinity;
  const cell: any = JSON.parse('{"n":2}');
  let fromCell: any = cell.n;
  fromCell += 3;
  return [out, inf, fromCell];
}

function alias(rounds: number): any[] {
  let out: any = "start";
  const seen: any[] = [];
  for (let i = 0; i < rounds; i++) {
    const before = out; // shares the string: the append must copy
    out += "-" + i;
    seen.push(before);
  }
  const holder: any = { s: out };
  out += "!";
  seen.push(holder.s, out);
  return seen;
}

function mixedHeads(): any[] {
  let arr: any = [1, 2];
  arr += "x";
  let obj: any = { toString: () => "obj" };
  obj += 7;
  let big: any = 1n;
  big += 2n;
  let num: any = 3;
  num += "s";
  let nothing: any = undefined;
  nothing += "u";
  return [arr, obj, String(big), num, nothing];
}

function conversions(): any {
  const log: string[] = [];
  let out: any = "c";
  out += {
    toString() {
      log.push("toString");
      return "T";
    },
  };
  out += {
    valueOf() {
      log.push("valueOf");
      return 9;
    },
  };
  out += [3, [4]];
  return [out, log.join(",")];
}

function failing(n: number): string {
  if (n > 2) throw new Error("too big: " + n);
  return "<" + n + ">";
}

function guarded(): any {
  let out: any = "g";
  for (let i = 0; i < 5; i++) {
    try {
      out += failing(i);
    } catch (e) {
      out += "!" + (e as Error).message.length;
    }
  }
  try {
    out += {
      toString() {
        throw new Error("no");
      },
    };
  } catch (e) {
    out += "?" + (e as Error).message;
  }
  const symbol: any = Symbol("s");
  try {
    out += symbol;
  } catch (e) {
    out += "#" + (e as Error).constructor.name;
  }
  let count: any = 1;
  const bigint: any = 1n;
  try {
    count += bigint;
  } catch (e) {
    out += "$" + (e as Error).constructor.name;
  }
  return [out, count];
}

function selfReading(): any {
  let out: any = "ab";
  out += out;
  out += out.length;
  out = out + "|" + out;
  return out;
}

function captured(): any {
  let out: any = "c";
  const add = (s: string) => {
    out += s;
  };
  for (let i = 0; i < 3; i++) {
    out += i;
    add("+");
  }
  return out;
}

function expressionPosition(): any[] {
  let out: any = "e";
  const results: any[] = [];
  for (let i = 0; i < 3; i++) results.push((out += i));
  results.push(out);
  return results;
}

function surrogates(): any {
  let out: any = "a\uD83D";
  out += "\uDE00b";
  return [out, out.length, out.codePointAt(1)];
}

function* generated(): Generator<any> {
  let out: any = "y";
  for (let i = 0; i < 3; i++) {
    out += i;
    yield out;
  }
}

async function awaited(): Promise<any> {
  let out: any = "a";
  for (let i = 0; i < 3; i++) out += await Promise.resolve(i);
  return out;
}

const big = loop(20000);
console.log(big.length, big.slice(0, 12), big.slice(-12));
console.log(primitives());
console.log(numbers());
console.log(alias(3));
console.log(mixedHeads());
console.log(conversions());
console.log(guarded());
console.log(selfReading());
console.log(captured());
console.log(expressionPosition());
console.log(JSON.stringify(surrogates()));
console.log([...generated()]);
awaited().then((v) => console.log(v));
