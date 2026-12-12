'use strict';
// A prompt set from JavaScript is not a string: getPrompt() answers the
// stored value itself, and an interface that is not a terminal has no cursor.
const readline = require('node:readline');
const readlinePromises = require('node:readline/promises');
const { PassThrough, Readable, Writable } = require('node:stream');

function quiet() {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
}

const plain = readline.createInterface({ input: new PassThrough(), output: quiet(), terminal: false });
console.log('cursor', plain.cursor, typeof plain.cursor, `${plain.cursor}`);
plain.write('ignored');
console.log('after write', plain.cursor, JSON.stringify(plain.line));
plain.close();
console.log('after close', plain.cursor, `${plain.cursor}`);

const promised = readlinePromises.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: false,
});
console.log('promises cursor', promised.cursor, typeof promised.cursor);
promised.close();

const prompt = readline.createInterface({ input: new PassThrough(), output: quiet() });
for (const value of [null, undefined, false, 0, Number.NaN, '', 7n, 'text']) {
  prompt.setPrompt(value);
  console.log('prompt', typeof value, typeof prompt.getPrompt(), prompt.getPrompt() === value);
}
const holder = { toString() { return 'HOLDER'; } };
prompt.setPrompt(holder);
console.log('object prompt', prompt.getPrompt() === holder, String(prompt.getPrompt()));
prompt.setPrompt(Symbol.for('tag'));
console.log('symbol prompt', typeof prompt.getPrompt(), prompt.getPrompt() === Symbol.for('tag'));
prompt.close();

const chained = readline
  .createInterface({ input: Readable.from(['one\ntwo\n']), terminal: false })
  .on('line', (line) => console.log('line', line))
  .addListener('close', () => console.log('close'));
console.log('chain is the interface', chained instanceof readline.Interface);
console.log('line listeners', chained.listenerCount('line'));

function make(lines) {
  return readline.createInterface({ input: Readable.from(lines), terminal: false });
}

const dynamic = make(['three\n']);
const chainedDynamic = dynamic.on('line', (line) => console.log('dynamic', line)).on('close', () => console.log('dynamic close'));
console.log('dynamic chain identity', chainedDynamic === dynamic);

const factory = { make };
const boxed = factory.make(['four\n']);
const chainedBoxed = boxed.once('line', (line) => console.log('boxed', line)).on('close', () => console.log('boxed close'));
console.log('boxed chain identity', chainedBoxed === boxed);

const stored = readline.createInterface({ input: new PassThrough(), output: quiet() });
stored.setPrompt(JSON.parse('42'));
const readPrompt = stored.getPrompt();
console.log('stored prompt', typeof readPrompt, readPrompt);
function ownInterface() {
  const local = readline.createInterface({ input: new PassThrough(), output: quiet() });
  local.setPrompt(JSON.parse('{"kind":"object"}'));
  const held = local.getPrompt();
  console.log('scoped prompt', typeof held, JSON.stringify(held));
  local.close();
}
ownInterface();
stored.close();

for (const option of [42, null, 0, '', false, undefined, NaN, { toString() { return 'OPT'; } }]) {
  const rl = readline.createInterface({
    input: new PassThrough(),
    output: quiet(),
    terminal: false,
    prompt: option,
  });
  const got = rl.getPrompt();
  console.log('option prompt', typeof option, typeof got, JSON.stringify(got), got === option);
  rl.close();
}

const terminalPrompt = readline.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: true,
  prompt: 42,
});
console.log('terminal option prompt', typeof terminalPrompt.getPrompt(), JSON.stringify(terminalPrompt.getCursorPos()));
terminalPrompt.close();
function stdinPrompt(json) {
  const held = JSON.parse(json);
  const iface = readline.createInterface({ input: process.stdin, prompt: held });
  console.log('stdin prompt', json, typeof iface.getPrompt(), JSON.stringify(iface.getPrompt()));
  iface.close();
}
stdinPrompt('42');
stdinPrompt('null');
stdinPrompt('"text"');

function stdinAbsent() {
  const held = undefined;
  const iface = readline.createInterface({ input: process.stdin, prompt: held });
  console.log('stdin absent prompt', JSON.stringify(iface.getPrompt()));
  iface.close();
}
stdinAbsent();
