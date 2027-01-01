export class Pass {
  m(a: number): string {
    console.log("m");
    return `m${a}`;
  }
}

export function makeLocal() {
  class Local {
    go(a: number): string {
      console.log("go");
      return `go${a}`;
    }
  }
  // A replacement site that never runs: the compiler must keep the
  // original-method answer available for it.
  if (process.env.SCRIPTC_SURPLUS_REPLACE === "1") {
    Local.prototype.go = function (): string {
      console.log("replaced");
      return "replaced";
    };
  }
  return new Local();
}

if (process.env.SCRIPTC_SURPLUS_REPLACE === "1") {
  Pass.prototype.m = function (): string {
    console.log("replaced");
    return "replaced";
  };
}
