import { Widget } from "./widget.ts";

declare module "./widget.ts" {
  interface Widget {
    boost(n: number): number;
    scale(n: number): number;
  }
}

Object.defineProperty(Widget.prototype, "boost", {
  value: function (this: Widget, n: number): number {
    return this.value * n;
  },
  configurable: true,
  writable: true,
});

Object.defineProperty(Widget.prototype, "scale", {
  value(this: Widget, n: number): number {
    return this.value * n + 1;
  },
  configurable: true,
  writable: true,
});
