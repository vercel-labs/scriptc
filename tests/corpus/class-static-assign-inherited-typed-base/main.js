// A base class whose static field lives in module storage (a typed class
// declares no class-object table), and a JavaScript subclass that takes the
// field's name on by Object.assign: the write lands on the subclass, so the
// subclass answers 3 and the base keeps 1, as in Node.
import { Plain } from "./base.ts";

class PlainSub extends Plain {}
Object.assign(PlainSub, { p: 3 });
console.log(PlainSub.p, Plain.p);
console.log(PlainSub.hasOwnProperty("p"), Plain.hasOwnProperty("p"));
