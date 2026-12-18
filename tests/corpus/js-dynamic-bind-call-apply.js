// A part-API object with its own `bind` method (the Tooltip shape: a slot
// config's `bind(el, part)` calls `content.bind(el, part)` on the part
// object), and Function.prototype.bind/call/apply on dynamic values next to
// it. Node answers the object's method with the object as `this`; a missing
// member is "<callee> is not a function"; a bound function keeps the bound
// this, prepends the bound arguments, and constructs its target.
function popupContent(slot) { return slot.content; }
function slots(slot) {
  const content = popupContent(slot);
  return {
    content: {
      bind(el, part) {
        return [content === this, el, part];
      },
    },
  };
}
const part = slots({ content: { kind: "tooltip" } }).content;
console.log("own", JSON.stringify(part.bind("el", 1)));

// A dynamic function value: bind with this + partial application, in both
// orders with the object's own bind above.
function target(a, b) { return [this && this.v, a, b]; }
const holder = { v: 7 };
const dynTarget = part.kind === "tooltip" ? target : target;
const bound = dynTarget.bind(holder, 1);
console.log("fn", JSON.stringify(bound(2)), bound.name, bound.length);

// new on a bound function: the bound this is ignored, the bound arguments
// first, and the instance is one of both the target and the bound function.
function Ctor(x) { this.x = x; }
const BCtor = (part.kind === "tooltip" ? Ctor : Ctor).bind(null, 5);
const made = new BCtor(6);
console.log("new", made.x, made instanceof Ctor, made instanceof BCtor, typeof BCtor.prototype);

// A class instance with a bind method of its own.
class Widget {
  bind(a) { return ["w", a]; }
}
console.log("class", JSON.stringify(new Widget().bind(3)));

// call / apply through a dynamic value.
const g = part.kind === "tooltip" ? function (a, b) { return [this && this.v, a, b]; } : target;
console.log("call", JSON.stringify(g.call(holder, 4, 5)));
console.log("apply", JSON.stringify(g.apply(holder, [6, 7])));

// Bound name / length.
function two(a, b, c) {}
const b2 = (part.kind === "tooltip" ? two : two).bind(null, 1);
console.log("meta", b2.name, b2.length);

// A non-function receiving bind / call / apply: Node's TypeError messages.
const nf = part.kind === "x" ? 1 : 1;
try { nf.bind(null); } catch (e) { console.log("nobind", e.name, e.message); }
try { nf.call(null); } catch (e) { console.log("nocall", e.name, e.message); }
try { nf.apply(null); } catch (e) { console.log("noapply", e.name, e.message); }
