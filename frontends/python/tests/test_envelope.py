from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from scriptc_py import compile_file, write_envelope

ROOT = Path(__file__).resolve().parents[3]
FIXTURES = sorted((ROOT / "conformance" / "python" / "m1").glob("*.py"))

pytestmark = pytest.mark.skipif(
    shutil.which("pnpm") is None or not (ROOT / "packages/compiler/src/index.ts").exists(),
    reason="the compiler checkout and pnpm are needed to run the external validator",
)


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda path: path.stem)
def test_the_real_validator_accepts_every_fixture(fixture: Path, tmp_path: Path) -> None:
    envelope = compile_file(fixture)
    target = tmp_path / "program.ir.json"
    write_envelope(envelope, target)
    result = subprocess.run(
        [
            "pnpm",
            "exec",
            "tsx",
            "frontends/python/tools/validate-envelope.mjs",
            str(target),
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr or result.stdout


def test_the_envelope_is_json() -> None:
    envelope = compile_file(FIXTURES[0])
    assert json.loads(json.dumps(envelope))["format"] == "scriptc-ir"
