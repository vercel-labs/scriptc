# scriptc-py

A typed Python frontend for scriptc. It lowers a small, statically typed
subset of Python to a `scriptc-ir` envelope and links it with
`scriptc build-ir`.

```console
$ pip install scriptc-py
$ scriptc-py build app.py -o app
$ ./app
```

`--emit-ir app.ir.json` writes the envelope instead of linking, and `--check`
type-checks and lowers only. `--scriptc` names the `scriptc` command; without
it the frontend uses `$SCRIPTC` or `scriptc` on `PATH`.

The Python API is `scriptc_py.compile_file(path)`, which returns the envelope
as a dictionary.

## The subset

A file is accepted when it is valid CPython 3.13 syntax, `mypy --strict`
reports no errors, and it uses only:

- functions with annotated parameters and a return annotation, and plain
  calls between functions in the same file;
- `int`, `str`, `bool`, and `None` (as a return, `print(None)`, or `bool(None)`);
- `+`, `-`, `*` on `int`, string `+`, `==`/`!=`/`<`/`<=`/`>`/`>=` on `int` or
  `str`, and `and`/`or`/`not` on `bool`;
- assignment to a plain name, `if`/`elif`/`else`, `while`, and
  `for name in range(...)` with literal start/stop and a nonzero literal step;
- `print`, `len(str)`, `str(x)`, `bool(x)`, `break`, `continue`, and `return`;
- module-level statements, or an `if __name__ == "__main__":` block.

Every other construct is refused with its file, line and column: floats,
containers, imports, classes, exceptions, f-strings, generators, decorators,
default arguments, `*args`/`**kwargs`, nested functions, chained comparisons,
`//`, `%`, `/`, `**`, and attribute or subscript access.

The frontend derives an expression's type from an annotation, a literal, or
the declared return of the function it calls. It does not infer flow types;
a value whose type is not stated by one of those is refused.

## Optional package

`scriptc-py` is a separate optional distribution. The default `scriptc` npm
install does not contain it, depend on it, or load anything from it. Building
a program uses the `scriptc build-ir` entry from an installed `scriptc`.
