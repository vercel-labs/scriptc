"""The type gate: the pinned mypy `--strict` check behind one adapter.

The subset rule is that a program is accepted only when mypy reports no
errors. The adapter parses mypy's diagnostics into `FrontendError`s so a
refusal names the same Python span as the frontend's own checks.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from .errors import FrontendError

_DIAGNOSTIC = re.compile(r"^(?P<path>.+?):(?P<line>\d+):(?P<column>\d+): error: (?P<message>.*)$")


def check(path: str) -> None:
    """Run the pinned mypy in strict mode over `path`, or refuse the program.

    Building an untrusted project must not execute its code. mypy otherwise
    reads the nearest mypy.ini/pyproject.toml (and imports its plugins), and
    `python -m mypy` puts the current directory on sys.path, where a project
    can shadow mypy itself. The check therefore uses a config we write, an
    isolated interpreter started outside the project, and no inherited
    PYTHONPATH."""

    source = str(Path(path).resolve())
    with tempfile.TemporaryDirectory(prefix="scriptc-py-mypy-") as directory:
        config = Path(directory) / "mypy.ini"
        config.write_text("[mypy]\nstrict = True\n", encoding="utf-8")
        environment = {
            key: value
            for key, value in os.environ.items()
            if key not in ("PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP")
        }
        environment["PYTHONPATH"] = ""
        environment["PYTHONNOUSERSITE"] = "1"
        environment["PYTHONSAFEPATH"] = "1"
        result = subprocess.run(
            [
                sys.executable,
                "-I",
                "-P",
                "-m",
                "mypy",
                "--config-file",
                str(config),
                "--strict",
                "--no-error-summary",
                "--show-column-numbers",
                "--cache-dir",
                str(Path(directory) / "cache"),
                source,
            ],
            cwd=directory,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )
    if result.returncode == 0:
        return
    output = "\n".join(part for part in (result.stdout, result.stderr) if part)
    for line in output.splitlines():
        match = _DIAGNOSTIC.match(line.strip())
        if match is not None:
            raise FrontendError(
                match.group("path"),
                int(match.group("line")),
                int(match.group("column")),
                match.group("message"),
            )
    raise FrontendError(
        path,
        1,
        1,
        "mypy --strict failed without a source diagnostic"
        + (f": {output.strip()}" if output.strip() else ""),
    )


def available() -> bool:
    """Whether the pinned mypy is importable in this interpreter."""

    result = subprocess.run(
        [sys.executable, "-c", "import mypy"],
        capture_output=True,
        text=True,
        check=False,
    )
    return result.returncode == 0


def version() -> str:
    """The installed mypy version, for the envelope producer note."""

    try:
        import mypy.version

        return str(mypy.version.__version__)
    except Exception:  # pragma: no cover - a missing oracle is reported by check()
        return "unavailable"


def source_paths(path: str) -> Path:
    return Path(path).resolve()
