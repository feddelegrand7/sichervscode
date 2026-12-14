library(sicher)

# Errors appear as you type, worded exactly like sicher's own. User and Shape are defined in types.R.

ada %:% User %<-% list(id = 1L, nmae = "Ada", status = "actve")

grace %:% User %<-% list(id = 2L, name = "Grace", status = "active")
grace$status <- "archived"
grace$email <- 42

max_retries %:% Readonly(Integer) %<-% 3L
max_retries <- 5L

# Declare the type first, assign later.
count %:% Integer
count <- "many"

shape %:% Shape %<-% list(kind = "square", radius = 3)
