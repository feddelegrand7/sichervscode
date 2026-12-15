# Changelog

## Unreleased

- New **Variables** view, under the sicher icon in the activity bar: every variable of the open R file, typed or not, with its sicher type, its value and the lines that assign it. Lists open up into their fields (declared by the type, or read from the value), functions into their parameters and locals. Type errors, readonly variables and variables without a value are flagged, the icon's badge counts the type errors, and the view follows the cursor. Rows can add a type, go to the type definition, and copy the type or the path (`config$a`)
- `x %:% Type` on its own declares a variable, as in sicher 0.3.0: later `x <- value` assignments are checked, `Readonly()` variables accept one assignment, and an existing value is checked. It is no longer reported as an incomplete annotation
- Warns when a declared variable is read before it has a value
- Reports `x %:% A | B` without parentheses, with a quick fix
- New `declare` snippet

## 0.1.1

- The README shows each feature as a short recording instead of a static image
- The examples say where the types they share are defined

## 0.1.0

First release.

- Live type checking of sicher declarations, reassignments, typed function calls, list and data frame types, `match_type()` exhaustiveness and field access, with sicher's own error messages
- Suggestions and quick fixes that add types to untyped variables, functions and parameters
- Generate a type from the value of an R expression, and annotate the variable it is assigned to
- Semantic highlighting, hovers, completion, signature help, inlay hints, go to field definition, workspace symbols
- Type coverage in the status bar and per workspace
- Automatic opt-in for files and packages that use sicher; per-file and per-line comment directives
