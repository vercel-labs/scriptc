// An Error subclass constructor may return an existing Error while the
// subclass's instances stay typed. Reading one reflectively gives the
// subclass's instances a property table an Error does not have, so the
// return refuses.
class ErrorView extends Error {
  constructor(error: Error) {
    super();
    return error;
  }
}
const view = new ErrorView(new Error("original"));
console.log(view.constructor.name);
