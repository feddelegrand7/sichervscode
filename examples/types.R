library(sicher)

# Types defined here are known in every other file of the folder.

Status <- Enum("active", "paused", "closed")

User <- create_list_type(list(
  id = Integer,
  name = String,
  email = Optional(String),
  status = Status
))

Circle <- create_list_type(list(radius = Numeric))
Square <- create_list_type(list(side = Numeric))
Shape <- DiscriminatedUnion("kind", circle = Circle, square = Square)
