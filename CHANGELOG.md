# Changelog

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
