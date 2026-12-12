library(sicher)

# match_type() must handle every case of the type. Status and Shape are defined in types.R.

label <- match_type(Status,
  active = function(x) "Running",
  paused = function(x) "On hold"
)

area_of <- match_type(Shape,
  circle = function(s) pi * s$radius^2,
  square = function(s) s$side^2
)
