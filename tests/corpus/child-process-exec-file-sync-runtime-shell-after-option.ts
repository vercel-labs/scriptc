// execFileSync's `shell` option is read after every other member, so a
// runtime value in any position launches through /bin/sh at run time.
import { execFileSync } from 'node:child_process';

const enabled: boolean = true;
const disabled: boolean | undefined = undefined;
const anyPath: any = '/bin/sh';
const bad: any = 7;

console.log(execFileSync('echo a', [], { encoding: 'utf8', stdio: 'pipe', shell: enabled }).trim());
console.log(execFileSync('echo', ['b'], { encoding: 'utf8', timeout: 500, shell: disabled }).trim());
console.log(execFileSync('echo hi', [], { encoding: 'utf8', shell: anyPath }).trim());
try {
  execFileSync('echo', ['d'], { encoding: 'utf8', shell: bad });
} catch (error) {
  const typed = error as { code?: string; message?: string };
  console.log(typed.code, JSON.stringify(typed.message));
}
