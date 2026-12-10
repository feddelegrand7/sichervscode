make_user <- function(id, name) {
  user %:% User %<-% list(id = id, name = name, status = "actve")
  user
}

admin %:% User %<-% list(id = 1L, name = "Ada", status = "active")
admin_name <- admin$nmae

greeting <- full_name("Ada", 42)

count %:% Integer <- 0L

label <- match_type(Status, active = function(x) "on")
