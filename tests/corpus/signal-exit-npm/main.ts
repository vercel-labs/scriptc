// signal-exit 3.0.7 (the published package) compiles from its own
// JavaScript: a sloppy CommonJS module that replaces process.emit and
// process.reallyExit, keeps one shared EventEmitter in
// process.__signal_exit_emitter__, and answers its listeners at exit.
import onExit from 'signal-exit';

const order: string[] = [];
const remove = onExit((code, signal) => {
  order.push('first');
  console.log('first', code, signal);
});
onExit((code, signal) => {
  console.log('second', code, signal, onExit.signals().includes('SIGINT'), order.join(','));
});
console.log('body', typeof remove);
remove();
onExit(() => {
  console.log('third');
});
