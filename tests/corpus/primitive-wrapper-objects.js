import {
  MessageChannel,
  Worker,
  isMainThread,
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";

// Primitive wrapper objects of every kind — Object() of a string, number,
// boolean, bigint or symbol — and the wrappers a clone or a message rebuilds.
function tag(value) {
  return Object.prototype.toString.call(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function brand(label, run) {
  try {
    run();
    console.log(label, "no throw");
  } catch (error) {
    console.log(label, error.name, error.message);
  }
}

function tagged(value, tagValue) {
  const boxed = Object(value);
  Object.defineProperty(boxed, Symbol.toStringTag, { value: tagValue });
  return tag(boxed);
}

if (isMainThread) {
  const big = Object(1n);
  console.log("bigint", typeof big, tag(big), big instanceof BigInt, big instanceof Object);
  console.log("bigint valueOf", big.valueOf(), typeof big.valueOf(), big.valueOf() === 1n);
  console.log("bigint toString", big.toString(), Object(256n).toString(16), big.toString(2));
  console.log("bigint constructor", big.constructor === BigInt, big.constructor.name);
  console.log("bigint conversions", String(big), Number(big), big == 1, big < 2n, big + 1n);

  const key = Symbol("x");
  const sym = Object(key);
  console.log("symbol", typeof sym, tag(sym), sym instanceof Symbol, sym.valueOf() === key);
  console.log("symbol toString", sym.toString(), Object(Symbol()).toString());
  console.log("symbol description", sym.description, Object(Symbol()).description);
  console.log("symbol object", sym instanceof Object, Boolean(sym));
  console.log(
    "symbol constructor",
    sym.constructor === Symbol,
    sym.constructor.name,
    hasOwn(Object.getPrototypeOf(sym), "constructor"),
  );
  const symbolValueOf = sym["valueOf"];
  const symbolToString = sym["toString"];
  brand("symbol valueOf", () => symbolValueOf.call({}));
  brand("symbol toString", () => symbolToString.call({}));
  brand("number valueOf", () => Number.prototype.valueOf.call({}));
  brand("boolean valueOf", () => Boolean.prototype.valueOf.call({}));
  brand("bigint valueOf", () => BigInt.prototype.valueOf.call({}));
  brand("bigint toString", () => BigInt.prototype.toString.call({}));
  console.log("tag", tag(Object("a")));
  console.log("tag Object", tagged("a", "Object"));
  console.log("tag custom", tagged("a", "Custom"));
  console.log("tag number", tagged("a", 7));
  console.log("tag undefined", tagged("a", undefined));
  const inherited = Object("a");
  Object.setPrototypeOf(inherited, { [Symbol.toStringTag]: "Inherited" });
  console.log("tag inherited", tag(inherited));
  console.log("tag bigint undefined", tagged(1n, undefined));
  console.log("tag bigint number", tagged(1n, 7));
  console.log("tag symbol undefined", tagged(Symbol("y"), undefined));
  console.log("tag symbol number", tagged(Symbol("y"), 7));

  for (const [label, run] of [
    ["String", () => String(sym)],
    ["Number", () => Number(sym)],
    ["concat", () => sym + ""],
    ["template", () => `${sym}`],
  ]) {
    try {
      run();
      console.log(label, "no throw");
    } catch (error) {
      console.log(label, error.name, error.message);
    }
  }
  console.log("toPrimitive", typeof sym[Symbol.toPrimitive]);

  const clonedBig = structuredClone(big);
  console.log("clone bigint", typeof clonedBig, tag(clonedBig), clonedBig.valueOf());
  const clonedText = structuredClone(Object("ab"));
  console.log("clone string", tag(clonedText), clonedText.length, clonedText.valueOf());
  const clonedFlag = structuredClone(Object(false));
  console.log("clone boolean", tag(clonedFlag), clonedFlag.valueOf());
  try {
    structuredClone(sym);
    console.log("clone symbol no throw");
  } catch (error) {
    console.log("clone symbol", error.name, error.message);
  }

  const channel = new MessageChannel();
  channel.port1.postMessage([big, Object("hi"), Object(2.5), Object(false)]);
  const list = (receiveMessageOnPort(channel.port2) || {}).message || [];
  for (const item of list) {
    console.log("message", tag(item), String(item.valueOf()), typeof item.valueOf());
  }
  try {
    channel.port1.postMessage(sym);
    console.log("message symbol no throw");
  } catch (error) {
    console.log("message symbol", error.name, error.message);
  }
  channel.port1.close();

  const worker = new Worker(new URL(import.meta.url), {
    workerData: { boxed: Object(7n), text: Object("w") },
  });
  worker.on("message", (message) => {
    console.log("worker", message.join(" "));
  });
  worker.on("exit", (code) => console.log("worker exit", code));
} else {
  const { boxed, text } = workerData;
  const proto = Object.getPrototypeOf(boxed);
  const textProto = Object.getPrototypeOf(text);
  const constructor = [
    boxed.constructor === BigInt,
    String(boxed.constructor(8)),
    typeof proto.constructor,
    proto.constructor.name,
    hasOwn(proto, "constructor"),
    hasOwn(textProto, "constructor"),
  ];
  proto.constructor = 17;
  const mutated = Object(2n).constructor;
  Object.freeze(proto);
  const frozen = Object(3n).constructor;
  const back = Object(4n);
  parentPort.postMessage([
    "received",
    tag(boxed),
    String(boxed.valueOf()),
    tag(text),
    String(text),
    "constructor",
    ...constructor,
    "mutated",
    mutated,
    frozen,
    "sent",
    typeof back,
    back.valueOf(),
  ]);
}
