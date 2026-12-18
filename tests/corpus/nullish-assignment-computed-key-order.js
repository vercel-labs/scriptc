// A computed `??=`, `||=` or `&&=` evaluates its receiver and its key, then
// reads the member: Node refuses a nullish receiver there, before the key's
// ToPropertyKey, so the key's `toString` never runs and the TypeError it throws
// cannot name a key it never converted. A keyed access converts once — the read
// always, the write a selected right side performs — so a selected assignment
// converts the raw key twice. The member here is a checked-dynamic one on both
// an untyped parameter and a class instance.

const seen = [];
const key = {
  toString() {
    seen.push("toString");
    return "slot";
  },
};

function attempt(label, run) {
  seen.length = 0;
  try {
    console.log(label, "value", run(), "converted", seen.length);
  } catch (error) {
    console.log(label, error.name, error.message, "converted", seen.length);
  }
}

function through(receiver) {
  return receiver[key] ??= 1;
}

attempt("null", () => through(null));
attempt("undefined", () => through(undefined));
attempt("string-key", () => {
  const receiver = null;
  return receiver["slot"] ??= 1;
});
// An asserted scalar key is erased, as it is in Node: the number reaches
// ToPropertyKey and names "7", and no check on the asserted string type runs
// before that conversion.
/** @param {any} receiver @param {unknown} raw */
function asserted(receiver, raw) {
  return (receiver[/** @type {string} */ (raw)] ??= 1);
}

attempt("asserted-key", () => asserted({}, 7));
attempt("asserted-key-present", () => asserted({ 7: "seven" }, 7));
attempt("or-null", () => {
  const receiver = null;
  return receiver[key] ||= 1;
});
attempt("and-null", () => {
  const receiver = null;
  return receiver[key] &&= 1;
});
attempt("filled", () => through({}));
attempt("kept", () => through({ slot: 5 }));

class Store {
  read() {
    return this[key] ??= 7;
  }

  /** @param {unknown} raw */
  asserted(raw) {
    return (this[/** @type {string} */ (raw)] ??= 10);
  }

  or() {
    return this[key] ||= 8;
  }

  and() {
    return this[key] &&= 9;
  }
}

const store = new Store();
attempt("instance", () => store.read());
attempt("instance-asserted", () => store.asserted(7));
attempt("instance-or", () => store.or());
attempt("instance-and", () => store.and());
console.log("store", store.slot);
