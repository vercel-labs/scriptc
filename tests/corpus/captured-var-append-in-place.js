// `result += chunk` on an untyped `var` a closure captures (react-dom's
// renderToString sink) appends in place when the box alone holds the
// string, so the loop stays linear. Every value read earlier keeps its
// text, numbers still add, conversions run in Node's order and can rebind
// the binding, a throwing conversion leaves it unchanged, and the
// assignment's value is the new text. Output must match Node.

function sink() {
  var result = "";
  var destination = {
    push: function (chunk) {
      null !== chunk && (result += chunk);
      return true;
    },
  };
  return {
    destination: destination,
    read: function () {
      return result;
    },
  };
}

function loop(n) {
  var s = sink();
  var parts = ["<div>", "text", "</div>", 7, null, "\u00e9"];
  for (var i = 0; i < n; i++) s.destination.push(parts[i % parts.length]);
  var out = s.read();
  return [out.length, out.slice(0, 24), out.slice(-12)];
}

function aliases() {
  var s = sink();
  var seen = [];
  for (var i = 0; i < 4; i++) {
    seen.push(s.read()); // shares the string: the next append must copy
    s.destination.push("-" + i);
  }
  var holder = { text: s.read() };
  s.destination.push("!");
  seen.push(holder.text, s.read());
  return seen;
}

function argumentOrder() {
  var result = "a";
  function append(x) {
    result += x;
    return result;
  }
  function show(before, after) {
    return before + "|" + after;
  }
  return [show(result, append("b")), show(result, append("c")), result];
}

function primitives() {
  var result = "p";
  var add = function (x) {
    result += x;
  };
  add(1.5);
  add(-0);
  add(1e21);
  add(NaN);
  add(true);
  add(null);
  add(undefined);
  add(12n);
  return result;
}

function numbers() {
  var total = 0;
  var add = function (x) {
    total += x;
  };
  for (var i = 0; i < 10; i++) add(i * 0.5);
  var mixed = 1;
  var join = function (x) {
    mixed += x;
  };
  join(2);
  join("s");
  join(3);
  return [total, mixed];
}

function conversions() {
  var log = [];
  var result = "L";
  var rebinding = {
    toString: function () {
      log.push("toString");
      result = "lost";
      return "T";
    },
  };
  var add = function (x) {
    result += x;
  };
  add(rebinding);
  add({
    valueOf: function () {
      log.push("valueOf");
      return 9;
    },
  });
  add([3, [4]]);
  return [result, log.join(",")];
}

function failures() {
  var result = "f";
  var add = function (x) {
    result += x;
  };
  try {
    add({
      toString: function () {
        throw new Error("no");
      },
    });
  } catch (e) {
    result += "?" + e.message;
  }
  try {
    add(Symbol("s"));
  } catch (e) {
    result += "#" + e.constructor.name;
  }
  var count = 1;
  try {
    (function () {
      count += 1n;
    })();
  } catch (e) {
    result += "$" + e.constructor.name;
  }
  return [result, count];
}

function selfAppend() {
  var result = "ab";
  var twice = function () {
    result += result;
  };
  twice();
  twice();
  return result;
}

function expressionValues() {
  var result = "e";
  var values = [];
  var add = function (x) {
    return (result += x);
  };
  for (var i = 0; i < 3; i++) values.push(add(i));
  values.push(result);
  return values;
}

function surrogates() {
  var result = "a\uD83D";
  var add = function (x) {
    result += x;
  };
  add("\uDE00b");
  return [result, result.length, result.codePointAt(1)];
}

function* generated() {
  var result = "y";
  var add = function (x) {
    result += x;
  };
  for (var i = 0; i < 3; i++) {
    add(i);
    yield result;
  }
}

async function awaited() {
  var result = "w";
  var add = function (x) {
    result += x;
  };
  for (var i = 0; i < 3; i++) add(await Promise.resolve(i));
  return result;
}

// The suffix suspends: the left value is read before the yield, so a
// rebind while suspended is lost, as in Node.
function suspendedRebind() {
  var rebind = function (value) {
    return value;
  };
  function* steps() {
    var out = "y";
    rebind = function (value) {
      out = value;
    };
    out += yield out;
    yield out;
  }
  var it = steps();
  var seen = [it.next().value];
  rebind("lost");
  seen.push(it.next("+sent").value);
  return seen;
}

async function awaitedSuffix() {
  var out = "a";
  var rebind = function (value) {
    out = value;
  };
  var pending = Promise.resolve("+late");
  var settled = (async function () {
    await null;
    rebind("lost");
  })();
  out += await pending;
  await settled;
  return out;
}

// A suffix read in its temporal dead zone throws before the binding
// changes; once initialized, it appends.
function deadZone() {
  var out = "t";
  var add = function () {
    out += later;
  };
  try {
    add();
  } catch (e) {
    out += "|" + e.constructor.name;
  }
  let later = "+L";
  add();
  return out;
}

console.log(loop(30000));
console.log(aliases());
console.log(argumentOrder());
console.log(primitives());
console.log(numbers());
console.log(conversions());
console.log(failures());
console.log(selfAppend());
console.log(expressionValues());
console.log(JSON.stringify(surrogates()));
console.log([...generated()]);
console.log(suspendedRebind());
console.log(deadZone());
awaited()
  .then(function (v) {
    console.log(v);
    return awaitedSuffix();
  })
  .then(function (v) {
    console.log(v);
  });
