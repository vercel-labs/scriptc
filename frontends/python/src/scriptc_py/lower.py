"""Lower the typed Python subset to a scriptc IR module.

The subset is deliberately narrow: module-level statements and functions with
annotated parameters and returns, `int`, `str`, `bool`, `None`, arithmetic and
comparisons, `if`/`while`/`range` loops, `print`, `len`, `str`, `bool`, and
calls to functions in the same file. Every expression's type comes from an
annotation, a literal, or a called function's declared return; there is no
flow inference. Anything else is refused with its Python span.
"""

from __future__ import annotations

import ast
from dataclasses import dataclass, field
from typing import Any

from . import ir
from .errors import FrontendError

Json = dict[str, Any]


@dataclass(frozen=True)
class PyType:
    """A Python type in the subset, with the IR type it lowers to."""

    name: str
    ir_type: Json | None

    def require_ir(self) -> Json:
        if self.ir_type is None:
            raise AssertionError(f"{self.name} has no IR type")
        return self.ir_type


INT = PyType("int", ir.t_bigint())
STR = PyType("str", ir.t_string())
BOOL = PyType("bool", ir.t_bool())
NONE = PyType("none", None)
BYTES = PyType("bytes", ir.t_bytes_u8())

ANNOTATIONS: dict[str, PyType] = {"int": INT, "str": STR, "bool": BOOL}

_BINOPS = {
    ast.Add: "+",
    ast.Sub: "-",
    ast.Mult: "*",
}
_CMPOPS: dict[type[ast.cmpop], str] = {
    ast.Eq: "==",
    ast.NotEq: "!=",
    ast.Lt: "<",
    ast.LtE: "<=",
    ast.Gt: ">",
    ast.GtE: ">=",
}
_STR_CMPOPS = {"<": "<", "<=": "<=", ">": ">", ">=": ">="}


@dataclass
class Var:
    local_id: str
    name: str
    type: PyType
    mutable: bool


@dataclass
class FunctionSig:
    name: str
    params: list[tuple[str, PyType]]
    return_type: PyType
    node: ast.FunctionDef


class Scope:
    def __init__(self) -> None:
        self.vars: dict[str, Var] = {}
        self.locals: list[Var] = []
        # How many locals each name has declared so far: the index its next
        # declaration takes. `locals` keeps declaration order; this map keeps
        # an insert O(1) instead of a scan over the locals already declared.
        self._declarations: dict[str, int] = {}
        self.return_type: PyType | None = None
        self._temps = 0

    def add(self, name: str, type_: PyType, mutable: bool) -> Var:
        index = self._declarations.get(name, 0)
        self._declarations[name] = index + 1
        local_id = f"{name}.{index}"
        var = Var(local_id=local_id, name=name, type=type_, mutable=mutable)
        self.vars[name] = var
        self.locals.append(var)
        return var

    def temp(self, type_: PyType) -> Var:
        local_id = f"%t.{self._temps}"
        self._temps += 1
        var = Var(local_id=local_id, name=local_id, type=type_, mutable=True)
        self.locals.append(var)
        return var


class Lowering:
    def __init__(self, path: str, source: str, tree: ast.Module) -> None:
        self.path = path
        self.source = source
        self.tree = tree
        self.line_starts = _line_starts(source)
        self.functions: dict[str, FunctionSig] = {}
        self.top_scope = Scope()
        self.capabilities: set[str] = {"core-static"}
        self.helpers: dict[str, Json] = {}
        self._collect_functions()

    # ── source locations ─────────────────────────────────────────────────

    def loc(self, node: ast.AST) -> Json:
        line = getattr(node, "lineno", 1)
        column = getattr(node, "col_offset", 0)
        start = self.offset(line, column)
        end_line = getattr(node, "end_lineno", None)
        end_col = getattr(node, "end_col_offset", None)
        end = self.offset(end_line, end_col) if end_line and end_col is not None else start
        return ir.src_loc(self.path, start, end)

    def offset(self, line: int, column: int) -> int:
        return self.line_starts[line - 1] + column

    def error(self, node: ast.AST, message: str) -> FrontendError:
        line = getattr(node, "lineno", 1)
        column = getattr(node, "col_offset", 0)
        return FrontendError(self.path, line, column + 1, message)

    # ── signatures and annotations ───────────────────────────────────────

    def _collect_functions(self) -> None:
        for node in self.tree.body:
            if isinstance(node, ast.FunctionDef):
                self.functions[node.name] = self._signature(node)

    def _signature(self, node: ast.FunctionDef) -> FunctionSig:
        if node.decorator_list:
            raise self.error(node, "decorators are not in the subset yet")
        if node.args.vararg is not None or node.args.kwarg is not None:
            raise self.error(node, "*args and **kwargs are not in the subset")
        if node.args.kwonlyargs:
            raise self.error(node, "keyword-only parameters are not in the subset")
        if node.args.defaults or node.args.kw_defaults:
            raise self.error(node, "default parameter values are not in the subset")
        params: list[tuple[str, PyType]] = []
        for arg in node.args.args:
            if arg.annotation is None:
                raise self.error(arg, f"parameter '{arg.arg}' needs a type annotation")
            params.append((arg.arg, self.annotation_type(arg.annotation)))
        if node.returns is None:
            raise self.error(node, f"function '{node.name}' needs a return annotation")
        return FunctionSig(
            name=node.name,
            params=params,
            return_type=self.annotation_type(node.returns),
            node=node,
        )

    def annotation_type(self, node: ast.expr) -> PyType:
        if isinstance(node, ast.Name) and node.id in ANNOTATIONS:
            return ANNOTATIONS[node.id]
        if isinstance(node, ast.Constant) and node.value is None:
            return NONE
        raise self.error(
            node,
            "only int, str, bool and None annotations are in the subset"
            f" ({ast.unparse(node)!r} is not)",
        )

    # ── module ───────────────────────────────────────────────────────────

    def lower(self) -> tuple[list[Json], str, list[str]]:
        body = self.lower_top_level(self.tree.body)
        entry_scope = self.top_scope
        functions: list[Json] = []
        for sig in self.functions.values():
            functions.append(self.lower_function(sig))
        functions.extend(self.helpers.values())
        functions.append(
            ir.ir_function(
                name="%entry",
                params=[],
                return_type=ir.t_void(),
                locals_=[ir.ir_local(v.local_id, v.name, v.type.require_ir(), v.mutable) for v in entry_scope.locals],
                body=body,
                loc=ir.src_loc(self.path, 0, len(self.source.encode())),
            )
        )
        return functions, "%entry", sorted(self.capabilities)

    def lower_top_level(self, nodes: list[ast.stmt]) -> list[Json]:
        body: list[Json] = []
        for node in nodes:
            if isinstance(node, ast.FunctionDef):
                continue
            if isinstance(node, ast.If) and self.is_main_guard(node.test):
                body.extend(self.lower_statements(node.body, self.top_scope))
                continue
            body.extend(self.lower_statement(node, self.top_scope))
        return body

    @staticmethod
    def is_main_guard(test: ast.expr) -> bool:
        return (
            isinstance(test, ast.Compare)
            and isinstance(test.left, ast.Name)
            and test.left.id == "__name__"
            and len(test.ops) == 1
            and isinstance(test.ops[0], ast.Eq)
            and len(test.comparators) == 1
            and isinstance(test.comparators[0], ast.Constant)
            and test.comparators[0].value == "__main__"
        )

    def lower_function(self, sig: FunctionSig) -> Json:
        scope = Scope()
        scope.return_type = sig.return_type
        params: list[Json] = []
        for name, type_ in sig.params:
            var = scope.add(name, type_, mutable=False)
            params.append(ir.ir_param(var.local_id, name, type_.require_ir()))
        body = self.lower_statements(sig.node.body, scope)
        return ir.ir_function(
            name=sig.name,
            params=params,
            return_type=sig.return_type.require_ir() if sig.return_type is not NONE else ir.t_void(),
            locals_=[ir.ir_local(v.local_id, v.name, v.type.require_ir(), v.mutable) for v in scope.locals],
            body=body,
            loc=self.loc(sig.node),
        )

    # ── statements ───────────────────────────────────────────────────────

    def lower_statements(self, nodes: list[ast.stmt], scope: Scope) -> list[Json]:
        body: list[Json] = []
        for node in nodes:
            body.extend(self.lower_statement(node, scope))
        return body

    def lower_statement(self, node: ast.stmt, scope: Scope) -> list[Json]:
        loc = self.loc(node)
        if isinstance(node, ast.Expr):
            return [self.lower_expr_statement(node, scope)]
        if isinstance(node, ast.Assign):
            return self.lower_assign(node, scope)
        if isinstance(node, ast.AnnAssign):
            return self.lower_ann_assign(node, scope)
        if isinstance(node, ast.AugAssign):
            return self.lower_aug_assign(node, scope)
        if isinstance(node, ast.If):
            return [self.lower_if(node, scope)]
        if isinstance(node, ast.While):
            return [self.lower_while(node, scope)]
        if isinstance(node, ast.For):
            return self.lower_for(node, scope)
        if isinstance(node, ast.Return):
            return [self.lower_return(node, scope)]
        if isinstance(node, ast.Pass):
            return []
        if isinstance(node, ast.Break):
            return [ir.break_stmt(loc)]
        if isinstance(node, ast.Continue):
            return [ir.continue_stmt(loc)]
        if isinstance(node, ast.FunctionDef):
            raise self.error(node, "nested functions are not in the subset")
        raise self.error(node, f"{_statement_name(node)} is not in the subset")

    def lower_expr_statement(self, node: ast.Expr, scope: Scope) -> Json:
        if isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Name):
            if node.value.func.id == "print" and "print" not in self.functions:
                return self.lower_print(node.value, scope)
        value = self.lower_expr(node.value, scope)
        return ir.expr_stmt(value, self.loc(node))

    def lower_assign(self, node: ast.Assign, scope: Scope) -> list[Json]:
        if len(node.targets) != 1 or not isinstance(node.targets[0], ast.Name):
            raise self.error(node, "only assignment to a plain name is in the subset")
        name = node.targets[0].id
        type_ = self.expr_type(node.value, scope)
        if type_ is NONE:
            raise self.error(node, "None cannot be stored in a variable in this subset")
        value = self.lower_expr(node.value, scope)
        var = scope.vars.get(name)
        loc = self.loc(node)
        if var is None:
            var = scope.add(name, type_, mutable=True)
            return [ir.var_decl(var.local_id, value, loc)]
        if var.type != type_:
            raise self.error(node, f"'{name}' is {var.type.name}, not {type_.name}")
        var.mutable = True
        return [ir.assign(var.local_id, value, loc)]

    def lower_ann_assign(self, node: ast.AnnAssign, scope: Scope) -> list[Json]:
        if not isinstance(node.target, ast.Name):
            raise self.error(node, "only assignment to a plain name is in the subset")
        type_ = self.annotation_type(node.annotation)
        if type_ is NONE:
            raise self.error(node, "variables cannot be None in this subset")
        name = node.target.id
        loc = self.loc(node)
        var = scope.vars.get(name)
        if var is not None and var.type != type_:
            raise self.error(node, f"'{name}' is {var.type.name}, not {type_.name}")
        if node.value is None:
            if var is None:
                raise self.error(node, "a variable declaration needs an initializer")
            return []
        value_type = self.expr_type(node.value, scope)
        if value_type != type_:
            raise self.error(node.value, f"annotation says {type_.name}, value is {value_type.name}")
        value = self.lower_expr(node.value, scope)
        if var is None:
            var = scope.add(name, type_, mutable=True)
            return [ir.var_decl(var.local_id, value, loc)]
        var.mutable = True
        return [ir.assign(var.local_id, value, loc)]

    def lower_aug_assign(self, node: ast.AugAssign, scope: Scope) -> list[Json]:
        if not isinstance(node.target, ast.Name):
            raise self.error(node, "only augmented assignment to a plain name is in the subset")
        var = self.lookup(node.target.id, scope, node)
        op = _BINOPS.get(type(node.op))
        if op is None:
            raise self.error(node, "this augmented operator is not in the subset")
        if var.type is not INT:
            raise self.error(node, "augmented assignment is supported for int only")
        right = self.lower_expr(node.value, scope)
        if self.expr_type(node.value, scope) is not INT:
            raise self.error(node, "augmented assignment operands must be int")
        value = ir.lib_call(f"bigint.{_BIGINT_NAMES[op]}", [
            ir.var_ref(var.local_id, ir.t_bigint(), self.loc(node.target)),
            right,
        ], ir.t_bigint(), self.loc(node))
        var.mutable = True
        return [ir.assign(var.local_id, value, self.loc(node))]

    def lower_if(self, node: ast.If, scope: Scope) -> Json:
        cond = self.lower_condition(node.test, scope)
        then = self.lower_statements(node.body, scope)
        else_ = self.lower_statements(node.orelse, scope) if node.orelse else None
        return ir.if_stmt(cond, then, else_, self.loc(node))

    def lower_while(self, node: ast.While, scope: Scope) -> Json:
        if node.orelse:
            raise self.error(node, "while ... else is not in the subset")
        return ir.while_stmt(self.lower_condition(node.test, scope), self.lower_statements(node.body, scope), self.loc(node))

    def lower_for(self, node: ast.For, scope: Scope) -> list[Json]:
        if node.orelse:
            raise self.error(node, "for ... else is not in the subset")
        if not isinstance(node.target, ast.Name):
            raise self.error(node, "only a plain loop variable is in the subset")
        if not (
            isinstance(node.iter, ast.Call)
            and isinstance(node.iter.func, ast.Name)
            and node.iter.func.id == "range"
        ):
            raise self.error(node, "for loops iterate over range(...) only")
        if node.iter.keywords:
            raise self.error(node.iter, "range takes positional arguments only")
        if not 1 <= len(node.iter.args) <= 3:
            raise self.error(node.iter, "range takes one to three arguments")
        step = 1
        if len(node.iter.args) == 3:
            step_node = node.iter.args[2]
            literal = _int_literal(step_node)
            if literal is None or literal == 0:
                raise self.error(step_node, "range step must be a nonzero integer literal")
            step = literal
        for arg in node.iter.args:
            if self.expr_type(arg, scope) is not INT:
                raise self.error(arg, "range arguments must be int")
        args = [self.lower_expr(arg, scope) for arg in node.iter.args]
        loc = self.loc(node)
        if len(args) == 1:
            start = ir.lib_call(
                "bigint.parse", [ir.str_lit("0", loc)], ir.t_bigint(), loc
            )
            stop = args[0]
        else:
            start = args[0]
            stop = args[1]
        start_temp = scope.temp(INT)
        stop_temp = scope.temp(INT)
        counter = scope.temp(INT)
        zero = ir.lib_call("bigint.parse", [ir.str_lit("0", loc)], ir.t_bigint(), loc)
        body: list[Json] = [
            ir.var_decl(start_temp.local_id, start, loc),
            ir.var_decl(stop_temp.local_id, stop, loc),
            ir.var_decl(counter.local_id, ir.var_ref(start_temp.local_id, ir.t_bigint(), loc), loc),
        ]
        var = scope.vars.get(node.target.id)
        if var is None:
            var = scope.add(node.target.id, INT, mutable=True)
            body.append(ir.var_decl(var.local_id, zero, loc))
        else:
            if var.type is not INT:
                raise self.error(node.target, "loop variable must be int")
            var.mutable = True
        compare = "<" if step > 0 else ">"
        cond = self.bigint_compare(
            compare,
            ir.var_ref(counter.local_id, ir.t_bigint(), loc),
            ir.var_ref(stop_temp.local_id, ir.t_bigint(), loc),
            loc,
        )
        step_expr = ir.lib_call(
            "bigint.parse", [ir.str_lit(str(abs(step)), loc)], ir.t_bigint(), loc
        )
        increment = ir.assign(
            counter.local_id,
            ir.lib_call(
                "bigint.add" if step > 0 else "bigint.sub",
                [ir.var_ref(counter.local_id, ir.t_bigint(), loc), step_expr],
                ir.t_bigint(),
                loc,
            ),
            loc,
        )
        # The target is assigned from a private counter at the top of every
        # iteration, so rebinding it in the body cannot move the iteration.
        # The increment lives in a finally body, so `continue` (and `break`)
        # still advance the counter instead of spinning.
        iteration = [ir.assign(var.local_id, ir.var_ref(counter.local_id, ir.t_bigint(), loc), loc)]
        iteration.extend(self.lower_statements(node.body, scope))
        self.capabilities.add("exceptions")
        body.append(ir.while_stmt(cond, [ir.try_catch(iteration, [increment], loc)], loc))
        return body

    def lower_return(self, node: ast.Return, scope: Scope) -> Json:
        return_type = scope.return_type
        if return_type is None:
            raise self.error(node, "return outside a function")
        if node.value is None:
            if return_type is not NONE:
                raise self.error(node, "a non-None function must return a value")
            return ir.return_stmt(None, self.loc(node))
        if return_type is NONE:
            if isinstance(node.value, ast.Constant) and node.value.value is None:
                return ir.return_stmt(None, self.loc(node))
            raise self.error(node, "this function returns None")
        type_ = self.expr_type(node.value, scope)
        if type_ != return_type:
            raise self.error(node, f"return type is {return_type.name}, not {type_.name}")
        return ir.return_stmt(self.lower_expr(node.value, scope), self.loc(node))

    # ── conditions and truthiness ────────────────────────────────────────

    def lower_condition(self, node: ast.expr, scope: Scope) -> Json:
        type_ = self.expr_type(node, scope)
        if type_ not in (INT, STR, BOOL):
            raise self.error(node, f"a condition cannot be {type_.name}")
        value = self.lower_expr(node, scope)
        return self.truthy(value, type_, self.loc(node))

    def truthy(self, value: Json, type_: PyType, loc: Json) -> Json:
        if type_ is BOOL:
            return value
        if type_ is INT:
            return ir.lib_call("bigint.truthy", [value], ir.t_bool(), loc)
        length = ir.str_intrinsic("length", value, [], ir.t_f64(), loc)
        return ir.bin_op("!==", length, ir.f64_lit(0.0, loc), ir.t_bool(), loc)

    # ── expressions ──────────────────────────────────────────────────────

    def expr_type(self, node: ast.expr, scope: Scope) -> PyType:
        if isinstance(node, ast.Constant):
            value = node.value
            if isinstance(value, bool):
                return BOOL
            if isinstance(value, int):
                return INT
            if isinstance(value, str):
                return STR
            if value is None:
                return NONE
            raise self.error(node, f"literal {value!r} is not in the subset")
        if isinstance(node, ast.Name):
            return self.lookup(node.id, scope, node).type
        if isinstance(node, ast.UnaryOp):
            operand = self.expr_type(node.operand, scope)
            if isinstance(node.op, ast.Not):
                if operand not in (INT, STR, BOOL):
                    raise self.error(node, "not applies to bool, int or str here")
                return BOOL
            if isinstance(node.op, (ast.USub, ast.UAdd)):
                if operand is not INT:
                    raise self.error(node, "unary +/- applies to int only")
                return INT
            raise self.error(node, "this unary operator is not in the subset")
        if isinstance(node, ast.BinOp):
            left = self.expr_type(node.left, scope)
            right = self.expr_type(node.right, scope)
            if type(node.op) in _BINOPS:
                if left is INT and right is INT:
                    return INT
                if left is STR and right is STR and isinstance(node.op, ast.Add):
                    return STR
                raise self.error(node, "operands must both be int, or both str for +")
            if isinstance(node.op, (ast.FloorDiv, ast.Mod, ast.Div, ast.Pow)):
                raise self.error(node, "floor division, %, / and ** are not in the subset yet")
            raise self.error(node, "this binary operator is not in the subset")
        if isinstance(node, ast.Compare):
            if len(node.ops) != 1:
                raise self.error(node, "chained comparisons are not in the subset")
            left = self.expr_type(node.left, scope)
            right = self.expr_type(node.comparators[0], scope)
            if not ((left is INT and right is INT) or (left is STR and right is STR)):
                raise self.error(node, "comparison operands must both be int or both str")
            if type(node.ops[0]) not in _CMPOPS:
                raise self.error(node, "this comparison is not in the subset")
            return BOOL
        if isinstance(node, ast.BoolOp):
            if not isinstance(node.op, (ast.And, ast.Or)):
                raise self.error(node, "this boolean operator is not in the subset")
            for item in node.values:
                if self.expr_type(item, scope) is not BOOL:
                    raise self.error(node, "and/or operands must be bool in this subset")
            return BOOL
        if isinstance(node, ast.Call):
            return self.call_type(node, scope)
        if isinstance(node, ast.JoinedStr):
            raise self.error(node, "f-strings are not in the subset yet")
        if isinstance(node, (ast.List, ast.Dict, ast.Set, ast.Tuple)):
            raise self.error(node, "containers are not in the subset yet")
        raise self.error(node, f"{_expression_name(node)} is not in the subset")

    def call_type(self, node: ast.Call, scope: Scope) -> PyType:
        if not isinstance(node.func, ast.Name):
            raise self.error(node, "only calls to a plain name are in the subset")
        name = node.func.id
        if node.keywords:
            raise self.error(node, "keyword arguments are not in the subset")
        sig = self.functions.get(name)
        if sig is not None:
            if len(node.args) != len(sig.params):
                raise self.error(node, f"'{name}' takes {len(sig.params)} arguments")
            for arg, (_, param_type) in zip(node.args, sig.params, strict=True):
                arg_type = self.expr_type(arg, scope)
                if arg_type != param_type:
                    raise self.error(
                        arg, f"'{name}' expects {param_type.name}, not {arg_type.name}"
                    )
            return sig.return_type
        if name == "print":
            return NONE
        if name == "len":
            if len(node.args) != 1:
                raise self.error(node, "len takes one argument")
            if self.expr_type(node.args[0], scope) is not STR:
                raise self.error(node, "len is supported for str only")
            return INT
        if name == "str":
            if len(node.args) != 1:
                raise self.error(node, "str takes one argument")
            self.expr_type(node.args[0], scope)
            return STR
        if name == "bool":
            if len(node.args) != 1:
                raise self.error(node, "bool takes one argument")
            if self.expr_type(node.args[0], scope) not in (INT, STR, BOOL, NONE):
                raise self.error(node, "bool is supported for int, str, bool and None")
            return BOOL
        raise self.error(node, f"call to '{name}' is not a function in this file")

    def lower_expr(self, node: ast.expr, scope: Scope) -> Json:
        loc = self.loc(node)
        if isinstance(node, ast.Constant):
            value = node.value
            if isinstance(value, bool):
                return ir.bool_lit(value, loc)
            if isinstance(value, int):
                if value < 0:
                    raise self.error(node, "negative literals lower through unary minus")
                return ir.lib_call("bigint.parse", [ir.str_lit(str(value), loc)], ir.t_bigint(), loc)
            if isinstance(value, str):
                return ir.str_lit(value, loc)
            if value is None:
                raise self.error(node, "None is only valid in print, return and bool()")
            raise self.error(node, f"literal {value!r} is not in the subset")
        if isinstance(node, ast.Name):
            var = self.lookup(node.id, scope, node)
            return ir.var_ref(var.local_id, var.type.require_ir(), loc)
        if isinstance(node, ast.UnaryOp):
            if isinstance(node.op, ast.Not):
                operand = self.lower_expr(node.operand, scope)
                type_ = self.expr_type(node.operand, scope)
                return ir.unary("!", self.truthy(operand, type_, loc), ir.t_bool(), loc)
            if isinstance(node.op, ast.USub):
                if isinstance(node.operand, ast.Constant) and isinstance(node.operand.value, int):
                    value = -node.operand.value
                    return ir.lib_call("bigint.parse", [ir.str_lit(str(value), loc)], ir.t_bigint(), loc)
                return ir.lib_call("bigint.neg", [self.lower_expr(node.operand, scope)], ir.t_bigint(), loc)
            if isinstance(node.op, ast.UAdd):
                return self.lower_expr(node.operand, scope)
            raise self.error(node, "this unary operator is not in the subset")
        if isinstance(node, ast.BinOp):
            left = self.lower_expr(node.left, scope)
            right = self.lower_expr(node.right, scope)
            op = _BINOPS.get(type(node.op))
            if op is None:
                raise self.error(node, "this binary operator is not in the subset")
            if self.expr_type(node.left, scope) is STR:
                return ir.str_concat(left, right, loc)
            return ir.lib_call(f"bigint.{_BIGINT_NAMES[op]}", [left, right], ir.t_bigint(), loc)
        if isinstance(node, ast.Compare):
            return self.lower_compare(node, scope)
        if isinstance(node, ast.BoolOp):
            op = "&&" if isinstance(node.op, ast.And) else "||"
            result = self.lower_expr(node.values[0], scope)
            for part in node.values[1:]:
                result = ir.logical(op, result, self.lower_expr(part, scope), ir.t_bool(), loc)
            return result
        if isinstance(node, ast.Call):
            return self.lower_call(node, scope)
        raise self.error(node, f"{_expression_name(node)} is not in the subset")

    def lower_compare(self, node: ast.Compare, scope: Scope) -> Json:
        loc = self.loc(node)
        op = _CMPOPS[type(node.ops[0])]
        left = self.lower_expr(node.left, scope)
        right = self.lower_expr(node.comparators[0], scope)
        if self.expr_type(node.left, scope) is STR:
            if op in ("==", "!="):
                return ir.str_eq(left, right, op == "!=", loc)
            return ir.bin_op(
                op,
                ir.call(self.str_compare_cp(), [left, right], ir.t_f64(), loc),
                ir.f64_lit(0.0, loc),
                ir.t_bool(),
                loc,
            )
        if op == "==":
            return ir.lib_call("bigint.eq", [left, right], ir.t_bool(), loc)
        if op == "!=":
            return ir.unary("!", ir.lib_call("bigint.eq", [left, right], ir.t_bool(), loc), ir.t_bool(), loc)
        return self.bigint_compare(op, left, right, loc)

    def bigint_compare(self, op: str, left: Json, right: Json, loc: Json) -> Json:
        cmp = ir.lib_call("bigint.cmp", [left, right], ir.t_f64(), loc)
        return ir.bin_op(op, cmp, ir.f64_lit(0.0, loc), ir.t_bool(), loc)

    def lower_call(self, node: ast.Call, scope: Scope) -> Json:
        loc = self.loc(node)
        if not isinstance(node.func, ast.Name):
            raise self.error(node, "only calls to a plain name are in the subset")
        name = node.func.id
        sig = self.functions.get(name)
        if sig is not None:
            if len(node.args) != len(sig.params):
                raise self.error(node, f"'{name}' takes {len(sig.params)} arguments")
            for arg, (_, param_type) in zip(node.args, sig.params, strict=True):
                arg_type = self.expr_type(arg, scope)
                if arg_type != param_type:
                    raise self.error(
                        arg, f"'{name}' expects {param_type.name}, not {arg_type.name}"
                    )
            args = [self.lower_expr(arg, scope) for arg in node.args]
            ir_type = sig.return_type.require_ir() if sig.return_type is not NONE else ir.t_void()
            return ir.call(name, args, ir_type, loc)
        if name == "print":
            raise self.error(node, "print is a statement here, not a value")
        if name == "len":
            count = ir.lib_call(
                "str.codePointCount", [self.lower_expr(node.args[0], scope)], ir.t_f64(), loc
            )
            return ir.lib_call("bigint.fromF64", [count], ir.t_bigint(), loc)
        if name == "str":
            arg = node.args[0]
            if isinstance(arg, ast.Constant) and arg.value is None:
                return ir.str_lit("None", loc)
            type_ = self.expr_type(arg, scope)
            return self.to_str(self.lower_expr(arg, scope), type_, loc)
        if name == "bool":
            arg = node.args[0]
            if isinstance(arg, ast.Constant) and arg.value is None:
                return ir.bool_lit(False, loc)
            type_ = self.expr_type(arg, scope)
            return self.truthy(self.lower_expr(arg, scope), type_, loc)
        raise self.error(node, f"call to '{name}' is not a function in this file")

    def str_compare_cp(self) -> str:
        """A helper comparing two strings in UTF-8 byte order.

        UTF-8 byte order preserves code-point order, which is Python's string
        ordering; the IR's strCmp is UTF-16 order and differs for non-BMP
        characters. The helper is emitted once per module."""
        name = "%str_cmp_cp"
        if name in self.helpers:
            return name
        loc = ir.src_loc(self.path, 0, 0)
        helper = Scope()
        a = helper.add("a", STR, False)
        b = helper.add("b", STR, False)
        ba = helper.add("ba", BYTES, False)
        bb = helper.add("bb", BYTES, False)
        la = helper.add("la", PyType("f64", ir.t_f64()), False)
        lb = helper.add("lb", PyType("f64", ir.t_f64()), False)
        i = helper.add("i", PyType("f64", ir.t_f64()), True)
        x = helper.add("x", PyType("f64", ir.t_f64()), True)
        y = helper.add("y", PyType("f64", ir.t_f64()), True)
        zero = ir.f64_lit(0.0, loc)
        one = ir.f64_lit(1.0, loc)
        def ref(var: Var) -> Json:
            return ir.var_ref(var.local_id, var.type.require_ir(), loc)

        body: list[Json] = [
            ir.var_decl(
                ba.local_id,
                ir.lib_call("buffer.fromStr", [ref(a), ir.str_lit("utf8", loc)], ir.t_bytes_u8(), loc),
                loc,
            ),
            ir.var_decl(
                bb.local_id,
                ir.lib_call("buffer.fromStr", [ref(b), ir.str_lit("utf8", loc)], ir.t_bytes_u8(), loc),
                loc,
            ),
            ir.var_decl(la.local_id, ir.bytes_intrinsic("length", ref(ba), [], ir.t_f64(), loc), loc),
            ir.var_decl(lb.local_id, ir.bytes_intrinsic("length", ref(bb), [], ir.t_f64(), loc), loc),
            ir.var_decl(i.local_id, zero, loc),
            ir.var_decl(x.local_id, zero, loc),
            ir.var_decl(y.local_id, zero, loc),
            ir.while_stmt(
                ir.bin_op(
                    "<",
                    ref(i),
                    ir.ternary(
                        ir.bin_op("<", ref(la), ref(lb), ir.t_bool(), loc),
                        ref(la),
                        ref(lb),
                        ir.t_f64(),
                        loc,
                    ),
                    ir.t_bool(),
                    loc,
                ),
                [
                    ir.assign(x.local_id, ir.bytes_intrinsic("get", ref(ba), [ref(i)], ir.t_f64(), loc), loc),
                    ir.assign(y.local_id, ir.bytes_intrinsic("get", ref(bb), [ref(i)], ir.t_f64(), loc), loc),
                    ir.if_stmt(
                        ir.bin_op("!==", ref(x), ref(y), ir.t_bool(), loc),
                        [ir.return_stmt(ir.bin_op("-", ref(x), ref(y), ir.t_f64(), loc), loc)],
                        None,
                        loc,
                    ),
                    ir.assign(i.local_id, ir.bin_op("+", ref(i), one, ir.t_f64(), loc), loc),
                ],
                loc,
            ),
            ir.if_stmt(
                ir.bin_op("<", ref(la), ref(lb), ir.t_bool(), loc),
                [ir.return_stmt(ir.f64_lit(-1.0, loc), loc)],
                None,
                loc,
            ),
            ir.if_stmt(
                ir.bin_op(">", ref(la), ref(lb), ir.t_bool(), loc),
                [ir.return_stmt(ir.f64_lit(1.0, loc), loc)],
                None,
                loc,
            ),
            ir.return_stmt(zero, loc),
        ]
        self.capabilities.add("core-static")
        self.helpers[name] = ir.ir_function(
            name=name,
            params=[
                ir.ir_param(a.local_id, a.name, ir.t_string()),
                ir.ir_param(b.local_id, b.name, ir.t_string()),
            ],
            return_type=ir.t_f64(),
            locals_=[ir.ir_local(v.local_id, v.name, v.type.require_ir(), v.mutable) for v in helper.locals],
            body=body,
            loc=loc,
        )
        return name

    def lower_print(self, node: ast.Call, scope: Scope) -> Json:
        loc = self.loc(node)
        if node.keywords:
            raise self.error(node, "print keywords (sep=, end=) are not in the subset")
        parts: list[Json] = []
        for arg in node.args:
            if isinstance(arg, ast.Constant) and arg.value is None:
                parts.append(ir.str_lit("None", loc))
                continue
            type_ = self.expr_type(arg, scope)
            if type_ is NONE:
                raise self.error(arg, "None is only printable as the literal None")
            parts.append(self.to_str(self.lower_expr(arg, scope), type_, loc))
        if not parts:
            text = ir.str_lit("\n", loc)
        else:
            text = parts[0]
            for part in parts[1:]:
                text = ir.str_concat(ir.str_concat(text, ir.str_lit(" ", loc), loc), part, loc)
            text = ir.str_concat(text, ir.str_lit("\n", loc), loc)
        return ir.expr_stmt(ir.lib_call("process.stdoutWrite", [text], ir.t_bool(), loc), loc)

    def to_str(self, value: Json, type_: PyType, loc: Json) -> Json:
        if type_ is STR:
            return value
        if type_ is INT:
            return ir.lib_call("bigint.toString", [value, ir.f64_lit(10.0, loc)], ir.t_string(), loc)
        if type_ is BOOL:
            return ir.ternary(value, ir.str_lit("True", loc), ir.str_lit("False", loc), ir.t_string(), loc)
        if type_ is NONE:
            return ir.str_lit("None", loc)
        raise self.error_here(loc, f"cannot convert {type_.name} to str")

    def error_here(self, loc: Json, message: str) -> FrontendError:
        return FrontendError(self.path, 1, 1, message)

    def lookup(self, name: str, scope: Scope, node: ast.AST) -> Var:
        var = scope.vars.get(name)
        if var is not None:
            return var
        if name in self.functions:
            raise self.error(node, f"function '{name}' must be called, not used as a value")
        if name in self.top_scope.vars and scope is not self.top_scope:
            raise self.error(node, "functions cannot read module-level variables in this subset")
        raise self.error(node, f"name '{name}' is not defined before this use")


_BIGINT_NAMES = {"+": "add", "-": "sub", "*": "mul"}


def _int_literal(node: ast.expr) -> int | None:
    if isinstance(node, ast.Constant):
        if isinstance(node.value, int) and not isinstance(node.value, bool):
            return node.value
        return None
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        inner = _int_literal(node.operand)
        if inner is None:
            return None
        return -inner if isinstance(node.op, ast.USub) else inner
    return None


def _line_starts(source: str) -> list[int]:
    starts = [0]
    for line in source.splitlines(keepends=True):
        starts.append(starts[-1] + len(line.encode()))
    return starts


def _statement_name(node: ast.stmt) -> str:
    return type(node).__name__


def _expression_name(node: ast.expr) -> str:
    return type(node).__name__


def lower_source(path: str, source: str, tree: ast.Module) -> tuple[list[Json], str, list[str]]:
    return Lowering(path, source, tree).lower()
