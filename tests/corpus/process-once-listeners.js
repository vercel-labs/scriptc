// process.once on a signal leaves process.listeners when it fires, on
// process.emit and on a real delivery alike, and off() removes it from both
// the shadow and the runtime registry. A listener registered with on() is
// untouched by either.
const log = (text) => process.stdout.write(text + '\n');

const on = () => log('on');
const onceA = () => log('onceA');
process.on('SIGUSR2', on);
process.once('SIGUSR2', onceA);
log('before ' + process.listeners('SIGUSR2').length);
log('original ' + (process.listeners('SIGUSR2')[1] === onceA));

process.emit('SIGUSR2');
log('after emit ' + process.listeners('SIGUSR2').length);

const onceB = () => log('onceB');
process.once('SIGUSR2', onceB);
process.off('SIGUSR2', onceB);
log('after off ' + process.listeners('SIGUSR2').length);
process.emit('SIGUSR2');

process.kill(process.pid, 'SIGUSR2');
setTimeout(() => log('end ' + process.listeners('SIGUSR2').length), 100);
