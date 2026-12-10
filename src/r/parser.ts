/**
 * An error-tolerant parser for R, producing the tree in ./ast.ts.
 *
 * It is a Pratt (precedence-climbing) parser using R's operator precedence
 * from ?Syntax. Newlines end an expression at the top level and inside `{}`,
 * but not inside `()` or `[]`, nor after an operator that still needs its
 * right-hand side. Syntax errors are recorded and parsing goes on, so code
 * that is being typed still yields a useful tree.
 */
import { Arg, ConstantName, Node, Param, Program, Span, SyntaxError } from './ast';
import { lex, Token } from './lexer';

interface BinaryOp {
  lbp: number;
  right: boolean;
}

// Binding powers: higher binds tighter. Mirrors ?Syntax.
const BINARY: Record<string, BinaryOp> = {
  '?': { lbp: 1, right: false },
  '=': { lbp: 3, right: true },
  '<-': { lbp: 5, right: true },
  '<<-': { lbp: 5, right: true },
  ':=': { lbp: 5, right: true },
  '->': { lbp: 7, right: false },
  '->>': { lbp: 7, right: false },
  '~': { lbp: 9, right: false },
  '||': { lbp: 11, right: false },
  '|': { lbp: 11, right: false },
  '&&': { lbp: 13, right: false },
  '&': { lbp: 13, right: false },
  '==': { lbp: 17, right: false },
  '!=': { lbp: 17, right: false },
  '<': { lbp: 17, right: false },
  '>': { lbp: 17, right: false },
  '<=': { lbp: 17, right: false },
  '>=': { lbp: 17, right: false },
  '+': { lbp: 19, right: false },
  '-': { lbp: 19, right: false },
  '*': { lbp: 21, right: false },
  '/': { lbp: 21, right: false },
  '|>': { lbp: 23, right: false },
  ':': { lbp: 25, right: false },
  '^': { lbp: 29, right: true },
  '**': { lbp: 29, right: true },
};
const SPECIAL_LBP = 23; // %any%
const NOT_OPERAND_BP = 15; // !x == y is !(x == y)
const UNARY_MINUS_OPERAND_BP = 27; // -1:3 is (-1):3, -2^2 is -(2^2)
const TILDE_OPERAND_BP = 10;
const POSTFIX_BP = 31;
const LOWEST = 0;

const CONSTANTS = new Set<string>(['TRUE', 'FALSE', 'NULL', 'NA', 'NA_integer_', 'NA_real_', 'NA_character_', 'Inf', 'NaN']);

export function parse(text: string): Program {
  return new Parser(text).parseProgram();
}

class Parser {
  private readonly tokens: Token[];
  private readonly comments: Program['comments'];
  private pos = 0;
  /** Stack of "newlines are insignificant here" flags. */
  private readonly nlStack: boolean[] = [false];
  private readonly errors: SyntaxError[] = [];

  constructor(text: string) {
    const r = lex(text);
    this.tokens = r.tokens;
    this.comments = r.comments;
  }

  // -------------------------------------------------------------------------
  // Token access
  // -------------------------------------------------------------------------

  private get ignoreNewlines(): boolean {
    return this.nlStack[this.nlStack.length - 1];
  }

  private skipNewlines(): void {
    while (this.tokens[this.pos].type === 'newline') this.pos++;
  }

  /** Next significant token (skipping newlines where they do not matter). */
  private peek(): Token {
    if (this.ignoreNewlines) this.skipNewlines();
    return this.tokens[this.pos];
  }

  private next(): Token {
    const t = this.peek();
    if (t.type !== 'eof') this.pos++;
    return t;
  }

  private is(value: string, type?: Token['type']): boolean {
    const t = this.peek();
    return t.value === value && (type === undefined || t.type === type) && t.type !== 'str' && t.type !== 'ident';
  }

  private expect(value: string): Token | undefined {
    if (this.is(value)) return this.next();
    const t = this.peek();
    this.error(t, `Expected '${value}'${t.type === 'eof' ? ' before the end of the file' : ` but found '${t.value || t.type}'`}`);
    return undefined;
  }

  private error(span: Span, message: string): void {
    // One error per position is enough.
    if (this.errors.some((e) => e.start === span.start)) return;
    this.errors.push({ start: span.start, end: Math.max(span.end, span.start + 1), message });
  }

  private withNewlines<T>(ignore: boolean, f: () => T): T {
    this.nlStack.push(ignore);
    try {
      return f();
    } finally {
      this.nlStack.pop();
    }
  }

  private get lastEnd(): number {
    for (let p = this.pos - 1; p >= 0; p--) {
      if (this.tokens[p].type !== 'newline') return this.tokens[p].end;
    }
    return 0;
  }

  // -------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------

  parseProgram(): Program {
    const body = this.parseStatements(undefined);
    return { body, comments: this.comments, errors: this.errors };
  }

  /** Statements up to `closer` ('}' or end of file). */
  private parseStatements(closer: '}' | undefined): Node[] {
    const body: Node[] = [];
    this.withNewlines(false, () => {
      for (;;) {
        this.skipSeparators();
        const t = this.peek();
        if (t.type === 'eof') break;
        if (closer && t.value === closer && t.type === 'punct') break;
        if (t.type === 'punct' && (t.value === ')' || t.value === ']' || t.value === '}')) {
          // A stray closing bracket: report it and move on.
          this.error(t, `Unexpected '${t.value}'`);
          this.pos++;
          continue;
        }
        const before = this.pos;
        const stmt = this.parseExpr(LOWEST);
        body.push(stmt);
        const after = this.peek();
        if (after.type !== 'newline' && after.type !== 'eof' && !(after.type === 'punct' && (after.value === ';' || after.value === closer))) {
          this.error(after, `Unexpected '${after.value || after.type}'`);
          this.skipToStatementEnd(closer);
        }
        if (this.pos === before) this.pos++; // never loop without progress
      }
    });
    return body;
  }

  private skipSeparators(): void {
    for (;;) {
      const t = this.tokens[this.pos];
      if (t.type === 'newline' || (t.type === 'punct' && t.value === ';')) this.pos++;
      else break;
    }
  }

  private skipToStatementEnd(closer: '}' | undefined): void {
    let depth = 0;
    for (;;) {
      const t = this.tokens[this.pos];
      if (t.type === 'eof') return;
      if (depth === 0 && (t.type === 'newline' || t.value === ';')) return;
      if (t.type === 'punct') {
        if (t.value === '(' || t.value === '[' || t.value === '{') depth++;
        else if (t.value === ')' || t.value === ']' || t.value === '}') {
          if (depth === 0) {
            if (t.value === closer) return;
          } else depth--;
        }
      }
      this.pos++;
    }
  }

  // -------------------------------------------------------------------------
  // Expressions
  // -------------------------------------------------------------------------

  private parseExpr(minBp: number): Node {
    let left = this.parsePrefix();
    for (;;) {
      const t = this.peek();
      if (t.type === 'punct') {
        if ((t.value === '(' || t.value === '[') && POSTFIX_BP >= minBp) {
          left = t.value === '(' ? this.parseCall(left) : this.parseIndex(left);
          continue;
        }
        break;
      }
      if (t.type !== 'op') break;
      if ((t.value === '$' || t.value === '@') && POSTFIX_BP >= minBp) {
        left = this.parseDollar(left);
        continue;
      }
      const op = t.value.startsWith('%') ? { lbp: SPECIAL_LBP, right: false } : BINARY[t.value];
      if (!op || op.lbp < minBp) break;
      this.next();
      const opSpan = { start: t.start, end: t.end };
      // An operator at the end of a line continues on the next one.
      this.skipNewlines();
      const right = this.parseOperand(op.right ? op.lbp : op.lbp + 1, opSpan);
      if (t.value === '~') {
        left = { kind: 'formula', lhs: left, rhs: right, start: left.start, end: right.end };
      } else if (t.value === '->' || t.value === '->>') {
        // x -> y is y <- x
        left = { kind: 'binary', op: t.value === '->' ? '<-' : '<<-', left: right, right: left, opSpan, start: left.start, end: right.end };
      } else {
        left = { kind: 'binary', op: t.value === '**' ? '^' : t.value, left, right, opSpan, start: left.start, end: right.end };
      }
    }
    return left;
  }

  /** Right-hand side of an operator; an error node when it is missing (e.g. while typing). */
  private parseOperand(minBp: number, after: Span): Node {
    const t = this.peek();
    if (t.type === 'eof' || t.type === 'newline' || (t.type === 'punct' && /^[)\]},;]$/.test(t.value))) {
      this.error({ start: after.start, end: after.end }, 'Missing expression after operator');
      return { kind: 'error', start: after.end, end: after.end };
    }
    return this.parseExpr(minBp);
  }

  private parsePrefix(): Node {
    const t = this.peek();
    switch (t.type) {
      case 'num':
        this.next();
        return this.number(t);
      case 'str':
        this.next();
        if (t.unterminated) this.error(t, 'Unterminated string');
        return { kind: 'str', value: t.value, start: t.start, end: t.end };
      case 'ident':
        this.next();
        return this.identOrNamespace(t);
      case 'keyword':
        return this.parseKeyword(t);
      case 'punct':
        if (t.value === '(') return this.parseParen();
        if (t.value === '{') return this.parseBlock();
        break;
      case 'op':
        return this.parseUnary(t);
      default:
        break;
    }
    // Something that cannot start an expression.
    this.error(t, t.type === 'eof' ? 'Unexpected end of file' : `Unexpected '${t.value}'`);
    if (t.type !== 'eof' && !(t.type === 'punct' && /^[)\]},;]$/.test(t.value)) && t.type !== 'newline') this.next();
    return { kind: 'error', start: t.start, end: t.type === 'eof' ? t.start : t.end };
  }

  private number(t: Token): Node {
    const text = t.value;
    const suffix = text[text.length - 1];
    const body = suffix === 'L' || suffix === 'i' ? text.slice(0, -1) : text;
    const value = /^0[xX]/.test(body) ? parseInt(body, 16) : Number(body);
    const type = suffix === 'L' ? 'integer' : suffix === 'i' ? 'complex' : 'double';
    return { kind: 'num', value, type, text, start: t.start, end: t.end };
  }

  private identOrNamespace(t: Token): Node {
    const next = this.tokens[this.pos];
    if (next.type === 'op' && (next.value === '::' || next.value === ':::') && next.start === t.end) {
      this.pos++;
      const nameTok = this.tokens[this.pos];
      if ((nameTok.type === 'ident' || nameTok.type === 'str' || nameTok.type === 'keyword') && nameTok.start === next.end) {
        this.pos++;
        return {
          kind: 'ns',
          pkg: t.value,
          name: nameTok.value,
          internal: next.value === ':::',
          nameSpan: { start: nameTok.start, end: nameTok.end },
          start: t.start,
          end: nameTok.end,
        };
      }
      this.error(next, `Expected a name after '${next.value}'`);
      return { kind: 'ns', pkg: t.value, name: '', internal: next.value === ':::', nameSpan: { start: next.end, end: next.end }, start: t.start, end: next.end };
    }
    return { kind: 'ident', name: t.value, backtick: !!t.backtick, start: t.start, end: t.end };
  }

  private parseKeyword(t: Token): Node {
    if (CONSTANTS.has(t.value)) {
      this.next();
      return { kind: 'const', value: t.value as ConstantName, start: t.start, end: t.end };
    }
    switch (t.value) {
      case 'function':
        return this.parseFunction(false);
      case 'if':
        return this.parseIf();
      case 'for':
        return this.parseFor();
      case 'while':
        return this.parseWhile();
      case 'repeat': {
        this.next();
        this.skipNewlines();
        const body = this.parseBody();
        return { kind: 'repeat', body, start: t.start, end: body.end };
      }
      case 'break':
        this.next();
        return { kind: 'break', start: t.start, end: t.end };
      case 'next':
        this.next();
        return { kind: 'next', start: t.start, end: t.end };
      default:
        this.next();
        this.error(t, `Unexpected '${t.value}'`);
        return { kind: 'error', start: t.start, end: t.end };
    }
  }

  private parseUnary(t: Token): Node {
    if (t.value === '\\') return this.parseFunction(true);
    if (t.value === '-' || t.value === '+' || t.value === '!' || t.value === '~' || t.value === '?') {
      this.next();
      this.skipNewlines();
      const bp = t.value === '!' ? NOT_OPERAND_BP : t.value === '~' ? TILDE_OPERAND_BP : t.value === '?' ? 2 : UNARY_MINUS_OPERAND_BP;
      const operand = this.parseOperand(bp, t);
      if (t.value === '~') return { kind: 'formula', rhs: operand, start: t.start, end: operand.end };
      return { kind: 'unary', op: t.value, operand, start: t.start, end: operand.end };
    }
    this.next();
    this.error(t, `Unexpected '${t.value}'`);
    return { kind: 'error', start: t.start, end: t.end };
  }

  /** Body of function/if/for/while: one expression, of the lowest precedence. */
  private parseBody(): Node {
    const t = this.peek();
    if (t.type === 'eof' || (t.type === 'punct' && /^[)\]},;]$/.test(t.value))) {
      this.error(t, 'Missing body');
      return { kind: 'error', start: t.start, end: t.start };
    }
    return this.parseExpr(LOWEST);
  }

  private parseParen(): Node {
    const open = this.next();
    return this.withNewlines(true, () => {
      const expr = this.parseOperand(LOWEST, open);
      const close = this.expect(')');
      return { kind: 'paren', expr, start: open.start, end: close ? close.end : this.lastEnd } as Node;
    });
  }

  private parseBlock(): Node {
    const open = this.next();
    const body = this.parseStatements('}');
    const close = this.withNewlines(false, () => (this.is('}') ? this.next() : undefined));
    if (!close) this.error(open, "Unclosed '{'");
    return { kind: 'block', body, start: open.start, end: close ? close.end : this.lastEnd };
  }

  private parseFunction(lambda: boolean): Node {
    const kw = this.next();
    const params: Param[] = [];
    let headerEnd = kw.end;
    this.withNewlines(true, () => {
      if (!this.expect('(')) return;
      while (!this.is(')') && this.peek().type !== 'eof') {
        const t = this.peek();
        if (t.type === 'ident' || (t.type === 'op' && t.value === '...')) {
          this.next();
          const param: Param = { name: t.value, nameSpan: { start: t.start, end: t.end }, start: t.start, end: t.end };
          if (this.is('=')) {
            this.next();
            param.default = this.parseOperand(BINARY['='].lbp + 1, t);
            param.end = param.default.end;
          }
          params.push(param);
        } else {
          this.error(t, `Unexpected '${t.value}' in function parameters`);
          if (t.type === 'punct' && (t.value === '{' || t.value === '}')) return;
          this.next();
        }
        if (this.is(',')) this.next();
        else if (!this.is(')')) break;
      }
      const close = this.expect(')');
      headerEnd = close ? close.end : this.lastEnd;
    });
    this.skipNewlines();
    const body = this.parseBody();
    return { kind: 'function', params, body, lambda, headerEnd, start: kw.start, end: body.end };
  }

  private parseCondition(): Node {
    return this.withNewlines(true, () => {
      const open = this.expect('(');
      const cond = this.parseOperand(LOWEST, open ?? this.peek());
      this.expect(')');
      return cond;
    });
  }

  private parseIf(): Node {
    const kw = this.next();
    const cond = this.parseCondition();
    this.skipNewlines();
    const then = this.parseBody();
    // `else` may follow on a later line inside braces/parentheses (and we are lenient at top level).
    const save = this.pos;
    this.skipNewlines();
    const t = this.tokens[this.pos];
    if (t.type === 'keyword' && t.value === 'else') {
      this.pos++;
      this.skipNewlines();
      const els = this.parseBody();
      return { kind: 'if', cond, then, else: els, start: kw.start, end: els.end };
    }
    this.pos = save;
    return { kind: 'if', cond, then, start: kw.start, end: then.end };
  }

  private parseFor(): Node {
    const kw = this.next();
    let variable = '';
    let variableSpan: Span = { start: kw.end, end: kw.end };
    let seq: Node = { kind: 'error', start: kw.end, end: kw.end };
    this.withNewlines(true, () => {
      if (!this.expect('(')) return;
      const v = this.peek();
      if (v.type === 'ident') {
        this.next();
        variable = v.value;
        variableSpan = { start: v.start, end: v.end };
      } else this.error(v, 'Expected a loop variable');
      if (this.peek().value === 'in') this.next();
      else this.error(this.peek(), "Expected 'in'");
      seq = this.parseOperand(LOWEST, this.peek());
      this.expect(')');
    });
    this.skipNewlines();
    const body = this.parseBody();
    return { kind: 'for', variable, variableSpan, seq, body, start: kw.start, end: body.end };
  }

  private parseWhile(): Node {
    const kw = this.next();
    const cond = this.parseCondition();
    this.skipNewlines();
    const body = this.parseBody();
    return { kind: 'while', cond, body, start: kw.start, end: body.end };
  }

  /** Arguments up to the closing bracket; `close` is ')' or ']'. */
  private parseArgs(close: ')' | ']'): Arg[] {
    const args: Arg[] = [];
    const isClose = () => this.peek().type === 'punct' && this.peek().value === close;
    if (isClose()) return args;
    for (;;) {
      const t = this.peek();
      const start = t.start;
      if (t.type === 'punct' && (t.value === ',' || t.value === close)) {
        // Empty argument: x[, 1] or f(a, )
        args.push({ start, end: start });
      } else {
        const after = this.tokens[this.nextSignificant(this.pos + 1)];
        const nameable = t.type === 'ident' || t.type === 'str' || (t.type === 'keyword' && t.value === 'NULL') || (t.type === 'op' && t.value === '...');
        if (nameable && after.type === 'op' && after.value === '=') {
          this.next();
          this.next();
          const nameSpan = { start: t.start, end: t.end };
          const nt = this.peek();
          if (nt.type === 'punct' && (nt.value === ',' || nt.value === close)) {
            args.push({ name: t.value, nameSpan, start, end: after.end });
          } else {
            const value = this.parseExpr(BINARY['='].lbp + 1);
            args.push({ name: t.value, nameSpan, value, start, end: value.end });
          }
        } else if (t.type === 'eof' || (t.type === 'punct' && (t.value === '}' || t.value === (close === ')' ? ']' : ')')))) {
          break;
        } else {
          const value = this.parseExpr(BINARY['='].lbp + 1);
          args.push({ value, start, end: value.end });
          // f(x = 1) handled above; a stray `=` inside is an error we skip.
        }
      }
      if (this.peek().type === 'punct' && this.peek().value === ',') {
        this.next();
        continue;
      }
      if (isClose()) break;
      const bad = this.peek();
      if (bad.type === 'eof' || (bad.type === 'punct' && (bad.value === '}' || bad.value === ')' || bad.value === ']'))) break;
      this.error(bad, `Unexpected '${bad.value}'`);
      this.next();
    }
    return args;
  }

  private nextSignificant(p: number): number {
    while (this.tokens[p].type === 'newline') p++;
    return p;
  }

  private parseCall(fn: Node): Node {
    const open = this.next();
    return this.withNewlines(true, () => {
      const args = this.parseArgs(')');
      const close = this.expect(')');
      return {
        kind: 'call',
        fn,
        args,
        open: open.start,
        close: close ? close.start : this.lastEnd,
        start: fn.start,
        end: close ? close.end : this.lastEnd,
      } as Node;
    });
  }

  private parseIndex(obj: Node): Node {
    const open = this.next();
    const second = this.tokens[this.pos];
    const double = second.type === 'punct' && second.value === '[' && second.start === open.end;
    if (double) this.pos++;
    return this.withNewlines(true, () => {
      const args = this.parseArgs(']');
      let end = this.lastEnd;
      const c1 = this.expect(']');
      if (c1) {
        end = c1.end;
        if (double) {
          const c2 = this.tokens[this.pos];
          if (c2.type === 'punct' && c2.value === ']') {
            this.pos++;
            end = c2.end;
          } else this.error(c2, "Expected ']]'");
        }
      }
      return { kind: 'index', obj, args, double, start: obj.start, end } as Node;
    });
  }

  private parseDollar(obj: Node): Node {
    const op = this.next();
    const t = this.tokens[this.pos];
    if (t.type === 'ident' || t.type === 'str' || t.type === 'keyword') {
      this.pos++;
      return { kind: 'dollar', obj, op: op.value as '$' | '@', name: t.value, nameSpan: { start: t.start, end: t.end }, start: obj.start, end: t.end };
    }
    if (t.type === 'punct' && t.value === '(') {
      // x$`f`() written as x$(...) is invalid; treat as missing name.
    }
    this.error(op, `Expected a name after '${op.value}'`);
    return { kind: 'dollar', obj, op: op.value as '$' | '@', name: '', nameSpan: { start: op.end, end: op.end }, start: obj.start, end: op.end };
  }
}
