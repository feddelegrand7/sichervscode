<p align="center">
  <img src="media/icon.png" width="128" alt="sicher logo: a kangaroo holding a shield with an R">
</p>

<h1 align="center">sicher: Types for R</h1>

<p align="center">
  Type errors in your R code <b>as you type</b>, worded exactly like <a href="https://github.com/feddelegrand7/sicher">sicher</a>'s own.
</p>

---

[sicher](https://github.com/feddelegrand7/sicher) is a runtime type system for R: `x %:% Integer %<-% 5L` declares a typed variable, and sicher stops any value of the wrong type when the code runs. This extension brings those checks into the editor. It reads your code, knows your types (even ones defined in another file), and shows what sicher would reject before you ever run it. It also nudges untyped code towards types.

![Typing a declaration with two typos: the errors appear live and quick fixes correct them](images/live-checks.gif)

## Quick start

1. Install sicher in R: `install.packages("sicher")`
2. Install this extension.
3. Open an R file that uses sicher (one with `library(sicher)`), or any file of a package that imports it.

That's it: no R session, no configuration. The status bar shows how much of the file is typed (**🛡 85% typed**). Click it for the extension's menu.

Want to try it first? The [`examples/`](https://github.com/feddelegrand7/sichervscode/tree/main/examples) folder of this repository has one small file per feature, with the types they share in `types.R`. Open the folder in VS Code to try what the recordings below show.

## Features

### Live type checking

Every declaration, reassignment and typed function call is checked while you type:

```r
User <- create_list_type(list(id = Integer, name = String, status = Enum("active", "paused")))

ada %:% User %<-% list(id = 1L, nmae = "Ada", status = "actve")
#> Type error in 'ada$name': Missing required field (expected string)
#> Type error in 'ada$nmae': Unexpected field (valid fields: id, name, status). Did you mean 'name'?
#> Type error in 'ada$status': Expected enum["active", "paused"], got string. Did you mean "active"?
```

Declaring a variable first and assigning it later works too:

```r
count %:% Integer
count <- "many"
#> Type error in 'count': Expected integer, got string
```

The extension checks:
- typed declarations `x %:% Type %<-% value`, or `x %:% Type` on its own (sicher 0.3.0 or later), and every later reassignment: `x <- …`, `x$field <- …`, `x[i] <- …`
- `Readonly()` variables that are reassigned, and declared variables that are read before they have a value
- calls to `typed_function()`s: argument types, defaults, literal return values
- list, data frame, `Record()` and `DiscriminatedUnion()` types: missing, mistyped and unexpected fields, `Optional()`, `Default()`, `Alias()`
- `x$typo` on a typed list (always `NULL` in R)
- unknown type names (`Strng` → *Did you mean 'String'?*) and invalid constructor arguments (`Between(5, 1)`)
- common slips: `x %:% Type <- value` (should be `%<-%`), `x %:% A | B` without parentheses, and `params` that name no parameter, which sicher would silently never check

Code that is *meant* to fail stays quiet: inside `expect_error()`, `try()`, `tryCatch()` and `is_type()`, after `options(sicher.mode = "off")`, and after `untype(x)`.

### Variables panel

The sicher icon in the activity bar opens a tree of every variable in the open R file, typed or not: its sicher type, its value as far as the code shows it, and every line that assigns it. Lists open up into their fields, so `config$a` shows as a string inside `config`. Fields the type declares come from the type; fields a plain `List` holds are read from the value and marked *from the value*, since sicher does not check them.

![The Variables view: typed and untyped variables, nested fields, a variable with a type error and its assignments](images/variables.png)

- Icons flag type errors, `Readonly()` variables and variables declared without a value yet. The icon's badge counts the file's type errors.
- Functions list their parameters and local variables; **Types** lists the types the file defines.
- Click a row to go to its line. Moving the cursor in the editor selects the variable on that line.
- The wand on an untyped variable adds the suggested type; right-click for **Go to Type Definition**, **Copy Type** and **Copy Path**. The filter shows typed or untyped variables only.

The panel reads your code, like the rest of the extension: it runs nothing, so values that depend on data (`read.csv()`, function arguments) show as unknown.

### Hovers and inlay hints

Hover any variable, field, parameter or typed function to see its type. Typed functions show their signature right in the code.

![Hovering a typed function and a typed variable, with inlay hints for parameter and return types](images/hover.gif)

### Completion

Types after `%:%` and wherever a type is expected (`params = list(…)`, `.return =`, `Optional(…)`, …), with your own types first, and fields after `x$`, with their types:

![Completing a type after %:%, then a field after x$](images/completion.gif)

### Signature help for typed functions

![Signature help while typing a call, then the error for an argument of the wrong type](images/signature-help.gif)

### Exhaustive `match_type()`

A `match_type()` that forgets a case of an `Enum()`, `Literal()`, union or `DiscriminatedUnion()` is flagged. A quick fix adds the missing handlers, and completion offers them too:

![A quick fix adds the missing match_type() handler](images/match-type.gif)

### Add types to untyped code

Untyped variables and functions get a gentle suggestion, an inlay hint with the inferred type, and a quick fix that writes the annotation. **sicher: Add Types to All Untyped Variables in File** does the whole file at once.

![Quick fixes annotate one untyped variable, then the rest of the file](images/quick-fix.gif)

Too chatty? Set `sicher.untypedCode` to `hint` or `off`, or put `# sicher: relaxed` at the top of a file. Want to be strict? `# sicher: strict` turns the suggestions into warnings.

### Generate a type from real data

Select an expression such as `read.csv("orders.csv")` or `jsonlite::fromJSON("response.json")`, right-click and choose **sicher: Generate Type from R Expression…**. R evaluates it (loading your package first when the workspace is one) and the extension writes a type that describes the value. When the expression is the value of an assignment, the variable is annotated with the new type too.

![Generating a data frame type from data.frame(...)](images/generate-type.gif)

This is the only feature that runs R, and it runs only when you ask, in trusted workspaces.

### And more

- **Semantic highlighting** of type names, `%:%` / `%<-%`, typed variables (readonly ones as constants), typed parameters and functions
- **Go to Definition** from `x$field` to the field's declaration; **Go to Symbol in Workspace** (Ctrl+T / Cmd+T) lists every type, typed function and typed variable
- **sicher: Show Type Coverage** ranks the files of the workspace, least typed first
- **Variables panel** in the activity bar (see above)
- **Snippets**: `typed`, `declare`, `readonly`, `tfn`, `listtype`, `dftype`, `enum`, `union`, `match_type`, `check_type`
- **Types across files**: a type defined in `R/types.R` is known in `R/users.R` and in your tests, and editing it re-checks every file that uses it

## Which files are checked

With the default `"sicher.enable": "auto"`, a file is checked when it uses sicher (`library(sicher)`, `sicher::`, `%:%`, `typed_function()`, …) or belongs to a package whose `DESCRIPTION` lists sicher. Other R code is never touched. Choose **Check All R Files** from the status bar menu to check every R file of the workspace.

Comments control a file or a line:

| Comment | Effect |
| --- | --- |
| `# sicher: strict` | untyped code is a warning in this file |
| `# sicher: relaxed` | no suggestions for untyped code in this file |
| `# sicher: off` | do not check this file |
| `# sicher: on` | check this file even in `auto` mode |
| `# sicher-ignore` | no errors on this line |
| `# sicher-ignore-next-line` | no errors on the next line |

## Settings

| Setting | Default | |
| --- | --- | --- |
| `sicher.enable` | `auto` | `auto`, `always` or `never` |
| `sicher.untypedCode` | `information` | how strongly to suggest types: `off`, `hint`, `information`, `warning` |
| `sicher.untypedCodeInTests` | `false` | also suggest types in `tests/` |
| `sicher.inference.strict` | `false` | suggest exact types (`Scalar(Double)`, `String[3]`) like `infer_type(strict = TRUE)` |
| `sicher.inlayHints.inferredTypes` | `true` | inferred types next to untyped variables |
| `sicher.inlayHints.functionSignatures` | `true` | parameter and return types of typed functions |
| `sicher.statusBar` | `true` | type coverage in the status bar |
| `sicher.exclude` | `renv`, `packrat`, … | files not indexed for type definitions |
| `sicher.rPath` | | Rscript for *Generate Type*; by default the R extension's `r.rpath.*`, the `PATH` or the usual install locations |

## Requirements

- VS Code 1.93 or later, or Positron, VSCodium, Cursor (through Open VSX)
- R and the sicher package only for **Generate Type from R Expression**. All other features work without R.

It works alongside the [R extension](https://marketplace.visualstudio.com/items?itemName=REditorSupport.r) and Positron's R support. They provide R's language server, and this extension adds the types.

## How it works

The checks are static. The extension parses R itself, with an error-tolerant parser validated against R's own parser on 832 files from CRAN packages. It models sicher's types and checks in TypeScript, so it reacts on every keystroke without a running R session. It knows the values of literals, vectors, lists, data frames and calls to typed functions. When a value cannot be known statically (the result of an arbitrary function call, or a variable assigned in a branch), it says nothing rather than guess. Every error it shows is one sicher would raise at run time.

Found a false positive? Please [open an issue](https://github.com/feddelegrand7/sichervscode/issues) with the code that triggers it. Until it is fixed, `# sicher-ignore` silences that line.

## Contributing

```sh
npm install
npm run compile          # bundle to dist/
npm test                 # typecheck, unit tests, and the extension in a real VS Code
npm run recordings       # record the animations above again (generate-type needs R and sicher)
npm run package          # build sicher-vscode-<version>.vsix
```

Press F5 in VS Code to open a demo workspace with the extension loaded.

## License

MIT © Mohamed El Fodil Ihaddaden
