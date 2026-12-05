/* A chain of closures where every level calls the level below it twice through a
 * captured binding, and the chain is also entered once per level directly. Calls
 * through a captured binding still reach the lifted body's direct call, so the
 * inline budget charges them; the executable stays linear in the chain's length
 * and the value must match Node.js. */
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
  const f17 = (): number => f16() + f16() + 1;
  const f18 = (): number => f17() + f17() + 1;
  const f19 = (): number => f18() + f18() + 1;
  const f20 = (): number => f19() + f19() + 1;
  return f0() + f1() + f2() + f3() + f4() + f5() + f6() + f7() + f8() + f9() + f10() + f11() + f12() + f13() + f14() + f15() + f16() + f17() + f18() + f19() + f20();
}

console.log(chain(1));
