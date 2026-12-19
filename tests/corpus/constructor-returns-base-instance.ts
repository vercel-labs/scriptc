// A constructor may return an object an instance of an ancestor class when
// the class chain adds nothing to the ancestor's representation: the
// construction answers that object, with its identity, prototype and
// instanceof answers.
class ErrorView extends Error {
  constructor(error: Error) {
    super();
    return error;
  }
}

const original = new Error("original");
const view = new ErrorView(original);
console.log(view === original, view instanceof ErrorView, view instanceof Error, view.message);
console.log(view.constructor === Error, view.constructor === ErrorView, view.constructor.name);

// The returned object's own `constructor` property wins over its class.
const overridden = new Error("overridden");
(overridden as any).constructor = ErrorView;
const overriddenView = new ErrorView(overridden);
console.log(
  overriddenView.constructor === ErrorView,
  overriddenView.constructor === Error,
  overriddenView.constructor.name,
);

class Base {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
}
class Empty extends Base {
  constructor(instance: Base) {
    super(instance.value);
    return instance;
  }
}

const base = new Base(7);
const empty = new Empty(base);
console.log(empty === base, empty instanceof Empty, empty.value);
console.log(empty.constructor === Base, empty.constructor === Empty, empty.constructor.name);

class TypeErrorView extends TypeError {
  constructor(error: TypeError) {
    super();
    return error;
  }
}
const typeError = new TypeError("bad");
const typeView = new TypeErrorView(typeError);
console.log(typeView === typeError, typeView instanceof TypeError, typeView instanceof TypeErrorView);
console.log(
  typeView.constructor === TypeError,
  typeView.constructor === TypeErrorView,
  typeView.constructor.name,
);
