/* A chain of closures where every level calls the level below it twice.
 * Inlining each small body at both call sites would make the executable
 * grow exponentially in the chain's length; the inline budget keeps it
 * linear, and the value the chain computes must still match Node.js. */
function chain(n: number): number {
  const f0 = (): number => n;
  const f1 = (): number => f0() + f0() + 1;
  const f2 = (): number => f1() + f1() + 1;
  const f3 = (): number => f2() + f2() + 1;
  const f4 = (): number => f3() + f3() + 1;
  const f5 = (): number => f4() + f4() + 1;
  const f6 = (): number => f5() + f5() + 1;
  const f7 = (): number => f6() + f6() + 1;
  const f8 = (): number => f7() + f7() + 1;
  const f9 = (): number => f8() + f8() + 1;
  const f10 = (): number => f9() + f9() + 1;
  const f11 = (): number => f10() + f10() + 1;
  const f12 = (): number => f11() + f11() + 1;
  const f13 = (): number => f12() + f12() + 1;
  const f14 = (): number => f13() + f13() + 1;
  const f15 = (): number => f14() + f14() + 1;
  const f16 = (): number => f15() + f15() + 1;
  return f16();
}

console.log(chain(1));
