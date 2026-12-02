// A DOMException message converts with ToString, which can run a
// Symbol.toPrimitive hook that throws. The throw reaches the catch instead of
// leaving a half-built exception behind. A name-shaped object is options, and
// its absent name member is "undefined", as in Node.

const throwingName: any = {
  [Symbol.toPrimitive]() {
    throw new Error("name hook threw");
  },
};
const throwingMessage: any = {
  [Symbol.toPrimitive]() {
    throw new Error("message hook threw");
  },
};

try {
  const d = new DOMException("message", throwingName);
  console.log("constructed", d.name);
} catch (error) {
  console.log("caught name", (error as Error).message);
}

try {
  const d = new DOMException(throwingMessage, "Name");
  console.log("constructed", d.name);
} catch (error) {
  console.log("caught message", (error as Error).message);
}
