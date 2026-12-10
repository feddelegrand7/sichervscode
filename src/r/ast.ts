/**
 * Syntax tree for R code. Every node carries [start, end) offsets into the
 * source text (UTF-16 code units, like VS Code's offsets).
 */

export interface Span {
  start: number;
  end: number;
}

export type ConstantName =
  | 'TRUE'
  | 'FALSE'
  | 'NULL'
  | 'NA'
  | 'NA_integer_'
  | 'NA_real_'
  | 'NA_character_'
  | 'Inf'
  | 'NaN';

export interface Arg extends Span {
  /** Argument name for `name = value` arguments. */
  name?: string;
  nameSpan?: Span;
  /** Missing for empty arguments, e.g. x[, 1]. */
  value?: Node;
}

export interface Param extends Span {
  name: string;
  nameSpan: Span;
  default?: Node;
}

export type Node =
  | (Span & { kind: 'num'; value: number; type: 'double' | 'integer' | 'complex'; text: string })
  | (Span & { kind: 'str'; value: string })
  | (Span & { kind: 'const'; value: ConstantName })
  | (Span & { kind: 'ident'; name: string; backtick: boolean })
  | (Span & { kind: 'ns'; pkg: string; name: string; internal: boolean; nameSpan: Span })
  | (Span & { kind: 'call'; fn: Node; args: Arg[]; open: number; close: number })
  | (Span & { kind: 'index'; obj: Node; args: Arg[]; double: boolean })
  | (Span & { kind: 'dollar'; obj: Node; op: '$' | '@'; name: string; nameSpan: Span })
  | (Span & { kind: 'binary'; op: string; left: Node; right: Node; opSpan: Span })
  | (Span & { kind: 'unary'; op: string; operand: Node })
  | (Span & { kind: 'function'; params: Param[]; body: Node; lambda: boolean; headerEnd: number })
  | (Span & { kind: 'block'; body: Node[] })
  | (Span & { kind: 'paren'; expr: Node })
  | (Span & { kind: 'if'; cond: Node; then: Node; else?: Node })
  | (Span & { kind: 'for'; variable: string; variableSpan: Span; seq: Node; body: Node })
  | (Span & { kind: 'while'; cond: Node; body: Node })
  | (Span & { kind: 'repeat'; body: Node })
  | (Span & { kind: 'break' })
  | (Span & { kind: 'next' })
  | (Span & { kind: 'formula'; lhs?: Node; rhs: Node })
  | (Span & { kind: 'error' });

export type NodeOf<K extends Node['kind']> = Extract<Node, { kind: K }>;

export interface Comment extends Span {
  text: string;
}

export interface SyntaxError extends Span {
  message: string;
}

export interface Program {
  body: Node[];
  comments: Comment[];
  errors: SyntaxError[];
}

/** Direct children of a node, in source order. */
export function children(n: Node): Node[] {
  switch (n.kind) {
    case 'call':
      return [n.fn, ...n.args.flatMap((a) => (a.value ? [a.value] : []))];
    case 'index':
      return [n.obj, ...n.args.flatMap((a) => (a.value ? [a.value] : []))];
    case 'dollar':
      return [n.obj];
    case 'binary':
      return [n.left, n.right];
    case 'unary':
      return [n.operand];
    case 'function':
      return [...n.params.flatMap((p) => (p.default ? [p.default] : [])), n.body];
    case 'block':
      return n.body;
    case 'paren':
      return [n.expr];
    case 'if':
      return n.else ? [n.cond, n.then, n.else] : [n.cond, n.then];
    case 'for':
      return [n.seq, n.body];
    case 'while':
      return [n.cond, n.body];
    case 'repeat':
      return [n.body];
    case 'formula':
      return n.lhs ? [n.lhs, n.rhs] : [n.rhs];
    default:
      return [];
  }
}

/** Depth-first, pre-order traversal. Return false from `visit` to skip a node's children. */
export function walk(n: Node, visit: (node: Node, parent: Node | undefined) => boolean | void, parent?: Node): void {
  if (visit(n, parent) === false) return;
  for (const c of children(n)) walk(c, visit, n);
}

/** The function name of a call: `f(...)`, `pkg::f(...)`. */
export function callName(n: Node): string | undefined {
  if (n.kind !== 'call') return undefined;
  if (n.fn.kind === 'ident') return n.fn.name;
  if (n.fn.kind === 'ns') return n.fn.name;
  return undefined;
}

/** The namespace of a `pkg::f(...)` call, if any. */
export function callNamespace(n: Node): string | undefined {
  return n.kind === 'call' && n.fn.kind === 'ns' ? n.fn.pkg : undefined;
}

export function isCallTo(n: Node, ...names: string[]): n is NodeOf<'call'> {
  const name = callName(n);
  return name !== undefined && names.includes(name);
}

/** Look up a call argument by name, or else by position among the unnamed arguments. */
export function argument(call: NodeOf<'call'>, name: string, position?: number): Arg | undefined {
  const named = call.args.find((a) => a.name === name);
  if (named) return named;
  if (position === undefined) return undefined;
  const unnamed = call.args.filter((a) => a.name === undefined);
  return unnamed[position];
}

/** Strip any number of redundant parentheses. */
export function unparen(n: Node): Node {
  while (n.kind === 'paren') n = n.expr;
  return n;
}

export function contains(span: Span, offset: number): boolean {
  return offset >= span.start && offset <= span.end;
}

/** Innermost node whose span contains `offset`. */
export function nodeAt(program: Program, offset: number): Node[] {
  const path: Node[] = [];
  const visit = (n: Node): void => {
    if (!contains(n, offset)) return;
    path.push(n);
    for (const c of children(n)) {
      if (contains(c, offset)) {
        visit(c);
        return;
      }
    }
  };
  for (const n of program.body) {
    if (contains(n, offset)) {
      visit(n);
      break;
    }
  }
  return path;
}
