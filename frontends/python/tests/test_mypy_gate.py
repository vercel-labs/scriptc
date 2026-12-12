from __future__ import annotations

from pathlib import Path

import pytest

from scriptc_py import FrontendError, compile_file


def test_an_untyped_definition_is_refused_by_mypy(tmp_path: Path) -> None:
    source = tmp_path / "untyped.py"
    source.write_text("def f(x):\n    return x\n", encoding="utf-8")
    with pytest.raises(FrontendError) as caught:
        compile_file(source)
    assert "annotation" in str(caught.value).lower()


def test_a_typed_file_compiles(tmp_path: Path) -> None:
    source = tmp_path / "typed.py"
    source.write_text("print(1 + 2)\n", encoding="utf-8")
    envelope = compile_file(source)
    assert envelope["module"]["functions"][-1]["name"] == "%entry"
