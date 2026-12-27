// Reading a field that one union arm declares as a promise and another as a
// program-defined thenable is refused: the read would build a maybe-promise
// union whose data arm `await` and an async `return` treat as a plain value,
// so the thenable's `then` would never run.
class Thenable {
  then(_onFulfilled: (value: void) => void, _onRejected?: (reason: unknown) => void): void {}
}
interface PromiseArm {
  kind: "promise";
  value: Promise<void>;
}
interface ThenableArm {
  kind: "thenable";
  value: Thenable;
}

async function read(u: PromiseArm | ThenableArm): Promise<void> {
  return u.value;
}

const arm: PromiseArm = { kind: "promise", value: Promise.resolve() };
void read(arm);
