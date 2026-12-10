import { Widget } from "./widget.ts";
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
