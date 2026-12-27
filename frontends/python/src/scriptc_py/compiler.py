"""Compile a typed Python file to a scriptc IR envelope, and optionally a binary."""

from __future__ import annotations

import ast
import json
import os
import shlex
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from . import ir, lower, mypy_adapter
from .errors import FrontendError

Json = dict[str, Any]
__version__ = "0.5.2"

DIFFERENTIAL_ENV = "SCRIPTC"


def compile_source(source: str, path: str = "<memory>", *, type_check: bool = False) -> Json:
    """Lower `source` to an envelope. `type_check` runs mypy when `path` is real."""

    tree = ast.parse(source, filename=path)
    if type_check and path != "<memory>":
        mypy_adapter.check(path)
    functions, entry, capabilities = lower.lower_source(path, source, tree)
    module = ir.ir_module(path, functions, entry)
    return ir.envelope(path, source, module, __version__, capabilities)


def compile_file(path: str | Path) -> Json:
    """Type-check with the pinned mypy, then lower the file to an envelope."""

    resolved = Path(path)
    source = resolved.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(resolved))
    mypy_adapter.check(str(resolved))
    functions, entry, capabilities = lower.lower_source(str(resolved), source, tree)
    module = ir.ir_module(str(resolved), functions, entry)
    return ir.envelope(str(resolved), source, module, __version__, capabilities)


def write_envelope(envelope: Json, path: str | Path) -> None:
    Path(path).write_text(json.dumps(envelope, indent=2) + "\n", encoding="utf-8")


def find_scriptc(explicit: str | None) -> list[str] | None:
    if explicit:
        return shlex.split(explicit)
    from_env = os.environ.get(DIFFERENTIAL_ENV)
    if from_env:
        return shlex.split(from_env)
    found = shutil.which("scriptc")
    return [found] if found is not None else None


def build(envelope: Json, out: str | Path, scriptc: str | None = None, *, emit: str = "exe") -> None:
    """Link `envelope` with `scriptc build-ir`; raise FrontendError on refusal."""

    command = find_scriptc(scriptc)
    if command is None:
        raise FrontendError(
            "<scriptc>",
            1,
            1,
            "no scriptc command found; pass --scriptc or set SCRIPTC",
        )
    with tempfile.TemporaryDirectory(prefix="scriptc-py-") as directory:
        envelope_path = Path(directory) / "program.ir.json"
        write_envelope(envelope, envelope_path)
        args = [*command, "build-ir", str(envelope_path), "-o", str(out), "--emit", emit]
        result = subprocess.run(args, text=True, capture_output=True, check=False)
    if result.returncode != 0:
        message = (result.stderr or result.stdout).strip() or "scriptc build-ir failed"
        raise FrontendError("<scriptc>", 1, 1, message)
