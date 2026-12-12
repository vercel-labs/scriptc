class NeverConstructed {
  toString() {
    return "never";
  }
}

function identity(value) {
  return value;
}

console.log(String(identity(null)));
