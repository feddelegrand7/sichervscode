library(sicher)

# Select the right-hand side of the assignment below, right-click and run
# "sicher: Generate Type from R Expression…". R evaluates it and the extension
# writes a type that describes the value.

orders <- data.frame(
  id = 1:3,
  customer = c("Ada", "Grace", "Linus"),
  total = c(19.99, 5.50, 42),
  status = factor(c("paid", "pending", "paid")),
  placed = as.Date(c("2026-01-03", "2026-01-04", "2026-01-09"))
)
