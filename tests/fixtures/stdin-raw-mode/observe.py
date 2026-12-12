"""Run a command with its streams on a PTY and report every byte it wrote,
base64-encoded, with its exit code.

--steps=FILE names a JSON list of steps applied in order, each waiting for
the program's output to contain its "wait" marker: "echo" sets or clears the
terminal's ECHO flag from outside the program, "write" types bytes into the
terminal, and "close" closes it so the program reads end of input. With
--hangup-after=MARKER stdin gets its own PTY, whose master this closes at
that marker, hanging the terminal up under the program.
"""
import base64, json, os, pty, select, subprocess, sys, termios, time


def write_all(fd, data):
    while data:
        data = data[os.write(fd, data):]


def main():
    argv = sys.argv[1:]
    steps = []
    hangup = None
    while argv and argv[0].startswith("--"):
        option, _, value = argv.pop(0)[2:].partition("=")
        if option == "steps":
            with open(value) as handle:
                steps = json.load(handle)
        elif option == "hangup-after":
            hangup = value
        else:
            raise SystemExit(f"observe.py: unknown option {option}")
    master, slave = pty.openpty()
    stdin_master, stdin_slave = pty.openpty() if hangup is not None else (None, None)
    proc = subprocess.Popen(
        argv,
        stdin=slave if stdin_slave is None else stdin_slave,
        stdout=slave,
        stderr=slave,
    )
    if stdin_slave is not None:
        os.close(stdin_slave)
    data = bytearray()
    pending = list(steps)
    hung_up = False
    deadline = time.monotonic() + 10
    while master is not None and time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            data.extend(chunk)
        elif proc.poll() is not None:
            break
        if hangup is not None and not hung_up and hangup.encode() in data:
            os.close(stdin_master)
            hung_up = True
        while pending and pending[0]["wait"].encode() in data:
            step = pending.pop(0)
            if "echo" in step:
                flags = termios.tcgetattr(slave)
                if step["echo"]:
                    flags[3] |= termios.ECHO
                else:
                    flags[3] &= ~termios.ECHO
                termios.tcsetattr(slave, termios.TCSANOW, flags)
            if "write" in step:
                write_all(master, step["write"].encode())
            if step.get("close"):
                os.close(master)
                master = None
                break
    proc.wait(timeout=10)
    print(json.dumps({"out": base64.b64encode(bytes(data)).decode(), "code": proc.returncode}))


main()
