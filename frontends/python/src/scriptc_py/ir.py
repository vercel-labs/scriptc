"""Small builders for the scriptc IR nodes this frontend emits.

JSON is the IR's own shape; these helpers keep the lowering readable and make
every node carry the source location and resolved type the IR requires.
"""

from __future__ import annotations

from typing import Any

IR_VERSION = 17
FORMAT_VERSION = 1
RUNTIME_ABI_MIN = 54
RUNTIME_ABI_MAX = 54

Json = dict[str, Any]


def src_loc(file: str, start: int, end: int) -> Json:
    return {"file": file, "start": start, "end": end}


def t_bigint() -> Json:
    return {"kind": "bigint"}


def t_bool() -> Json:
    return {"kind": "bool"}


def t_f64() -> Json:
    return {"kind": "f64"}


def t_string() -> Json:
    return {"kind": "string"}


def t_bytes_u8() -> Json:
    return {"kind": "bytes", "elem": "u8"}


def t_void() -> Json:
    return {"kind": "void"}


def str_lit(value: str, loc: Json) -> Json:
    return {"kind": "strLit", "value": value, "type": t_string(), "loc": loc}


def bool_lit(value: bool, loc: Json) -> Json:
    return {"kind": "boolLit", "value": value, "type": t_bool(), "loc": loc}


def f64_lit(value: float, loc: Json) -> Json:
    return {"kind": "numLit", "value": value, "type": t_f64(), "loc": loc}


def var_ref(local_id: str, type_: Json, loc: Json) -> Json:
    return {"kind": "varRef", "localId": local_id, "type": type_, "loc": loc}


def lib_call(fn: str, args: list[Json], type_: Json, loc: Json) -> Json:
    return {"kind": "libCall", "fn": fn, "args": args, "type": type_, "loc": loc}


def call(callee: str, args: list[Json], type_: Json, loc: Json) -> Json:
    return {"kind": "call", "callee": callee, "args": args, "type": type_, "loc": loc}


def bin_op(op: str, left: Json, right: Json, type_: Json, loc: Json) -> Json:
    return {"kind": "bin", "op": op, "left": left, "right": right, "type": type_, "loc": loc}


def unary(op: str, operand: Json, type_: Json, loc: Json) -> Json:
    return {"kind": "unary", "op": op, "operand": operand, "type": type_, "loc": loc}


def logical(op: str, left: Json, right: Json, type_: Json, loc: Json) -> Json:
    return {"kind": "logical", "op": op, "left": left, "right": right, "type": type_, "loc": loc}


def ternary(cond: Json, then: Json, else_: Json, type_: Json, loc: Json) -> Json:
    return {
        "kind": "ternary",
        "cond": cond,
        "then": then,
        "else_": else_,
        "type": type_,
        "loc": loc,
    }


def str_concat(left: Json, right: Json, loc: Json) -> Json:
    return {"kind": "strConcat", "left": left, "right": right, "type": t_string(), "loc": loc}


def str_eq(left: Json, right: Json, negated: bool, loc: Json) -> Json:
    return {
        "kind": "strEq",
        "negated": negated,
        "left": left,
        "right": right,
        "type": t_bool(),
        "loc": loc,
    }


def str_cmp(op: str, left: Json, right: Json, loc: Json) -> Json:
    return {"kind": "strCmp", "op": op, "left": left, "right": right, "type": t_bool(), "loc": loc}


def str_intrinsic(method: str, receiver: Json, args: list[Json], type_: Json, loc: Json) -> Json:
    return {
        "kind": "strIntrinsic",
        "method": method,
        "receiver": receiver,
        "args": args,
        "type": type_,
        "loc": loc,
    }


def var_decl(local_id: str, init: Json | None, loc: Json) -> Json:
    return {"kind": "varDecl", "localId": local_id, "init": init, "loc": loc}


def assign(local_id: str, value: Json, loc: Json) -> Json:
    return {"kind": "assign", "localId": local_id, "value": value, "loc": loc}


def expr_stmt(expr: Json, loc: Json) -> Json:
    return {"kind": "exprStmt", "expr": expr, "loc": loc}


def if_stmt(cond: Json, then: list[Json], else_: list[Json] | None, loc: Json) -> Json:
    return {"kind": "if", "cond": cond, "then": then, "else_": else_, "loc": loc}


def while_stmt(cond: Json, body: list[Json], loc: Json) -> Json:
    return {"kind": "while", "cond": cond, "body": body, "loc": loc}


def return_stmt(value: Json | None, loc: Json) -> Json:
    return {"kind": "return", "value": value, "loc": loc}


def break_stmt(loc: Json) -> Json:
    return {"kind": "break", "loc": loc}


def continue_stmt(loc: Json) -> Json:
    return {"kind": "continue", "loc": loc}


def bytes_intrinsic(method: str, receiver: Json, args: list[Json], type_: Json, loc: Json) -> Json:
    return {
        "kind": "bytesIntrinsic",
        "method": method,
        "receiver": receiver,
        "args": args,
        "type": type_,
        "loc": loc,
    }


def try_catch(
    try_body: list[Json],
    finally_body: list[Json] | None,
    loc: Json,
) -> Json:
    return {
        "kind": "tryCatch",
        "tryBody": try_body,
        "catchBody": None,
        "catchLocalId": None,
        "finallyBody": finally_body,
        "loc": loc,
    }


def ir_param(local_id: str, name: str, type_: Json) -> Json:
    return {"localId": local_id, "name": name, "type": type_}


def ir_local(local_id: str, name: str, type_: Json, mutable: bool) -> Json:
    return {"id": local_id, "name": name, "type": type_, "mutable": mutable}


def ir_function(
    name: str,
    params: list[Json],
    return_type: Json,
    locals_: list[Json],
    body: list[Json],
    loc: Json,
) -> Json:
    return {
        "name": name,
        "params": params,
        "returnType": return_type,
        "locals": locals_,
        "body": body,
        "loc": loc,
    }


def ir_module(source_file: str, functions: list[Json], entry: str) -> Json:
    return {
        "irVersion": IR_VERSION,
        "sourceFile": source_file,
        "functions": functions,
        "entry": entry,
    }


def envelope(
    source_file: str,
    source_text: str,
    module: Json,
    producer_version: str,
    capabilities: list[str] | None = None,
) -> Json:
    return {
        "format": "scriptc-ir",
        "formatVersion": FORMAT_VERSION,
        "irVersion": IR_VERSION,
        "runtimeAbi": {"min": RUNTIME_ABI_MIN, "max": RUNTIME_ABI_MAX},
        "capabilities": capabilities or ["core-static"],
        "producer": {"name": "scriptc-py", "version": producer_version},
        "sources": [{"file": source_file, "text": source_text}],
        "module": module,
    }
