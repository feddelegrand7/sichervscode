# Evaluates an R expression and prints a sicher type describing its value.
#
# Input (environment variables):
#   SICHER_EXPR_FILE  a file holding the expression, written by the extension
#   SICHER_STRICT  "true" for exact types (Scalar(), fixed lengths)
#   SICHER_PKG     "true" to load the package in the working directory first
# Output: the type's R code between <<<SICHER>>> and <<<END>>> on stdout.

local({
  expr_file <- Sys.getenv("SICHER_EXPR_FILE")
  strict <- identical(Sys.getenv("SICHER_STRICT"), "true")

  if (identical(Sys.getenv("SICHER_PKG"), "true") && requireNamespace("pkgload", quietly = TRUE)) {
    suppressMessages(pkgload::load_all(".", quiet = TRUE, export_all = TRUE, helpers = FALSE))
  } else if (requireNamespace("sicher", quietly = TRUE)) {
    suppressPackageStartupMessages(library(sicher))
  }

  # source() returns the value of the file's last expression.
  value <- source(expr_file, local = globalenv(), keep.source = FALSE)$value

  syntactic <- function(nm) {
    if (make.names(nm) == nm) nm else paste0("`", gsub("`", "\\\\`", nm), "`")
  }

  atomic_type <- function(x) {
    base <- if (is.factor(x)) {
      lv <- levels(x)
      if (length(lv) <= 20) return(paste0("Factor(c(", paste(encodeString(lv, quote = '"'), collapse = ", "), "))"))
      return("Factor()")
    } else if (inherits(x, "POSIXct")) "DateTime"
    else if (inherits(x, "Date")) "Date"
    else if (is.logical(x)) "Bool"
    else if (is.integer(x)) "Integer"
    else if (is.double(x)) "Double"
    else if (is.character(x)) "String"
    else return("Any")
    if (strict && length(x) == 1) paste0("Scalar(", base, ")")
    else if (strict && length(x) > 1) paste0(base, "[", length(x), "]")
    else base
  }

  # Named fields on separate lines once there are several of them.
  fields_code <- function(x, indent) {
    nms <- names(x)
    inner <- paste0(indent, "  ")
    parts <- vapply(seq_along(x), function(i) {
      paste0(syntactic(nms[i]), " = ", to_code(x[[i]], inner))
    }, character(1))
    one_line <- paste0("list(", paste(parts, collapse = ", "), ")")
    if (length(parts) <= 2 && nchar(one_line) <= 60 && !grepl("\n", one_line, fixed = TRUE)) return(one_line)
    paste0("list(\n", paste0(inner, parts, collapse = ",\n"), "\n", indent, ")")
  }

  to_code <- function(x, indent = "") {
    if (is.null(x)) return("Null")
    if (is.data.frame(x)) {
      if (ncol(x) == 0 || any(!nzchar(names(x)))) return("DataFrame")
      return(paste0("create_dataframe_type(", fields_code(as.list(x), indent), ")"))
    }
    if (is.function(x)) return("Function")
    if (is.environment(x)) return("Environment")
    if (is.list(x)) {
      nms <- names(x)
      if (length(x) == 0) return("List")
      if (!is.null(nms) && all(nzchar(nms)) && !anyDuplicated(nms)) {
        return(paste0("create_list_type(", fields_code(x, indent), ")"))
      }
      if (is.null(nms)) {
        codes <- unique(vapply(x, to_code, character(1), indent = paste0(indent, "  ")))
        if (length(codes) == 1) return(paste0("ListOf(", codes, ")"))
        if (length(x) <= 5) return(paste0("Tuple(", paste(vapply(x, to_code, character(1), indent = indent), collapse = ", "), ")"))
      }
      return("List")
    }
    if (is.atomic(x)) return(atomic_type(x))
    "Any"
  }

  code <- to_code(value)
  cat("<<<SICHER>>>\n", code, "\n<<<END>>>\n", sep = "")
})
