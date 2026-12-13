// An Error subclass that declares its own field has a layout an Error does
// not fill, so its constructor's return of an existing Error still refuses,
// even when the field is optional and TypeScript accepts the return.
class CodedView extends Error {
  code?: number;
  constructor(error: Error) {
    super();
    return error;
  }
}
console.log(new CodedView(new Error("original")).message);
