// An open runtime consumer that can hold the instance still sees the class's
// getters after the checked-dynamic boundary, and a dynamic read keeps
// answering them.
class Settings {
  label = "x";
  get modal(): boolean {
    return true;
  }
}

const value: any = new Settings();
structuredClone(value);
console.log(String(value.modal), value.label);
