library(sicher)

# Untyped variables get a suggestion, an inlay hint with the inferred type,
# and a quick fix (Ctrl+. / Cmd+.) that writes the annotation.

config <- list(debug = TRUE, level = 2L, name = "api")
scores <- c(9.5, 7, 8.25)
tags <- c("r", "types")
