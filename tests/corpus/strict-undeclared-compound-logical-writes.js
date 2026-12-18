// Strict compound and logical writes to a name nothing declares: a name the
// program published on the global object updates with Node's semantics, and
// an absent name throws the ReferenceError at the read (before the right
// side evaluates). Every operator has one published case and one absent case.

globalThis.pAdd = 1;
pAdd += 2;
try {
  nAdd += 2;
  console.log("+= no throw");
} catch (error) {
  console.log("+=", pAdd, error.name);
}

globalThis.pSub = 5;
pSub -= 2;
try {
  nSub -= 2;
  console.log("-= no throw");
} catch (error) {
  console.log("-=", pSub, error.name);
}

globalThis.pMul = 2;
pMul *= 3;
try {
  nMul *= 3;
  console.log("*= no throw");
} catch (error) {
  console.log("*=", pMul, error.name);
}

globalThis.pDiv = 6;
pDiv /= 2;
try {
  nDiv /= 2;
  console.log("/= no throw");
} catch (error) {
  console.log("/=", pDiv, error.name);
}

globalThis.pMod = 7;
pMod %= 4;
try {
  nMod %= 4;
  console.log("%= no throw");
} catch (error) {
  console.log("%=", pMod, error.name);
}

globalThis.pExp = 2;
pExp **= 3;
try {
  nExp **= 3;
  console.log("**= no throw");
} catch (error) {
  console.log("**=", pExp, error.name);
}

globalThis.pShl = 1;
pShl <<= 2;
try {
  nShl <<= 2;
  console.log("<<= no throw");
} catch (error) {
  console.log("<<=", pShl, error.name);
}

globalThis.pShr = 8;
pShr >>= 2;
try {
  nShr >>= 2;
  console.log(">>= no throw");
} catch (error) {
  console.log(">>=", pShr, error.name);
}

globalThis.pUshr = -1;
pUshr >>>= 0;
try {
  nUshr >>>= 0;
  console.log(">>>= no throw");
} catch (error) {
  console.log(">>>=", pUshr, error.name);
}

globalThis.pAnd = 6;
pAnd &= 3;
try {
  nAnd &= 3;
  console.log("&= no throw");
} catch (error) {
  console.log("&=", pAnd, error.name);
}

globalThis.pOr = 4;
pOr |= 3;
try {
  nOr |= 3;
  console.log("|= no throw");
} catch (error) {
  console.log("|=", pOr, error.name);
}

globalThis.pXor = 6;
pXor ^= 3;
try {
  nXor ^= 3;
  console.log("^= no throw");
} catch (error) {
  console.log("^=", pXor, error.name);
}

globalThis.pAndTruthy = 5;
pAndTruthy &&= 3;
console.log("&&=", "AndTruthy", pAndTruthy);

globalThis.pAndFalsy = 0;
pAndFalsy &&= 3;
console.log("&&=", "AndFalsy", pAndFalsy);

globalThis.pOrFalsy = 0;
pOrFalsy ||= 5;
console.log("||=", "OrFalsy", pOrFalsy);

globalThis.pOrTruthy = 2;
pOrTruthy ||= 5;
console.log("||=", "OrTruthy", pOrTruthy);

globalThis.pNullCoal = null;
pNullCoal ??= 5;
console.log("??=", "NullCoal", pNullCoal);

globalThis.pNullKeep = 2;
pNullKeep ??= 5;
console.log("??=", "NullKeep", pNullKeep);

try {
  nA &&= 1;
  console.log("&&= absent no throw");
} catch (error) {
  console.log("&&= absent", error.name);
}
try {
  nB ||= 1;
  console.log("||= absent no throw");
} catch (error) {
  console.log("||= absent", error.name);
}
try {
  nC ??= 1;
  console.log("??= absent no throw");
} catch (error) {
  console.log("??= absent", error.name);
}
