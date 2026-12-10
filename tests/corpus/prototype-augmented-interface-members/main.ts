import { Plain, Widget } from "./widget.ts";
import "./augmentation.ts";

const widget = new Widget(3);
console.log(widget.describe(), widget.boost(2), widget.scale(2));
console.log("boost" in widget);
console.log(Object.keys(widget).join(","));
console.log(Reflect.has(widget, "boost"), Object.getOwnPropertyDescriptor(widget, "boost") === undefined);
console.log(Object.getPrototypeOf(widget) === Widget.prototype, Object.getPrototypeOf(Object.getPrototypeOf(widget)) === Object.prototype);

class Gauge extends Widget {
  extra = 5;
}
const gauge = new Gauge(4);
console.log(gauge.boost(3), gauge.scale(3), gauge.extra, "boost" in gauge);

const replaced = (Widget.prototype as any).boost;
(Widget.prototype as any).boost = function (n: number): number {
  return n + 100;
};
console.log(widget.boost(2), gauge.boost(2));
(Widget.prototype as any).boost = replaced;
console.log(widget.boost(2));
let receiverCalls = 0;
const pick = (): Widget => {
  receiverCalls += 1;
  return widget;
};
console.log(pick().boost(2), receiverCalls);
delete (Widget.prototype as any).boost;
try {
  widget.boost(2);
} catch (error) {
  console.log(error instanceof TypeError);
}
(Widget.prototype as any).boost = replaced;
console.log(widget.boost(2));

// A full prototype reflection rebuild keeps a promoted member's slot.
const plain = new Plain();
console.log(Object.getOwnPropertyNames(Plain.prototype).includes("twice"), (plain as any)["twice"]());

// A descriptor that omits writable/configurable defaults both to false, so
// a strict-mode replacement throws, as in Node.
class Sealed {}
interface Sealed {
  hit(): void;
}
Object.defineProperty(Sealed.prototype, "hit", {
  value: function (this: Sealed): void {},
});
let replacementThrew = false;
try {
  (Sealed.prototype as any).hit = function (): void {};
} catch {
  replacementThrew = true;
}
console.log(replacementThrew);

// Descriptor flags are read through the same constant evaluator: parentheses,
// assertions and `!0` keep their boolean value.
class Cast {}
interface Cast {
  m(): number;
}
Object.defineProperty(Cast.prototype, "m", {
  value: function (this: Cast): number {
    return 1;
  },
  writable: (true),
  configurable: true as boolean,
});
const castDescriptor = Object.getOwnPropertyDescriptor(Cast.prototype, "m");
console.log(castDescriptor?.writable, castDescriptor?.configurable);

// A flag that is not a known constant keeps the ordinary defineProperty
// path, so its evaluation still runs.
let flagEvaluated = false;
function checkFlag(): boolean {
  flagEvaluated = true;
  return true;
}
class Unpromoted {}
interface Unpromoted {
  only(): void;
}
Object.defineProperty(Unpromoted.prototype, "only", {
  value: function (this: Unpromoted): void {},
  writable: checkFlag(),
});
console.log(flagEvaluated);
