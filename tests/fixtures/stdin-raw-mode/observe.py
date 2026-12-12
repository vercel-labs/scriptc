"""Run a command with stdin, stdout and stderr on one PTY and report every
byte it wrote, base64-encoded, with its exit code.

--termios-after=MARKER appends the terminal's VMIN and VTIME to the report
once the program prints the marker. The PTY starts with VMIN 7 and VTIME 9,
so a mode that leaves both alone shows the inherited values."""
import base64, json, os, pty, select, subprocess, sys, termios


def value(cc, index):
    item = cc[index]
    return item if isinstance(item, int) else ord(item)


argv = sys.argv[1:]
after = None
while argv and argv[0].startswith("--"):
    option, _, option_value = argv.pop(0)[2:].partition("=")
    if option != "termios-after":
        raise SystemExit(f"observe.py: unknown option {option}")
    after = option_value.encode()
master, slave = pty.openpty()
started = termios.tcgetattr(slave)
started[6][termios.VMIN] = 7
started[6][termios.VTIME] = 9
termios.tcsetattr(slave, termios.TCSANOW, started)
probe = os.open(os.ttyname(slave), os.O_RDWR | os.O_NOCTTY) if after is not None else -1
proc = subprocess.Popen(argv, stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
data = bytearray()
sampled = False
while True:
    ready = select.select([master], [], [], 10)[0]
    if not ready:
        break
    try:
        chunk = os.read(master, 65536)
    except OSError:
        break
    if not chunk:
        break
    data.extend(chunk)
    if after is not None and not sampled and after in data:
        cc = termios.tcgetattr(probe)[6]
        data.extend(f"[vmin={value(cc, termios.VMIN)} vtime={value(cc, termios.VTIME)}]\n".encode())
        os.close(probe)
        probe = -1
        sampled = True
if probe >= 0:
    os.close(probe)
proc.wait(timeout=10)
os.close(master)
print(json.dumps({"out": base64.b64encode(bytes(data)).decode(), "code": proc.returncode}))
