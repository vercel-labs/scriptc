// A Proxy around an arrow has no [[Construct]], so `new` throws before its
// construct trap runs. A Proxy around a constructor keeps its trap.
let arrowTrapCalls = 0;
const arrow = () => 1;
const arrowProxy = new Proxy(arrow, {
  construct() {
    arrowTrapCalls++;
    return { value: 1 };
  },
});
let arrowThrew = false;
try {
  new arrowProxy();
} catch (error) {
  arrowThrew = error instanceof TypeError;
}
console.log(arrowThrew, arrowTrapCalls);

let functionTrapCalls = 0;
const Ctor = function Ctor() {};
const ctorProxy = new Proxy(Ctor, {
  construct() {
    functionTrapCalls++;
    return { value: 2 };
  },
});
console.log(new ctorProxy().value, functionTrapCalls);
