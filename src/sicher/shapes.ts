/**
 * Static knowledge about R values: what an expression is known to evaluate
 * to (its "shape"), when that can be told without running it.
 *
 * Shapes are deliberately conservative: anything that depends on run-time
 * data is `unknown`, and unknown values are never reported as type errors.
 */
import { argument, callName, callNamespace, Node, NodeOf, Span, unparen } from '../r/ast';
import { core, SType, typeName } from './types';

export type ValueKind =
  | 'logical'
  | 'integer'
  | 'double'
  | 'numeric' // integer or double, not known which
  | 'complex'
  | 'character'
  | 'null'
  | 'list'
  | 'data.frame'
  | 'function'
  | 'date'
  | 'datetime'
  | 'factor'
  | 'matrix'
  | 'environment'
  | 'formula'
  | 'unknown';

/** A known atomic element; null stands for NA. */
export type Atom = string | number | boolean | null;

export interface Element {
  name?: string;
  nameSpan?: Span;
  shape: Shape;
}

export interface Shape {
  kind: ValueKind;
  span: Span;
  length?: number;
  /** All elements, when every one of them is known. */
  values?: Atom[];
  hasNA?: boolean;
  /** List elements (lists) or columns (data frames). */
  elements?: Element[];
  nrow?: number;
  formals?: string[];
  hasDots?: boolean;
  levels?: string[];
  /** Brands attached with brand(value, Type), innermost first; '?' when unknown. */
  brands?: string[];
  /** The declared type, when the value comes from a typed variable or a typed function. */
  fromType?: SType;
}

export interface ShapeEnv {
  /** Shape of a variable, if it is known at this point. */
  variable(name: string, span: Span): Shape | undefined;
  /** Return type of a typed function, if `name` is one. */
  returnType(name: string): SType | undefined;
  /** Brand name of a Brand() type expression (for brand(value, Type)). */
  brandOf(typeNode: Node): string | undefined;
}

export const unknownShape = (span: Span): Shape => ({ kind: 'unknown', span });

const ATOMIC_RANK: Partial<Record<ValueKind, number>> = { logical: 1, integer: 2, numeric: 2.5, double: 3, complex: 4, character: 5 };

export function isAtomicKind(k: ValueKind): boolean {
  return ATOMIC_RANK[k] !== undefined;
}

export function rank(k: ValueKind): number | undefined {
  return ATOMIC_RANK[k];
}

const BASE_FUNCTIONS = new Set(['base', 'stats', 'utils', 'methods', 'tibble', 'sicher']);

/** The kind a typed value is guaranteed to have, from its declared type. */
export function shapeFromType(t: SType, span: Span): Shape {
  const s: Shape = { kind: 'unknown', span, fromType: t };
  const c = core(t);
  if (t.k === 'scalar' || (t.k === 'readonly' && t.of.k === 'scalar')) s.length = 1;
  if (t.k === 'sized') s.length = t.n;
  switch (c.k) {
    case 'builtin': {
      const map: Partial<Record<string, ValueKind>> = {
        Integer: 'integer',
        Double: 'double',
        Numeric: 'numeric',
        Positive: 'numeric',
        NonNegative: 'numeric',
        Whole: 'numeric',
        String: 'character',
        Bool: 'logical',
        Null: 'null',
        Function: 'function',
        DataFrame: 'data.frame',
        Date: 'date',
        DateTime: 'datetime',
        Environment: 'environment',
      };
      s.kind = map[c.name] ?? 'unknown';
      break;
    }
    case 'between':
      s.kind = 'numeric';
      break;
    case 'matches':
      s.kind = 'character';
      break;
    case 'factor':
      s.kind = 'factor';
      s.levels = c.levels;
      break;
    case 'object':
      s.kind = c.frame ? 'data.frame' : 'list';
      break;
    case 'listOf':
    case 'tuple':
    case 'record':
      s.kind = 'list';
      break;
    case 'functionOf':
      s.kind = 'function';
      s.formals = c.params.map((p) => p.name);
      break;
    case 'enum': {
      const kinds = new Set(c.values.map((v) => v.type));
      if (kinds.size === 1) s.kind = [...kinds][0] === 'integer' || [...kinds][0] === 'double' ? 'numeric' : ([...kinds][0] as ValueKind);
      break;
    }
    case 'literal': {
      const kinds = new Set(c.values.map((v) => v.type));
      if (kinds.size === 1) s.kind = [...kinds][0] as ValueKind;
      s.length = 1;
      break;
    }
    default:
      break;
  }
  if (t.k === 'brand') {
    const brands: string[] = [];
    for (let b: SType = t; b.k === 'brand'; b = b.of) brands.unshift(b.brand);
    s.brands = brands;
  }
  return s;
}

function combineKinds(kinds: ValueKind[]): ValueKind {
  if (kinds.some((k) => k === 'list')) return 'list';
  if (kinds.some((k) => !isAtomicKind(k) && k !== 'null')) return 'unknown';
  const atomic = kinds.filter((k) => k !== 'null');
  if (!atomic.length) return 'null';
  // numeric (int or double) combined with double is double; with integer it stays unknown-precision
  let best: ValueKind = atomic[0];
  for (const k of atomic) if ((ATOMIC_RANK[k] ?? 0) > (ATOMIC_RANK[best] ?? 0)) best = k;
  return best;
}

function coerceAtom(a: Atom, to: ValueKind): Atom {
  if (a === null) return null;
  if (to === 'character') {
    if (typeof a === 'boolean') return a ? 'TRUE' : 'FALSE';
    return String(a);
  }
  if (to === 'integer' || to === 'double' || to === 'numeric') {
    if (typeof a === 'boolean') return a ? 1 : 0;
  }
  return a;
}

const ARG_NAMES_NOT_COLUMNS = new Set(['stringsAsFactors', 'check.names', 'row.names', 'fix.empty.names', 'check.rows', '.name_repair', '.rows']);

/** Infer the shape of an expression. */
export function shapeOf(node: Node, env: ShapeEnv): Shape {
  const n = unparen(node);
  const span: Span = { start: node.start, end: node.end };
  switch (n.kind) {
    case 'num':
      return { kind: n.type, span, length: 1, values: [n.value] };
    case 'str':
      return { kind: 'character', span, length: 1, values: [n.value] };
    case 'const':
      switch (n.value) {
        case 'TRUE':
        case 'FALSE':
          return { kind: 'logical', span, length: 1, values: [n.value === 'TRUE'] };
        case 'NULL':
          return { kind: 'null', span, length: 0, values: [] };
        case 'NA':
          return { kind: 'logical', span, length: 1, values: [null], hasNA: true };
        case 'NA_integer_':
          return { kind: 'integer', span, length: 1, values: [null], hasNA: true };
        case 'NA_real_':
          return { kind: 'double', span, length: 1, values: [null], hasNA: true };
        case 'NA_character_':
          return { kind: 'character', span, length: 1, values: [null], hasNA: true };
        case 'Inf':
          return { kind: 'double', span, length: 1, values: [Infinity] };
        case 'NaN':
          return { kind: 'double', span, length: 1, values: [NaN] };
      }
      break;
    case 'ident': {
      const v = env.variable(n.name, n);
      return v ? { ...v, span } : unknownShape(span);
    }
    case 'function':
      return {
        kind: 'function',
        span,
        formals: n.params.map((p) => p.name).filter((p) => p !== '...'),
        hasDots: n.params.some((p) => p.name === '...'),
      };
    case 'formula':
      return { kind: 'formula', span };
    case 'unary': {
      const o = shapeOf(n.operand, env);
      if (n.op === '!') return { kind: 'logical', span, length: o.length };
      if ((n.op === '-' || n.op === '+') && isAtomicKind(o.kind) && o.kind !== 'character') {
        const kind = o.kind === 'logical' ? 'integer' : o.kind;
        const values = o.values?.map((v) => (v === null ? null : n.op === '-' ? -(v as number) : +(v as number)));
        return { kind, span, length: o.length, values, hasNA: o.hasNA };
      }
      return unknownShape(span);
    }
    case 'binary':
      return binaryShape(n, span, env);
    case 'call':
      return callShape(n, span, env);
    default:
      break;
  }
  return unknownShape(span);
}

function binaryShape(n: NodeOf<'binary'>, span: Span, env: ShapeEnv): Shape {
  const op = n.op;
  if (['==', '!=', '<', '>', '<=', '>=', '&', '|'].includes(op)) {
    const l = shapeOf(n.left, env);
    const r = shapeOf(n.right, env);
    const length = l.length !== undefined && r.length !== undefined && l.length > 0 && r.length > 0 ? Math.max(l.length, r.length) : undefined;
    return { kind: 'logical', span, length };
  }
  if (op === '&&' || op === '||') return { kind: 'logical', span, length: 1 };
  if (op === ':') {
    const l = shapeOf(n.left, env);
    const r = shapeOf(n.right, env);
    const from = l.values?.length === 1 ? l.values[0] : undefined;
    const to = r.values?.length === 1 ? r.values[0] : undefined;
    if (typeof from === 'number' && typeof to === 'number') {
      const length = Math.floor(Math.abs(to - from) + 1e-10) + 1;
      const integer = Number.isInteger(from) && Math.abs(from) < 2 ** 31 && Math.abs(to) < 2 ** 31;
      const step = to >= from ? 1 : -1;
      const values = length <= 1000 ? Array.from({ length }, (_, i) => from + i * step) : undefined;
      return { kind: integer ? 'integer' : 'double', span, length, values };
    }
    const kindsKnown = isAtomicKind(l.kind) && isAtomicKind(r.kind);
    return kindsKnown ? { kind: 'numeric', span } : unknownShape(span);
  }
  if (['+', '-', '*', '/', '^', '%%', '%/%'].includes(op)) {
    const l = shapeOf(n.left, env);
    const r = shapeOf(n.right, env);
    const num = (k: ValueKind) => k === 'logical' || k === 'integer' || k === 'double' || k === 'numeric';
    if (!num(l.kind) || !num(r.kind)) {
      if (l.kind === 'character' || r.kind === 'character') return unknownShape(span); // an error at run time, not our business
      return unknownShape(span);
    }
    let kind: ValueKind;
    if (op === '/' || op === '^') kind = 'double';
    else if (l.kind === 'double' || r.kind === 'double') kind = 'double';
    else if (l.kind === 'numeric' || r.kind === 'numeric') kind = 'numeric';
    else kind = 'integer';
    const length = l.length !== undefined && r.length !== undefined && l.length > 0 && r.length > 0 ? Math.max(l.length, r.length) : undefined;
    let values: Atom[] | undefined;
    const a = l.values?.length === 1 ? l.values[0] : undefined;
    const b = r.values?.length === 1 ? r.values[0] : undefined;
    if (typeof a === 'number' && typeof b === 'number' && length === 1) {
      const v = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : op === '^' ? a ** b : undefined;
      if (v !== undefined) values = [v];
    }
    return { kind, span, length, values };
  }
  return unknownShape(span);
}

function argShapes(call: NodeOf<'call'>, env: ShapeEnv): Element[] {
  return call.args
    .filter((a) => a.value)
    .map((a) => ({ name: a.name, nameSpan: a.nameSpan, shape: shapeOf(a.value!, env) }));
}

function literalLength(node: Node | undefined, env: ShapeEnv): number | undefined {
  if (!node) return undefined;
  const s = shapeOf(node, env);
  return s.values?.length === 1 && typeof s.values[0] === 'number' ? s.values[0] : undefined;
}

function callShape(n: NodeOf<'call'>, span: Span, env: ShapeEnv): Shape {
  const name = callName(n);
  const ns = callNamespace(n);
  if (!name) return unknownShape(span);
  if (ns && !BASE_FUNCTIONS.has(ns)) return unknownShape(span);

  // Typed functions defined in the workspace.
  if (!ns) {
    const ret = env.returnType(name);
    if (ret) return shapeFromType(ret, span);
  }

  const first = n.args.find((a) => a.name === undefined)?.value;
  switch (name) {
    case 'c': {
      if (n.args.some((a) => !a.value)) return unknownShape(span);
      const parts = argShapes(n, env);
      if (!parts.length) return { kind: 'null', span, length: 0, values: [] };
      const kinds = parts.map((p) => p.shape.kind);
      if (kinds.includes('unknown')) {
        // Still useful: c("a", x) is character whatever x is (unless x is a list).
        if (kinds.includes('character') && !kinds.includes('list')) return { kind: 'character', span };
        return unknownShape(span);
      }
      const kind = combineKinds(kinds);
      if (kind === 'unknown') return unknownShape(span);
      if (kind === 'list') return unknownShape(span);
      const allKnown = parts.every((p) => p.shape.values !== undefined);
      const lengthKnown = parts.every((p) => p.shape.length !== undefined);
      const values = allKnown ? parts.flatMap((p) => p.shape.values!.map((v) => coerceAtom(v, kind))) : undefined;
      const length = lengthKnown ? parts.reduce((s, p) => s + p.shape.length!, 0) : undefined;
      return { kind, span, length, values, hasNA: parts.some((p) => p.shape.hasNA) || undefined };
    }
    case 'list':
      return { kind: 'list', span, length: n.args.length, elements: argShapes(n, env) };
    case 'data.frame':
    case 'tibble':
    case 'tibble.frame':
    case 'data_frame': {
      const cols = argShapes(n, env).filter((e) => !(e.name && ARG_NAMES_NOT_COLUMNS.has(e.name)));
      if (cols.some((c) => !c.name)) return { kind: 'data.frame', span };
      const lens = cols.map((c) => c.shape.length);
      const nrow = lens.every((l) => l !== undefined) && cols.length ? Math.max(...(lens as number[])) : cols.length === 0 ? 0 : undefined;
      return { kind: 'data.frame', span, elements: cols, nrow, length: cols.length };
    }
    case 'integer':
    case 'numeric':
    case 'double':
    case 'character':
    case 'logical': {
      const len = n.args.length === 0 ? 0 : literalLength(argument(n, 'length', 0)?.value, env);
      const kind: ValueKind = name === 'numeric' ? 'double' : (name as ValueKind);
      return { kind, span, length: len, values: len === 0 ? [] : undefined };
    }
    case 'as.integer':
    case 'as.numeric':
    case 'as.double':
    case 'as.character':
    case 'as.logical': {
      const inner = first ? shapeOf(first, env) : undefined;
      const kind: ValueKind = name === 'as.numeric' ? 'double' : (name.slice(3) as ValueKind);
      return { kind, span, length: inner && isAtomicKind(inner.kind) ? inner.length : undefined };
    }
    case 'seq_len':
    case 'seq_along':
      return { kind: 'integer', span };
    case 'paste':
    case 'paste0': {
      const collapse = argument(n, 'collapse');
      return { kind: 'character', span, length: collapse ? 1 : undefined };
    }
    case 'sprintf':
    case 'format':
    case 'formatC':
    case 'toupper':
    case 'tolower':
    case 'trimws':
    case 'sub':
    case 'gsub':
    case 'substr':
    case 'substring':
    case 'basename':
    case 'dirname':
    case 'file.path':
    case 'normalizePath':
    case 'shQuote':
    case 'sQuote':
    case 'dQuote':
    case 'encodeString':
    case 'toString':
    case 'deparse':
    case 'readLines':
    case 'letters':
    case 'month.name':
      return { kind: 'character', span, length: name === 'toString' ? 1 : undefined };
    case 'nchar':
    case 'length':
    case 'nrow':
    case 'ncol':
    case 'NROW':
    case 'NCOL':
    case 'which':
      return { kind: 'integer', span, length: name === 'nchar' || name === 'which' ? undefined : 1 };
    case 'mean':
    case 'median':
    case 'sd':
    case 'var':
    case 'sqrt':
    case 'exp':
    case 'log':
    case 'log2':
    case 'log10':
    case 'runif':
    case 'rnorm':
      return { kind: 'double', span, length: ['mean', 'median', 'sd', 'var'].includes(name) ? 1 : undefined };
    case 'sum':
    case 'prod':
    case 'min':
    case 'max':
      return { kind: 'numeric', span, length: 1 };
    case 'round':
    case 'floor':
    case 'ceiling':
    case 'abs':
    case 'cumsum':
      return { kind: 'numeric', span };
    case 'any':
    case 'all':
    case 'isTRUE':
    case 'isFALSE':
    case 'identical':
    case 'exists':
    case 'inherits':
    case 'is.null':
    case 'is.function':
    case 'is.list':
    case 'is.character':
    case 'is.numeric':
    case 'is.logical':
    case 'is_type':
      return { kind: 'logical', span, length: 1 };
    case 'is.na':
    case 'nzchar':
    case 'file.exists':
    case 'grepl':
    case 'startsWith':
    case 'endsWith':
    case 'duplicated':
      return { kind: 'logical', span };
    case 'Sys.Date':
    case 'as.Date':
      return { kind: 'date', span, length: name === 'Sys.Date' ? 1 : undefined };
    case 'Sys.time':
    case 'as.POSIXct':
    case 'ISOdatetime':
      return { kind: 'datetime', span, length: name === 'Sys.time' ? 1 : undefined };
    case 'factor':
    case 'as.factor': {
      const levelsArg = argument(n, 'levels', name === 'factor' ? 1 : undefined)?.value;
      const fromLevels = levelsArg ? shapeOf(levelsArg, env) : undefined;
      let levels: string[] | undefined;
      if (fromLevels?.values && fromLevels.values.every((v) => typeof v === 'string')) levels = fromLevels.values as string[];
      else if (!levelsArg && first) {
        const x = shapeOf(first, env);
        if (x.kind === 'character' && x.values && x.values.every((v) => typeof v === 'string')) {
          levels = [...new Set(x.values as string[])].sort();
        }
      }
      return { kind: 'factor', span, levels };
    }
    case 'matrix':
      return { kind: 'matrix', span };
    case 'new.env':
    case 'globalenv':
    case 'environment':
    case 'emptyenv':
    case 'parent.frame':
      return { kind: 'environment', span };
    case 'identity':
    case 'invisible':
    case 'unname':
    case 'force':
      return first ? { ...shapeOf(first, env), span } : unknownShape(span);
    case 'rep': {
      const x = first ? shapeOf(first, env) : undefined;
      return x && isAtomicKind(x.kind) ? { kind: x.kind, span } : unknownShape(span);
    }
    case 'brand': {
      const value = first ? shapeOf(first, env) : unknownShape(span);
      const typeNode = argument(n, 'type', 1)?.value;
      const b = typeNode ? env.brandOf(typeNode) : undefined;
      return { ...value, span, brands: [...(value.brands ?? []), b ?? '?'] };
    }
    case 'function':
      return { kind: 'function', span };
    default:
      return unknownShape(span);
  }
}

// ---------------------------------------------------------------------------
// Naming and inference
// ---------------------------------------------------------------------------

/** How sicher names a value in messages (mirrors sicher:::get_type_name). */
export function valueName(s: Shape): string {
  if (s.fromType && s.kind === 'unknown') return typeName(s.fromType);
  let base: string;
  switch (s.kind) {
    case 'null':
      return 'null';
    case 'data.frame':
      return s.nrow !== undefined && s.elements ? `data.frame[${s.nrow} x ${s.elements.length}]` : 'data.frame';
    case 'character':
      base = 'string';
      break;
    case 'logical':
      base = 'bool';
      break;
    case 'date':
      base = 'Date';
      break;
    case 'datetime':
      base = 'POSIXct';
      break;
    default:
      base = s.kind;
  }
  if (s.length === 0) return `${base}(0)`;
  if (s.length !== undefined && s.length > 1) return `${base} of length ${s.length}`;
  return base;
}

export interface Inferred {
  /** R code for the type, e.g. `Double`, `create_list_type(list(a = Integer))`. */
  code: string;
  /** Short label for inlay hints. */
  label: string;
}

/**
 * The sicher type to suggest for a value, following sicher::infer_type():
 * Double for 3.14, Integer for 1L, create_list_type() for named lists, ...
 */
export function inferType(s: Shape, strict: boolean, depth = 0): Inferred | undefined {
  if (depth > 4) return undefined;
  if (s.fromType) {
    if (s.fromType.meta?.label) return { code: s.fromType.meta.label, label: s.fromType.meta.label };
    return undefined;
  }
  const atomic = (base: string): Inferred => {
    if (!strict || s.length === undefined) return { code: base, label: base };
    if (s.length === 1) return { code: `Scalar(${base})`, label: `Scalar(${base})` };
    return { code: `${base}[${s.length}]`, label: `${base}[${s.length}]` };
  };
  switch (s.kind) {
    case 'integer':
      return atomic('Integer');
    case 'double':
      return atomic('Double');
    case 'numeric':
      return atomic('Numeric');
    case 'character':
      return atomic('String');
    case 'logical':
      return atomic('Bool');
    case 'date':
      return atomic('Date');
    case 'datetime':
      return atomic('DateTime');
    case 'null':
      return { code: 'Null', label: 'Null' };
    case 'function':
      return { code: 'Function', label: 'Function' };
    case 'environment':
      return { code: 'Environment', label: 'Environment' };
    case 'factor':
      if (s.levels) {
        const code = `Factor(c(${s.levels.map((l) => JSON.stringify(l)).join(', ')}))`;
        return { code, label: code.length > 40 ? 'Factor(…)' : code };
      }
      return { code: 'Factor()', label: 'Factor()' };
    case 'data.frame': {
      if (!s.elements?.length || s.elements.some((e) => !e.name)) return { code: 'DataFrame', label: 'DataFrame' };
      const cols = s.elements.map((e) => ({ name: e.name!, t: inferType(e.shape, strict, depth + 1) }));
      if (cols.some((c) => !c.t)) return { code: 'DataFrame', label: 'DataFrame' };
      return {
        code: `create_dataframe_type(list(${cols.map((c) => `${fieldName(c.name)} = ${c.t!.code}`).join(', ')}))`,
        label: `data.frame{${cols.map((c) => `${c.name}: ${c.t!.label}`).join(', ')}}`,
      };
    }
    case 'list': {
      const els = s.elements;
      if (!els) return { code: 'List', label: 'List' };
      if (els.length && els.every((e) => e.name)) {
        const fields = els.map((e) => ({
          name: e.name!,
          t: e.shape.kind === 'null' ? { code: 'Optional(Any)', label: 'Optional(Any)' } : inferType(e.shape, strict, depth + 1),
        }));
        if (fields.some((f) => !f.t)) return { code: 'List', label: 'List' };
        return {
          code: `create_list_type(list(${fields.map((f) => `${fieldName(f.name)} = ${f.t!.code}`).join(', ')}))`,
          label: `{${fields.map((f) => `${f.name}: ${f.t!.label}`).join(', ')}}`,
        };
      }
      if (!els.length || els.some((e) => e.name)) return { code: 'List', label: 'List' };
      const types = els.map((e) => (e.shape.kind === 'null' ? { code: 'Optional(Any)', label: 'Optional(Any)' } : inferType(e.shape, strict, depth + 1)));
      if (types.some((x) => !x)) return { code: 'List', label: 'List' };
      if (types.every((x) => x!.code === types[0]!.code)) {
        return { code: `ListOf(${types[0]!.code})`, label: `ListOf(${types[0]!.label})` };
      }
      return { code: 'List', label: 'List' };
    }
    default:
      return undefined;
  }
}

function fieldName(name: string): string {
  return /^[A-Za-z.][A-Za-z0-9._]*$/.test(name) && !/^\.[0-9]/.test(name) ? name : `\`${name}\``;
}
