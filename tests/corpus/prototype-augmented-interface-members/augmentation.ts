import { Plain, Widget } from "./widget.ts";

declare module "./widget.ts" {
  interface Widget {
    boost(n: number): number;
    scale(n: number): number;
    tagged(): void;
  }
  interface Plain {
    twice(): number;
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

Object.defineProperty(Widget.prototype, "tagged", {
  value: function (this: Widget): void {},
  configurable: (console.log("descriptor effect"), true),
});

Object.defineProperty(Plain.prototype, "twice", {
  value: function (this: Plain): number {
    return this.value * 2;
  },
  writable: true,
  configurable: true,
});
