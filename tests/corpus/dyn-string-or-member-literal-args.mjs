// A method call on an untyped value that may be a string or an object:
// a string runs the String.prototype method, any other value calls its
// member. With literal arguments the member is read in the object branch
// only; with other arguments it is still read before they run.
const log = [];

function shout(value) {
  return value.toUpperCase();
}

function clean(value) {
  return value.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").slice(0, 20);
}

function pick(value) {
  return value.indexOf(`b`) + value.indexOf("z", 0);
}

function arg(name) {
  log.push(`arg ${name}`);
  return name;
}

function padded(value) {
  return value.padStart(arg(6), arg("*"));
}

const loud = {
  toUpperCase() {
    log.push(`toUpperCase on ${typeof this}`);
    return "OBJECT";
  },
};
const getters = {
  get replace() {
    log.push("get replace");
    return (pattern, text) => `replaced ${pattern.source} with ${text}`;
  },
  trim() {
    return this;
  },
  slice(start, end) {
    return `sliced ${start}..${end}`;
  },
};
const ordered = {
  get padStart() {
    log.push("get padStart");
    return (width, fill) => `pad ${width} ${fill}`;
  },
};

const values = ["mixed Case", "  <a> & <b>  ", loud, getters];
for (const value of values) {
  try {
    console.log(shout(value));
  } catch (error) {
    console.log("shout threw", error.constructor.name);
  }
  try {
    console.log(clean(value));
  } catch (error) {
    console.log("clean threw", error.constructor.name);
  }
}
console.log(pick("abc"), pick("zzb"), pick({ indexOf: (s, from) => (from === undefined ? 10 : 20) }));
console.log(padded("ab"), padded(ordered));
console.log(log.join("\n"));

for (const bad of [null, undefined, 42, { other: true }]) {
  try {
    shout(bad);
    console.log("no throw");
  } catch (error) {
    console.log(error.constructor.name, error.message);
  }
}

let total = 0;
const words = ["alpha", "Beta", "gamma & delta", "<tag>"];
for (let i = 0; i < 2000; i++) {
  const word = words[i % words.length];
  total += clean(word).length + shout(word).length + pick(word);
}
console.log(total);
