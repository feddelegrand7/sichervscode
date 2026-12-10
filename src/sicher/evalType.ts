/**
 * Evaluates R expressions that build sicher types (`Scalar(Numeric)`,
 * `create_list_type(list(...))`, `String | Numeric`, `Person`, ...) into the
 * static model of ./types.ts, without running R.
 */
import { Arg, argument, callName, callNamespace, Node, NodeOf, Span, unparen } from '../r/ast';
import { didYouMean } from '../util/strings';
import { TYPE_CONSTRUCTORS } from './catalog';
import { checkValue, issueMessage } from './check';
import { ShapeEnv, shapeOf } from './shapes';
import {
  builtin,
  convertCase,
  core,
  Field,
  isBuiltinName,
  Lit,
  litCode,
  objectType,
  optionalOf,
  requiredOf,
  SType,
  TypeOf,
  UNKNOWN,
  withFields,
} from './types';

export type Resolution =
  | { kind: 'type'; type: SType }
  | { kind: 'factory'; instantiate(args: SType[], depth: number): SType | undefined }
  | { kind: 'typedVar'; type: SType }
  | { kind: 'value' }
  | undefined;

export type Severity = 'error' | 'warning' | 'information' | 'hint';

export interface EvalHost {
  /** What a name refers to at this point; undefined when it is not defined anywhere. */
  resolve(name: string, span: Span): Resolution;
  /** Names of every type in scope, for did-you-mean suggestions. */
  typeNames(): Iterable<string>;
  shapes: ShapeEnv;
  /** A type name or constructor was used at `span`. */
  onTypeRef?(span: Span, name: string, type: SType | undefined, builtinOrConstructor: boolean): void;
  report?(span: Span, code: string, severity: Severity, message: string, fix?: { title: string; span: Span; text: string }): void;
}

const MAX_DEPTH = 8;

/** A literal argument: "a", 1, 2L, -3, TRUE. */
export function litOf(node: Node | undefined): Lit | undefined {
  if (!node) return undefined;
  const n = unparen(node);
  if (n.kind === 'str') return { type: 'character', value: n.value };
  if (n.kind === 'num') return n.type === 'complex' ? undefined : { type: n.type, value: n.value };
  if (n.kind === 'const' && (n.value === 'TRUE' || n.value === 'FALSE')) return { type: 'logical', value: n.value === 'TRUE' };
  if (n.kind === 'unary' && n.op === '-' && n.operand.kind === 'num' && n.operand.type !== 'complex') {
    return { type: n.operand.type, value: -n.operand.value };
  }
  return undefined;
}

/** Literals given as separate arguments or as c(...). Undefined if any is not a literal. */
export function litsOf(args: (Node | undefined)[]): Lit[] | undefined {
  const out: Lit[] = [];
  for (const a of args) {
    if (!a) return undefined;
    const n = unparen(a);
    if (n.kind === 'call' && callName(n) === 'c' && (!callNamespace(n) || callNamespace(n) === 'base')) {
      const inner = litsOf(n.args.map((x) => x.value));
      if (!inner) return undefined;
      out.push(...inner);
      continue;
    }
    const l = litOf(n);
    if (!l) return undefined;
    out.push(l);
  }
  return out;
}

function stringsOf(args: (Node | undefined)[]): string[] | undefined {
  const lits = litsOf(args);
  if (!lits || lits.some((l) => l.type !== 'character')) return undefined;
  return lits.map((l) => l.value as string);
}

function numberOf(node: Node | undefined): number | undefined {
  const l = litOf(node);
  return l && (l.type === 'double' || l.type === 'integer') ? (l.value as number) : undefined;
}

function unnamed(call: NodeOf<'call'>): Arg[] {
  return call.args.filter((a) => a.name === undefined && a.value);
}

export class TypeEvaluator {
  constructor(
    private readonly host: EvalHost,
    private readonly depth = 0,
  ) {}

  /**
   * Evaluate `node` as a type.
   * In a type position (after %:%, in params = list(...), ...) anything
   * unknown is reported and becomes an unknown type. Otherwise ("probe")
   * the result is undefined when `node` does not look like a type at all.
   */
  evaluate(node: Node, typePosition: boolean): SType | undefined {
    if (this.depth > MAX_DEPTH) return typePosition ? UNKNOWN : undefined;
    const n = unparen(node);
    switch (n.kind) {
      case 'ident':
        return this.ident(n, typePosition);
      case 'ns':
        if (n.pkg !== 'sicher') return typePosition ? { k: 'unknown', text: `${n.pkg}::${n.name}` } : undefined;
        if (isBuiltinName(n.name)) {
          const t = builtin(n.name);
          this.host.onTypeRef?.(n.nameSpan, n.name, t, true);
          return t;
        }
        return typePosition ? UNKNOWN : undefined;
      case 'call':
        return this.call(n, typePosition);
      case 'binary': {
        if (n.op === '|' || n.op === '&') {
          // In a probe both sides must be types: `a | b` is usually a logical or.
          const l = this.evaluate(n.left, typePosition);
          if (!l) return undefined;
          const r = this.evaluate(n.right, typePosition);
          if (!r) return undefined;
          return n.op === '|' ? union(l, r) : intersect(l, r);
        }
        return typePosition ? UNKNOWN : undefined;
      }
      case 'index': {
        if (n.double || n.args.length !== 1) return typePosition ? UNKNOWN : undefined;
        const base = this.evaluate(n.obj, typePosition);
        if (!base) return undefined;
        const size = numberOf(n.args[0].value);
        if (size === undefined) return typePosition ? { k: 'unknown', text: `${base.meta?.label ?? 'type'}[n]` } : undefined;
        return { k: 'sized', of: base, n: size };
      }
      case 'const':
        if (n.value === 'NULL' && typePosition) return builtin('Null');
        return typePosition ? UNKNOWN : undefined;
      default:
        return typePosition ? UNKNOWN : undefined;
    }
  }

  private sub(node: Node | undefined, what: string, at: Span): SType {
    if (!node) {
      this.host.report?.(at, 'constructor', 'error', `${what} needs a type, e.g. ${what.replace(/\(\)$/, '')}(Numeric)`);
      return UNKNOWN;
    }
    return this.evaluate(node, true) ?? UNKNOWN;
  }

  private ident(n: NodeOf<'ident'>, typePosition: boolean): SType | undefined {
    const r = this.host.resolve(n.name, n);
    if (r?.kind === 'type') {
      this.host.onTypeRef?.(n, n.name, r.type, false);
      return r.type;
    }
    if (r?.kind === 'factory' || r?.kind === 'typedVar') return typePosition ? UNKNOWN : undefined;
    if (r?.kind === 'value') {
      // Something else is bound to this name (e.g. a variable holding a type built at run time).
      return typePosition ? { k: 'unknown', text: n.name } : undefined;
    }
    if (isBuiltinName(n.name)) {
      const t = builtin(n.name);
      this.host.onTypeRef?.(n, n.name, t, true);
      return t;
    }
    if (!typePosition) return undefined;
    const suggestion = didYouMean(n.name, this.host.typeNames());
    this.host.report?.(
      n,
      'unknown-type',
      'warning',
      `Unknown type '${n.name}'.${suggestion ? ` Did you mean '${suggestion}'?` : ' Define it first, e.g. ' + n.name + ' <- create_list_type(list(...)).'}`,
      suggestion ? { title: `Change to '${suggestion}'`, span: n, text: suggestion } : undefined,
    );
    return { k: 'unknown', text: n.name };
  }

  private call(n: NodeOf<'call'>, typePosition: boolean): SType | undefined {
    const name = callName(n);
    const ns = callNamespace(n);
    if (!name || (ns && ns !== 'sicher')) return typePosition ? UNKNOWN : undefined;

    // A user-defined generic type: Paginated <- function(T) create_list_type(...)
    if (!ns) {
      const r = this.host.resolve(name, n.fn);
      if (r?.kind === 'factory') {
        const args = unnamed(n).map((a) => this.evaluate(a.value!, true) ?? UNKNOWN);
        const t = r.instantiate(args, this.depth + 1);
        this.host.onTypeRef?.(n.fn, name, t, false);
        return t ?? (typePosition ? UNKNOWN : undefined);
      }
      if (r && r.kind !== 'type' && TYPE_CONSTRUCTORS.has(name)) {
        // Shadowed constructor name: not ours.
        return typePosition ? UNKNOWN : undefined;
      }
    }
    if (!TYPE_CONSTRUCTORS.has(name)) return typePosition ? UNKNOWN : undefined;
    this.host.onTypeRef?.(n.fn.kind === 'ns' ? n.fn.nameSpan : n.fn, name, undefined, true);
    return this.construct(name, n);
  }

  private construct(name: string, n: NodeOf<'call'>): SType {
    const arg = (argName: string, pos?: number) => argument(n, argName, pos)?.value;
    const what = `${name}()`;
    const typeArg = (argName = 'type', pos = 0) => this.sub(arg(argName, pos), what, n);
    switch (name) {
      case 'Scalar':
        return { k: 'scalar', of: typeArg() };
      case 'Readonly':
        return { k: 'readonly', of: typeArg() };
      case 'Optional':
        return { k: 'optional', of: typeArg() };
      case 'Nullable':
        return { k: 'nullable', of: typeArg() };
      case 'NonNA':
        return { k: 'nonNA', of: typeArg() };
      case 'NonEmpty':
        return { k: 'nonEmpty', of: typeArg() };
      case 'Unique':
        return { k: 'unique', of: typeArg() };
      case 'Coerce':
        return { k: 'coerce', of: typeArg() };
      case 'Transform':
        return { k: 'transform', of: typeArg() };
      case 'Check':
        return { k: 'check', of: typeArg() };
      case 'ListOf':
        return { k: 'listOf', of: typeArg('element_type') };
      case 'Refine': {
        const of = typeArg();
        const msg = litOf(arg('message', 2));
        const nm = litOf(arg('name', 3));
        return { k: 'refine', of, message: msg?.type === 'character' ? (msg.value as string) : undefined, name: nm?.type === 'character' ? (nm.value as string) : undefined };
      }
      case 'Between': {
        const min = numberOf(arg('min', 0));
        const max = numberOf(arg('max', 1));
        if (min === undefined || max === undefined) {
          if (arg('min', 0) && arg('max', 1)) return UNKNOWN;
          this.host.report?.(n, 'constructor', 'error', 'Between() needs two numbers: Between(min, max)');
          return UNKNOWN;
        }
        if (min > max) this.host.report?.(n, 'constructor', 'error', `\`min\` (${min}) must be <= \`max\` (${max})`);
        return { k: 'between', min, max };
      }
      case 'Matches': {
        const p = litOf(arg('pattern', 0));
        if (!p || p.type !== 'character') return UNKNOWN;
        return { k: 'matches', pattern: p.value as string };
      }
      case 'MinLength':
      case 'MaxLength': {
        const of = typeArg();
        const count = numberOf(arg('n', 1));
        if (count === undefined) return UNKNOWN;
        if (count < 0 || !Number.isInteger(count)) {
          this.host.report?.(arg('n', 1) ?? n, 'constructor', 'error', `\`n\` must be a single non-negative whole number`);
        }
        return { k: name === 'MinLength' ? 'minLength' : 'maxLength', of, n: count };
      }
      case 'Default': {
        const of = typeArg();
        const valueNode = arg('value', 1);
        if (!valueNode) return { k: 'default', of, valueText: '?' };
        const lit = litOf(valueNode);
        const shape = shapeOf(valueNode, this.host.shapes);
        for (const issue of checkValue(shape, of, '')) {
          this.host.report?.(issue.span, 'type-mismatch', 'error', `The default value does not match the type. ${issueMessage(issue)}`);
        }
        const valueText = lit ? litCode(lit).replace(/L$/, '') : valueNode.kind === 'const' ? valueNode.value : '…';
        return { k: 'default', of, valueText, value: lit ?? null };
      }
      case 'Pipe': {
        const steps = unnamed(n).map((a) => this.evaluate(a.value!, true) ?? UNKNOWN);
        return steps.length ? { k: 'pipe', steps } : UNKNOWN;
      }
      case 'Enum': {
        const values = litsOf(unnamed(n).map((a) => a.value));
        if (!values) return UNKNOWN;
        if (!values.length) this.host.report?.(n, 'constructor', 'error', 'Enum() needs at least one value');
        return { k: 'enum', values };
      }
      case 'Literal': {
        const values = litsOf(unnamed(n).map((a) => a.value));
        if (!values) return UNKNOWN;
        if (!values.length) this.host.report?.(n, 'constructor', 'error', 'Literal() needs at least one value');
        return { k: 'literal', values };
      }
      case 'Factor': {
        const levelsNode = arg('levels', 0);
        if (!levelsNode) return { k: 'factor' };
        const levels = stringsOf([levelsNode]);
        return levels ? { k: 'factor', levels } : { k: 'factor' };
      }
      case 'MatrixOf': {
        const typeNode = arg('type', 0);
        const of = typeNode ? (this.evaluate(typeNode, true) ?? UNKNOWN) : builtin('Any');
        return { k: 'matrix', of, nrow: numberOf(arg('nrow', 1)), ncol: numberOf(arg('ncol', 2)) };
      }
      case 'InstanceOf': {
        const cls = litOf(arg('class', 0));
        return cls?.type === 'character' ? { k: 'instanceOf', cls: cls.value as string } : UNKNOWN;
      }
      case 'HasMethods': {
        const methods = stringsOf(unnamed(n).map((a) => a.value));
        return methods ? { k: 'hasMethods', methods } : UNKNOWN;
      }
      case 'Tuple':
        return { k: 'tuple', items: unnamed(n).map((a) => this.evaluate(a.value!, true) ?? UNKNOWN) };
      case 'Record': {
        // Record(values) means Record(String, values).
        if (!arg('values', 1)) return { k: 'record', key: builtin('String'), value: this.sub(arg('keys', 0), what, n) };
        return { k: 'record', key: this.sub(arg('keys', 0), what, n), value: this.sub(arg('values', 1), what, n) };
      }
      case 'DiscriminatedUnion': {
        const key = litOf(arg('key', 0));
        if (!key || key.type !== 'character') return UNKNOWN;
        const members = n.args.filter((a) => a.name !== 'key' && a.value && a !== argument(n, 'key', 0));
        const cases: { tag: string; type: SType }[] = [];
        for (const a of members) {
          const type = this.evaluate(a.value!, true) ?? UNKNOWN;
          if (a.name !== undefined) {
            cases.push({ tag: a.name, type });
            continue;
          }
          // Unnamed member: its tag is the Literal() value of its key field.
          const tagField = objectType(type)?.fields.find((f) => f.name === key.value);
          const lit = tagField && core(tagField.type);
          if (lit?.k === 'literal' && lit.values.length === 1) cases.push({ tag: String(lit.values[0].value), type });
          else return UNKNOWN;
        }
        return { k: 'discriminated', key: key.value as string, cases };
      }
      case 'Lazy': {
        const fnNode = arg('fn', 0);
        const nm = litOf(arg('name', 1));
        const lazyName = nm?.type === 'character' ? (nm.value as string) : 'lazy';
        const fn = fnNode && unparen(fnNode);
        let cached: SType | undefined;
        let resolving = false;
        const host = this.host;
        const depth = this.depth;
        return {
          k: 'lazy',
          name: lazyName,
          resolve: () => {
            if (cached || resolving || !fn || fn.kind !== 'function') return cached;
            resolving = true;
            try {
              const body = resultExpression(fn.body);
              cached = body ? new TypeEvaluator({ ...host, report: undefined, onTypeRef: undefined }, depth + 1).evaluate(body, false) : undefined;
            } finally {
              resolving = false;
            }
            return cached;
          },
        };
      }
      case 'Brand': {
        const of = typeArg();
        const b = litOf(arg('brand', 1));
        return b?.type === 'character' ? { k: 'brand', of, brand: b.value as string } : of;
      }
      case 'FunctionOf': {
        const paramsNode = arg('params', 0);
        const params = paramsNode ? this.fields(paramsNode, 'FunctionOf()') : [];
        const retNode = arg('.return', 1);
        const ret = retNode && !(retNode.kind === 'const' && retNode.value === 'NULL') ? (this.evaluate(retNode, true) ?? UNKNOWN) : undefined;
        return { k: 'functionOf', params: params ?? [], ret };
      }
      case 'Alias':
        return typeArg();
      case 'Describe': {
        const of = typeArg();
        const d = litOf(arg('description', 1));
        return d?.type === 'character' ? { ...of, meta: { ...of.meta, description: d.value as string } } : of;
      }
      case 'Pick':
      case 'Omit': {
        const base = typeArg();
        const obj = objectType(base);
        const names = stringsOf(unnamed(n).slice(1).map((a) => a.value));
        if (!obj || !names) return UNKNOWN;
        for (const nm of names) {
          if (!obj.fields.some((f) => f.name === nm)) {
            const s = didYouMean(nm, obj.fields.map((f) => f.name));
            this.host.report?.(n, 'constructor', 'error', `${name}(): ${base.meta?.label ?? 'the type'} has no field '${nm}'${s ? `. Did you mean '${s}'?` : ''}`);
          }
        }
        const fields = obj.fields.filter((f) => (name === 'Pick' ? names.includes(f.name) : !names.includes(f.name)));
        return withFields(obj, fields);
      }
      case 'Partial':
      case 'Required': {
        const obj = objectType(typeArg());
        if (!obj) return UNKNOWN;
        const fields = obj.fields.map((f): Field =>
          name === 'Partial' ? { ...f, type: optionalOf(f.type), optional: true } : { ...f, type: requiredOf(f.type), optional: false },
        );
        return withFields(obj, fields);
      }
      case 'KeyOf': {
        const obj = objectType(typeArg());
        if (!obj) return UNKNOWN;
        return { k: 'enum', values: obj.fields.map((f) => ({ type: 'character', value: f.name })) };
      }
      case 'create_type': {
        const nm = litOf(arg('name', 0));
        return { k: 'custom', name: nm?.type === 'character' ? (nm.value as string) : 'custom' };
      }
      case 'create_list_type':
      case 'create_dataframe_type': {
        const spec = arg(name === 'create_list_type' ? 'type_spec' : 'col_spec', 0);
        const extraLit = litOf(arg('extra', 1));
        const extra = extraLit?.type === 'character' && ['error', 'allow', 'drop'].includes(extraLit.value as string) ? (extraLit.value as 'error' | 'allow' | 'drop') : 'error';
        const aliasNode = arg('alias', 2);
        const convention = litOf(aliasNode);
        const fields = spec ? this.fields(spec, `${name}()`, convention?.type === 'character' ? (convention.value as string) : undefined) : [];
        if (!fields) return UNKNOWN;
        const aliasFunction = !!aliasNode && !(aliasNode.kind === 'const' && aliasNode.value === 'NULL') && convention?.type !== 'character';
        return { k: 'object', frame: name === 'create_dataframe_type', fields, extra, aliasFunction };
      }
      case 'extend': {
        const base = objectType(this.sub(arg('base', 0), what, n));
        const extraNode = arg('extra', 1);
        const more = extraNode ? this.fields(extraNode, 'extend()') : [];
        if (!base || !more) return UNKNOWN;
        const fields = [...base.fields.filter((f) => !more.some((m) => m.name === f.name)), ...more];
        return withFields(base, fields);
      }
      case 'type_of': {
        const x = arg('x', 0);
        if (x && unparen(x).kind === 'ident') {
          const nm = (unparen(x) as NodeOf<'ident'>).name;
          const r = this.host.resolve(nm, x);
          if (r?.kind === 'typedVar') return r.type;
        }
        return UNKNOWN;
      }
      default:
        return UNKNOWN;
    }
  }

  /** Fields of `list(name = Type, ...)`; undefined when the spec is not a literal list. */
  private fields(spec: Node, owner: string, convention?: string): Field[] | undefined {
    const s = unparen(spec);
    if (s.kind !== 'call' || callName(s) !== 'list') return undefined;
    const fields: Field[] = [];
    for (const a of s.args) {
      if (!a.value) continue;
      if (!a.name) {
        this.host.report?.(a, 'constructor', 'error', `Every field in ${owner} needs a name: list(name = Type)`);
        continue;
      }
      const type = this.evaluate(a.value, true) ?? UNKNOWN;
      // Alias(type, "externalName") on the field, else the type's naming convention.
      const v = unparen(a.value);
      const explicit = v.kind === 'call' && callName(v) === 'Alias' ? litOf(argument(v, 'alias', 1)?.value) : undefined;
      const alias = explicit?.type === 'character' ? (explicit.value as string) : convention ? convertCase(a.name, convention) : undefined;
      fields.push({ name: a.name, type, optional: type.k === 'optional', span: a.nameSpan, alias: alias !== a.name ? alias : undefined });
    }
    return fields;
  }
}

/** The value a function body returns at the end: last statement, or return(x). */
export function resultExpression(body: Node): Node | undefined {
  let n = unparen(body);
  while (n.kind === 'block') {
    if (!n.body.length) return undefined;
    n = unparen(n.body[n.body.length - 1]);
  }
  if (n.kind === 'call' && callName(n) === 'return') return n.args[0]?.value;
  return n;
}

function union(a: SType, b: SType): SType {
  const parts = (t: SType): SType[] => (t.k === 'union' && !t.meta?.label ? t.members : [t]);
  return { k: 'union', members: [...parts(a), ...parts(b)] };
}

function intersect(a: SType, b: SType): SType {
  const oa = core(a);
  const ob = core(b);
  if (oa.k === 'object' && ob.k === 'object' && oa.frame === ob.frame) {
    const fields = [...oa.fields, ...ob.fields.filter((f) => !oa.fields.some((g) => g.name === f.name))];
    return { k: 'object', frame: oa.frame, fields, extra: oa.extra };
  }
  return { k: 'intersection', members: [a, b] };
}

export type { TypeOf };
