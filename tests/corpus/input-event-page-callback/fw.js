export function onInput(callback) {
  callback({ data: "x", inputType: "insertText", isComposing: false, detail: 3 });
}

export function onKey(callback) {
  callback({ key: "a", code: "KeyA", repeat: false, isComposing: false, detail: 1 });
}

export function onMouse(callback) {
  callback({ button: 2, clientX: 5, clientY: 6, detail: 1 });
}

export function onUi(callback) {
  callback({ detail: 4 });
}

export function onTarget(callback) {
  return callback({ target: { value: "target" }, data: null, inputType: "", isComposing: false, detail: 0 });
}
