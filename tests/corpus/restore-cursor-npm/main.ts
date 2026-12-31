// restore-cursor 4.0.0 (the published package) and its dependencies
// onetime 5.1.0, mimic-fn 2.1.0 and signal-exit 3.0.7 compile as one native
// graph: restore-cursor registers the cursor-restoring escape write
// through signal-exit's exit listener, once.
import restoreCursor from 'restore-cursor';

restoreCursor();
restoreCursor();
console.log('body');
