// A strict assignment to a getter-only field through a Proxy with no set
// trap: the receiver's class name is absent for an ordinary object, so the
// refusal must fall back to Object (Node's #<Object>), not crash building
// the message.
"use strict";
const target = {
  get x() {
    return 1;
  },
};
const proxy = new Proxy(target, {});
try {
  proxy.x = 2;
  console.log("wrote");
} catch (error) {
  console.log("caught", error.name, JSON.stringify(error.message));
}
