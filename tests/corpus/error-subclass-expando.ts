// An Error subclass instance takes expando properties. Its hierarchy keeps
// an Error's slots and its own name and message order, so the extras fast
// path is off: the checks below pin that a dynamic store, a read, a presence
// question and a delete of such a name answer exactly as Node's do, with the
// slots and the keys intact.
export {};

class AppError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

function report(run: () => void): void {
  try {
    run();
    console.log("no error");
  } catch (e) {
    console.log((e as Error).name + ": " + (e as Error).message);
  }
}

const failed: any = new AppError("boom", 7);
console.log(failed instanceof AppError, failed instanceof Error, failed.message, failed.code);
console.log(failed.name, Object.keys(failed).join(","));

failed.context = "retry";
console.log(failed.context, "context" in failed, Object.keys(failed).join(","));
failed.context = "drop";
console.log(failed.context, Object.keys(failed).join(","));

delete failed.context;
console.log("context" in failed, Object.keys(failed).join(","));
console.log(failed.context, failed.message, typeof failed.stack);

failed.detail = 1;
console.log(JSON.stringify(Object.keys(failed)), failed.detail);
delete failed.detail;
console.log(JSON.stringify(Object.keys(failed)), failed.detail);

// A slot name keeps its own property and its slot in step.
failed.message = "second";
console.log(failed.message, Object.keys(failed).join(","));
report(() => {
  delete failed.message;
});
console.log(failed.message, typeof failed.message);

// The error a throw delivers keeps what the program stored on the value.
function raise(): void {
  const thrown: any = new AppError("raised", 3);
  thrown.marker = "kept";
  throw thrown;
}
try {
  raise();
} catch (e) {
  const caught: any = e;
  console.log(caught.marker, caught.code, caught.message, Object.keys(caught).join(","));
}
