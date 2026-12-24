from __future__ import annotations

import pytest

from scriptc_py import FrontendError, compile_source


@pytest.mark.parametrize(
    ("source", "message"),
    [
        ("x: float = 1.0\n", "only int, str, bool and None annotations"),
        ("def f(x):\n    return x\n", "needs a type annotation"),
        ("import math\n", "Import is not in the subset"),
        ("print([1, 2])\n", "containers are not in the subset"),
        ('print(f"{1}")\n', "f-strings are not in the subset"),
        ("def outer() -> None:\n    def inner() -> None:\n        pass\n", "nested functions"),
        ("print(7 // 2)\n", "floor division"),
        ("print(7 / 2)\n", "floor division"),
        ('print("x".upper())\n', "only calls to a plain name"),
        ("def f(*args: int) -> None:\n    pass\n", "*args and **kwargs"),
        ("def f(x: int = 1) -> None:\n    pass\n", "default parameter values"),
        ('print(1 < 2 < 3)\n', "chained comparisons"),
        ("x = None\n", "None cannot be stored"),
        ('print(1 + "a")\n', "operands must both be int"),
        ("for i in range(3, 10, 0):\n    print(i)\n", "nonzero integer literal"),
        ("for i in range(1, 2, n):\n    print(i)\n", "nonzero integer literal"),
    ],
)
def test_refusals_name_the_construct(source: str, message: str) -> None:
    with pytest.raises(FrontendError) as caught:
        compile_source(source, "bad.py")
    assert message in str(caught.value)
    assert str(caught.value).startswith("bad.py:")


def test_a_mistyped_assignment_is_refused() -> None:
    with pytest.raises(FrontendError) as caught:
        compile_source('x: int = "a"\n', "typed.py")
    assert "annotation says int" in str(caught.value)


def test_a_function_call_checks_its_arguments() -> None:
    source = "def f(x: int) -> int:\n    return x\n\nf(\"a\")\n"
    with pytest.raises(FrontendError) as caught:
        compile_source(source, "calls.py")
    assert "expects int" in str(caught.value)


def test_the_location_is_in_utf8_bytes() -> None:
    source = 'print("é")\nprint(1 / 2)\n'
    with pytest.raises(FrontendError) as caught:
        compile_source(source, "loc.py")
    assert caught.value.line == 2
