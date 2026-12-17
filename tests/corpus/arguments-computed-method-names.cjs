// A computed property name is evaluated where the function-like that owns it is
// created, so `arguments` in a shorthand method's or a getter's name is the
// enclosing function's object, while its body keeps its own.
function byLength() {
  const table = {
    [arguments.length]() {
      return "method:" + arguments.length;
    },
  };
  return Object.keys(table).join(",") + "/" + table[2](0, 1);
}
console.log(byLength(1, 2));

function byElement() {
  const table = {
    get [arguments[0]]() {
      return "getter:" + arguments.length;
    },
  };
  return Object.keys(table).join(",") + "/" + table.alpha;
}
console.log(byElement("alpha"));

function ownArguments() {
  const table = {
    m() {
      return "own:" + arguments.length;
    },
  };
  return table.m(9, 8, 7);
}
console.log(ownArguments());
