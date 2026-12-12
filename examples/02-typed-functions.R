library(sicher) # User is defined in types.R

greet <- typed_function(
  function(user, punctuation = "!") paste0("Hello, ", user$name, punctuation),
  params = list(user = User, punctuation = String),
  .return = String
)

area <- typed_function(
  function(width, height) width * height,
  params = list(width = Numeric, height = Numeric),
  .return = Numeric
)

greet(list(id = 1L, name = "Ada", status = "active"))
area(3, "4")
