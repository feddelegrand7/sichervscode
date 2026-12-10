/**
 * A static model of sicher's types.
 *
 * `typeName()` reproduces the `$name` that sicher itself gives each type
 * (e.g. `scalar<numeric>`, `{name: string, age?: numeric | null}`), so the
 * messages shown in the editor read exactly like sicher's runtime errors.
 */
import { Span } from '../r/ast';

export const BUILTIN_TYPES = [
  'Integer',
  'Double',
  'Numeric',
  'String',
  'Bool',
  'List',
  'DataFrame',
  'Function',
  'Any',
  'Null',
  'Date',
  'DateTime',
  'Environment',
  'Positive',
  'NonNegative',
  'Whole',
] as const;
export type BuiltinName = (typeof BUILTIN_TYPES)[number];

const BUILTIN_DISPLAY: Record<BuiltinName, string> = {
  Integer: 'integer',
  Double: 'double',
  Numeric: 'numeric',
  String: 'string',
  Bool: 'bool',
  List: 'list',
  DataFrame: 'data.frame',
  Function: 'Function',
  Any: 'any',
  Null: 'null',
  Date: 'date',
  DateTime: 'datetime',
  Environment: 'environment',
  Positive: 'positive',
  NonNegative: 'non_negative',
  Whole: 'whole',
};

/** A literal value of an Enum()/Literal()/Default(). */
export interface Lit {
  type: 'character' | 'double' | 'integer' | 'logical';
  value: string | number | boolean;
}

export interface Field {
  name: string;
  type: SType;
  /** Optional() fields may be left out of the list. */
  optional: boolean;
  /** External name from Alias() or the type's `alias` naming convention. */
  alias?: string;
  span?: Span;
}

/** Where a named type was defined, and its documentation from Describe(). */
export interface TypeMeta {
  /** The name the type was bound to (`Person <- create_list_type(...)`). */
  label?: string;
  description?: string;
  definedIn?: { file?: string; span: Span };
}

export type SType = (
  | { k: 'builtin'; name: BuiltinName }
  | { k: 'scalar'; of: SType }
  | { k: 'readonly'; of: SType }
  | { k: 'optional'; of: SType }
  | { k: 'nullable'; of: SType }
  | { k: 'nonNA'; of: SType }
  | { k: 'between'; min: number; max: number }
  | { k: 'matches'; pattern: string }
  | { k: 'nonEmpty'; of: SType }
  | { k: 'minLength'; of: SType; n: number }
  | { k: 'maxLength'; of: SType; n: number }
  | { k: 'unique'; of: SType }
  | { k: 'refine'; of: SType; message?: string; name?: string }
  | { k: 'check'; of: SType }
  | { k: 'default'; of: SType; valueText: string; value?: Lit | null }
  | { k: 'coerce'; of: SType }
  | { k: 'transform'; of: SType }
  | { k: 'pipe'; steps: SType[] }
  | { k: 'union'; members: SType[] }
  | { k: 'intersection'; members: SType[] }
  | { k: 'enum'; values: Lit[] }
  | { k: 'literal'; values: Lit[] }
  | { k: 'sized'; of: SType; n: number }
  | { k: 'object'; frame: boolean; fields: Field[]; extra: 'error' | 'allow' | 'drop'; aliasFunction?: boolean }
  | { k: 'listOf'; of: SType }
  | { k: 'tuple'; items: SType[] }
  | { k: 'record'; key: SType; value: SType }
  | { k: 'discriminated'; key: string; cases: { tag: string; type: SType }[] }
  | { k: 'lazy'; name: string; resolve?: () => SType | undefined }
  | { k: 'brand'; of: SType; brand: string }
  | { k: 'hasMethods'; methods: string[] }
  | { k: 'functionOf'; params: Field[]; ret?: SType }
  | { k: 'factor'; levels?: string[] }
  | { k: 'matrix'; of: SType; nrow?: number; ncol?: number }
  | { k: 'instanceOf'; cls: string }
  | { k: 'custom'; name: string }
  | { k: 'unknown'; text?: string }
) & { meta?: TypeMeta };

export type TypeOf<K extends SType['k']> = Extract<SType, { k: K }>;

export const UNKNOWN: SType = { k: 'unknown' };
export const builtin = (name: BuiltinName): SType => ({ k: 'builtin', name });

export function isBuiltinName(name: string): name is BuiltinName {
  return (BUILTIN_TYPES as readonly string[]).includes(name);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** Format a number the way R prints it in sicher's messages (0, 1, 0.5, 1e+06). */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return Number.isNaN(v) ? 'NaN' : v > 0 ? 'Inf' : '-Inf';
  if (Math.abs(v) >= 1e15 || (v !== 0 && Math.abs(v) < 1e-4)) {
    return v.toExponential().replace(/e([+-])(\d)$/, 'e$10$2');
  }
  return String(Number(v.toPrecision(7)));
}

export function formatLit(l: Lit): string {
  if (l.type === 'character') return JSON.stringify(l.value);
  if (l.type === 'logical') return l.value ? 'TRUE' : 'FALSE';
  return formatNumber(l.value as number);
}

/** R code for a literal. */
export function litCode(l: Lit): string {
  if (l.type === 'integer') return `${formatNumber(l.value as number)}L`;
  return formatLit(l);
}

function unionParts(t: SType): string[] {
  if (t.k === 'union') return t.members.flatMap(unionParts);
  if (t.k === 'optional' || t.k === 'nullable') return [...unionParts(t.of), 'null'];
  return [typeName(t)];
}

function fieldsName(fields: Field[]): string {
  return fields.map((f) => `${f.name}${f.optional ? '?' : ''}: ${typeName(f.type)}`).join(', ');
}

/** sicher's display name of a type (its `$name`). */
export function typeName(t: SType): string {
  switch (t.k) {
    case 'builtin':
      return BUILTIN_DISPLAY[t.name];
    case 'scalar':
      return `scalar<${typeName(t.of)}>`;
    case 'readonly':
      return typeName(t.of);
    case 'optional':
    case 'nullable':
    case 'union':
      return [...new Set(unionParts(t))].join(' | ');
    case 'nonNA':
      return `non_na<${typeName(t.of)}>`;
    case 'between':
      return `between[${formatNumber(t.min)}, ${formatNumber(t.max)}]`;
    case 'matches':
      return `matches("${t.pattern}")`;
    case 'nonEmpty':
      return `non_empty<${typeName(t.of)}>`;
    case 'minLength':
      return `min_length<${typeName(t.of)}, ${t.n}>`;
    case 'maxLength':
      return `max_length<${typeName(t.of)}, ${t.n}>`;
    case 'unique':
      return `unique<${typeName(t.of)}>`;
    case 'refine':
      return t.name ?? `refine<${typeName(t.of)}>`;
    case 'check':
      return `check<${typeName(t.of)}>`;
    case 'default':
      return `${typeName(t.of)} = ${t.valueText}`;
    case 'coerce':
      return `coerce<${typeName(t.of)}>`;
    case 'transform':
      return `transform<${typeName(t.of)}>`;
    case 'pipe':
      return t.steps.map(typeName).join(' |> ');
    case 'intersection':
      return t.members.map(typeName).join(' & ');
    case 'enum':
      return `enum[${t.values.map(formatLit).join(', ')}]`;
    case 'literal':
      return `literal[${t.values.map(formatLit).join(', ')}]`;
    case 'sized':
      return `${typeName(t.of)}[${t.n}]`;
    case 'object':
      return `${t.frame ? 'data.frame' : ''}{${fieldsName(t.fields)}}`;
    case 'listOf':
      return `list<${typeName(t.of)}>`;
    case 'tuple':
      return `[${t.items.map(typeName).join(', ')}]`;
    case 'record':
      return `record<${typeName(t.key)}, ${typeName(t.value)}>`;
    case 'discriminated':
      return `discriminated<${t.key}: ${t.cases.map((c) => JSON.stringify(c.tag)).join(' | ')}>`;
    case 'lazy':
      return t.name;
    case 'brand':
      return `${t.brand}<${typeName(t.of)}>`;
    case 'hasMethods':
      return `has_methods[${t.methods.join(', ')}]`;
    case 'functionOf': {
      const ret = ` => ${t.ret ? typeName(t.ret) : 'any'}`;
      return `function(${t.params.map((p) => `${p.name}: ${typeName(p.type)}`).join(', ')})${ret}`;
    }
    case 'factor':
      return t.levels ? `factor<${t.levels.map((l) => JSON.stringify(l)).join(', ')}>` : 'factor';
    case 'matrix': {
      const dims = t.nrow !== undefined || t.ncol !== undefined ? `[${t.nrow ?? '?'} x ${t.ncol ?? '?'}]` : '';
      return `matrix<${typeName(t.of)}>${dims}`;
    }
    case 'instanceOf':
      return `instance_of<${t.cls}>`;
    case 'custom':
      return t.name;
    case 'unknown':
      return t.text ?? 'unknown';
  }
}

/** The name a user refers to the type by: its label if it has one, else its display name. */
export function shortName(t: SType): string {
  return t.meta?.label ?? typeName(t);
}

/**
 * A multi-line, TypeScript-like rendering of a type for hovers:
 * object types are expanded field by field.
 */
export function prettyType(t: SType, indent = '', depth = 0): string {
  const inner = indent + '  ';
  const label = (x: SType) => (depth > 0 && x.meta?.label ? x.meta.label : undefined);
  switch (t.k) {
    case 'object': {
      if (label(t)) return label(t)!;
      if (!t.fields.length) return t.frame ? 'data.frame{}' : '{}';
      const lines = t.fields.map((f) => `${inner}${f.name}${f.optional ? '?' : ''}: ${prettyType(stripOptional(f), inner, depth + 1)}`);
      const extra = t.extra !== 'error' ? `${inner}... (extra = "${t.extra}")\n` : '';
      return `${t.frame ? 'data.frame' : ''}{\n${lines.join('\n')}\n${extra}${indent}}`;
    }
    case 'listOf':
      return label(t) ?? `list<${prettyType(t.of, indent, depth + 1)}>`;
    case 'readonly':
      return `readonly ${prettyType(t.of, indent, depth)}`;
    case 'discriminated': {
      if (label(t)) return label(t)!;
      const lines = t.cases.map((c) => `${inner}${t.key}: ${JSON.stringify(c.tag)} → ${prettyType(c.type, inner, depth + 1)}`);
      return `discriminated<\n${lines.join('\n')}\n${indent}>`;
    }
    default:
      return label(t) ?? typeName(t);
  }
}

/** The type of an Optional() field without the `| null` part (shown with `?` instead). */
function stripOptional(f: Field): SType {
  return f.optional && f.type.k === 'optional' ? f.type.of : f.type;
}

// ---------------------------------------------------------------------------
// Structure helpers
// ---------------------------------------------------------------------------

/** Peel off wrappers that do not change which values are accepted structurally. */
export function core(t: SType): SType {
  for (;;) {
    switch (t.k) {
      case 'readonly':
      case 'refine':
      case 'check':
      case 'coerce':
      case 'transform':
      case 'nonNA':
      case 'nonEmpty':
      case 'minLength':
      case 'maxLength':
      case 'unique':
      case 'brand':
      case 'scalar':
      case 'sized':
      case 'default':
        t = t.of;
        continue;
      case 'lazy': {
        const r = t.resolve?.();
        if (!r || r === t) return t;
        t = r;
        continue;
      }
      default:
        return t;
    }
  }
}

/** The object type (list or data frame schema) behind a type, if any. */
export function objectType(t: SType): TypeOf<'object'> | undefined {
  const c = core(t);
  return c.k === 'object' ? c : undefined;
}

export function isReadonly(t: SType): boolean {
  return t.k === 'readonly';
}

/** Cases a match_type() over this type must handle. */
export function matchCases(t: SType): string[] | undefined {
  const c = core(t);
  switch (c.k) {
    case 'discriminated':
      return c.cases.map((x) => x.tag);
    case 'enum':
    case 'literal':
      return c.values.map((v) => String(v.value));
    case 'factor':
      return c.levels;
    case 'union':
    case 'optional':
    case 'nullable': {
      const parts = c.k === 'union' ? c.members : [c.of, builtin('Null')];
      return parts.map((m) => m.meta?.label ?? typeName(m));
    }
    default:
      return undefined;
  }
}

/** Fields of an object type after Optional() wrapping (used by Pick/Omit/Partial/...). */
export function withFields(t: TypeOf<'object'>, fields: Field[]): SType {
  return { k: 'object', frame: t.frame, fields, extra: t.extra, aliasFunction: t.aliasFunction };
}

/** Can a field be left out of a list? (Optional(), Default(), possibly inside Coerce()/Transform()/...) */
export function mayBeMissing(f: Field): boolean {
  if (f.optional) return true;
  let t: SType = f.type;
  for (let i = 0; i < 10; i++) {
    switch (t.k) {
      case 'optional':
      case 'default':
        return true;
      case 'coerce':
      case 'transform':
      case 'refine':
      case 'check':
      case 'readonly':
        t = t.of;
        continue;
      case 'pipe':
        if (!t.steps.length) return false;
        t = t.steps[0];
        continue;
      default:
        return false;
    }
  }
  return false;
}

/** sicher's convert_case(): field names under a naming convention. */
export function convertCase(name: string, convention: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.\-]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (!words.length) return name;
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  switch (convention) {
    case 'camel':
      return words[0] + words.slice(1).map(cap).join('');
    case 'pascal':
      return words.map(cap).join('');
    case 'snake':
      return words.join('_');
    case 'kebab':
      return words.join('-');
    default:
      return name;
  }
}

export function optionalOf(t: SType): SType {
  return t.k === 'optional' ? t : { k: 'optional', of: t };
}

/** Make Optional(T)/Nullable(T) fields required again (Required()). */
export function requiredOf(t: SType): SType {
  return t.k === 'optional' ? t.of : t;
}
