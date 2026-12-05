class Gadget {
  static make() {
    return new Gadget();
  }
  label() {
    return "gadget";
  }
}
export const Widget = Gadget;
