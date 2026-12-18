/* An interface extending a class that carries a Symbol.toStringTag getter is
 * that class's instance (projects/scriptc-gaps msg_ecdb2388): it compiles as
 * a parameter and a return type, and the getter answers through the class. */
class HTMLElement {
  get [Symbol.toStringTag](): string {
    return "HTMLElement";
  }
  title = "page";
}
export interface ElementLike extends HTMLElement {}
export function passthrough(el: ElementLike): ElementLike {
  return el;
}
const el = passthrough(new HTMLElement());
console.log(el.title + " " + String(el[Symbol.toStringTag]));
