// A WebIDL-style legacy factory (HTML's Audio()): the function's writable
// `prototype` IS the class's prototype object, so aliases, construction,
// Reflect.construct, plain calls and instanceof all observe one prototype.

class HTMLAudioElement {
  constructor() {
    this.v = 1;
  }
}

function Audio(src) {
  const el = new HTMLAudioElement();
  if (src !== undefined) el.v = 2;
  return el;
}

const A = Audio;
Audio.prototype = HTMLAudioElement.prototype;

console.log(A === Audio, Audio.prototype === HTMLAudioElement.prototype);
const made = new A();
console.log(made.v, made instanceof HTMLAudioElement, made instanceof Audio);
console.log(Object.getPrototypeOf(made) === Audio.prototype);

const viaReflect = Reflect.construct(Audio, []);
console.log(
  viaReflect.v,
  Object.getPrototypeOf(viaReflect) === HTMLAudioElement.prototype,
  viaReflect instanceof Audio,
);

console.log(Audio("quiet").v);

const descriptor = Object.getOwnPropertyDescriptor(Audio, "prototype");
console.log(
  descriptor.writable,
  descriptor.enumerable,
  descriptor.configurable,
  descriptor.value === HTMLAudioElement.prototype,
);
