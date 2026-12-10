/**
 * Checks a statically known value (a Shape) against a sicher type.
 *
 * Only definite violations are reported; whatever is unknown passes. The
 * messages follow sicher's run-time messages word for word, so the editor
 * shows the error R would raise when the line runs.
 */
import { Span } from '../r/ast';
import { didYouMean } from '../util/strings';
import { Atom, isAtomicKind, Shape, valueName } from './shapes';
import { core, formatLit, formatNumber, Lit, mayBeMissing, objectType, SType, typeName, TypeOf } from './types';

export interface Issue {
  span: Span;
  /** e.g. `person$age`, `todos[[2]]`; empty when there is no variable. */
  path: string;
  /** sicher's message without the "Type error in '...':" prefix. */
  detail: string;
  /** A replacement that fixes the issue (did-you-mean suggestions). */
  replace?: { span: Span; text: string; title: string };
}

export function issueMessage(i: Issue): string {
  return i.path ? `Type error in '${i.path}': ${i.detail}` : `Type error: ${i.detail}`;
}

const MAX_DEPTH = 12;

function formatAtom(a: Atom): string {
  if (a === null) return 'NA';
  if (typeof a === 'string') return JSON.stringify(a);
  if (typeof a === 'boolean') return a ? 'TRUE' : 'FALSE';
  return formatNumber(a);
}

function plainAtom(a: Atom): string {
  if (a === null) return 'NA';
  if (typeof a === 'boolean') return a ? 'TRUE' : 'FALSE';
  if (typeof a === 'number') return formatNumber(a);
  return a;
}

const isNumericKind = (s: Shape) => s.kind === 'integer' || s.kind === 'double' || s.kind === 'numeric';

/** Does the value definitely fail this builtin's base class check? true/false/undefined (unknown). */
function failsBuiltin(s: Shape, name: string): boolean | undefined {
  const k = s.kind;
  if (k === 'unknown') return undefined;
  switch (name) {
    case 'Any':
      return false;
    case 'Integer':
      if (k === 'numeric') return undefined;
      return k !== 'integer';
    case 'Double':
      if (k === 'numeric') return undefined;
      return k !== 'double';
    case 'Numeric':
    case 'Positive':
    case 'NonNegative':
    case 'Whole':
      return !(k === 'integer' || k === 'double' || k === 'numeric');
    case 'String':
      return k !== 'character';
    case 'Bool':
      return k !== 'logical';
    case 'List':
      return !(k === 'list' || k === 'data.frame');
    case 'DataFrame':
      return k !== 'data.frame';
    case 'Function':
      return k !== 'function';
    case 'Null':
      return k !== 'null';
    case 'Date':
      return k !== 'date';
    case 'DateTime':
      return k !== 'datetime';
    case 'Environment':
      return k !== 'environment';
    default:
      return undefined;
  }
}

function litMatchesEnum(a: Atom, kind: Shape['kind'], allowed: Lit): boolean {
  if (a === null) return false;
  const numeric = kind === 'integer' || kind === 'double' || kind === 'numeric';
  if (numeric && (allowed.type === 'integer' || allowed.type === 'double')) return Number(a) === allowed.value;
  const litKind = allowed.type === 'character' ? 'character' : allowed.type;
  return kind === litKind && a === allowed.value;
}

function shapeLitType(s: Shape): Lit['type'] | undefined {
  if (s.kind === 'character') return 'character';
  if (s.kind === 'integer') return 'integer';
  if (s.kind === 'double') return 'double';
  if (s.kind === 'logical') return 'logical';
  return undefined;
}

export class Checker {
  constructor(private readonly depth = 0) {}

  check(s: Shape, t: SType, path: string): Issue[] {
    if (this.depth > MAX_DEPTH) return [];
    return this.run(s, t, path);
  }

  private sub(s: Shape, t: SType, path: string): Issue[] {
    return new Checker(this.depth + 1).check(s, t, path);
  }

  private mismatch(s: Shape, t: SType, path: string, extra = ''): Issue[] {
    return [{ span: s.span, path, detail: `Expected ${typeName(t)}, got ${valueName(s)}${extra}` }];
  }

  /** Fallback when a value comes from another typed value: compare its guaranteed kind. */
  private run(s: Shape, t: SType, path: string): Issue[] {
    switch (t.k) {
      case 'builtin': {
        const fails = failsBuiltin(s, t.name);
        if (fails) return this.mismatch(s, t, path);
        if (fails === false && s.values && (t.name === 'Positive' || t.name === 'NonNegative' || t.name === 'Whole')) {
          const bad = s.values.filter((v) =>
            v === null ? true : t.name === 'Positive' ? (v as number) <= 0 : t.name === 'NonNegative' ? (v as number) < 0 : !Number.isInteger(v as number),
          );
          if (bad.length) {
            const shown = bad.map(plainAtom).join(', ');
            const why = t.name === 'Positive' ? 'is not > 0' : t.name === 'NonNegative' ? 'is not >= 0' : 'is not a whole number';
            return [{ span: s.span, path, detail: `expected ${typeName(t)}, but value [${shown}] ${why}` }];
          }
        }
        return [];
      }
      case 'scalar':
        if (s.length !== undefined && s.length !== 1) return this.mismatch(s, t, path);
        return this.sub(s, t.of, path);
      case 'sized':
        if (s.length !== undefined && s.length !== t.n) return this.mismatch(s, t, path);
        return this.sub(s, t.of, path);
      case 'readonly':
      case 'refine':
      case 'check':
      case 'transform':
        return this.sub(s, t.of, path);
      case 'default':
        if (s.kind === 'null') return [];
        return this.sub(s, t.of, path);
      case 'optional':
      case 'nullable':
        if (s.kind === 'null') return [];
        return this.union(s, t, [t.of, { k: 'builtin', name: 'Null' }], path);
      case 'union':
        return this.union(s, t, t.members, path);
      case 'intersection':
        return t.members.flatMap((m) => this.sub(s, m, path));
      case 'pipe':
        return t.steps.length ? this.sub(s, t.steps[0], path) : [];
      case 'nonNA': {
        const base = this.sub(s, t.of, path);
        if (base.length) return base;
        if (s.values?.some((v) => v === null) || (s.hasNA && !s.values)) {
          const pos = s.values ? s.values.findIndex((v) => v === null) + 1 : 0;
          const at = pos > 0 && (s.length ?? 0) > 1 ? ` (at position ${pos})` : '';
          return [{ span: s.span, path, detail: `expected ${typeName(t)} (no NA values), but value contains NA(s)${at}` }];
        }
        return [];
      }
      case 'between': {
        if (s.kind === 'unknown') return [];
        if (!isNumericKind(s)) return this.mismatch(s, t, path);
        if (s.values) {
          const bad = s.values.filter((v) => v !== null && ((v as number) < t.min || (v as number) > t.max));
          if (bad.length) {
            return [{ span: s.span, path, detail: `expected ${typeName(t)}, but value [${bad.map(plainAtom).join(', ')}] is outside [${formatNumber(t.min)}, ${formatNumber(t.max)}]` }];
          }
        }
        return [];
      }
      case 'matches': {
        if (s.kind === 'unknown') return [];
        if (s.kind !== 'character') return this.mismatch(s, t, path);
        const re = compileRegex(t.pattern);
        if (re && s.values) {
          const bad = s.values.filter((v) => typeof v === 'string' && !re.test(v));
          if (bad.length) {
            return [{ span: s.span, path, detail: `expected ${typeName(t)}, but value [${bad.map(formatAtom).join(', ')}] does not match the pattern` }];
          }
        }
        return [];
      }
      case 'nonEmpty': {
        const base = this.sub(s, t.of, path);
        if (base.length) return base;
        const empty = s.kind === 'data.frame' ? s.nrow === 0 : s.length === 0;
        if (empty) return [{ span: s.span, path, detail: `expected ${typeName(t)} (length > 0), but got an empty value` }];
        return [];
      }
      case 'minLength':
      case 'maxLength': {
        const base = this.sub(s, t.of, path);
        if (base.length) return base;
        const len = s.kind === 'data.frame' ? s.nrow : s.length;
        if (len === undefined) return [];
        if (t.k === 'minLength' && len < t.n) {
          return [{ span: s.span, path, detail: `expected ${typeName(t)} (at least ${t.n} element(s)), but got ${len}` }];
        }
        if (t.k === 'maxLength' && len > t.n) {
          return [{ span: s.span, path, detail: `expected ${typeName(t)} (at most ${t.n} element(s)), but got ${len}` }];
        }
        return [];
      }
      case 'unique': {
        const base = this.sub(s, t.of, path);
        if (base.length) return base;
        if (s.values) {
          const seen = new Set<string>();
          for (let i = 0; i < s.values.length; i++) {
            const key = JSON.stringify(s.values[i]);
            if (seen.has(key)) {
              return [{ span: s.span, path, detail: `expected ${typeName(t)}, but found duplicated value(s): [${plainAtom(s.values[i])}] (at position ${i + 1})` }];
            }
            seen.add(key);
          }
        }
        return [];
      }
      case 'coerce':
        return this.coerce(s, t, path);
      case 'enum':
        return this.enumCheck(s, t, path);
      case 'literal': {
        if (s.kind === 'unknown') return [];
        if (s.length !== undefined && s.length !== 1) return this.mismatch(s, t, path);
        const lt = shapeLitType(s);
        if (!lt) return this.mismatch(s, t, path);
        const kinds = new Set(t.values.map((v) => v.type));
        if (!kinds.has(lt)) return this.mismatch(s, t, path);
        if (s.values?.length === 1) {
          const v = s.values[0];
          if (!t.values.some((l) => l.type === lt && l.value === v)) return this.mismatch(s, t, path);
        }
        return [];
      }
      case 'object':
        return this.object(s, t, path);
      case 'listOf': {
        if (s.kind === 'unknown') return [];
        if (s.kind !== 'list') return this.mismatch(s, t, path);
        if (!s.elements) return [];
        return s.elements.flatMap((e, i) => this.sub(e.shape, t.of, `${path}[[${i + 1}]]`));
      }
      case 'tuple': {
        if (s.kind === 'unknown') return [];
        if (s.kind !== 'list') return this.mismatch(s, t, path);
        if (!s.elements) return [];
        if (s.elements.length !== t.items.length) {
          return [{ span: s.span, path, detail: `Expected ${typeName(t)} (${t.items.length} elements), got a list of length ${s.elements.length}` }];
        }
        return s.elements.flatMap((e, i) => this.sub(e.shape, t.items[i], `${path}[[${i + 1}]]`));
      }
      case 'record': {
        if (s.kind === 'unknown') return [];
        // Named atomic vectors are records too: c(a = 1, b = 2).
        if (isAtomicKind(s.kind) && s.elements?.every((e) => e.name)) {
          return s.elements.flatMap((e) => this.sub(e.shape, t.value, `${path}$${e.name}`));
        }
        if (isAtomicKind(s.kind) && !s.elements) return [];
        if (s.kind !== 'list') return this.mismatch(s, t, path);
        if (!s.elements || s.elements.some((e) => !e.name)) return [];
        const out: Issue[] = [];
        for (const e of s.elements) {
          const keyShape: Shape = { kind: 'character', span: e.nameSpan ?? e.shape.span, length: 1, values: [e.name!] };
          if (this.sub(keyShape, t.key, '').length) {
            out.push({ span: e.nameSpan ?? e.shape.span, path: `${path}$${e.name}`, detail: `Invalid key (expected ${typeName(t.key)})` });
          } else {
            out.push(...this.sub(e.shape, t.value, `${path}$${e.name}`));
          }
        }
        return out;
      }
      case 'discriminated': {
        if (s.kind === 'unknown') return [];
        if (s.kind !== 'list') return this.mismatch(s, t, path);
        if (!s.elements || s.elements.some((e) => !e.name)) return [];
        const tags = t.cases.map((c) => JSON.stringify(c.tag)).join(', ');
        const tagEl = s.elements.find((e) => e.name === t.key);
        if (!tagEl) return [{ span: s.span, path: `${path}$${t.key}`, detail: `Missing discriminator field (expected one of ${tags})` }];
        const v = tagEl.shape.values?.length === 1 ? tagEl.shape.values[0] : undefined;
        if (typeof v !== 'string') return [];
        const match = t.cases.find((c) => c.tag === v);
        if (!match) {
          const suggestion = didYouMean(v, t.cases.map((c) => c.tag));
          return [
            {
              span: tagEl.shape.span,
              path: `${path}$${t.key}`,
              detail: `Invalid discriminator value (expected one of ${tags})${suggestion ? `. Did you mean "${suggestion}"?` : ''}`,
              replace: suggestion ? { span: tagEl.shape.span, text: JSON.stringify(suggestion), title: `Change to "${suggestion}"` } : undefined,
            },
          ];
        }
        // A tag field added by naming the member belongs to the union, not to the member's schema.
        const declaresKey = objectType(match.type)?.fields.some((f) => f.name === t.key);
        return this.sub(declaresKey ? s : { ...s, elements: s.elements.filter((e) => e.name !== t.key) }, match.type, path);
      }
      case 'brand': {
        const base = this.sub(s, t.of, path);
        if (base.length) return base;
        if (s.kind === 'unknown' && !s.fromType) return [];
        if (!s.brands?.length && !s.fromType) {
          return [{ span: s.span, path, detail: `Expected ${typeName(t)}, got an unbranded ${valueName(s)}. Create branded values with brand(value, <type>)` }];
        }
        if (s.brands?.length && !s.brands.includes('?') && !s.brands.includes(t.brand)) {
          return [{ span: s.span, path, detail: `Expected ${typeName(t)}, got a value branded ${s.brands[s.brands.length - 1]}` }];
        }
        return [];
      }
      case 'functionOf': {
        if (s.kind === 'unknown') return [];
        if (s.kind !== 'function') return this.mismatch(s, t, path);
        if (s.formals && !s.hasDots) {
          const missing = t.params.map((p) => p.name).filter((p) => !s.formals!.includes(p));
          if (missing.length) {
            return [{ span: s.span, path, detail: `Expected ${typeName(t)}, but the function has no parameter(s) named ${missing.join(', ')}` }];
          }
        }
        return [];
      }
      case 'factor': {
        if (s.kind === 'unknown') return [];
        if (s.kind !== 'factor') return this.mismatch(s, t, path);
        if (t.levels && s.levels && JSON.stringify(t.levels) !== JSON.stringify(s.levels)) return this.mismatch(s, t, path);
        return [];
      }
      case 'matrix':
        if (s.kind === 'unknown' || s.kind === 'matrix') return [];
        return isAtomicKind(s.kind) || s.kind === 'list' || s.kind === 'null' || s.kind === 'function' || s.kind === 'data.frame' ? this.mismatch(s, t, path) : [];
      case 'instanceOf': {
        const implicit: Partial<Record<Shape['kind'], string[]>> = {
          double: ['numeric'],
          integer: ['integer'],
          character: ['character'],
          logical: ['logical'],
          null: ['NULL'],
          function: ['function'],
          list: ['list'],
          'data.frame': ['data.frame'],
          date: ['Date'],
          datetime: ['POSIXct', 'POSIXt'],
          factor: ['factor'],
          environment: ['environment'],
          formula: ['formula'],
        };
        if (s.fromType && s.kind !== 'list' && s.kind !== 'environment') return [];
        const classes = implicit[s.kind];
        if (!classes || s.kind === 'list' || s.kind === 'environment') return []; // could carry any class
        return classes.includes(t.cls) ? [] : this.mismatch(s, t, path);
      }
      case 'lazy': {
        const r = t.resolve?.();
        return r && r !== t ? this.sub(s, r, path) : [];
      }
      default:
        return [];
    }
  }

  private union(s: Shape, t: SType, members: SType[], path: string): Issue[] {
    if (s.kind === 'unknown' && !s.fromType) return [];
    const results = members.map((m) => this.sub(s, m, path));
    if (results.some((r) => r.length === 0)) return [];
    // A single structured member that is close: report its precise issues.
    const structured = members.filter((m) => ['object', 'listOf', 'tuple', 'record', 'discriminated'].includes(core(m).k));
    if (structured.length === 1 && members.length === 2 && members.some((m) => m.k === 'builtin' && m.name === 'Null') && s.kind === 'list') {
      return results[members.indexOf(structured[0])];
    }
    return this.mismatch(s, t, path);
  }

  private enumCheck(s: Shape, t: TypeOf<'enum'>, path: string): Issue[] {
    if (s.kind === 'unknown') return [];
    if (!isAtomicKind(s.kind)) return this.mismatch(s, t, path);
    const kinds = new Set(t.values.map((v) => (v.type === 'integer' || v.type === 'double' ? 'number' : v.type)));
    const sk = isNumericKind(s) ? 'number' : s.kind;
    if (!kinds.has(sk as never)) return this.mismatch(s, t, path);
    if (!s.values) return [];
    const bad = s.values.find((v) => !t.values.some((a) => litMatchesEnum(v, s.kind, a)));
    if (bad === undefined) return [];
    let extra = '';
    let replace: Issue['replace'];
    if (typeof bad === 'string') {
      const options = t.values.filter((v) => v.type === 'character').map((v) => v.value as string);
      const suggestion = didYouMean(bad, options);
      if (suggestion) {
        extra = `. Did you mean "${suggestion}"?`;
        if (s.values.length === 1) replace = { span: s.span, text: JSON.stringify(suggestion), title: `Change to "${suggestion}"` };
      }
    }
    return [{ ...this.mismatch(s, t, path, extra)[0], replace }];
  }

  private coerce(s: Shape, t: TypeOf<'coerce'>, path: string): Issue[] {
    const target = core(t.of);
    if (s.kind !== 'character' || !s.values || target.k !== 'builtin') return [];
    const numeric = ['Numeric', 'Double', 'Integer', 'Whole', 'Positive', 'NonNegative'].includes(target.name);
    const logical = target.name === 'Bool';
    if (!numeric && !logical) return [];
    const bad = s.values.filter((v) => {
      if (v === null) return false;
      const str = String(v).trim();
      if (numeric) return !/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$|^[-+]?(Inf|NaN)$|^0[xX][0-9a-fA-F]+$/.test(str);
      return !/^(TRUE|FALSE|T|F|true|false|True|False)$/.test(str);
    });
    if (!bad.length) return [];
    return [{ span: s.span, path, detail: `cannot convert [${bad.map(formatAtom).join(', ')}] to ${typeName(target)}` }];
  }

  private object(s: Shape, t: TypeOf<'object'>, path: string): Issue[] {
    if (s.kind === 'unknown') return [];
    const wanted = t.frame ? 'data.frame' : 'list';
    if (s.kind !== wanted && !(wanted === 'list' && s.kind === 'data.frame')) return this.mismatch(s, t, path);
    if (!s.elements || s.elements.some((e) => !e.name)) return [];
    const out: Issue[] = [];
    const present = new Map(s.elements.map((e) => [e.name!, e]));
    for (const field of t.fields) {
      // sicher reads a field from its alias, else from its R name.
      const key = field.alias ?? field.name;
      const el = present.get(key) ?? present.get(field.name);
      if (!el) {
        if (!mayBeMissing(field) && !t.aliasFunction) out.push({ span: s.span, path: `${path}$${key}`, detail: `Missing required field (expected ${typeName(field.type)})` });
        continue;
      }
      out.push(...this.sub(el.shape, field.type, `${path}$${el.name}`));
    }
    if (t.extra === 'error' && !t.aliasFunction) {
      const names = t.fields.map((f) => f.alias ?? f.name);
      const accepted = new Set([...names, ...t.fields.map((f) => f.name)]);
      for (const e of s.elements) {
        if (accepted.has(e.name!)) continue;
        const missing = names.filter((n) => !present.has(n));
        const suggestion = didYouMean(e.name!, missing.length ? missing : names);
        out.push({
          span: e.nameSpan ?? e.shape.span,
          path: `${path}$${e.name}`,
          detail: `Unexpected ${t.frame ? 'column' : 'field'} (valid ${t.frame ? 'columns' : 'fields'}: ${names.join(', ')})${suggestion ? `. Did you mean '${suggestion}'?` : ''}`,
          replace: suggestion && e.nameSpan ? { span: e.nameSpan, text: suggestion, title: `Rename to '${suggestion}'` } : undefined,
        });
      }
    }
    return out;
  }
}

const regexCache = new Map<string, RegExp | null>();

/** Compile a PCRE pattern as a JavaScript RegExp when the two agree; otherwise undefined. */
export function compileRegex(pattern: string): RegExp | undefined {
  if (!regexCache.has(pattern)) {
    let re: RegExp | null = null;
    // Constructs JavaScript reads differently from PCRE: skip those patterns.
    if (!/\(\?[<!=]*[a-zA-Z#]|\\[AZzhHvVRKQEpPX]|\[\[:|\(\*|\\[0-9]{2}|\(\?[imsx-]+[:)]/.test(pattern)) {
      try {
        re = new RegExp(pattern, 'u');
      } catch {
        re = null;
      }
    }
    regexCache.set(pattern, re);
  }
  return regexCache.get(pattern) ?? undefined;
}

export function checkValue(s: Shape, t: SType, path: string): Issue[] {
  return new Checker().check(s, t, path);
}

export { formatLit };
