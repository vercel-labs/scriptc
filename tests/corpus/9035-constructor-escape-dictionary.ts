// A constructor that hands `this` to an observer and then replaces a member:
// a guard the observer took during construction must not survive the
// replacement. The constructor's write counts because `this` escaped.
class Box {
  value: string | number = 1;
  [key: string]: string | number;

  constructor(register: (value: Box) => void) {
    this.value = 1;
    register(this);
    this.value = "replaced";
  }
}

async function check(value: Box): Promise<void> {
  if (typeof value.value === "number") {
    await Promise.resolve();
    console.log("after", typeof value.value, value.value);
  } else {
    console.log("not a number");
  }
}

(async (): Promise<void> => {
  let pending: Promise<void> | undefined;
  const box = new Box((value) => {
    pending = check(value);
  });
  await pending;
})();
