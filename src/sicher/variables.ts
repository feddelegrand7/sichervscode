/**
 * The Variables view: every variable of a file as a tree, with its sicher
 * type, its value as far as the code shows it, and where it is assigned.
 *
 * Built from the analyzer's `variables`; independent of VS Code, so it is
 * tested with plain strings. Lists open up into their fields: from the type
 * when it declares them, otherwise from the value ("from the value").
 */
import { Span } from '../r/ast';
import { Analysis, Fix, Signature, VariableInfo } from './analyzer';
import { Shape, valueName, inferType } from './shapes';
import { core, Field, SType, TypeMeta, typeName } from './types';

export type VarIcon =
  | 'group-typed'
  | 'group-untyped'
  | 'group-types'
  | 'typed'
  | 'readonly'
  | 'unset'
  | 'error'
  | 'field'
  | 'inferred'
  | 'typedFunction'
  | 'function'
  | 'param'
  | 'type'
  | 'assignments'
  | 'ok';

export interface VarNode {
  /** Stable across edits, so the tree keeps what is expanded. */
  id: string;
  label: string;
  description: string;
  icon: VarIcon;
  /** Markdown. */
  tooltip: string;
  /** Where a click goes, in this file. */
  span?: Span;
  /** Where the type declares this field, possibly in another file. */
  definition?: { file?: string; span: Span };
  children: VarNode[];
  expanded?: boolean;
  /** For Copy Type. */
  typeText?: string;
  /** For Copy Path: `config$a`. */
  path?: string;
  addType?: Fix;
}

export type VariableFilter = 'all' | 'typed' | 'untyped';

export interface VariableSummary {
  typed: number;
  untyped: number;
  errors: number;
}

const MAX_DEPTH = 6;
const MAX_CHILDREN = 100;

export function variableTree(analysis: Analysis, text: string, filter: VariableFilter = 'all', file?: string): { roots: VarNode[]; summary: VariableSummary } {
  const b = new TreeBuilder(text, file);
  const vars = analysis.variables;
  const typed = vars.filter((v) => v.kind === 'typed' || v.kind === 'typedFunction');
  const untyped = vars.filter((v) => v.kind === 'untyped' || v.kind === 'function');
  const types = vars.filter((v) => v.kind === 'type');
  const summary: VariableSummary = {
    typed: typed.length,
    untyped: untyped.length,
    errors: vars.reduce((n, v) => n + errorCount(v), 0),
  };
  const roots: VarNode[] = [];
  const group = (id: string, label: string, icon: VarIcon, list: VariableInfo[], tooltip: string) => {
    if (!list.length) return;
    const errors = list.reduce((n, v) => n + errorCount(v), 0);
    roots.push({
      id,
      label,
      description: `${list.length}${errors ? ` · ${plural(errors, 'type error')}` : ''}`,
      icon,
      tooltip,
      children: limit(list.map((v) => b.variable(v, id)), id),
      expanded: true,
    });
  };
  if (filter !== 'untyped') group('typed', 'Typed', 'group-typed', typed, 'Variables and functions declared with sicher types.');
  if (filter !== 'typed') group('untyped', 'Untyped', 'group-untyped', untyped, 'Variables and functions without a sicher type. Their types are read from their values.');
  if (filter !== 'untyped') group('types', 'Types', 'group-types', types, 'Types defined in this file.');
  return { roots, summary };
}

function errorCount(v: VariableInfo): number {
  return v.assignments.reduce((n, a) => n + a.problems.length, 0) + v.locals.reduce((n, l) => n + errorCount(l), 0);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function limit(nodes: VarNode[], parentId: string): VarNode[] {
  if (nodes.length <= MAX_CHILDREN) return nodes;
  const rest = nodes.length - MAX_CHILDREN;
  return [...nodes.slice(0, MAX_CHILDREN), { id: `${parentId}/…`, label: `… ${rest} more`, description: '', icon: 'inferred', tooltip: '', children: [] }];
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function typeLabel(t: SType): string {
  if (t.k === 'readonly' && !t.meta?.label) return `readonly<${typeLabel(t.of)}>`;
  return truncate(t.meta?.label ?? typeName(t), 60);
}

function md(s: string): string {
  return s.replace(/([\\`*_{}[\]<>|])/g, '\\$1');
}

function code(s: string): string {
  return '`` ' + s.replace(/\n/g, ' ') + ' ``';
}

/** Types that may be NULL or missing, and the type underneath. */
function unwrapOptional(t: SType): { type: SType; optional: boolean } {
  let optional = false;
  for (;;) {
    const c = core(t);
    if (c.k === 'optional' || c.k === 'nullable') {
      optional = true;
      t = c.of;
      continue;
    }
    if (c.k === 'union') {
      const rest = c.members.filter((m) => !(m.k === 'builtin' && m.name === 'Null'));
      if (rest.length === 1 && rest.length < c.members.length) {
        optional = true;
        t = rest[0];
        continue;
      }
    }
    return { type: c, optional };
  }
}

class TreeBuilder {
  private readonly lineStarts: number[] = [0];

  constructor(
    private readonly text: string,
    private readonly file: string | undefined,
  ) {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
  }

  private line(offset: number): number {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  private src(span: Span): string {
    return this.text.slice(span.start, span.end);
  }

  /** The value as written, when it is short enough to show. */
  private valueText(s: Shape | undefined): string | undefined {
    if (!s || s.kind === 'function' || s.kind === 'formula') return undefined;
    if ((s.kind === 'list' || s.kind === 'data.frame') && s.elements) return undefined;
    if (s.span.end <= s.span.start || s.span.end > this.text.length) return undefined;
    const t = this.src(s.span).replace(/\s*\n\s*/g, ' ');
    return t.length > 40 ? undefined : t;
  }

  private sameFile(meta: TypeMeta | undefined): boolean {
    return !!meta?.definedIn && (!meta.definedIn.file || meta.definedIn.file === this.file);
  }

  // ---------------------------------------------------------------------------
  // Variables
  // ---------------------------------------------------------------------------

  variable(v: VariableInfo, parentId: string): VarNode {
    const id = `${parentId}/${v.name}`;
    const line = this.line(v.span.start);
    const errors = errorCount(v);
    const errorText = errors ? ` · ${plural(errors, 'type error')}` : '';
    const node: VarNode = { id, label: v.name, description: '', icon: 'typed', tooltip: '', span: v.span, children: [], path: v.name, addType: v.addType };

    switch (v.kind) {
      case 'typed':
      case 'param': {
        if (!v.type) {
          // An untyped parameter.
          node.icon = 'inferred';
          node.description = 'untyped · parameter';
          node.tooltip = `**${md(v.name)}**: parameter without a type.`;
          break;
        }
        const t = v.type;
        const unset = v.binding?.kind === 'typedVar' ? v.binding.unset : undefined;
        const readonly = t.k === 'readonly';
        const value = unset === 'yes' ? 'no value yet' : this.valueText(v.value);
        node.icon = errors ? 'error' : unset === 'yes' ? 'unset' : readonly ? 'readonly' : v.kind === 'param' ? 'param' : 'typed';
        node.typeText = typeLabel(t);
        node.description = [typeLabel(t), v.kind === 'param' ? 'parameter' : value, `line ${line}`].filter(Boolean).join(' · ') + errorText;
        node.tooltip = [
          `${code(`${v.name}: ${typeName(t)}`)}`,
          v.kind === 'param' ? `Parameter, checked on every call.` : `Declared on line ${line}${readonly ? ', readonly: it cannot be reassigned' : ''}.`,
          unset === 'yes' ? 'It has no value yet: reading it is an error until it is assigned.' : '',
          t.meta?.description ? md(t.meta.description) : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        if (t.meta?.definedIn) node.definition = t.meta.definedIn;
        node.children = this.typeChildren(t, v.value, id, v.name, v.name, 0);
        break;
      }
      case 'untyped': {
        const s = v.value;
        const inferred = s ? inferType(s, false) : undefined;
        node.icon = errors ? 'error' : 'inferred';
        const kind = s ? valueName(s) : 'unknown';
        const suggestion = inferred && inferred.label.length <= 24 ? `suggested ${inferred.label}` : undefined;
        node.description = [kind, this.valueText(s), suggestion, `line ${line}`].filter(Boolean).join(' · ') + errorText;
        node.tooltip = [
          `${code(`${v.name}: ${kind}`)} (untyped)`,
          `Assigned on line ${line}. sicher does not check later assignments.`,
          inferred ? `Suggested type: ${code(inferred.code)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');
        node.children = s ? this.valueChildren(s, id, v.name, v.name, 0, false) : [];
        break;
      }
      case 'typedFunction':
      case 'function': {
        node.icon = errors ? 'error' : v.kind;
        const sig = v.kind === 'typedFunction' && v.signature ? signatureLabel(v.signature) : `function(${(v.params ?? []).join(', ')})`;
        node.description = `${sig} · line ${line}${v.kind === 'function' ? ' · untyped' : ''}${errorText}`;
        node.tooltip = `${code(`${v.name} <- ${sig}`)}\n\n${v.kind === 'typedFunction' ? 'A typed_function(): its arguments are checked on every call.' : 'Its arguments are not checked. Add a type to wrap it with typed_function().'}`;
        node.children = limit(
          v.locals.map((l) => this.variable(l, id)),
          id,
        );
        break;
      }
      case 'type': {
        node.icon = 'type';
        if (!v.type) {
          node.description = `generic type (${(v.params ?? []).join(', ')}) · line ${line}`;
          node.tooltip = `${code(v.name)}: a function that builds a type.`;
          break;
        }
        const t = v.type;
        const { type: c } = unwrapOptional(t);
        const shape = c.k === 'object' ? `${c.frame ? 'data frame type' : 'list type'} · ${plural(c.fields.length, c.frame ? 'column' : 'field')}` : truncate(typeName(t), 60);
        node.description = `${shape} · line ${line}`;
        node.typeText = typeName(t);
        node.tooltip = `${code(`${v.name}: ${typeName(t)}`)}${t.meta?.description ? `\n\n${md(t.meta.description)}` : ''}`;
        node.children = this.typeChildren(t, undefined, id, v.name, v.name, 0);
        break;
      }
    }

    // Assignments, when there is more to see than the declaration.
    const relevant = v.kind === 'typed' || v.kind === 'untyped' ? v.assignments.length > 1 || errors > 0 : v.assignments.length > 1;
    if (relevant) node.children.push(this.assignments(v, id));
    return node;
  }

  private assignments(v: VariableInfo, parentId: string): VarNode {
    const id = `${parentId}/@assignments`;
    const errors = v.assignments.filter((a) => a.problems.length).length;
    return {
      id,
      label: 'Assignments',
      description: `${v.assignments.length}${errors ? ` · ${plural(errors, 'type error')}` : ''}`,
      icon: 'assignments',
      tooltip: `Every statement that assigns ${code(v.name)} or one of its fields.`,
      expanded: errors > 0,
      children: limit(
        v.assignments.map((a, i) => {
          const text = this.src(a.span).replace(/\s*\n\s*/g, ' ');
          const line = this.line(a.span.start);
          return {
            id: `${id}/${i}`,
            label: `line ${line}`,
            description: truncate(text, 70) + (a.problems.length ? ' · type error' : ''),
            icon: a.problems.length ? 'error' : 'ok',
            tooltip: [code(truncate(text, 200)), ...a.problems.map(md)].join('\n\n'),
            span: a.span,
            children: [],
          } as VarNode;
        }),
        id,
      ),
    };
  }

  // ---------------------------------------------------------------------------
  // Fields: from the type when it declares them, from the value otherwise
  // ---------------------------------------------------------------------------

  private typeChildren(t: SType, value: Shape | undefined, parentId: string, path: string, owner: string, depth: number): VarNode[] {
    if (depth >= MAX_DEPTH) return [];
    const { type: c } = unwrapOptional(t);
    const elements = value && (value.kind === 'list' || value.kind === 'data.frame') ? value.elements : undefined;
    const ownerLabel = `${owner}: ${typeLabel(t)}`;
    switch (c.k) {
      case 'object': {
        const nodes = c.fields.map((f) => {
          const el = elements?.find((e) => e.name === f.name || (f.alias !== undefined && e.name === f.alias));
          return this.fieldNode(f, el?.shape, elements !== undefined && !el, parentId, `${path}$${f.name}`, ownerLabel, c.frame, depth, c.meta ?? t.meta);
        });
        // Fields the type does not declare (extra = "allow").
        for (const el of elements ?? []) {
          if (!el.name || c.fields.some((f) => f.name === el.name || f.alias === el.name)) continue;
          nodes.push(this.valueNode(el.name, el.shape, parentId, `${path}$${el.name}`, ownerLabel, depth, true));
        }
        return limit(nodes, parentId);
      }
      case 'listOf':
      case 'record':
      case 'tuple': {
        if (!elements) return [];
        return limit(
          elements.map((el, i) => {
            const declared = c.k === 'listOf' ? c.of : c.k === 'record' ? c.value : c.items[i];
            const label = el.name ?? `[[${i + 1}]]`;
            const childPath = el.name ? `${path}$${el.name}` : `${path}[[${i + 1}]]`;
            if (!declared) return this.valueNode(label, el.shape, parentId, childPath, ownerLabel, depth, true);
            return this.declaredNode(label, declared, el.shape, false, parentId, childPath, ownerLabel, depth);
          }),
          parentId,
        );
      }
      case 'discriminated': {
        const tag = elements?.find((e) => e.name === c.key)?.shape.values?.[0];
        const match = typeof tag === 'string' ? c.cases.find((x) => x.tag === tag) : undefined;
        if (match) return this.typeChildren(match.type, value, parentId, path, owner, depth);
        return c.cases.map((x) => ({
          id: `${parentId}/case:${x.tag}`,
          label: `${c.key} = "${x.tag}"`,
          description: truncate(typeLabel(x.type), 60),
          icon: 'type' as VarIcon,
          tooltip: `When ${code(`${path}$${c.key}`)} is ${code(`"${x.tag}"`)}, ${code(path)} is ${code(typeName(x.type))}.`,
          children: this.typeChildren(x.type, undefined, `${parentId}/case:${x.tag}`, path, owner, depth + 1),
        }));
      }
      case 'builtin':
        if (c.name !== 'List' && c.name !== 'Any' && c.name !== 'DataFrame') return [];
        return value ? this.valueChildren(value, parentId, path, owner, depth, true, ownerLabel) : [];
      case 'unknown':
        return value ? this.valueChildren(value, parentId, path, owner, depth, true, ownerLabel) : [];
      default:
        return [];
    }
  }

  private fieldNode(f: Field, value: Shape | undefined, missing: boolean, parentId: string, path: string, owner: string, frame: boolean, depth: number, meta: TypeMeta | undefined): VarNode {
    const node = this.declaredNode(f.name, f.type, value, missing, parentId, path, owner, depth, f.optional);
    if (f.alias) node.description += ` · read from "${f.alias}"`;
    if (f.span && this.sameFile(meta)) {
      node.definition = { file: meta?.definedIn?.file, span: f.span };
      if (!node.span) node.span = f.span;
    } else if (f.span && meta?.definedIn?.file) node.definition = { file: meta.definedIn.file, span: f.span };
    if (frame) node.tooltip = node.tooltip.replace('Field of', 'Column of');
    return node;
  }

  private declaredNode(label: string, t: SType, value: Shape | undefined, missing: boolean, parentId: string, path: string, owner: string, depth: number, optional = false): VarNode {
    const id = `${parentId}/${label}`;
    const opt = optional || unwrapOptional(t).optional;
    const valueText = missing ? (opt ? 'not set' : 'missing') : this.valueText(value);
    return {
      id,
      label,
      description: [typeLabel(t), opt && !missing ? 'optional' : '', valueText].filter(Boolean).join(' · '),
      icon: 'field',
      tooltip: `${code(`${path}: ${typeName(t)}`)}\n\nField of ${code(owner)}${opt ? ', optional' : ''}.`,
      span: value?.span,
      children: this.typeChildren(t, value, id, path, path, depth + 1),
      typeText: typeLabel(t),
      path,
    };
  }

  /** A field whose type comes from its value. */
  private valueNode(label: string, s: Shape, parentId: string, path: string, owner: string, depth: number, insideTyped: boolean): VarNode {
    const id = `${parentId}/${label}`;
    return {
      id,
      label,
      description: [valueName(s), this.valueText(s), insideTyped ? 'from the value' : ''].filter(Boolean).join(' · '),
      icon: 'inferred',
      tooltip: insideTyped
        ? `${code(`${path}: ${valueName(s)}`)}\n\nField of ${code(owner)}. Its type is read from the value: the type of ${code(owner.split(':')[0])} does not declare it, so sicher does not check it.`
        : `${code(`${path}: ${valueName(s)}`)}\n\nRead from the value.`,
      span: s.span,
      children: this.valueChildren(s, id, path, path, depth + 1, insideTyped),
      path,
    };
  }

  private valueChildren(s: Shape, parentId: string, path: string, owner: string, depth: number, insideTyped: boolean, ownerLabel = `${owner}: ${valueName(s)}`): VarNode[] {
    if (depth >= MAX_DEPTH || !s.elements || (s.kind !== 'list' && s.kind !== 'data.frame')) return [];
    return limit(
      s.elements.map((el, i) => {
        const label = el.name ?? `[[${i + 1}]]`;
        return this.valueNode(label, el.shape, parentId, el.name ? `${path}$${el.name}` : `${path}[[${i + 1}]]`, ownerLabel, depth, insideTyped);
      }),
      parentId,
    );
  }
}

function signatureLabel(sig: Signature): string {
  const params = sig.params.map((p) => `${p.name}${p.hasDefault ? '?' : ''}: ${p.type ? typeLabel(p.type) : 'any'}`);
  if (sig.hasDots) params.push('...');
  return truncate(`function(${params.join(', ')})${sig.ret ? ` → ${typeLabel(sig.ret)}` : ''}`, 80);
}

/** Every node, with its parent, for reveal() and "follow the cursor". */
export function indexTree(roots: VarNode[]): Map<VarNode, VarNode | undefined> {
  const parents = new Map<VarNode, VarNode | undefined>();
  const walk = (nodes: VarNode[], parent: VarNode | undefined) => {
    for (const n of nodes) {
      parents.set(n, parent);
      walk(n.children, n);
    }
  };
  walk(roots, undefined);
  return parents;
}

/**
 * The node to select for a cursor position: a node whose span is exactly the
 * selection (a click in the view), else the shallowest node starting on the
 * cursor's line.
 */
export function nodeAtLine(roots: VarNode[], text: string, selection: Span): VarNode | undefined {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (o: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= o) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const line = lineOf(selection.start);
  let exact: VarNode | undefined;
  let best: { node: VarNode; depth: number } | undefined;
  const walk = (nodes: VarNode[], depth: number) => {
    for (const n of nodes) {
      if (n.span) {
        if (n.span.start === selection.start && n.span.end === selection.end) exact ??= n;
        if ((!best || depth < best.depth) && lineOf(n.span.start) === line) best = { node: n, depth };
      }
      walk(n.children, depth + 1);
    }
  };
  walk(roots, 0);
  return exact ?? best?.node;
}
