from __future__ import annotations

from typing import Any

from scriptc_py import compile_source

Json = dict[str, Any]


def function(envelope: Json, name: str) -> Json:
    for item in envelope["module"]["functions"]:
        if item["name"] == name:
            return item
    raise AssertionError(f"function {name} not found")


def entry(envelope: Json) -> Json:
    return function(envelope, envelope["module"]["entry"])


def test_hello_lowers_to_one_stdout_write() -> None:
    envelope = compile_source('print("hello, world")\n', "hello.py")
    body = entry(envelope)["body"]
    assert len(body) == 1
    statement = body[0]
    assert statement["kind"] == "exprStmt"
    call = statement["expr"]
    assert call["kind"] == "libCall"
    assert call["fn"] == "process.stdoutWrite"
    text = call["args"][0]
    assert text["kind"] == "strConcat"
    assert text["right"]["kind"] == "strLit"
    assert text["right"]["value"] == "\n"


def test_int_literals_parse_exactly() -> None:
    envelope = compile_source("print(12345678901234567890)\n", "ints.py")
    write = entry(envelope)["body"][0]["expr"]
    number = write["args"][0]["left"]["args"][0]
    assert number["kind"] == "libCall"
    assert number["fn"] == "bigint.parse"
    assert number["args"][0]["value"] == "12345678901234567890"


def test_function_call_and_bigint_add() -> None:
    source = "def add(a: int, b: int) -> int:\n    return a + b\n\nprint(add(2, 3))\n"
    envelope = compile_source(source, "add.py")
    add = function(envelope, "add")
    ret = add["body"][0]
    assert ret["kind"] == "return"
    assert ret["value"]["kind"] == "libCall"
    assert ret["value"]["fn"] == "bigint.add"
    call = entry(envelope)["body"][0]["expr"]["args"][0]["left"]["args"][0]
    assert call["kind"] == "call"
    assert call["callee"] == "add"


def test_for_range_lowers_to_a_while_loop() -> None:
    envelope = compile_source("for i in range(3):\n    print(i)\n", "loop.py")
    body = entry(envelope)["body"]
    assert body[0]["kind"] == "varDecl"
    assert body[1]["kind"] == "while"
    assert body[1]["cond"]["kind"] == "bin"


def test_string_operations_use_string_nodes() -> None:
    envelope = compile_source('print("a" + "b")\n', "strings.py")
    concat = entry(envelope)["body"][0]["expr"]["args"][0]["left"]
    assert concat["kind"] == "strConcat"
    ordered = compile_source('print("a" < "b")\n', "cmp.py")
    compare = entry(ordered)["body"][0]["expr"]["args"][0]["left"]["cond"]
    assert compare["kind"] == "strCmp"


def test_condition_truthiness_is_explicit() -> None:
    envelope = compile_source('if 1:\n    print("x")\n', "truth.py")
    condition = entry(envelope)["body"][0]["cond"]
    assert condition["kind"] == "libCall"
    assert condition["fn"] == "bigint.truthy"


def test_main_guard_is_inlined_into_the_entry() -> None:
    source = 'def main() -> None:\n    print("ok")\n\n\nif __name__ == "__main__":\n    main()\n'
    envelope = compile_source(source, "guard.py")
    assert function(envelope, "main")["body"][0]["kind"] == "exprStmt"
    assert entry(envelope)["body"][0]["expr"]["kind"] == "call"


def test_envelope_declares_the_public_format() -> None:
    envelope = compile_source("print(1)\n", "one.py")
    assert envelope["format"] == "scriptc-ir"
    assert envelope["formatVersion"] == 1
    assert envelope["irVersion"] == 17
    assert envelope["capabilities"] == ["core-static"]
    assert envelope["sources"][0]["file"] == "one.py"
