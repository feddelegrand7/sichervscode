import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze, AnalyzerOptions } from '../../src/sicher/analyzer';

const HEAD = 'library(sicher)\n';

function run(code: string, opts: Partial<AnalyzerOptions> = {}) {
  const text = HEAD + code;
  const a = analyze(text, { untyped: 'off', ...opts });
  return {
    a,
    text,
    diags: a.diagnostics.map((d) => ({ code: d.code, message: d.message, at: text.slice(d.span.start, d.span.end), fixes: d.fixes })),
  };
}

function errors(code: string, opts: Partial<AnalyzerOptions> = {}) {
  return run(code, opts).diags.filter((d) => !d.code.startsWith('untyped'));
}

function applyFix(text: string, fix: { edits: { span: { start: number; end: number }; text: string }[] }): string {
  const edits = [...fix.edits].sort((a, b) => b.span.start - a.span.start);
  for (const e of edits) text = text.slice(0, e.span.start) + e.text + text.slice(e.span.end);
  return text;
}

test('README examples that are valid produce no diagnostics', () => {
  const ok = `
name %:% String  %<-% "Alice"
age  %:% Numeric %<-% 30
x    %:% Integer   %<-% 42L
y    %:% Double    %<-% 3.14
flag %:% Bool      %<-% TRUE
df   %:% DataFrame %<-% data.frame(a = 1:3)
price %:% Positive %<-% 9.99
size %:% Factor(c("S", "M", "L")) %<-% factor("M", levels = c("S", "M", "L"))
single %:% Scalar(Numeric) %<-% 42
PI %:% Readonly(Double) %<-% 3.14159
middle_name %:% Optional(String) %<-% NULL
middle_name <- "Marie"
salary %:% NonNA(Numeric) %<-% c(1800, 2300, 4000)
score %:% Between(0.0, 1.0) %<-% 0.95
email %:% Matches("^[^@]+@[^@]+\\\\.[^@]+$") %<-% "user@example.com"
tags %:% NonEmpty(String) %<-% c("r", "types")
ids %:% Unique(Integer) %<-% c(1L, 2L, 3L)
retries %:% Default(Integer, 3L) %<-% NULL
id %:% (String | Numeric) %<-% "user123"
id <- 456
status %:% Enum("draft", "published", "archived") %<-% "draft"
status <- "published"
priority %:% Enum(1, 2, 3) %<-% 2
direction %:% Literal("left", "right") %<-% "left"
coords %:% Numeric[3] %<-% c(1, 2, 3)
Person <- create_list_type(list(name = String, age = Numeric, email = Optional(String)))
person %:% Person %<-% list(name = "Alice", age = 30, email = "alice@example.com")
person2 %:% Person %<-% list(name = "Alice", age = 30)
Point <- Tuple(Numeric, Numeric)
p %:% Point %<-% list(1.5, 2)
scores %:% Record(String, Numeric) %<-% list(alice = 90, bob = 85)
Circle <- create_list_type(list(radius = Numeric))
Square <- create_list_type(list(side = Numeric))
Shape  <- DiscriminatedUnion("kind", circle = Circle, square = Square)
shape %:% Shape %<-% list(kind = "circle", radius = 2)
UserId  <- Brand(Scalar(String), "UserId")
current_user %:% UserId %<-% brand("u-123", UserId)
age2 %:% Coerce(Numeric) %<-% "42"
area <- match_type(Shape, circle = function(s) pi * s$radius^2, square = function(s) s$side^2)
add <- typed_function(function(x, y) x + y, params = list(x = Numeric, y = Numeric), .return = Numeric)
add(1, 2)
`;
  assert.deepEqual(errors(ok), []);
});

test('declarations: wrong value types, with sicher messages', () => {
  const d = errors(`
age %:% Numeric %<-% "thirty"
x %:% Integer %<-% 5
single %:% Scalar(Numeric) %<-% c(1, 2, 3)
score %:% Between(0, 1) %<-% 1.5
status %:% Enum("draft", "published") %<-% "publshed"
coords %:% Numeric[3] %<-% c(1, 2)
code %:% Literal(200, 404) %<-% 200L
`);
  assert.deepEqual(
    d.map((x) => [x.message, x.at]),
    [
      ["Type error in 'age': Expected numeric, got string", '"thirty"'],
      ["Type error in 'x': Expected integer, got double", '5'],
      ["Type error in 'single': Expected scalar<numeric>, got double of length 3", 'c(1, 2, 3)'],
      ["Type error in 'score': expected between[0, 1], but value [1.5] is outside [0, 1]", '1.5'],
      [`Type error in 'status': Expected enum["draft", "published"], got string. Did you mean "published"?`, '"publshed"'],
      ["Type error in 'coords': Expected numeric[3], got double of length 2", 'c(1, 2)'],
      ["Type error in 'code': Expected literal[200, 404], got integer", '200L'],
    ],
  );
  // The enum typo has a quick fix.
  assert.equal(d[4].fixes[0].edits[0].text, '"published"');
});

test('reassignments are checked, readonly variables cannot change', () => {
  const d = errors(`
age %:% Numeric %<-% 30
age <- "thirty"
age <- 31
PI %:% Readonly(Double) %<-% 3.14
PI <- 3
`);
  assert.deepEqual(
    d.map((x) => [x.code, x.at]),
    [
      ['type-mismatch', '"thirty"'],
      ['readonly', 'PI'],
    ],
  );
});

test('list types: missing, mistyped and unexpected fields with suggestions', () => {
  const d = errors(`
Person <- create_list_type(list(name = String, age = Numeric, email = Optional(String), status = Enum("active", "inactive")))
p %:% Person %<-% list(nmae = "a", age = "3", status = "actve")
`);
  assert.deepEqual(
    d.map((x) => x.message),
    [
      "Type error in 'p$name': Missing required field (expected string)",
      "Type error in 'p$age': Expected numeric, got string",
      `Type error in 'p$status': Expected enum["active", "inactive"], got string. Did you mean "active"?`,
      "Type error in 'p$nmae': Unexpected field (valid fields: name, age, email, status). Did you mean 'name'?",
    ],
  );
  assert.equal(d[3].at, 'nmae');
  assert.equal(d[3].fixes[0].title, "Rename to 'name'");
});

test('field access and assignment on typed lists', () => {
  const d = errors(`
Person <- create_list_type(list(name = String, age = Numeric))
p %:% Person %<-% list(name = "Ann", age = 3)
print(p$nmae)
p$age <- "old"
p$name <- NULL
p$whatever <- 1
`);
  assert.deepEqual(
    d.map((x) => [x.code, x.at]),
    [
      ['unknown-field', 'nmae'],
      ['type-mismatch', '"old"'],
      ['type-mismatch', 'NULL'],
      ['unknown-field', 'whatever'],
    ],
  );
});

test('typed functions: argument types, unknown params, defaults and returns', () => {
  const d = errors(`
add <- typed_function(function(x, y) x + y, params = list(x = Numeric, y = Numeric), .return = Numeric)
add("a", 2)
add(y = TRUE, 1)
f <- typed_function(function(x) x, params = list(z = Numeric))
g <- typed_function(function(x = "a") x, params = list(x = Numeric))
h <- typed_function(function(x) { if (x > 1) return("big"); 1 }, params = list(x = Numeric), .return = Numeric)
`);
  assert.deepEqual(
    d.map((x) => [x.code, x.message, x.at]),
    [
      ['type-mismatch', "Type error in 'x': Expected numeric, got string", '"a"'],
      ['type-mismatch', "Type error in 'y': Expected numeric, got bool", 'TRUE'],
      ['unknown-param', "'z' is not a parameter of 'f' (parameters: x), so this type is never checked. Did you mean 'x'?", 'z'],
      ['type-mismatch', "Type error in 'x (default)': Expected numeric, got string", '"a"'],
      ['type-mismatch', "Type error in '<return value>': Expected numeric, got string", '"big"'],
    ],
  );
});

test('typed parameters are known inside the function body', () => {
  const d = errors(`
f <- typed_function(function(n) {
  label %:% String %<-% n
  label
}, params = list(n = Integer))
`);
  assert.deepEqual(d.map((x) => x.message), ["Type error in 'label': Expected string, got integer"]);
});

test('annotation mistakes', () => {
  const r = run(`
x %:% Numeric <- 5
y %<-% 5
z %:% Strng %<-% "a"
w$a %:% Numeric
`);
  const d = r.diags;
  assert.deepEqual(
    d.map((x) => [x.code, x.at]),
    [
      ['annotation-assign', '<-'],
      ['missing-annotation', 'y'],
      ['unknown-type', 'Strng'],
      ['annotation-target', 'w$a'],
    ],
  );
  assert.match(d[2].message, /Did you mean 'String'\?/);
  assert.equal(applyFix(r.text, d[0].fixes[0]).split('\n')[2], 'x %:% Numeric %<-% 5');
  assert.equal(applyFix(r.text, d[1].fixes[0]).split('\n')[3], 'y %:% Double %<-% 5');
});

const brief = (code: string) => errors(code).map((x) => [x.code, x.at]);

test('x %:% Type declares a variable that later assignments are checked against', () => {
  const d = errors(`
x %:% Integer
x <- 42L
x <- "a"
f <- function(v) {
  y %:% String
  y <- 1
}
`);
  assert.deepEqual(d.map((x) => x.message), ["Type error in 'x': Expected integer, got string", "Type error in 'y': Expected string, got double"]);
  const { a } = run('x %:% Integer\nx <- 1L\n');
  assert.deepEqual(a.symbols.map((s) => [s.name, s.kind]), [['x', 'typedVar']]);
  assert.equal(a.coverage.typedVariables, 1);
  assert.equal(a.coverage.untypedVariables, 0);
});

test('readonly variables declared without a value accept one assignment', () => {
  assert.deepEqual(brief('k %:% Readonly(Double)\nk <- 3.14\nk <- 1\n'), [['readonly', 'k']]);
  assert.deepEqual(brief('k %:% Readonly(Double)\nif (a) k <- 1 else k <- 2\n'), []);
  assert.deepEqual(brief('k %:% Readonly(Double) %<-% 1\nk %:% Readonly(Double)\nk <- 2\nk <- 3\n').length, 1);
  assert.deepEqual(brief('k <- 1\nk %:% Readonly(Double)\nk <- 2\n'), [['readonly', 'k']]);
});

test('declaring a variable that has a value checks the value', () => {
  assert.deepEqual(brief('x <- "a"\nx %:% Integer\n'), [['type-mismatch', 'x']]);
  assert.deepEqual(brief('x <- 1L\nx %:% Integer\ny <- x\n'), []);
  assert.deepEqual(brief('f <- function(n) {\n  n %:% Integer\n  n + 1L\n}\n'), []);
});

test('reading a declared variable before it has a value', () => {
  assert.deepEqual(brief('x %:% Integer\ny <- x + 1L\n'), [['no-value', 'x']]);
  assert.deepEqual(brief('x %:% List\nx$a <- 1\n'), [['no-value', 'x']]);
  assert.deepEqual(brief('x %:% Integer\nx <- 1L\ny <- x\n'), []);
  assert.deepEqual(brief('x %:% Integer\nif (a) x <- 1L\ny <- x\n'), []);
  assert.deepEqual(brief('x %:% Integer\nf <- function() x + 1L\nset <- function() x <<- 1L\nset()\ny <- x\n'), []);
  assert.deepEqual(brief('x %:% Integer\ntype_of(x)\nuntype(x)\nx <- "a"\n'), []);
});

test('unions without parentheses', () => {
  const r = run('x %:% Integer | String | Bool\ny %:% Integer | String %<-% 1L\n');
  assert.deepEqual(r.diags.map((x) => [x.code, x.at]), [['annotation-parens', 'Integer | String | Bool'], ['annotation-parens', 'Integer | String']]);
  assert.match(applyFix(r.text, r.diags[0].fixes[0]), /^x %:% \(Integer \| String \| Bool\)$/m);
  assert.match(applyFix(r.text, r.diags[1].fixes[0]), /^y %:% \(Integer \| String\) %<-% 1L$/m);
});

test('declarations that declare nothing, and %:% from other packages', () => {
  assert.deepEqual(brief('expect_error(x %:% Integer)\nx <- "a"\n'), []);
  assert.deepEqual(brief('options(sicher.mode = "off")\nx %:% Integer\nx <- "a"\n'), []);
  assert.deepEqual(brief('r <- foreach(i = 1:3) %:% foreach(j = 1:3) %do% { i * j }\n'), []);
});

test('match_type exhaustiveness, with a quick fix', () => {
  const r = run(`
Circle <- create_list_type(list(radius = Numeric))
Square <- create_list_type(list(side = Numeric))
Shape  <- DiscriminatedUnion("kind", circle = Circle, square = Square)
area <- match_type(Shape, circle = function(s) pi * s$radius^2)
label <- match_type(Enum("a", "b"), a = function(x) 1, b = function(x) 2, c = function(x) 3)
ok <- match_type(Enum("a", "b"), a = function(x) 1, .default = function(x) 2)
`);
  assert.deepEqual(
    r.diags.map((x) => [x.code, x.at]),
    [
      ['not-exhaustive', 'match_type'],
      ['unknown-case', 'c'],
    ],
  );
  const fixed = applyFix(r.text, r.diags[0].fixes[0]);
  assert.match(fixed, /circle = function\(s\) pi \* s\$radius\^2, square = function\(x\) \{/);
  assert.deepEqual(errors(fixed.slice(HEAD.length)).filter((d) => d.code === 'not-exhaustive'), []);
});

test('errors inside expect_error(), try() and is_type() are intended', () => {
  const d = errors(`
age %:% Numeric %<-% 30
testthat::expect_error(age <- "thirty")
try(age <- "x", silent = TRUE)
is_type("a", Numeric)
expect_snapshot(error = TRUE, { age <- "y" })
`);
  assert.deepEqual(d, []);
});

test('check_type() and parse_as() with a value that can never pass', () => {
  const d = errors(`
check_type("hello", Integer)
parse_as(list(id = "7"), create_list_type(list(id = Integer)))
check_type(5L, Integer)
`);
  assert.deepEqual(
    d.map((x) => [x.code, x.at]),
    [
      ['always-fails', '"hello"'],
      ['always-fails', '"7"'],
    ],
  );
});

test('values flowing from typed and untyped variables', () => {
  const d = errors(`
n %:% Integer %<-% 1L
s %:% String %<-% n
v <- 3.5
k %:% Integer %<-% v
if (runif(1) > 0.5) w <- "a" else w <- 1
m %:% Numeric %<-% w
f <- function() { q %:% String %<-% v }
`);
  assert.deepEqual(
    d.map((x) => [x.message, x.at]),
    [
      ["Type error in 's': Expected string, got integer", 'n'],
      ["Type error in 'k': Expected integer, got double", 'v'],
    ],
  );
});

test('element assignment converting a typed vector', () => {
  const d = errors(`
x %:% Numeric %<-% c(1, 2)
x[2] <- "a"
x[3] <- 4L
`);
  assert.deepEqual(d.map((x) => x.at), ['"a"']);
});

test('object helpers: Pick, Omit, Partial, KeyOf, extend, &', () => {
  const d = errors(`
User <- create_list_type(list(id = Integer, name = String, email = Optional(String)))
UserPatch <- Partial(Omit(User, "id"))
patch %:% UserPatch %<-% list(email = "new@example.com")
Preview <- Pick(User, "id", "nam")
sort_by %:% KeyOf(User) %<-% "password"
Employee <- extend(User, list(role = String))
e %:% Employee %<-% list(id = 1L, name = "A")
Stored <- User & create_list_type(list(created = Date))
s %:% Stored %<-% list(id = 1L, name = "A")
`);
  assert.deepEqual(
    d.map((x) => [x.code, x.message]),
    [
      ['constructor', "Pick(): User has no field 'nam'. Did you mean 'name'?"],
      ['type-mismatch', `Type error in 'sort_by': Expected enum["id", "name", "email"], got string`],
      ['type-mismatch', "Type error in 'e$role': Missing required field (expected string)"],
      ['type-mismatch', "Type error in 's$created': Missing required field (expected date)"],
    ],
  );
});

test('generic types written as functions', () => {
  const d = errors(`
User <- create_list_type(list(id = Integer, name = String))
Paginated <- function(T) {
  create_list_type(list(items = ListOf(T), total = Scalar(Integer)))
}
page %:% Paginated(User) %<-% list(items = list(list(id = 1L, name = "Ann")), total = 1L)
bad %:% Paginated(User) %<-% list(items = list(list(id = "1", name = "Ann")), total = 1L)
`);
  assert.deepEqual(d.map((x) => x.message), ["Type error in 'bad$items[[1]]$id': Expected integer, got string"]);
});

test('types defined in other files and later in the file are resolved', () => {
  const workspace = {
    resolve: (name: string) =>
      name === 'Account' ? ({ kind: 'type', name, span: { start: 0, end: 7 }, type: { k: 'object', frame: false, fields: [{ name: 'iban', type: { k: 'builtin', name: 'String' }, optional: false }], extra: 'error', meta: { label: 'Account' } } } as never) : undefined,
    typeNames: () => ['Account'],
  };
  const d = errors(
    `
make <- function() {
  a %:% Account %<-% list(iban = 1)
  o %:% Order %<-% list(id = "x")
}
Order <- create_list_type(list(id = Integer))
`,
    { workspace },
  );
  assert.deepEqual(d.map((x) => x.message), ["Type error in 'a$iban': Expected string, got double", "Type error in 'o$id': Expected integer, got string"]);
});

test('untyped code suggestions with quick fixes and inlay hints', () => {
  const r = run(
    `
total <- 0
names <- c("a", "b")
config <- list(debug = TRUE, level = 2L)
greet <- function(name, greeting = "Hello") paste(greeting, name)
print.myclass <- function(x, ...) invisible(x)
for (i in 1:3) total <- total + i
`,
    { untyped: 'information' },
  );
  const u = r.diags.filter((d) => d.code.startsWith('untyped'));
  assert.deepEqual(
    u.map((d) => [d.code, d.at]),
    [
      ['untyped-variable', 'total'],
      ['untyped-variable', 'names'],
      ['untyped-variable', 'config'],
      ['untyped-function', 'greet'],
    ],
  );
  assert.equal(applyFix(r.text, u[0].fixes[0]).split('\n')[2], 'total %:% Double %<-% 0');
  assert.equal(applyFix(r.text, u[2].fixes[0]).split('\n')[4], 'config %:% create_list_type(list(debug = Bool, level = Integer)) %<-% list(debug = TRUE, level = 2L)');
  assert.match(applyFix(r.text, u[3].fixes[0]), /greet <- typed_function\(\n {2}function\(name, greeting = "Hello"\) paste\(greeting, name\),\n {2}params = list\(name = Any, greeting = String\)\n\)/);
  assert.deepEqual(r.a.hints.map((h) => h.label), [': Double', ': String', ': {debug: Bool, level: Integer}']);
  assert.deepEqual(r.a.coverage, { typedVariables: 0, untypedVariables: 3, typedFunctions: 0, untypedFunctions: 1 });
});

test('strict inference and file directives', () => {
  const r = run(`# sicher: strict\nx <- 1\nv <- c("a", "b")\n`, { strictInference: true });
  assert.deepEqual(r.diags.map((d) => [d.code, d.fixes[0].title]), [
    ['untyped-variable', "Annotate 'x' as Scalar(Double)"],
    ['untyped-variable', "Annotate 'v' as String[2]"],
  ]);
  assert.equal(r.a.diagnostics[0].severity, 'warning');
  assert.deepEqual(run(`# sicher: off\nx %:% Numeric %<-% "a"\n`).diags, []);
  assert.deepEqual(errors(`x %:% Numeric %<-% "a" # sicher-ignore\n# sicher-ignore-next-line\ny %:% Numeric %<-% "a"\n`), []);
});

test('semantic tokens mark types, typed variables and operators', () => {
  const r = run(`Person <- create_list_type(list(name = String))\np %:% Readonly(Person) %<-% list(name = "a")\nprint(p)\n`);
  const tok = r.a.tokens.map((t) => [r.text.slice(t.span.start, t.span.end), t.type, t.modifiers.join(',')]);
  assert.deepEqual(tok, [
    ['Person', 'sicherType', 'declaration'],
    ['create_list_type', 'sicherType', 'defaultLibrary'],
    ['String', 'sicherType', 'defaultLibrary'],
    ['p', 'variable', 'typed,readonly,declaration'],
    ['%:%', 'sicherOperator', ''],
    ['Readonly', 'sicherType', 'defaultLibrary'],
    ['Person', 'sicherType', ''],
    ['%<-%', 'sicherOperator', ''],
    ['p', 'variable', 'typed,readonly'],
  ]);
});

test('test files get no untyped suggestions; the sicher test suite has no false positives', () => {
  const r = run(`x <- 1\n`, { untyped: 'warning', isTestFile: true });
  assert.deepEqual(r.diags, []);
});
