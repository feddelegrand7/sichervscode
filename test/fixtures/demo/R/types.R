Status <- Enum("active", "inactive")

User <- create_list_type(list(
  id = Integer,
  name = String,
  email = Optional(String),
  status = Status
))

full_name <- typed_function(
  function(first, last) paste(first, last),
  params = list(first = String, last = String),
  .return = String
)
