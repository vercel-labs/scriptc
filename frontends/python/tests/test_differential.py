"""End-to-end differential against CPython, through `scriptc build-ir`.

The test needs a `scriptc` command that can link a native binary. Set
`SCRIPTC` to it (`scriptc`, or `pnpm -s scriptc` in a checkout with the
native toolchain). Without it the test is skipped; the lowering and
validator tests above still run.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from scriptc_py import build, compile_file

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = sorted((ROOT / "conformance" / "python" / "m1").glob("*.py"))

pytestmark = pytest.mark.skipif(
    not os.environ.get("SCRIPTC"),
    reason="set SCRIPTC to a scriptc command that can link a native binary",
)


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda path: path.stem)
def test_program_matches_cpython(fixture: Path, tmp_path: Path) -> None:
    envelope = compile_file(fixture)
    binary = tmp_path / "program"
    build(envelope, binary)
    native = subprocess.run([str(binary)], capture_output=True, text=True, check=False)
    reference = subprocess.run(
        [sys.executable, str(fixture)], capture_output=True, text=True, check=False
    )
    assert native.stdout == reference.stdout
    assert native.returncode == reference.returncode
