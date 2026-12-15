import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyze } from '../../src/sicher/analyzer';
import { nodeAtLine, variableTree, VariableFilter, VarNode } from '../../src/sicher/variables';

const HEAD = 'library(sicher)\n';

function build(code: string, filter: VariableFilter = 'all') {
  const text = HEAD + code;
  return { text, ...variableTree(analyze(text, { untyped: 'off' }), text, filter) };
}

/** The tree as indented `[icon] label — description` lines. */
function lines(code: string, filter: VariableFilter = 'all'): string[] {
  const out: string[] = [];
  const walk = (nodes: VarNode[], depth: number) => {
    for (const n of nodes) {
      out.push(`${'  '.repeat(depth)}[${n.icon}] ${n.label} — ${n.description}`);
      walk(n.children, depth + 1);
    }
  };
  walk(build(code, filter).roots, 0);
  return out;
}

function find(nodes: VarNode[], ...labels: string[]): VarNode {
  let n: VarNode | undefined;
  for (const l of labels) {
    n = nodes.find((x) => x.label === l);
    assert.ok(n, `no node ${l} in ${nodes.map((x) => x.label).join(', ')}`);
    nodes = n.children;
  }
  return n!;
}

const USER = `User <- create_list_type(list(
  id = Integer,
  name = String,
  email = Optional(String),
  status = Enum("active", "paused")
))
`;

test('typed variables, their fields, and fields read from the value', () => {
  assert.deepEqual(
    lines(`${USER}MAX_RETRIES %:% Readonly(Integer) %<-% 3L
config %:% List %<-% list(a = "x", depth = 2L)
ada %:% User %<-% list(id = 1L, name = "Ada", status = "active")
ada$status <- "archived"
total %:% Numeric
`),
    [
      '[group-typed] Typed — 4 · 1 type error',
      '  [readonly] MAX_RETRIES — readonly<integer> · 3L · line 8',
      '  [typed] config — list · line 9',
      '    [inferred] a — string · "x" · from the value',
      '    [inferred] depth — integer · 2L · from the value',
      '  [error] ada — User · line 10 · 1 type error',
      '    [field] id — integer · 1L',
      '    [field] name — string · "Ada"',
      '    [field] email — string | null · not set',
      '    [field] status — enum["active", "paused"] · "active"',
      '    [assignments] Assignments — 2 · 1 type error',
      '      [ok] line 10 — ada %:% User %<-% list(id = 1L, name = "Ada", status = "active")',
      '      [error] line 11 — ada$status <- "archived" · type error',
      '  [unset] total — numeric · no value yet · line 12',
      '[group-types] Types — 1',
      '  [type] User — list type · 4 fields · line 2',
      '    [field] id — integer',
      '    [field] name — string',
      '    [field] email — string | null · optional',
      '    [field] status — enum["active", "paused"]',
    ],
  );
  const { roots, summary } = build(`config %:% List %<-% list(a = "x", b = 1)\n`);
  assert.deepEqual(summary, { typed: 1, untyped: 0, errors: 0 });
  const a = find(roots, 'Typed', 'config', 'a');
  assert.equal(a.path, 'config$a');
  assert.match(a.tooltip, /Field of `` config: list ``/);
  assert.match(a.tooltip, /does not declare it/);
});

test('untyped variables, with nested lists and a suggested type', () => {
  assert.deepEqual(
    lines(`scores <- c(90, 85, 77)
settings <- list(debug = TRUE, paths = list(home = "~"))
settings$paths$cache <- "/tmp"
settings$debug <- NULL
`),
    [
      '[group-untyped] Untyped — 2',
      '  [inferred] scores — double of length 3 · c(90, 85, 77) · suggested Double · line 2',
      '  [inferred] settings — list · line 3',
      '    [inferred] paths — list of length 2',
      '      [inferred] home — string · "~"',
      '      [inferred] cache — string · "/tmp"',
      '    [assignments] Assignments — 3',
      '      [ok] line 3 — settings <- list(debug = TRUE, paths = list(home = "~"))',
      '      [ok] line 4 — settings$paths$cache <- "/tmp"',
      '      [ok] line 5 — settings$debug <- NULL',
    ],
  );
  const { roots } = build('scores <- c(90, 85, 77)\n');
  const scores = find(roots, 'Untyped', 'scores');
  assert.equal(scores.addType?.edits[0].text, ' %:% Double %<-%');
});

test('a rejected assignment does not change the value shown', () => {
  const { roots } = build('n %:% Integer %<-% 1L\nn <- "a"\nn <- 2L\n');
  const n = find(roots, 'Typed', 'n');
  assert.equal(n.description, 'integer · 2L · line 2 · 1 type error');
  const { roots: r2 } = build('n %:% Integer %<-% 1L\nn <- 2L\nn <- "a"\n');
  assert.match(find(r2, 'Typed', 'n').description, /^integer · 2L/);
});

test('functions list their parameters and locals', () => {
  assert.deepEqual(
    lines(`summarise <- typed_function(function(df, label = "rows") {
  n <- nrow(df)
  out %:% String %<-% paste(label, n)
  out
}, params = list(df = DataFrame), .return = String)
helper <- function(x) {
  y <- x + 1
  y
}
`),
    [
      '[group-typed] Typed — 1',
      '  [typedFunction] summarise — function(df: data.frame, label?: any) → string · line 2',
      '    [param] df — data.frame · parameter · line 2',
      '    [inferred] label — untyped · parameter',
      '    [inferred] n — integer · nrow(df) · suggested Integer · line 3',
      '    [typed] out — string · paste(label, n) · line 4',
      '[group-untyped] Untyped — 1',
      '  [function] helper — function(x) · line 7 · untyped',
      '    [inferred] x — untyped · parameter',
      '    [inferred] y — unknown · x + 1 · line 8',
    ],
  );
  const { roots } = build('helper <- function(x) x + 1\n');
  assert.match(find(roots, 'Untyped', 'helper').addType!.title, /typed_function/);
});

test('declaring, untyping and generic types move variables between groups', () => {
  assert.deepEqual(lines('x <- 1L\nx %:% Integer\nx <- 2L\n'), [
    '[group-typed] Typed — 1',
    '  [typed] x — integer · 2L · line 3',
    '    [assignments] Assignments — 3',
    '      [ok] line 2 — x <- 1L',
    '      [ok] line 3 — x %:% Integer',
    '      [ok] line 4 — x <- 2L',
  ]);
  assert.deepEqual(lines('x %:% Integer %<-% 1L\nuntype(x)\n'), ['[group-untyped] Untyped — 1', '  [inferred] x — integer · 1L · suggested Integer · line 2']);
  assert.deepEqual(lines('Page <- function(T) create_list_type(list(items = ListOf(T)))\n'), ['[group-types] Types — 1', '  [type] Page — generic type (T) · line 2']);
});

test('list, record and discriminated union values', () => {
  const t = lines(`Circle <- create_list_type(list(kind = Literal("circle"), r = Numeric))
Square <- create_list_type(list(kind = Literal("square"), side = Numeric))
Shape <- DiscriminatedUnion("kind", circle = Circle, square = Square)
s %:% Shape %<-% list(kind = "square", side = 2)
ids %:% ListOf(Integer) %<-% list(1L, 2L)
`);
  assert.ok(t.includes('    [field] side — numeric · 2'), t.join('\n'));
  assert.ok(t.includes('    [field] [[2]] — integer · 2L'), t.join('\n'));
});

test('filters', () => {
  const code = 'a %:% Integer %<-% 1L\nb <- 2\nT <- create_list_type(list(x = Integer))\n';
  assert.deepEqual(build(code, 'typed').roots.map((r) => r.label), ['Typed', 'Types']);
  assert.deepEqual(build(code, 'untyped').roots.map((r) => r.label), ['Untyped']);
  assert.deepEqual(build('', 'all').roots, []);
});

test('the node for a cursor position', () => {
  const { roots, text } = build('ada %:% List %<-% list(a = 1)\nada$a <- 2\n');
  const at = (line: number) => {
    const start = text.split('\n').slice(0, line).join('\n').length + 1;
    return nodeAtLine(roots, text, { start, end: start })?.label;
  };
  assert.equal(at(1), 'ada');
  assert.equal(at(2), 'a'); // the field the statement changes
  const a = find(roots, 'Typed', 'ada', 'a');
  assert.equal(nodeAtLine(roots, text, a.span!), a);
});
