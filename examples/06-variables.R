library(sicher)

# Open the sicher view in the activity bar: every variable of this file,
# with its type, its value and where it is assigned. User is defined in types.R.

MAX_RETRIES %:% Readonly(Integer) %<-% 3L
config %:% List %<-% list(a = "x", depth = 2L)
ada %:% User %<-% list(id = 1L, name = "Ada", status = "active")
ada$status <- "archived"

total %:% Numeric

scores <- c(90, 85, 77)
settings <- list(debug = TRUE, paths = list(home = "~", cache = "/tmp"))

summarise <- typed_function(function(df) {
  n <- nrow(df)
  paste("rows:", n)
}, params = list(df = DataFrame), .return = String)
