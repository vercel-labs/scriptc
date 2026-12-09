// Function.prototype.call/apply invoked with a non-callable `this` throws
// Node's "<callee spelling> is not a function" TypeError, naming the call
// site; bind and toString keep their own exact messages.
const call = Function.prototype.call;
const apply = Function.prototype.apply;

const show = (label, run) => {
  try {
    run();
  } catch (error) {
    console.log(label + " " + error.name + ": " + error.message);
  }
};

show("call.call-number", () => call.call(1));
show("call.call-null", () => call.call(null));
show("call.call-object", () => call.call({}));
show("apply.call-number", () => apply.call(1));
show("apply.call-undefined", () => apply.call(undefined));
show("to-string", () => Function.prototype.toString.call(1));
show("bind", () => Function.prototype.bind.call(1));
