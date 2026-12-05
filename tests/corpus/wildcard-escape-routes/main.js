// @ts-check
// A package's wildcard write reaching an instance carried in an array or
// object literal, answered by a callback the package calls (it writes through
// the callback's return value itself), or passed through
// Function.prototype.call/apply/bind: every route keeps its class's marks, so
// the replacement the package writes is what the later direct call answers.
// Each route uses its own class so a route that already escaped cannot mask a
// route that did not.
import { replace, replaceEach, mutateInRecord, install, installLabel } from "stub-routes";

class InArray {
  work() {
    return 1;
  }
}
class InRecord {
  label() {
    return "worker";
  }
}
class FromCallback {
  work() {
    return 1;
  }
}
class FromNamed {
  label() {
    return "worker";
  }
}
class ViaCall {
  work() {
    return 1;
  }
}
class ViaApply {
  label() {
    return "worker";
  }
}
class ViaBind {
  work() {
    return 1;
  }
}

const inArray = new InArray();
replaceEach([inArray], "work", () => 42);
console.log(inArray.work());

const inRecord = new InRecord();
mutateInRecord({ target: inRecord }, "label", () => "in-record");
console.log(inRecord.label());

const fromCallback = new FromCallback();
install(() => fromCallback, "work");
console.log(fromCallback.work());

const fromNamed = new FromNamed();
function give() {
  return fromNamed;
}
installLabel(give, "label");
console.log(fromNamed.label());

const viaCall = new ViaCall();
replace.call(undefined, viaCall, "work", () => 42);
console.log(viaCall.work());

const viaApply = new ViaApply();
replace.apply(undefined, [viaApply, "label", () => "applied"]);
console.log(viaApply.label());

const viaBind = new ViaBind();
const bound = replace.bind(undefined, viaBind, "work");
bound(() => 42);
console.log(viaBind.work());
