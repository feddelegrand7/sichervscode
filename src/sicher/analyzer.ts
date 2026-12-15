/**
 * Static analysis of one R file for sicher.
 *
 * Walks the syntax tree in evaluation order, keeping R's function scopes,
 * and produces everything the editor shows: diagnostics with quick fixes,
 * semantic tokens, hover/definition references, inlay hints, outline
 * symbols and type-coverage counts. It does not depend on VS Code, so it is
 * tested directly with plain strings.
 */
import { argument, callName, callNamespace, isCallTo, Node, NodeOf, Param, Program, Span, unparen, walk } from '../r/ast';
import { parse } from '../r/parser';
import { didYouMean } from '../util/strings';
import { CATALOG_BY_NAME, EXPECTS_ERROR, TYPE_CONSTRUCTORS } from './catalog';
import { checkValue, Issue, issueMessage } from './check';
import { EvalHost, litOf, Resolution, resultExpression, Severity, TypeEvaluator } from './evalType';
import { inferType, isAtomicKind, rank, Shape, ShapeEnv, shapeFromType, shapeOf, valueName } from './shapes';
import { BUILTIN_TYPES, core, isBuiltinName, matchCases, objectType, shortName, SType, typeName, UNKNOWN } from './types';

// ---------------------------------------------------------------------------
// Public data model
// ---------------------------------------------------------------------------

export interface Edit {
  span: Span;
  text: string;
}

export interface Fix {
  title: string;
  edits: Edit[];
  preferred?: boolean;
}

export type DiagnosticCode =
  | 'type-mismatch'
  | 'readonly'
  | 'unknown-type'
  | 'annotation-assign'
  | 'annotation-target'
  | 'annotation-parens'
  | 'missing-annotation'
  | 'no-value'
  | 'unknown-param'
  | 'untyped-variable'
  | 'untyped-function'
  | 'untyped-param'
  | 'not-exhaustive'
  | 'unknown-case'
  | 'unknown-field'
  | 'always-fails'
  | 'constructor';

export interface Diagnostic {
  span: Span;
  severity: Severity;
  code: DiagnosticCode;
  message: string;
  fixes: Fix[];
}

export type TokenType = 'sicherType' | 'sicherOperator' | 'variable' | 'parameter' | 'function';
export type TokenModifier = 'declaration' | 'readonly' | 'typed' | 'defaultLibrary';

export interface SemanticToken {
  span: Span;
  type: TokenType;
  modifiers: TokenModifier[];
}

export type Binding =
  | { kind: 'type'; name: string; span: Span; type: SType; file?: string }
  | { kind: 'factory'; name: string; span: Span; fn: NodeOf<'function'>; instantiate(args: SType[], depth: number): SType | undefined; file?: string }
  | {
      kind: 'typedVar';
      name: string;
      span: Span;
      type: SType;
      readonly: boolean;
      /** Declared with a bare `x %:% Type`: it has no value yet ('yes'), or may have none ('maybe'). */
      unset?: 'yes' | 'maybe';
      file?: string;
    }
  | { kind: 'typedFn'; name: string; span: Span; sig: Signature; file?: string }
  | { kind: 'param'; name: string; span: Span; type?: SType; file?: string }
  | { kind: 'value'; name: string; span: Span; shape?: Shape; file?: string }
  | { kind: 'function'; name: string; span: Span; fn: NodeOf<'function'>; file?: string }
  | { kind: 'loopVar'; name: string; span: Span; file?: string };

export interface Signature {
  params: { name: string; type?: SType; hasDefault: boolean }[];
  ret?: SType;
  hasDots: boolean;
}

/** A use of a name, for hovers and go-to-definition. */
export type Ref =
  | { span: Span; kind: 'binding'; binding: Binding; decl: boolean }
  | { span: Span; kind: 'builtin'; name: string; type?: SType }
  | { span: Span; kind: 'field'; owner: SType; field: string; type?: SType }
  | { span: Span; kind: 'operator'; name: string };

export interface Hint {
  /** inferred: type of an untyped variable; parameter/return: typed_function() signature. */
  kind: 'inferred' | 'parameter' | 'return';
  offset: number;
  label: string;
  tooltip: string;
  edits?: Edit[];
}

export interface SymbolInfo {
  name: string;
  kind: 'type' | 'typedVar' | 'readonlyVar' | 'typedFn' | 'factory';
  detail: string;
  span: Span;
  nameSpan: Span;
  children?: { name: string; detail: string; span: Span }[];
}

/** Where argument names can be completed: match_type() handlers, typed_function() params. */
export interface CompletionSite {
  span: Span;
  kind: 'cases' | 'params';
  names: string[];
  used: string[];
}

/** One statement that assigns a variable or one of its fields. */
export interface Assignment {
  span: Span;
  /** What is assigned: `x`, `x$field`, `x[[1]]`. */
  target: string;
  /** Errors reported on the statement, worded like sicher's. */
  problems: string[];
}

/** A variable as the Variables view shows it: what it is, its type, its value and where it is assigned. */
export interface VariableInfo {
  name: string;
  kind: 'typed' | 'untyped' | 'typedFunction' | 'function' | 'param' | 'type';
  /** Its name where it is declared, or first assigned. */
  span: Span;
  /** Declared type (typed variables, typed parameters, type definitions). */
  type?: SType;
  /** The binding of a typed variable: says whether it has a value yet. */
  binding?: Binding;
  /** Its value, as far as the code shows it. */
  value?: Shape;
  signature?: Signature;
  /** Parameter names of functions and generic types. */
  params?: string[];
  assignments: Assignment[];
  /** Parameters and local variables of a function. */
  locals: VariableInfo[];
  /** The quick fix that adds a type, for untyped variables and functions. */
  addType?: Fix;
}

export interface Coverage {
  typedVariables: number;
  untypedVariables: number;
  typedFunctions: number;
  untypedFunctions: number;
}

export interface Analysis {
  program: Program;
  diagnostics: Diagnostic[];
  tokens: SemanticToken[];
  refs: Ref[];
  hints: Hint[];
  symbols: SymbolInfo[];
  completionSites: CompletionSite[];
  /** Bindings at the top level of the file once it has run, for other files. */
  topLevel: Map<string, Binding>;
  /** Top-level variables, functions and types, with the locals of named functions. */
  variables: VariableInfo[];
  coverage: Coverage;
  /** The file mentions sicher (library(sicher), %:%, sicher::, typed_function(), ...). */
  usesSicher: boolean;
  /** `# sicher: off|on|strict|relaxed` comment. */
  mode?: 'off' | 'on' | 'strict' | 'relaxed';
}

export interface WorkspaceLookup {
  /** A top-level binding of another file. */
  resolve(name: string): Binding | undefined;
  /** Every type name defined in the workspace, for suggestions. */
  typeNames(): Iterable<string>;
}

export interface AnalyzerOptions {
  file?: string;
  /** Severity of "add a type" suggestions. */
  untyped: 'off' | 'hint' | 'information' | 'warning';
  /** Suggest Scalar()/[n] like infer_type(strict = TRUE). */
  strictInference: boolean;
  /** Test files: no untyped-code suggestions. */
  isTestFile?: boolean;
  workspace?: WorkspaceLookup;
}

export const DEFAULT_OPTIONS: AnalyzerOptions = { untyped: 'information', strictInference: false };

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

class Scope {
  readonly vars = new Map<string, Binding>();
  /** Names assigned inside if/for/while in this scope: their shape is not known afterwards. */
  readonly unsettled = new Set<string>();
  /** Variables of this scope for the Variables view, when the scope has a place there. */
  readonly infos = new Map<string, VariableInfo>();
  infoList?: VariableInfo[];
  constructor(
    readonly parent: Scope | undefined,
    readonly kind: 'file' | 'function' | 'local',
    readonly owner?: string,
  ) {}

  lookup(name: string): Binding | undefined {
    for (let s: Scope | undefined = this; s; s = s.parent) {
      const b = s.vars.get(name);
      if (b) return b;
    }
    return undefined;
  }

  /** Scope that `<<-` assigns into. */
  superScope(name: string): Scope {
    for (let s = this.parent; s; s = s.parent) {
      if (s.vars.has(name) || !s.parent) return s;
    }
    return this;
  }

  get fileScope(): Scope {
    let s: Scope = this;
    while (s.parent) s = s.parent;
    return s;
  }
}

interface Context {
  /** Inside expect_error(), try(), ...: errors there are intended. */
  expectingError: boolean;
  /** Inside if/for/while/repeat or a call argument: may not run, or run several times. */
  conditional: boolean;
}

const ROOT_CONTEXT: Context = { expectingError: false, conditional: false };

const ASSIGN_OPS = new Set(['<-', '=', '<<-']);

/** S3 generics whose methods (`print.foo`) are not worth a typed_function() suggestion. */
const S3_GENERICS =
  /^(print|format|summary|plot|toString|as\.[A-Za-z]+|length|names|dim|c|rev|sort|unique|merge|mean|median|all\.equal|Ops|Math|Summary|seq|rep|head|tail|str|update|predict|residuals|fitted|coef|anova|levels|t|with|within|subset|transform|split|by|aggregate|cbind|rbind|xtfrm|is\.na|knit_print|vec_ptype2|vec_cast|obj_print|pillar_shaft|type_sum)\./;

const SICHER_HINT = /library\(\s*["']?sicher["']?\s*\)|require(Namespace)?\(\s*["']?sicher["']?\s*\)|sicher::|%:%|%<-%|\btyped_function\s*\(|\bcreate_list_type\s*\(|\bcreate_dataframe_type\s*\(/;

export function usesSicher(text: string): boolean {
  return SICHER_HINT.test(text);
}

// ---------------------------------------------------------------------------
// Analyzer
// ---------------------------------------------------------------------------

export function analyze(text: string, options: Partial<AnalyzerOptions> = {}): Analysis {
  return new Analyzer(text, { ...DEFAULT_OPTIONS, ...options }).run();
}

class Analyzer {
  private readonly program: Program;
  private readonly diagnostics: Diagnostic[] = [];
  private readonly tokens: SemanticToken[] = [];
  private readonly refs: Ref[] = [];
  private readonly hints: Hint[] = [];
  private readonly symbols: SymbolInfo[] = [];
  private readonly completionSites: CompletionSite[] = [];
  private readonly coverage: Coverage = { typedVariables: 0, untypedVariables: 0, typedFunctions: 0, untypedFunctions: 0 };
  private readonly fileScope = new Scope(undefined, 'file');
  private readonly ignoredLines = new Set<number>();
  private readonly lineStarts: number[] = [0];
  private mode: Analysis['mode'];
  private untyped: AnalyzerOptions['untyped'];
  /** Top-level type definitions, known before the code that uses them runs (functions, other files). */
  private readonly hoisted = new Map<string, NodeOf<'binary'>>();
  private readonly hoistedTypes = new Map<string, SType | null>();
  private readonly evaluating = new Set<string>();
  private readonly variables: VariableInfo[] = [];
  /** Named functions, whose locals are listed under them. */
  private readonly functionInfo = new Map<NodeOf<'function'>, VariableInfo>();

  constructor(
    private readonly text: string,
    private readonly opts: AnalyzerOptions,
  ) {
    this.program = parse(text);
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
    this.untyped = opts.untyped;
    this.fileScope.infoList = this.variables;
    this.readDirectives();
  }

  run(): Analysis {
    if (this.mode !== 'off') {
      this.hoist();
      this.visitStatements(this.program.body, this.fileScope, ROOT_CONTEXT);
    }
    const ignored = (d: Diagnostic) => this.ignoredLines.has(this.lineOf(d.span.start));
    return {
      program: this.program,
      diagnostics: this.diagnostics.filter((d) => !ignored(d)),
      tokens: this.tokens.sort((a, b) => a.span.start - b.span.start),
      refs: this.refs,
      hints: this.hints,
      symbols: this.symbols,
      completionSites: this.completionSites,
      topLevel: this.fileScope.vars,
      variables: this.variables,
      coverage: this.coverage,
      usesSicher: usesSicher(this.text),
      mode: this.mode,
    };
  }

  // -------------------------------------------------------------------------
  // Directives: `# sicher: off|strict|relaxed`, `# sicher-ignore`, `# sicher-ignore-next-line`
  // -------------------------------------------------------------------------

  private readDirectives(): void {
    for (const c of this.program.comments) {
      const m = /^#+\s*sicher\s*:\s*(off|on|strict|relaxed)\b/i.exec(c.text);
      if (m) this.mode = m[1].toLowerCase() as Analysis['mode'];
      const line = this.lineOf(c.start);
      if (/sicher-ignore-next-line/.test(c.text)) this.ignoredLines.add(line + 1);
      else if (/sicher-ignore\b/.test(c.text)) this.ignoredLines.add(line);
    }
    if (this.mode === 'strict') this.untyped = 'warning';
    if (this.mode === 'relaxed') this.untyped = 'off';
    if (this.opts.isTestFile && this.mode !== 'strict') this.untyped = 'off';
  }

  private lineOf(offset: number): number {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private lineIndent(offset: number): string {
    const start = this.lineStarts[this.lineOf(offset)];
    return /^[ \t]*/.exec(this.text.slice(start, offset))![0];
  }

  // -------------------------------------------------------------------------
  // Reporting helpers
  // -------------------------------------------------------------------------

  private report(ctx: Context, span: Span, code: DiagnosticCode, severity: Severity, message: string, fixes: Fix[] = []): void {
    if (ctx.expectingError && !code.startsWith('untyped')) return;
    this.diagnostics.push({ span: { start: span.start, end: Math.max(span.end, span.start + 1) }, severity, code, message, fixes });
  }

  private reportIssues(ctx: Context, issues: Issue[], prefix = ''): void {
    for (const i of issues) {
      const fixes: Fix[] = i.replace ? [{ title: i.replace.title, edits: [{ span: i.replace.span, text: i.replace.text }], preferred: true }] : [];
      this.report(ctx, i.span, 'type-mismatch', 'error', prefix + issueMessage(i), fixes);
    }
  }

  private token(span: Span, type: TokenType, ...modifiers: TokenModifier[]): void {
    if (span.end <= span.start) return;
    this.tokens.push({ span: { start: span.start, end: span.end }, type, modifiers });
  }

  private src(span: Span): string {
    return this.text.slice(span.start, span.end);
  }

  // -------------------------------------------------------------------------
  // Variables view: every variable with its type, value and assignments
  // -------------------------------------------------------------------------

  private varInfo(scope: Scope, name: string, span: Span, kind?: VariableInfo['kind']): VariableInfo | undefined {
    if (!scope.infoList) return undefined;
    let v = scope.infos.get(name);
    if (!v) {
      v = { name, kind: kind ?? 'untyped', span: { start: span.start, end: span.end }, assignments: [], locals: [] };
      scope.infos.set(name, v);
      scope.infoList.push(v);
    } else if (kind) v.kind = kind;
    return v;
  }

  /** Errors reported since diagnostic number `start`: the problems of one statement. */
  private problemsSince(start: number): string[] {
    return this.diagnostics
      .slice(start)
      .filter((d) => (d.severity === 'error' || d.code === 'no-value') && !this.ignoredLines.has(this.lineOf(d.span.start)))
      .map((d) => d.message);
  }

  /** Records `stmt` as an assignment of `name`; the value is kept only when sicher accepts it. */
  private recordAssignment(v: VariableInfo | undefined, stmt: Span, target: string, start: number, value?: Shape): void {
    if (!v) return;
    const problems = this.problemsSince(start);
    if (value && !problems.length) v.value = value;
    v.assignments.push({ span: { start: stmt.start, end: stmt.end }, target, problems });
  }

  /** `x$a$b <- v`, `x[["a"]] <- v`, `names(x) <- v`, ...: an assignment of `x`. */
  private recordFieldAssignment(target: Node, n: NodeOf<'binary'>, scope: Scope, start: number): void {
    let base: Node = target;
    while (base.kind === 'dollar' || base.kind === 'index' || (base.kind === 'call' && base.args[0]?.value)) {
      base = unparen(base.kind === 'call' ? base.args[0].value! : base.obj);
    }
    if (base.kind !== 'ident') return;
    let s: Scope | undefined = scope;
    while (s && !s.vars.has(base.name)) s = s.parent;
    const v = s?.infos.get(base.name);
    if (!v) return;
    const problems = this.problemsSince(start);
    v.assignments.push({ span: { start: n.start, end: n.end }, target: oneLine(this.src(n.left)), problems });
    if (problems.length || !v.value) return;
    const path = fieldPath(target);
    v.value = path ? withElement(v.value, path, shapeOf(n.right, this.shapeEnv(scope))) : { kind: v.value.kind, span: v.value.span };
  }

  // -------------------------------------------------------------------------
  // Name resolution
  // -------------------------------------------------------------------------

  /** Top-level `Name <- <type expression>` are known everywhere (functions run later; other files use them too). */
  private hoist(): void {
    for (const stmt of this.program.body) {
      if (stmt.kind === 'binary' && (stmt.op === '<-' || stmt.op === '=') && stmt.left.kind === 'ident') {
        this.hoisted.set(stmt.left.name, stmt);
      }
    }
  }

  private hoistedType(name: string): SType | undefined {
    if (this.hoistedTypes.has(name)) return this.hoistedTypes.get(name) ?? undefined;
    const stmt = this.hoisted.get(name);
    if (!stmt || this.evaluating.has(name)) return undefined;
    this.evaluating.add(name);
    try {
      const rhs = unparen(stmt.right);
      if (rhs.kind === 'function') return undefined;
      const t = new TypeEvaluator(this.host(this.fileScope, ROOT_CONTEXT, false)).evaluate(rhs, false);
      const labelled = t ? this.label(t, name, stmt.left) : undefined;
      this.hoistedTypes.set(name, labelled ?? null);
      return labelled;
    } finally {
      this.evaluating.delete(name);
    }
  }

  private label(t: SType, name: string, at: Span): SType {
    if (t.k === 'unknown') return t;
    return { ...t, meta: { ...t.meta, label: name, definedIn: { file: this.opts.file, span: { start: at.start, end: at.end } } } };
  }

  private lookup(name: string, scope: Scope): Binding | undefined {
    const b = scope.lookup(name);
    if (b) return b;
    const t = this.hoistedType(name);
    if (t) {
      const stmt = this.hoisted.get(name)!;
      return { kind: 'type', name, span: { start: stmt.left.start, end: stmt.left.end }, type: t, file: this.opts.file };
    }
    return this.opts.workspace?.resolve(name);
  }

  private resolution(b: Binding | undefined): Resolution {
    if (!b) return undefined;
    switch (b.kind) {
      case 'type':
        return { kind: 'type', type: b.type };
      case 'factory':
        return { kind: 'factory', instantiate: b.instantiate };
      case 'typedVar':
        return { kind: 'typedVar', type: b.type };
      default:
        return { kind: 'value' };
    }
  }

  private typeNames(scope: Scope): string[] {
    const names = new Set<string>(BUILTIN_TYPES);
    for (let s: Scope | undefined = scope; s; s = s.parent) for (const [n, b] of s.vars) if (b.kind === 'type' || b.kind === 'factory') names.add(n);
    for (const n of this.hoisted.keys()) if (this.hoistedType(n)) names.add(n);
    for (const n of this.opts.workspace?.typeNames() ?? []) names.add(n);
    return [...names];
  }

  private shapeEnv(scope: Scope): ShapeEnv {
    return {
      variable: (name, span) => {
        const b = this.lookup(name, scope);
        if (!b) return undefined;
        if (b.kind === 'typedVar' || (b.kind === 'param' && b.type)) return shapeFromType(b.type!, span);
        if (b.kind === 'value') {
          // Only trust values assigned unconditionally in this very scope.
          const own = scope.vars.get(name) === b && !scope.unsettled.has(name);
          return own ? b.shape : undefined;
        }
        if (b.kind === 'function') return shapeOf(b.fn, this.shapeEnv(scope));
        if (b.kind === 'typedFn') return { kind: 'function', span, formals: b.sig.params.map((p) => p.name), hasDots: b.sig.hasDots };
        return undefined;
      },
      returnType: (name) => {
        const b = this.lookup(name, scope);
        if (b?.kind === 'typedFn') return b.sig.ret;
        if (b?.kind === 'typedVar') {
          const c = core(b.type);
          if (c.k === 'functionOf') return c.ret;
        }
        return undefined;
      },
      brandOf: (typeNode) => {
        const t = new TypeEvaluator(this.host(scope, ROOT_CONTEXT, false)).evaluate(typeNode, false);
        return t?.k === 'brand' ? t.brand : undefined;
      },
    };
  }

  /** Evaluation host: resolves names in `scope`; with `emit`, records tokens/refs/diagnostics. */
  private host(scope: Scope, ctx: Context, emit: boolean): EvalHost {
    return {
      resolve: (name) => this.resolution(this.lookup(name, scope)),
      typeNames: () => this.typeNames(scope),
      shapes: this.shapeEnv(scope),
      onTypeRef: emit
        ? (span, name, type, builtinOrConstructor) => {
            if (builtinOrConstructor) {
              this.token(span, 'sicherType', 'defaultLibrary');
              this.refs.push({ span, kind: 'builtin', name, type });
            } else {
              this.token(span, 'sicherType');
              const b = this.lookup(name, scope);
              if (b) this.refs.push({ span, kind: 'binding', binding: b, decl: false });
            }
          }
        : undefined,
      report: emit
        ? (span, code, severity, message, fix) =>
            this.report(ctx, span, code as DiagnosticCode, severity, message, fix ? [{ title: fix.title, edits: [{ span: fix.span, text: fix.text }], preferred: true }] : [])
        : undefined,
    };
  }

  private evalType(node: Node, scope: Scope, ctx: Context, typePosition = true): SType | undefined {
    const t = new TypeEvaluator(this.host(scope, ctx, true)).evaluate(node, typePosition);
    // Function literals inside type expressions (Refine predicates, Check rules) are code too.
    walk(node, (n) => {
      if (n.kind === 'function') {
        this.visitFunction(n, scope, ctx, undefined, undefined);
        return false;
      }
      return true;
    });
    return t;
  }

  // -------------------------------------------------------------------------
  // Walking
  // -------------------------------------------------------------------------

  private visitStatements(stmts: Node[], scope: Scope, ctx: Context): void {
    for (const s of stmts) {
      this.visit(s, scope, ctx, true);
      // options(sicher.mode = "off") / withr::local_options(...): later statements are not checked.
      if (setsModeOff(s)) ctx = { ...ctx, expectingError: true };
    }
  }

  private visit(node: Node, scope: Scope, ctx: Context, statement = false): void {
    switch (node.kind) {
      case 'binary':
        return this.visitBinary(node, scope, ctx, statement);
      case 'call':
        return this.visitCall(node, scope, ctx);
      case 'ident':
        this.checkHasValue(node, node.name, scope, ctx);
        return this.visitIdent(node, scope);
      case 'dollar':
        return this.visitDollar(node, scope, ctx);
      case 'function':
        return this.visitFunction(node, scope, ctx, undefined, undefined);
      case 'block':
        return this.visitStatements(node.body, scope, ctx);
      case 'paren':
        return this.visit(node.expr, scope, ctx);
      case 'if': {
        this.visit(node.cond, scope, ctx);
        const inner = { ...ctx, conditional: true };
        this.visit(node.then, scope, inner, true);
        if (node.else) this.visit(node.else, scope, inner, true);
        return;
      }
      case 'for': {
        this.visit(node.seq, scope, ctx);
        if (node.variable) scope.vars.set(node.variable, { kind: 'loopVar', name: node.variable, span: node.variableSpan });
        this.visit(node.body, scope, { ...ctx, conditional: true }, true);
        return;
      }
      case 'while':
        this.visit(node.cond, scope, ctx);
        this.visit(node.body, scope, { ...ctx, conditional: true }, true);
        return;
      case 'repeat':
        this.visit(node.body, scope, { ...ctx, conditional: true }, true);
        return;
      case 'index':
        this.visit(node.obj, scope, ctx);
        for (const a of node.args) if (a.value) this.visit(a.value, scope, ctx);
        return;
      case 'unary':
        return this.visit(node.operand, scope, ctx);
      case 'formula':
        // Formulas are not evaluated: their names are not variable references.
        return;
      default:
        return;
    }
  }

  private visitIdent(n: NodeOf<'ident'>, scope: Scope): void {
    const b = this.lookup(n.name, scope);
    if (!b) {
      if (isBuiltinName(n.name)) {
        this.token(n, 'sicherType', 'defaultLibrary');
        this.refs.push({ span: n, kind: 'builtin', name: n.name });
      }
      return;
    }
    this.useToken(n, b, false);
    if (b.kind !== 'value' && b.kind !== 'loopVar' && b.kind !== 'function') this.refs.push({ span: n, kind: 'binding', binding: b, decl: false });
  }

  private useToken(span: Span, b: Binding, decl: boolean): void {
    const d: TokenModifier[] = decl ? ['declaration'] : [];
    switch (b.kind) {
      case 'typedVar':
        this.token(span, 'variable', 'typed', ...(b.readonly ? (['readonly'] as const) : []), ...d);
        break;
      case 'param':
        if (b.type) this.token(span, 'parameter', 'typed', ...d);
        break;
      case 'typedFn':
        this.token(span, 'function', 'typed', ...d);
        break;
      case 'type':
      case 'factory':
        this.token(span, 'sicherType', ...d);
        break;
      default:
        break;
    }
  }

  // -------------------------------------------------------------------------
  // Binary operators: assignments and annotations
  // -------------------------------------------------------------------------

  private visitBinary(n: NodeOf<'binary'>, scope: Scope, ctx: Context, statement: boolean): void {
    if (n.op === '%<-%') return this.visitDeclaration(n, scope, ctx);
    if (n.op === '%:%') {
      return this.visitBareDeclaration(n, scope, ctx, statement);
    }
    if ((n.op === '|' || n.op === '&') && this.visitUnparenthesizedType(n, scope, ctx)) return;
    if (ASSIGN_OPS.has(n.op)) return this.visitAssignment(n, scope, ctx);
    this.visit(n.left, scope, ctx);
    this.visit(n.right, scope, ctx);
  }

  /** `name %:% Type %<-% value` */
  private visitDeclaration(n: NodeOf<'binary'>, scope: Scope, ctx: Context): void {
    const start = this.diagnostics.length;
    this.token(n.opSpan, 'sicherOperator');
    const ann = unparen(n.left);
    if (ann.kind !== 'binary' || ann.op !== '%:%') {
      // x %<-% value without a type
      this.visit(n.right, scope, ctx);
      const shape = shapeOf(n.right, this.shapeEnv(scope));
      const inferred = inferType(shape, this.opts.strictInference);
      const fixes: Fix[] = inferred
        ? [{ title: `Annotate with ${inferred.label}`, edits: [{ span: { start: n.left.end, end: n.left.end }, text: ` %:% ${inferred.code}` }], preferred: true }]
        : [];
      this.report(ctx, n.left, 'missing-annotation', 'error', `%<-% needs a typed annotation on its left: ${this.src(n.left)} %:% Type %<-% value`, fixes);
      return;
    }
    this.token(ann.opSpan, 'sicherOperator');
    const target = unparen(ann.left);
    const type = this.evalType(ann.right, scope, ctx) ?? UNKNOWN;
    this.visit(n.right, scope, ctx);

    const name = target.kind === 'ident' ? target.name : target.kind === 'str' ? target.value : undefined;
    if (!name) {
      this.visit(target, scope, ctx);
      return;
    }
    const shape = shapeOf(n.right, this.shapeEnv(scope));
    this.reportIssues(ctx, checkValue(shape, type, name));

    // FunctionOf(): the function is wrapped with typed_function(); check its signature like one.
    this.declareVariable(name, target, n, type, undefined, scope, start, shape);
  }

  /** `name %:% Type` on its own: later `name <- value` assignments are checked. */
  private visitBareDeclaration(n: NodeOf<'binary'>, scope: Scope, ctx: Context, statement: boolean): void {
    const start = this.diagnostics.length;
    this.token(n.opSpan, 'sicherOperator');
    const type = this.evalType(n.right, scope, ctx) ?? UNKNOWN;
    const target = unparen(n.left);
    if (target.kind !== 'ident') {
      this.visit(target, scope, ctx);
      // Other packages have a %:% too: foreach(...) %:% foreach(...) %do% ...
      if (statement && target.kind !== 'call') {
        this.report(ctx, n.left, 'annotation-target', 'error', `%:% expects a variable name on its left, e.g. x %:% Integer; got ${this.src(n.left)}`);
      }
      return;
    }
    // Expected to fail, or sicher.mode is "off": nothing is declared.
    if (ctx.expectingError) return;

    const name = target.name;
    const existing = scope.vars.get(name);
    const readonly = type.k === 'readonly';
    let unset: 'yes' | 'maybe' | undefined;
    if (!existing) unset = ctx.conditional ? 'maybe' : 'yes';
    else if (existing.kind === 'typedVar') {
      // Declaring a readonly variable again allows one new assignment.
      unset = existing.unset ?? (existing.readonly && readonly ? 'maybe' : undefined);
    } else if (scope.unsettled.has(name)) unset = 'maybe';

    // An existing value is checked and kept.
    if (existing && !unset) this.reportIssues(ctx, checkValue(shapeOf(target, this.shapeEnv(scope)), type, name));
    this.declareVariable(name, target, n, type, unset, scope, start);
  }

  private declareVariable(name: string, target: Span, n: Span, type: SType, unset: 'yes' | 'maybe' | undefined, scope: Scope, start: number, value?: Shape): void {
    const readonly = type.k === 'readonly';
    const binding: Binding = { kind: 'typedVar', name, span: { start: target.start, end: target.end }, type, readonly, unset, file: this.opts.file };
    const v = this.varInfo(scope, name, target, 'typed');
    if (v) {
      v.span = { start: target.start, end: target.end };
      v.type = type;
      v.binding = binding;
      v.addType = undefined;
      this.recordAssignment(v, n, name, start, value);
    }
    scope.vars.set(name, binding);
    scope.unsettled.delete(name);
    this.coverage.typedVariables++;
    this.useToken(target, binding, true);
    this.refs.push({ span: target, kind: 'binding', binding, decl: true });
    if (scope.kind === 'file') {
      this.symbols.push({
        name,
        kind: readonly ? 'readonlyVar' : 'typedVar',
        detail: typeName(type),
        span: { start: n.start, end: n.end },
        nameSpan: { start: target.start, end: target.end },
      });
    }
  }

  /** `x %:% A | B` means `(x %:% A) | B`, which is an error: the union needs parentheses. */
  private visitUnparenthesizedType(n: NodeOf<'binary'>, scope: Scope, ctx: Context): boolean {
    let left: Node = n.left;
    while (left.kind === 'binary' && (left.op === '|' || left.op === '&')) left = left.left;
    if (left.kind !== 'binary' || left.op !== '%:%' || left.left.kind !== 'ident') return false;
    // In `x %:% A | B %<-% value` the type ends before %<-%.
    const last = n.right.kind === 'binary' && n.right.op === '%<-%' ? n.right : undefined;
    const type: Span = { start: left.right.start, end: last ? last.left.end : n.right.end };
    this.token(left.opSpan, 'sicherOperator');
    this.evalType(left.right, scope, ctx);
    if (last) {
      this.token(last.opSpan, 'sicherOperator');
      this.evalType(last.left, scope, ctx);
      this.visit(last.right, scope, ctx);
    } else this.evalType(n.right, scope, ctx);
    this.report(ctx, type, 'annotation-parens', 'error', `Put the type in parentheses: ${left.left.name} %:% (${this.src(type)})`, [
      {
        title: 'Add parentheses',
        edits: [
          { span: { start: type.start, end: type.start }, text: '(' },
          { span: { start: type.end, end: type.end }, text: ')' },
        ],
        preferred: true,
      },
    ]);
    return true;
  }

  /** Reading a variable declared with a bare `x %:% Type` before its first assignment is an error in sicher. */
  private checkHasValue(span: Span, name: string, scope: Scope, ctx: Context): void {
    const b = scope.vars.get(name);
    if (b?.kind !== 'typedVar' || b.unset !== 'yes' || ctx.conditional) return;
    this.report(ctx, span, 'no-value', 'warning', `Variable '${name}' is declared (${typeName(b.type)}) but has no value yet. Assign one first, e.g. ${name} <- value.`);
  }

  private visitAssignment(n: NodeOf<'binary'>, scope: Scope, ctx: Context): void {
    const target = unparen(n.left);
    // x %:% Type <- value: precedence makes this `(x %:% Type) <- value`.
    if (target.kind === 'binary' && target.op === '%:%') {
      this.token(target.opSpan, 'sicherOperator');
      this.evalType(target.right, scope, ctx);
      this.visit(n.right, scope, ctx);
      this.report(ctx, n.opSpan, 'annotation-assign', 'error', `Use %<-% to assign to a typed annotation: '${this.src(n.left)} ${n.op} …' fails with "object '${this.src(target.left)}' not found".`, [
        { title: 'Replace with %<-%', edits: [{ span: n.opSpan, text: '%<-%' }], preferred: true },
      ]);
      return;
    }
    if (target.kind === 'ident' || target.kind === 'str') {
      const name = target.kind === 'ident' ? target.name : target.value;
      const into = n.op === '<<-' ? scope.superScope(name) : scope;
      return this.assignName(name, target, n, into, scope, ctx);
    }
    // Complex assignment: x$f <- v, x[i] <- v, names(x) <- v, ...
    const start = this.diagnostics.length;
    this.visit(n.right, scope, ctx);
    this.visitComplexAssignment(target, n, scope, ctx);
    this.recordFieldAssignment(target, n, scope, start);
  }

  private assignName(name: string, target: Span, n: NodeOf<'binary'>, into: Scope, scope: Scope, ctx: Context): void {
    const rhs = unparen(n.right);
    const existing = into.vars.get(name);
    const start = this.diagnostics.length;

    // Reassigning a typed variable: checked by sicher on every assignment.
    if (existing?.kind === 'typedVar') {
      this.visit(n.right, scope, ctx);
      this.useToken(target, existing, false);
      this.refs.push({ span: target, kind: 'binding', binding: existing, decl: false });
      if (existing.readonly && !existing.unset) {
        this.report(ctx, target, 'readonly', 'error', `Cannot reassign readonly variable '${name}'. Remove Readonly() from the type declaration if mutation is needed.`);
        this.recordAssignment(into.infos.get(name), n, name, start);
        return;
      }
      const value = shapeOf(n.right, this.shapeEnv(scope));
      this.reportIssues(ctx, checkValue(value, existing.type, name));
      // The first value of a variable declared with a bare `x %:% Type`.
      if (existing.unset) existing.unset = ctx.conditional || into !== scope ? 'maybe' : undefined;
      this.recordAssignment(into.infos.get(name), n, name, start, value);
      return;
    }

    // name <- typed_function(...)
    if (isCallTo(rhs, 'typed_function') && (!callNamespace(rhs) || callNamespace(rhs) === 'sicher')) {
      const v = this.varInfo(into, name, target, 'typedFunction');
      const fnArg = argument(rhs, 'fn', 0)?.value;
      const fnNode = fnArg && unparen(fnArg);
      if (v) {
        v.locals = [];
        v.addType = undefined;
        if (fnNode?.kind === 'function') this.functionInfo.set(fnNode, v);
      }
      const sig = this.visitTypedFunction(rhs, scope, ctx, name);
      if (v) v.signature = sig;
      this.recordAssignment(v, n, name, this.diagnostics.length);
      const binding: Binding = { kind: 'typedFn', name, span: { start: target.start, end: target.end }, sig, file: this.opts.file };
      into.vars.set(name, binding);
      this.coverage.typedFunctions++;
      this.useToken(target, binding, true);
      this.refs.push({ span: target, kind: 'binding', binding, decl: true });
      if (into.kind === 'file') {
        this.symbols.push({ name, kind: 'typedFn', detail: signatureText(sig), span: n, nameSpan: { start: target.start, end: target.end } });
      }
      return;
    }

    // name <- function(...) ...
    if (rhs.kind === 'function') {
      const factory = this.asFactory(rhs, scope);
      if (factory) {
        const v = this.varInfo(into, name, target, 'type');
        if (v) {
          v.type = undefined;
          v.params = rhs.params.map((p) => p.name);
        }
        this.recordAssignment(v, n, name, this.diagnostics.length);
        const binding: Binding = {
          kind: 'factory',
          name,
          span: { start: target.start, end: target.end },
          fn: rhs,
          instantiate: (args, depth) => this.instantiate(rhs, args, scope, depth),
          file: this.opts.file,
        };
        into.vars.set(name, binding);
        this.token(target, 'sicherType', 'declaration');
        this.refs.push({ span: target, kind: 'binding', binding, decl: true });
        if (into.kind === 'file') this.symbols.push({ name, kind: 'factory', detail: `generic type (${rhs.params.map((p) => p.name).join(', ')})`, span: n, nameSpan: { start: target.start, end: target.end } });
        this.visitFunction(rhs, scope, ctx, undefined, name);
        return;
      }
      into.vars.set(name, { kind: 'function', name, span: { start: target.start, end: target.end }, fn: rhs, file: this.opts.file });
      const v = this.varInfo(into, name, target, 'function');
      if (v) {
        v.type = undefined;
        v.locals = [];
        v.params = rhs.params.map((p) => p.name);
        this.functionInfo.set(rhs, v);
      }
      this.recordAssignment(v, n, name, this.diagnostics.length);
      this.visitFunction(rhs, scope, ctx, undefined, name);
      if (into.kind === 'file' && !existing) {
        const fix = this.suggestTypedFunction(name, target, rhs, ctx);
        if (v && fix) v.addType = fix;
      }
      return;
    }

    // name <- <type expression>
    const asType = new TypeEvaluator(this.host(scope, ctx, false)).evaluate(rhs, false);
    if (asType) {
      const type = this.label(this.evalType(rhs, scope, ctx, false) ?? asType, name, target);
      const binding: Binding = { kind: 'type', name, span: { start: target.start, end: target.end }, type, file: this.opts.file };
      into.vars.set(name, binding);
      this.hoistedTypes.set(name, type);
      const v = this.varInfo(into, name, target, 'type');
      if (v) v.type = type;
      this.recordAssignment(v, n, name, this.diagnostics.length);
      this.token(target, 'sicherType', 'declaration');
      this.refs.push({ span: target, kind: 'binding', binding, decl: true });
      if (into.kind === 'file') this.symbols.push(typeSymbol(name, type, n, target));
      return;
    }

    // A plain value.
    this.visit(n.right, scope, ctx);
    const shape = shapeOf(n.right, this.shapeEnv(scope));
    const known = existing && existing.kind !== 'loopVar';
    into.vars.set(name, { kind: 'value', name, span: { start: target.start, end: target.end }, shape, file: this.opts.file });
    if (ctx.conditional || (existing && existing.kind === 'value' && into.unsettled.has(name))) into.unsettled.add(name);
    else into.unsettled.delete(name);
    const v = this.varInfo(into, name, target, 'untyped');
    if (v) {
      v.type = undefined;
      v.binding = undefined;
      v.signature = undefined;
      v.params = undefined;
    }
    this.recordAssignment(v, n, name, start, shape);
    if (!known && n.op !== '<<-') {
      const fix = this.suggestVariableType(name, target, n, shape, into, ctx);
      if (v && fix) v.addType = fix;
    }
  }

  /** `x$field <- v`, `x[[i]] <- v`, `x[i] <- v` on typed variables. */
  private visitComplexAssignment(target: Node, n: NodeOf<'binary'>, scope: Scope, ctx: Context): void {
    // Find the variable being modified.
    let base: Node = target;
    while (base.kind === 'dollar' || base.kind === 'index' || (base.kind === 'call' && base.args[0]?.value)) {
      base = base.kind === 'call' ? base.args[0].value! : base.obj;
      base = unparen(base);
    }
    if (target.kind === 'call') {
      for (const a of target.args.slice(1)) if (a.value) this.visit(a.value, scope, ctx);
    } else if (target.kind === 'index') {
      for (const a of target.args) if (a.value) this.visit(a.value, scope, ctx);
    }
    if (base.kind !== 'ident') return;
    const b = this.lookup(base.name, scope);
    if (!b) return;
    this.useToken(base, b, false);
    if (b.kind === 'value') {
      // Modified in place: its shape is no longer known.
      const own = scope.vars.get(base.name);
      if (own === b) scope.unsettled.add(base.name);
      return;
    }
    if (b.kind !== 'typedVar' || scope.vars.get(base.name) !== b) return;
    this.refs.push({ span: base, kind: 'binding', binding: b, decl: false });
    this.checkHasValue(base, base.name, scope, ctx);
    if (b.readonly && !b.unset) {
      this.report(ctx, base, 'readonly', 'error', `Cannot reassign readonly variable '${base.name}'. Remove Readonly() from the type declaration if mutation is needed.`);
      return;
    }
    const value = shapeOf(n.right, this.shapeEnv(scope));
    // x$field <- v
    if (target.kind === 'dollar' && target.obj.kind === 'ident') {
      const obj = objectType(b.type);
      if (!obj) return;
      const field = obj.fields.find((f) => f.name === target.name);
      const path = `${base.name}$${target.name}`;
      if (!field) {
        if (obj.extra === 'error') {
          const s = didYouMean(target.name, obj.fields.map((f) => f.name));
          this.report(ctx, target.nameSpan, 'unknown-field', 'error', `Type error in '${path}': Unexpected field (valid fields: ${obj.fields.map((f) => f.name).join(', ')})${s ? `. Did you mean '${s}'?` : ''}`, s ? [{ title: `Rename to '${s}'`, edits: [{ span: target.nameSpan, text: s }], preferred: true }] : []);
        }
        return;
      }
      this.refs.push({ span: target.nameSpan, kind: 'field', owner: b.type, field: field.name, type: field.type });
      if (value.kind === 'null' && !field.optional && field.type.k !== 'default') {
        this.report(ctx, n.right, 'type-mismatch', 'error', `Type error in '${path}': Missing required field (expected ${typeName(field.type)}). Assigning NULL removes the field.`);
        return;
      }
      this.reportIssues(ctx, checkValue(value, field.type, path));
      return;
    }
    // x[[i]] <- v on ListOf(T)
    if (target.kind === 'index' && target.double && target.obj.kind === 'ident') {
      const c = core(b.type);
      if (c.k === 'listOf') this.reportIssues(ctx, checkValue(value, c.of, `${base.name}[[…]]`));
      return;
    }
    // x[i] <- v on an atomic vector: R converts the whole vector to the "higher" type.
    if (target.kind === 'index' && !target.double && target.obj.kind === 'ident') {
      const declared = shapeFromType(b.type, base);
      const dr = rank(declared.kind);
      const vr = rank(value.kind);
      if (dr !== undefined && vr !== undefined && vr > dr && !(declared.kind === 'numeric' && (value.kind === 'integer' || value.kind === 'double'))) {
        this.report(
          ctx,
          n.right,
          'type-mismatch',
          'error',
          `Type error in '${base.name}': Expected ${typeName(b.type)}, got ${valueName({ kind: value.kind, span: value.span })} (assigning a ${valueName({ kind: value.kind, span: value.span })} element converts the whole vector)`,
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Functions
  // -------------------------------------------------------------------------

  private visitFunction(fn: NodeOf<'function'>, scope: Scope, ctx: Context, paramTypes: Map<string, SType> | undefined, owner: string | undefined): void {
    const inner = new Scope(scope, 'function', owner);
    const info = this.functionInfo.get(fn);
    if (info) inner.infoList = info.locals;
    for (const p of fn.params) {
      if (p.default) this.visit(p.default, inner, ctx);
      const type = paramTypes?.get(p.name);
      const binding: Binding = { kind: 'param', name: p.name, span: p.nameSpan, type, file: this.opts.file };
      inner.vars.set(p.name, binding);
      if (p.name !== '...') {
        const pv = this.varInfo(inner, p.name, p.nameSpan, 'param');
        if (pv) pv.type = type;
      }
      if (type) {
        this.token(p.nameSpan, 'parameter', 'typed', 'declaration');
        this.refs.push({ span: p.nameSpan, kind: 'binding', binding, decl: true });
      }
    }
    const bodyCtx: Context = { expectingError: false, conditional: false };
    if (fn.body.kind === 'block') this.visitStatements(fn.body.body, inner, bodyCtx);
    else this.visit(fn.body, inner, bodyCtx, true);
  }

  /** Is this function a generic type (its result is a type built from its parameters)? */
  private asFactory(fn: NodeOf<'function'>, scope: Scope): boolean {
    if (!fn.params.length) return false;
    const result = resultExpression(fn.body);
    if (!result) return false;
    const r = unparen(result);
    if (r.kind !== 'call' && r.kind !== 'binary' && r.kind !== 'index') return false;
    const host = this.host(scope, ROOT_CONTEXT, false);
    const params = new Set(fn.params.map((p) => p.name));
    const probeHost: EvalHost = {
      ...host,
      resolve: (name, span) => (params.has(name) ? { kind: 'type', type: UNKNOWN } : host.resolve(name, span)),
    };
    const t = new TypeEvaluator(probeHost).evaluate(r, false);
    return !!t;
  }

  private instantiate(fn: NodeOf<'function'>, args: SType[], scope: Scope, depth: number): SType | undefined {
    const result = resultExpression(fn.body);
    if (!result || depth > 6) return undefined;
    const host = this.host(scope, ROOT_CONTEXT, false);
    const bound = new Map<string, SType>();
    fn.params.forEach((p, i) => bound.set(p.name, args[i] ?? UNKNOWN));
    const h: EvalHost = {
      ...host,
      resolve: (name, span) => (bound.has(name) ? { kind: 'type', type: bound.get(name)! } : host.resolve(name, span)),
    };
    return new TypeEvaluator(h, depth).evaluate(result, true);
  }

  /** typed_function(fn, params = list(...), .return = T): checks the definition, returns its signature. */
  private visitTypedFunction(call: NodeOf<'call'>, scope: Scope, ctx: Context, name: string | undefined): Signature {
    const fnArg = argument(call, 'fn', 0)?.value;
    const paramsArg = argument(call, 'params', 1)?.value;
    const retArg = argument(call, '.return', 2)?.value;
    const fnNode = fnArg ? unparen(fnArg) : undefined;
    let fn: NodeOf<'function'> | undefined;
    if (fnNode?.kind === 'function') fn = fnNode;
    else if (fnNode?.kind === 'ident') {
      const b = this.lookup(fnNode.name, scope);
      if (b?.kind === 'function') fn = b.fn;
      this.visit(fnNode, scope, ctx);
    }

    // Parameter types.
    const types = new Map<string, SType>();
    const specs: { name: string; nameSpan?: Span; value: Node }[] = [];
    const p = paramsArg ? unparen(paramsArg) : undefined;
    if (p?.kind === 'call' && callName(p) === 'list') {
      for (const a of p.args) {
        if (!a.value) continue;
        if (!a.name) {
          this.report(ctx, a, 'constructor', 'error', 'Every entry of params needs a parameter name: params = list(x = Numeric)');
          continue;
        }
        specs.push({ name: a.name, nameSpan: a.nameSpan, value: a.value });
        types.set(a.name, this.evalType(a.value, scope, ctx) ?? UNKNOWN);
      }
    } else if (p) {
      this.visit(p, scope, ctx);
    }
    const ret = retArg && !(retArg.kind === 'const' && retArg.value === 'NULL') ? (this.evalType(retArg, scope, ctx) ?? UNKNOWN) : undefined;

    const formals: Param[] = fn?.params ?? [];
    const hasDots = formals.some((f) => f.name === '...');
    if (fn) {
      const formalNames = formals.map((f) => f.name);
      if (p?.kind === 'call') this.completionSites.push({ span: { start: p.open, end: p.close }, kind: 'params', names: formalNames.filter((f) => f !== '...'), used: [...types.keys()] });
      // params naming parameters that do not exist: sicher silently never checks them.
      for (const s of specs) {
        if (formalNames.includes(s.name) || hasDots) continue;
        const sug = didYouMean(s.name, formalNames.filter((f) => !types.has(f) && f !== '...'));
        this.report(
          ctx,
          s.nameSpan ?? s.value,
          'unknown-param',
          'warning',
          `'${s.name}' is not a parameter of ${name ? `'${name}'` : 'the function'} (parameters: ${formalNames.join(', ') || 'none'}), so this type is never checked.${sug ? ` Did you mean '${sug}'?` : ''}`,
          sug && s.nameSpan ? [{ title: `Rename to '${sug}'`, edits: [{ span: s.nameSpan, text: sug }], preferred: true }] : [],
        );
      }
      // Defaults are checked when typed_function() is called.
      for (const f of formals) {
        const t = types.get(f.name);
        if (t && f.default) {
          const issues = checkValue(shapeOf(f.default, this.shapeEnv(scope)), t, `${f.name} (default)`);
          this.reportIssues(ctx, issues);
        }
      }
      // Untyped parameters.
      const untyped = formals.filter((f) => f.name !== '...' && !types.has(f.name));
      if (untyped.length && this.untyped !== 'off' && p?.kind === 'call') {
        for (const f of untyped) {
          const inferred = f.default ? inferType(shapeOf(f.default, this.shapeEnv(scope)), false) : undefined;
          const code = inferred?.code ?? 'Any';
          const insertAt = p.close;
          const sep = p.args.length ? ', ' : '';
          this.report(ctx, f.nameSpan, 'untyped-param', this.untyped as Severity, `Parameter '${f.name}'${name ? ` of '${name}'` : ''} has no type in params, so calls are not checked for it.`, [
            { title: `Add ${f.name} = ${code} to params`, edits: [{ span: { start: insertAt, end: insertAt }, text: `${sep}${f.name} = ${code}` }], preferred: true },
          ]);
        }
      }
      // Signature hints, shown where the function is written (params may be far below).
      if (fnNode?.kind === 'function') {
        for (const f of formals) {
          const t = types.get(f.name);
          if (t) this.hints.push({ kind: 'parameter', offset: f.nameSpan.end, label: `: ${shorten(shortName(t), 30)}`, tooltip: `${f.name}: ${typeName(t)}` });
        }
        if (ret) this.hints.push({ kind: 'return', offset: fn.headerEnd, label: ` → ${shorten(shortName(ret), 30)}`, tooltip: `Returns ${typeName(ret)}` });
      }
      this.visitFunction(fn, scope, ctx, types, name);
      // Literal return values.
      if (ret) this.checkReturns(fn, ret, scope, ctx);
    }
    // Other arguments (named ones we did not consume).
    for (const a of call.args) {
      if (a.value && a.value !== fnArg && a.value !== paramsArg && a.value !== retArg) this.visit(a.value, scope, ctx);
    }
    if (fnNode?.kind !== 'function' && fnNode?.kind !== 'ident' && fnArg) this.visit(fnArg, scope, ctx);
    return {
      params: formals.filter((f) => f.name !== '...').map((f) => ({ name: f.name, type: types.get(f.name), hasDefault: !!f.default })),
      ret,
      hasDots,
    };
  }

  private checkReturns(fn: NodeOf<'function'>, ret: SType, scope: Scope, ctx: Context): void {
    const env = this.shapeEnv(new Scope(scope, 'function'));
    const check = (node: Node) => this.reportIssues(ctx, checkValue(shapeOf(node, env), ret, '<return value>'));
    walk(fn.body, (n) => {
      if (n.kind === 'function') return false;
      if (n.kind === 'call' && callName(n) === 'return' && !callNamespace(n) && n.args[0]?.value) check(n.args[0].value);
      return true;
    });
    const last = resultExpression(fn.body);
    if (last && !(last.kind === 'call' && callName(last) === 'return')) {
      const l = unparen(last);
      if (l.kind === 'num' || l.kind === 'str' || l.kind === 'const' || (l.kind === 'call' && ['c', 'list', 'data.frame', 'paste', 'paste0', 'sprintf'].includes(callName(l) ?? ''))) {
        check(last);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Calls
  // -------------------------------------------------------------------------

  private visitCall(n: NodeOf<'call'>, scope: Scope, ctx: Context): void {
    const name = callName(n);
    const ns = callNamespace(n);
    const isSicher = !ns || ns === 'sicher';
    const userBinding = name && !ns ? this.lookup(name, scope) : undefined;

    // Type constructors used as values, e.g. print(Scalar(Numeric)), check_type(x, ListOf(T)).
    if (name && isSicher && TYPE_CONSTRUCTORS.has(name) && (!userBinding || userBinding.kind === 'type')) {
      this.evalType(n, scope, ctx, false);
      return;
    }
    if (name && isSicher && userBinding?.kind === 'factory') {
      this.evalType(n, scope, ctx, false);
      return;
    }

    if (name === 'typed_function' && isSicher && !userBinding) {
      this.visitTypedFunction(n, scope, ctx, undefined);
      return;
    }
    // with_options(list(sicher.mode = "off"), code): code runs unchecked.
    if ((name === 'with_options' || name === 'with_sicher_mode') && n.args.some((a) => a.value && mentionsModeOff(a.value))) {
      for (const a of n.args) if (a.value) this.visit(a.value, scope, { ...ctx, expectingError: true, conditional: true });
      return;
    }
    // untype(x): x becomes a plain variable again.
    if (name === 'untype' && isSicher && !userBinding) {
      const v = n.args[0]?.value && unparen(n.args[0].value);
      if (v?.kind === 'ident') {
        this.visitIdent(v, scope);
        for (let sc: Scope | undefined = scope; sc; sc = sc.parent) {
          if (sc.vars.get(v.name)?.kind === 'typedVar') {
            sc.vars.set(v.name, { kind: 'value', name: v.name, span: { start: v.start, end: v.end }, file: this.opts.file });
            sc.unsettled.add(v.name);
            const info = sc.infos.get(v.name);
            if (info) {
              info.kind = 'untyped';
              info.type = undefined;
              info.binding = undefined;
            }
            break;
          }
        }
      }
      return;
    }
    // test_that(), describe(), it(), local(): the code runs in its own environment.
    const ownEnv = (name === 'local' && (!ns || ns === 'base')) || ((name === 'test_that' || name === 'describe' || name === 'it') && (!ns || ns === 'testthat'));
    if (ownEnv) {
      const inner = new Scope(scope, 'local');
      for (const a of n.args) if (a.value) this.visit(a.value, inner, ctx, true);
      return;
    }
    if (name === 'match_type' && isSicher && !userBinding) return this.visitMatchType(n, scope, ctx);
    if ((name === 'check_type' || name === 'parse_as' || name === 'validate_json') && isSicher && !userBinding) {
      this.visitCheckCall(n, name, scope, ctx);
      return;
    }
    if ((name === 'is_type' || name === 'safe_parse') && isSicher && !userBinding) {
      const v = argument(n, 'value', 0)?.value;
      const t = argument(n, 'type', 1)?.value;
      if (v) this.visit(v, scope, { ...ctx, expectingError: true });
      if (t) this.evalType(t, scope, ctx);
      return;
    }

    // The function being called.
    if (n.fn.kind !== 'ident') this.visit(n.fn, scope, ctx);
    else if (userBinding) this.visitIdent(n.fn, scope);

    // Typed function calls: check arguments.
    if (userBinding && (userBinding.kind === 'typedFn' || (userBinding.kind === 'typedVar' && core(userBinding.type).k === 'functionOf'))) {
      this.checkTypedCall(n, userBinding, scope, ctx);
    }

    const errorExpected = !!name && EXPECTS_ERROR.has(name) && (!ns || ns === 'testthat' || ns === 'base' || ns === 'rlang');
    const snapshotError = (name === 'expect_snapshot' || name === 'expect_snapshot_error') && n.args.some((a) => a.name === 'error');
    const argCtx: Context = { expectingError: ctx.expectingError || errorExpected || snapshotError, conditional: true };
    // Arguments are promises in R: they may run later, several times, or not at all.
    for (const a of n.args) if (a.value) this.visit(a.value, scope, argCtx);
  }

  private visitCheckCall(n: NodeOf<'call'>, name: string, scope: Scope, ctx: Context): void {
    const valueNode = argument(n, name === 'validate_json' ? 'json' : 'value', 0)?.value;
    const typeNode = argument(n, 'type', 1)?.value;
    if (valueNode) this.visit(valueNode, scope, ctx);
    if (!typeNode) return;
    const t = this.evalType(typeNode, scope, ctx);
    if (!t || !valueNode || name === 'validate_json') return;
    const issues = checkValue(shapeOf(valueNode, this.shapeEnv(scope)), t, '');
    for (const i of issues) {
      this.report(ctx, i.span, 'always-fails', 'warning', `${name}() always fails here. ${issueMessage(i)}`);
    }
  }

  private checkTypedCall(n: NodeOf<'call'>, b: Binding, scope: Scope, ctx: Context): void {
    let params: { name: string; type?: SType }[];
    let hasDots = false;
    if (b.kind === 'typedFn') {
      params = b.sig.params;
      hasDots = b.sig.hasDots;
    } else if (b.kind === 'typedVar') {
      const f = core(b.type);
      if (f.k !== 'functionOf') return;
      params = f.params;
    } else return;
    const env = this.shapeEnv(scope);
    const remaining = params.filter((p) => !n.args.some((a) => a.name === p.name));
    let pos = 0;
    for (const a of n.args) {
      if (!a.value) continue;
      let param: { name: string; type?: SType } | undefined;
      if (a.name !== undefined) param = params.find((p) => p.name === a.name);
      else if (!hasDots || pos < remaining.length) param = remaining[pos++];
      if (!param?.type) continue;
      this.reportIssues(ctx, checkValue(shapeOf(a.value, env), param.type, param.name));
    }
  }

  private visitMatchType(n: NodeOf<'call'>, scope: Scope, ctx: Context): void {
    const typeNode = argument(n, 'type', 0)?.value;
    for (const a of n.args) if (a.value && a.value !== typeNode) this.visit(a.value, scope, ctx);
    if (!typeNode) return;
    const t = this.evalType(typeNode, scope, ctx);
    if (!t) return;
    const cases = matchCases(t);
    if (!cases) return;
    const handlers = n.args.filter((a) => a.name !== undefined && a.name !== 'type' && a.name !== '.default');
    const handled = handlers.map((h) => h.name!);
    this.completionSites.push({ span: { start: n.open, end: n.close }, kind: 'cases', names: cases, used: handled });
    const hasDefault = n.args.some((a) => a.name === '.default');
    const extra = handlers.filter((h) => !cases.includes(h.name!));
    if (extra.length) {
      for (const h of extra) {
        const sug = didYouMean(h.name!, cases.filter((c) => !handled.includes(c)));
        this.report(
          ctx,
          h.nameSpan ?? h,
          'unknown-case',
          'error',
          `match_type() has handlers for cases that ${typeName(t)} does not have: '${h.name}'. Its cases are ${cases.map((c) => `'${c}'`).join(', ')}`,
          sug && h.nameSpan ? [{ title: `Rename to '${sug}'`, edits: [{ span: h.nameSpan, text: needsBackticks(sug) ? `\`${sug}\`` : sug }], preferred: true }] : [],
        );
      }
    }
    const missing = cases.filter((c) => !handled.includes(c));
    if (missing.length && !hasDefault) {
      const indent = this.lineIndent(n.start) + '  ';
      const lastArg = n.args[n.args.length - 1];
      const multiline = this.lineOf(n.open) !== this.lineOf(n.close);
      const sep = multiline ? `,\n${indent}` : ', ';
      const stubs = missing.map((c) => `${needsBackticks(c) ? `\`${c}\`` : c} = function(x) {\n${indent}  stop("not implemented")\n${indent}}`);
      const at = lastArg ? lastArg.end : n.close;
      this.report(
        ctx,
        n.fn,
        'not-exhaustive',
        'error',
        `match_type() is not exhaustive: no handler for ${missing.map((c) => `'${c}'`).join(', ')}. Add a handler for each case or a .default handler`,
        [
          { title: `Add handler${missing.length > 1 ? 's' : ''} for ${missing.map((c) => `'${c}'`).join(', ')}`, edits: [{ span: { start: at, end: at }, text: (lastArg ? sep : '') + stubs.join(sep) }], preferred: true },
          { title: 'Add a .default handler', edits: [{ span: { start: at, end: at }, text: `${lastArg ? sep : ''}.default = function(x) {\n${indent}  stop("unhandled case")\n${indent}}` }] },
        ],
      );
    }
  }

  private visitDollar(n: NodeOf<'dollar'>, scope: Scope, ctx: Context): void {
    this.visit(n.obj, scope, ctx);
    if (n.op !== '$' || !n.name) return;
    const obj = unparen(n.obj);
    if (obj.kind !== 'ident') return;
    const b = this.lookup(obj.name, scope);
    const type = b?.kind === 'typedVar' ? b.type : b?.kind === 'param' ? b.type : undefined;
    if (!type) return;
    const o = objectType(type);
    if (!o) return;
    const field = o.fields.find((f) => f.name === n.name);
    if (field) {
      this.refs.push({ span: n.nameSpan, kind: 'field', owner: type, field: field.name, type: field.type });
      return;
    }
    if (o.extra === 'allow') return;
    const names = o.fields.map((f) => f.name);
    const s = didYouMean(n.name, names);
    this.report(
      ctx,
      n.nameSpan,
      'unknown-field',
      'warning',
      `'${n.name}' is not a field of ${type.meta?.label ?? typeName(type)} (fields: ${names.join(', ')}): ${obj.name}$${n.name} is always NULL.${s ? ` Did you mean '${s}'?` : ''}`,
      s ? [{ title: `Change to '${s}'`, edits: [{ span: n.nameSpan, text: s }], preferred: true }] : [],
    );
  }

  // -------------------------------------------------------------------------
  // Suggestions for untyped code
  // -------------------------------------------------------------------------

  private suggestVariableType(name: string, target: Span, n: NodeOf<'binary'>, shape: Shape, scope: Scope, ctx: Context): Fix | undefined {
    if (name.startsWith('.') || ctx.expectingError || n.op === '->' || this.src(n.opSpan) === '->') return;
    const inferred = inferType(shape, this.opts.strictInference);
    const countable = !ctx.conditional;
    if (countable) this.coverage.untypedVariables++;
    if (!inferred || ctx.conditional) return;
    const edit: Edit = { span: n.opSpan, text: `%:% ${inferred.code} %<-%` };
    const between = this.text.slice(target.end, n.opSpan.start);
    const edits: Edit[] = [{ span: { start: target.end, end: n.opSpan.end }, text: `${between}${edit.text}` }];
    // Locals inside functions are only hinted (faint dots), unless the file is strict.
    const severity: Severity = scope.kind === 'function' && this.mode !== 'strict' ? 'hint' : (this.untyped as Severity);
    const fix: Fix = { title: `Annotate '${name}' as ${inferred.label.length > 40 ? inferred.label.slice(0, 40) + '…' : inferred.label}`, edits, preferred: true };
    if (this.untyped !== 'off') {
      this.report(ctx, target, 'untyped-variable', severity, `'${name}' has no type. Declare it with sicher: ${name} %:% ${inferred.label.length > 50 ? inferred.code.slice(0, 50) + '…' : inferred.code} %<-% …`, [fix]);
    }
    this.hints.push({
      kind: 'inferred',
      offset: target.end,
      label: `: ${inferred.label.length > 30 ? inferred.label.slice(0, 29) + '…' : inferred.label}`,
      tooltip: `Inferred sicher type: ${inferred.code}\n\nDouble-click to declare ${name} %:% ${inferred.code} %<-% …`,
      edits,
    });
    return fix;
  }

  private suggestTypedFunction(name: string, target: Span, fn: NodeOf<'function'>, ctx: Context): Fix | undefined {
    if (name.startsWith('.') || S3_GENERICS.test(name) || ctx.conditional) return;
    this.coverage.untypedFunctions++;
    const env = this.shapeEnv(this.fileScope);
    const params = fn.params
      .filter((p) => p.name !== '...')
      .map((p) => {
        const inferred = p.default ? inferType(shapeOf(p.default, env), false) : undefined;
        return `${needsBackticks(p.name) ? `\`${p.name}\`` : p.name} = ${inferred?.code ?? 'Any'}`;
      });
    const indent = this.lineIndent(target.start);
    const fnText = this.src(fn).replace(/\n/g, `\n  `);
    const replacement = `typed_function(\n${indent}  ${fnText},\n${indent}  params = list(${params.join(', ')})\n${indent})`;
    const fix: Fix = { title: `Convert '${name}' to typed_function()`, edits: [{ span: { start: fn.start, end: fn.end }, text: replacement }], preferred: true };
    if (this.untyped !== 'off') {
      this.report(
        ctx,
        target,
        'untyped-function',
        this.untyped as Severity,
        `Function '${name}' is not typed: its arguments are not checked. Wrap it with typed_function(fn, params = list(...), .return = Type).`,
        [fix],
      );
    }
    return fix;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ');
}

/** `x$a$b`, `x[["a"]]` → ['a', 'b']; undefined for other targets. */
function fieldPath(target: Node): string[] | undefined {
  const names: string[] = [];
  let t: Node = target;
  for (;;) {
    if (t.kind === 'dollar' && t.op === '$' && t.name) {
      names.unshift(t.name);
      t = unparen(t.obj);
    } else if (t.kind === 'index' && t.double && t.args.length === 1 && t.args[0].value?.kind === 'str') {
      names.unshift(t.args[0].value.value);
      t = unparen(t.obj);
    } else return t.kind === 'ident' ? names : undefined;
  }
}

/** The shape of a list after `x$path <- value`. */
function withElement(shape: Shape, path: string[], value: Shape): Shape {
  if (!path.length) return value;
  if ((shape.kind !== 'list' && shape.kind !== 'data.frame') || !shape.elements) return { kind: shape.kind, span: shape.span };
  const [head, ...rest] = path;
  const elements = [...shape.elements];
  const i = elements.findIndex((e) => e.name === head);
  if (!rest.length && value.kind === 'null' && shape.kind === 'list') {
    if (i >= 0) elements.splice(i, 1);
  } else if (i >= 0) {
    elements[i] = { ...elements[i], shape: withElement(elements[i].shape, rest, value) };
  } else if (!rest.length) {
    elements.push({ name: head, shape: value });
  } else return { kind: shape.kind, span: shape.span };
  return { ...shape, elements, length: shape.kind === 'list' ? elements.length : shape.length };
}

function mentionsModeOff(n: Node): boolean {
  let found = false;
  walk(n, (x) => {
    if (found) return false;
    if (x.kind === 'call') {
      for (const a of x.args) {
        if ((a.name === 'sicher.mode' || a.name === 'mode') && a.value?.kind === 'str' && a.value.value === 'off') found = true;
      }
    }
    return true;
  });
  return found;
}

/** `options(sicher.mode = "off")`, `withr::local_options(sicher.mode = "off")`, `old <- options(...)`. */
function setsModeOff(stmt: Node): boolean {
  let s = unparen(stmt);
  if (s.kind === 'binary' && ASSIGN_OPS.has(s.op)) s = unparen(s.right);
  if (s.kind !== 'call') return false;
  const name = callName(s);
  return (name === 'options' || name === 'local_options' || name === 'local_sicher_mode') && mentionsModeOff(s);
}

function shorten(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

function needsBackticks(name: string): boolean {
  return !/^[A-Za-z.][A-Za-z0-9._]*$/.test(name) || /^\.[0-9]/.test(name);
}

export function signatureText(sig: Signature, name = 'function'): string {
  const params = sig.params.map((p) => `${p.name}${p.hasDefault ? '?' : ''}: ${p.type ? (p.type.meta?.label ?? typeName(p.type)) : 'any'}`);
  if (sig.hasDots) params.push('...');
  return `${name}(${params.join(', ')}) => ${sig.ret ? (sig.ret.meta?.label ?? typeName(sig.ret)) : 'any'}`;
}

function typeSymbol(name: string, type: SType, stmt: Span, target: Span): SymbolInfo {
  const o = objectType(type);
  return {
    name,
    kind: 'type',
    detail: o ? (o.frame ? 'data frame type' : 'list type') : typeName(type),
    span: { start: stmt.start, end: stmt.end },
    nameSpan: { start: target.start, end: target.end },
    children: o?.fields.map((f) => ({ name: f.name, detail: `${f.optional ? 'optional ' : ''}${typeName(f.type)}`, span: f.span ?? target })),
  };
}

export { CATALOG_BY_NAME, isAtomicKind, litOf };
