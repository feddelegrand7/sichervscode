/**
 * Documentation for sicher's built-in types, type constructors and helper
 * functions, used by hovers, completions and signature help.
 */
import { BuiltinName } from './types';

export interface CatalogEntry {
  name: string;
  kind: 'type' | 'constructor' | 'function' | 'operator';
  /** R signature, e.g. `Scalar(type)`. */
  signature: string;
  doc: string;
  example?: string;
  /** Completion snippet (VS Code snippet syntax). */
  snippet?: string;
  /** For constructors: does the call produce a type? */
  producesType?: boolean;
}

const t = (name: BuiltinName, doc: string, example?: string): CatalogEntry => ({
  name,
  kind: 'type',
  signature: name,
  doc,
  example,
});

const c = (name: string, signature: string, doc: string, snippet: string, example?: string): CatalogEntry => ({
  name,
  kind: 'constructor',
  signature,
  doc,
  snippet,
  example,
  producesType: true,
});

const f = (name: string, signature: string, doc: string, snippet?: string, example?: string): CatalogEntry => ({
  name,
  kind: 'function',
  signature,
  doc,
  snippet,
  example,
});

export const CATALOG: CatalogEntry[] = [
  // Built-in types
  t('Integer', 'Integer vectors: `is.integer()`. `5L` is an integer, `5` is a double.', 'n %:% Integer %<-% 42L'),
  t('Double', 'Double-precision numbers: `is.double()`.', 'ratio %:% Double %<-% 0.75'),
  t('Numeric', 'Any number, integer or double: `is.numeric()`.', 'age %:% Numeric %<-% 30'),
  t('String', 'Character vectors: `is.character()`.', 'name %:% String %<-% "Alice"'),
  t('Bool', 'Logical vectors: `is.logical()` (`TRUE`, `FALSE`, `NA`).', 'active %:% Bool %<-% TRUE'),
  t('List', 'Any list: `is.list()`. Use `create_list_type()` or `ListOf()` to describe its contents.'),
  t('DataFrame', 'Any data frame: `is.data.frame()`. Use `create_dataframe_type()` to describe its columns.'),
  t('Function', 'Any function: `is.function()`. Use `FunctionOf()` to describe its signature.'),
  t('Any', 'Accepts every value.'),
  t('Null', 'Only `NULL`.'),
  t('Date', 'Dates: `inherits(x, "Date")`.', 'when %:% Date %<-% Sys.Date()'),
  t('DateTime', 'Date-times: `inherits(x, "POSIXct")`.', 'stamp %:% DateTime %<-% Sys.time()'),
  t('Environment', 'Environments: `is.environment()`.'),
  t('Positive', 'Numbers that are all `> 0`, without `NA`.', 'price %:% Positive %<-% 9.99'),
  t('NonNegative', 'Numbers that are all `>= 0`, without `NA`.'),
  t('Whole', 'Whole numbers, integer or double (`3` or `3L`, not `3.5`).'),

  // Modifiers and constructors
  c('Scalar', 'Scalar(type)', 'A single value (length 1) of `type`.', 'Scalar(${1:Numeric})', 'id %:% Scalar(Integer) %<-% 1L'),
  c('Readonly', 'Readonly(type)', 'A variable that cannot be reassigned after its declaration.', 'Readonly(${1:Numeric})', 'PI %:% Readonly(Double) %<-% 3.14159'),
  c('Optional', 'Optional(type)', '`type` or `NULL`. In a list type, the field may be left out.', 'Optional(${1:String})'),
  c('Nullable', 'Nullable(type)', '`type` or `NULL`. In a list type, the field must be present but may hold `NULL`.', 'Nullable(${1:String})'),
  c('NonNA', 'NonNA(type)', '`type` without any `NA` value.', 'NonNA(${1:Numeric})'),
  c('Between', 'Between(min, max)', 'Numbers within the closed interval `[min, max]`, without `NA`.', 'Between(${1:0}, ${2:1})', 'score %:% Between(0, 1) %<-% 0.95'),
  c('Matches', 'Matches(pattern)', 'Strings whose every element matches the Perl regular expression `pattern`.', 'Matches("${1:^.+$}")'),
  c('NonEmpty', 'NonEmpty(type)', '`type` with at least one element (one row for data frames).', 'NonEmpty(${1:String})'),
  c('MinLength', 'MinLength(type, n)', '`type` with at least `n` elements (rows for data frames).', 'MinLength(${1:String}, ${2:1})'),
  c('MaxLength', 'MaxLength(type, n)', '`type` with at most `n` elements (rows for data frames).', 'MaxLength(${1:String}, ${2:10})'),
  c('Unique', 'Unique(type)', '`type` without duplicated values.', 'Unique(${1:Integer})'),
  c('Refine', 'Refine(type, predicate, message = NULL, name = NULL)', 'Checks `type`, then a custom predicate; `message` is shown when it fails.', 'Refine(${1:Scalar(String)}, function(x) ${2:nchar(x) >= 8}, message = "${3:must be at least 8 characters}")'),
  c('Check', 'Check(type, rule)', 'Checks `type`, then a rule `function(x, ctx)` that can report several issues with `ctx$issue(message, path = )`.', 'Check(${1:Type}, function(x, ctx) {\n\t${2}\n})'),
  c('Default', 'Default(type, value)', 'Replaces `NULL` (or a missing list field) with `value`, then checks `type`.', 'Default(${1:Integer}, ${2:3L})'),
  c('Coerce', 'Coerce(type, using = NULL)', 'Converts the value with the matching `as.*()` function before checking it; values that cannot be converted are reported instead of becoming `NA`.', 'Coerce(${1:Numeric})'),
  c('Transform', 'Transform(type, fn)', 'Checks `type`, then converts the value with `fn`.', 'Transform(${1:String}, ${2:trimws})'),
  c('Pipe', 'Pipe(...)', 'Chains types, passing each parsed value on to the next.', 'Pipe(${1:Coerce(Numeric)}, ${2:Between(0, 1)})'),
  c('Enum', 'Enum(...)', 'Values that all belong to a fixed set.', 'Enum("${1:a}", "${2:b}")', 'status %:% Enum("draft", "published") %<-% "draft"'),
  c('Literal', 'Literal(...)', 'One single value from a fixed set, with the exact same type (`200L` is not `200`).', 'Literal(${1:"left"}, ${2:"right"})'),
  c('Factor', 'Factor(levels = NULL)', 'A factor, optionally with exactly these levels.', 'Factor(c("${1:low}", "${2:high}"))'),
  c('MatrixOf', 'MatrixOf(type = Any, nrow = NULL, ncol = NULL)', 'A matrix with elements of `type`, optionally with fixed dimensions.', 'MatrixOf(${1:Numeric})'),
  c('InstanceOf', 'InstanceOf(class)', 'An object inheriting from `class` (S3, S4 or R6).', 'InstanceOf("${1:lm}")'),
  c('HasMethods', 'HasMethods(...)', 'Any object for which these generic functions have a method.', 'HasMethods("${1:predict}")'),
  c('ListOf', 'ListOf(element_type)', 'A list whose every element is of `element_type`.', 'ListOf(${1:Type})'),
  c('Tuple', 'Tuple(...)', 'A list with a fixed number of elements, each with its own type.', 'Tuple(${1:Numeric}, ${2:Numeric})'),
  c('Record', 'Record(keys, values)', 'A named list with any keys of type `keys` and values of type `values`.', 'Record(${1:String}, ${2:Numeric})'),
  c('DiscriminatedUnion', 'DiscriminatedUnion(key, ...)', 'A tagged union: the field `key` decides which list type the value must match.', 'DiscriminatedUnion("${1:kind}", ${2:a} = ${3:TypeA}, ${4:b} = ${5:TypeB})'),
  c('Lazy', 'Lazy(fn, name = "lazy")', 'A type that is looked up when it is used, for recursive types.', 'Lazy(function() ${1:Type}, name = "${1:Type}")'),
  c('Brand', 'Brand(type, brand)', 'A nominal type: values must be branded with `brand(value, Type)`.', 'Brand(${1:Scalar(String)}, "${2:UserId}")'),
  c('FunctionOf', 'FunctionOf(params = list(), .return = NULL)', 'A function with these parameters; it is wrapped with `typed_function()` so every call is checked.', 'FunctionOf(list(${1:x} = ${2:Numeric}), .return = ${3:Numeric})'),
  c('Alias', 'Alias(type, alias)', 'A field that is read from and written to JSON under another name.', 'Alias(${1:String}, "${2:alias}")'),
  c('Describe', 'Describe(type, description = NULL, title = NULL, examples = NULL)', 'Documents a type (shown in JSON Schema exports and in hovers).', 'Describe(${1:Type}, "${2:description}")'),
  c('Pick', 'Pick(type, ...)', 'A list or data frame type with only some of the fields.', 'Pick(${1:Type}, "${2:field}")'),
  c('Omit', 'Omit(type, ...)', 'A list or data frame type without some of the fields.', 'Omit(${1:Type}, "${2:field}")'),
  c('Partial', 'Partial(type)', 'Makes every field of a list type optional.', 'Partial(${1:Type})'),
  c('Required', 'Required(type)', 'Makes every field of a list type required.', 'Required(${1:Type})'),
  c('KeyOf', 'KeyOf(type)', 'An `Enum()` of the field names of a list type.', 'KeyOf(${1:Type})'),
  c('create_type', 'create_type(name, checker)', 'A custom type from a predicate function.', 'create_type("${1:name}", function(x) ${2:TRUE})'),
  c(
    'create_list_type',
    'create_list_type(type_spec, extra = c("error", "allow", "drop"))',
    'A structured list (an object schema): each named field has its own type. Fields outside the schema are rejected unless `extra = "allow"` or `"drop"`.',
    'create_list_type(list(\n\t${1:name} = ${2:String}$0\n))',
  ),
  c(
    'create_dataframe_type',
    'create_dataframe_type(col_spec, extra = c("error", "allow", "drop"))',
    'A data frame with these columns and column types.',
    'create_dataframe_type(list(\n\t${1:id} = ${2:Integer}$0\n))',
  ),
  c('extend', 'extend(base, extra)', 'A list type with the fields of `base` plus the fields of `extra`.', 'extend(${1:Base}, list(${2:field} = ${3:String}))'),
  c('type_of', 'type_of(x)', 'The type of a typed variable.', 'type_of(${1:x})'),

  // Operators
  { name: '%:%', kind: 'operator', signature: 'name %:% type', doc: 'Declares the type of a variable. Follow it with `%<-%` and a value (`x %:% Numeric %<-% 1`), or use it on its own and assign later with `<-`.' },
  { name: '%<-%', kind: 'operator', signature: 'annotation %<-% value', doc: 'Assigns a value to an annotated variable. The value, and every later assignment, is checked against the type.' },

  // Functions
  f('typed_function', 'typed_function(fn, params = list(), .return = NULL)', 'Wraps a function so that its arguments (and optionally its return value) are checked on every call.', 'typed_function(\n\tfunction(${1:x}) {\n\t\t$0\n\t},\n\tparams = list(${1:x} = ${2:Numeric}),\n\t.return = ${3:Numeric}\n)'),
  f('match_type', 'match_type(type, ..., .default = NULL)', 'Builds a function that checks a value and calls the handler for its case. Missing cases are an error when the matcher is created.'),
  f('check_type', 'check_type(value, type, context = NULL)', 'Returns `TRUE` or throws a `sicher_type_error`.'),
  f('is_type', 'is_type(value, type)', 'Returns `TRUE` or `FALSE`.'),
  f('parse_as', 'parse_as(value, type, context = NULL)', 'Returns the parsed value (with defaults, coercions and transforms applied) or throws.'),
  f('safe_parse', 'safe_parse(value, type)', 'Returns a result with `success`, `data` and `issues` instead of throwing.'),
  f('infer_type', 'infer_type(obj, strict = FALSE)', 'Infers a sicher type from a value.'),
  f('untype', 'untype(x)', 'Turns a typed variable back into a regular one.'),
  f('brand', 'brand(value, type)', 'Checks a value against a `Brand()` type and attaches the brand.'),
  f('validate_json', 'validate_json(json, type)', 'Parses JSON with jsonlite and checks it against `type`.'),
  f('to_json_schema', 'to_json_schema(type, json = FALSE)', 'Exports a type as JSON Schema.'),
  f('field_errors', 'field_errors(result)', 'Groups the issues of a `safe_parse()` result by field.'),
  f('problem_json', 'problem_json(result, status = 422)', 'An RFC 9457 problem-details body for a failed `safe_parse()`.'),
  f('dump_as', 'dump_as(value, type, by_alias = TRUE, exclude_null = FALSE)', 'Parses a value and converts it for serialisation (applying aliases).'),
  f('to_json', 'to_json(value, type, ...)', 'Serialises a value of `type` to JSON.'),
  f('parse_env', 'parse_env(type, ...)', 'Reads and checks environment variables against a list type.'),
];

export const CATALOG_BY_NAME = new Map(CATALOG.map((e) => [e.name, e]));

/** Functions whose call result is a sicher type. */
export const TYPE_CONSTRUCTORS = new Set(CATALOG.filter((e) => e.producesType).map((e) => e.name));

/** Exported names of sicher that indicate a file uses it. */
export const SICHER_NAMES = new Set(CATALOG.map((e) => e.name));

/** Calls whose arguments are expected to fail (type errors there are intentional). */
export const EXPECTS_ERROR = new Set([
  'expect_error',
  'expect_condition',
  'expect_snapshot_error',
  'expect_warning',
  'try',
  'tryCatch',
  'withCallingHandlers',
  'try_fetch',
  'is_type',
  'safe_parse',
]);
