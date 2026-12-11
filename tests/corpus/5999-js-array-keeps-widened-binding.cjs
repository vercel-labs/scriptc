// A JavaScript `var` holds whatever its writes store. An initializer tsc
// types as a number followed by an untyped write widens the binding to the
// checked-dynamic representation, and an array holding it keeps that value
// instead of converting it to the initializer's number element type (which
// throws "expected number at $, got function" for a function).
// Node prints "function" twice.
function process(props) {
  var lane = 0;
  lane = props;
  var lanes = [lane];
  console.log(typeof lanes[0]);
}
function pick(props) {
  var lane = 0;
  lane = props;
  return [lane];
}
process(function () {});
console.log(typeof pick(function () {})[0]);
