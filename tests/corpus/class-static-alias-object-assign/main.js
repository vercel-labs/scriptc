class Guard {
  static check(value) {
    return "base:" + value;
  }
}
const Alias = Guard;
Object.assign(Alias, {
  check(value) {
    return "assigned:" + value;
  },
});
console.log(Guard.check("x"));

class Direct {
  static check(value) {
    return "direct:" + value;
  }
}
Object.defineProperty(Direct, "check", {
  value: (value) => "defined:" + value,
});
console.log(Direct.check("y"));

class Extended {
  static base() {
    return "base";
  }
}
const ExtendedAlias = Extended;
Object.assign(ExtendedAlias, {
  added() {
    return "added:" + Extended.base();
  },
});
console.log(Extended.added(), typeof Extended.added);
