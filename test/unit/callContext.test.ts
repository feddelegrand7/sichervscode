import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inTypePosition, openCalls } from '../../src/sicher/callContext';
import { CATALOG } from '../../src/sicher/catalog';

const SIGS = new Map(CATALOG.map((e) => [e.name, e.signature]));

/** `‸` marks the cursor. */
function at(code: string) {
  const offset = code.indexOf('‸');
  return { text: code.slice(0, offset) + code.slice(offset + 1), offset };
}

function isType(code: string) {
  const { text, offset } = at(code);
  return inTypePosition(text, offset, SIGS);
}

test('openCalls tracks names, argument positions and names through unfinished code', () => {
  const { text, offset } = at('f(a, g(x = "(", b = ‸');
  const calls = openCalls(text, offset);
  assert.deepEqual(
    calls.map((c) => [c.name, c.argIndex, c.positional, c.argName ?? null]),
    [
      ['g', 1, 0, 'b'],
      ['f', 1, 1, null],
    ],
  );
  const block = at('test_that("x", {\n  y <- Optional(‸');
  assert.deepEqual(openCalls(block.text, block.offset).map((c) => c.name), ['Optional']);
});

test('type positions', () => {
  const yes = [
    'x %:% ‸',
    'x %:% Str‸',
    'x %:% String | ‸',
    'x %:% Optional(‸',
    'x %:% ListOf(Opt‸',
    'x %:% Record(String, ‸',
    'T <- Tuple(Numeric, ‸',
    'P <- create_list_type(list(name = ‸',
    'P <- create_list_type(list(name = String, age = Num‸',
    'f <- typed_function(function(x) x, params = list(x = ‸',
    'f <- typed_function(function(x) x, list(x = ‸',
    'f <- typed_function(function(x) x, params = list(x = Numeric), .return = ‸',
    'check_type(value, ‸',
    'parse_as(type = ‸, value = x)',
    'S <- DiscriminatedUnion("kind", circle = ‸',
    'E <- extend(Base, list(role = ‸',
  ];
  const no = [
    'x <- ‸',
    'E <- Enum(‸',
    'B <- Between(0, ‸',
    'check_type(‸',
    'S <- DiscriminatedUnion(‸',
    'Pick(User, ‸',
    'P <- create_list_type(list(‸',
    'f(params = list(x = ‸',
    'P <- create_list_type(list(name = String), extra = ‸',
  ];
  for (const c of yes) assert.equal(isType(c), true, c);
  for (const c of no) assert.equal(isType(c), false, c);
});
