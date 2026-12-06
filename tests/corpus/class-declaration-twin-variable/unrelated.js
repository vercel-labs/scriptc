class Widget {
  static make() {
    return new Widget();
  }
  label() {
    return "unrelated";
  }
}
export function unrelatedLabel() {
  return new Widget().label();
}
