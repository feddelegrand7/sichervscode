/**
 * Tokenizer for R source code, following the R language definition
 * (numbers with L/i suffixes and hex, escapes, raw strings r"(...)",
 * backtick names, %op% operators, :: and :::, and the native pipe |>).
 * It never throws: unknown characters become `error` tokens.
 */

export type TokenType = 'num' | 'str' | 'ident' | 'keyword' | 'op' | 'punct' | 'newline' | 'error' | 'eof';

export interface Token {
  type: TokenType;
  /** For str: the decoded string. For ident: the name (without backticks). Otherwise the source text. */
  value: string;
  start: number;
  end: number;
  /** ident written with backticks. */
  backtick?: boolean;
  /** str/num token that was not terminated properly. */
  unterminated?: boolean;
}

export interface LexResult {
  tokens: Token[];
  comments: { start: number; end: number; text: string }[];
}

export const KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'in',
  'while',
  'repeat',
  'function',
  'break',
  'next',
  'TRUE',
  'FALSE',
  'NULL',
  'NA',
  'NA_integer_',
  'NA_real_',
  'NA_character_',
  'Inf',
  'NaN',
]);

// Longest operators first.
const OPERATORS = [
  '<<-',
  '->>',
  ':=',
  ':::',
  '|>',
  '<-',
  '->',
  '<=',
  '>=',
  '==',
  '!=',
  '&&',
  '||',
  '::',
  '**',
  '<',
  '>',
  '!',
  '&',
  '|',
  '~',
  '?',
  '+',
  '-',
  '*',
  '/',
  '^',
  ':',
  '=',
  '$',
  '@',
  '\\',
];

const PUNCT = new Set(['(', ')', '{', '}', '[', ']', ',', ';']);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z.]/.test(ch) || (ch.charCodeAt(0) > 127 && /\p{L}/u.test(ch));
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9._]/.test(ch) || (ch.charCodeAt(0) > 127 && /[\p{L}\p{N}]/u.test(ch));
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '0': '\0',
  a: '\x07',
  b: '\b',
  f: '\f',
  v: '\v',
  '\\': '\\',
  '"': '"',
  "'": "'",
  '`': '`',
  ' ': ' ',
  '\n': '\n',
};

export function lex(text: string): LexResult {
  const tokens: Token[] = [];
  const comments: LexResult['comments'] = [];
  const n = text.length;
  let i = 0;

  const push = (type: TokenType, value: string, start: number, extra?: Partial<Token>) =>
    tokens.push({ type, value, start, end: i, ...extra });

  while (i < n) {
    const ch = text[i];

    if (ch === '\n') {
      i++;
      push('newline', '\n', i - 1);
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === ' ') {
      i++;
      continue;
    }
    if (ch === '#') {
      const start = i;
      while (i < n && text[i] !== '\n') i++;
      comments.push({ start, end: i, text: text.slice(start, i) });
      continue;
    }

    // Raw strings: r"(...)", R'[...]', r"---{...}---"
    if ((ch === 'r' || ch === 'R') && (text[i + 1] === '"' || text[i + 1] === "'")) {
      const m = /^[rR](["'])(-*)([([{])/.exec(text.slice(i, i + 200));
      if (m) {
        const start = i;
        const quote = m[1];
        const dashes = m[2];
        const close = { '(': ')', '[': ']', '{': '}' }[m[3] as '(' | '[' | '{'];
        const terminator = close + dashes + quote;
        const bodyStart = i + m[0].length;
        const endAt = text.indexOf(terminator, bodyStart);
        if (endAt < 0) {
          i = n;
          push('str', text.slice(bodyStart), start, { unterminated: true });
        } else {
          i = endAt + terminator.length;
          push('str', text.slice(bodyStart, endAt), start);
        }
        continue;
      }
    }

    // Numbers: 1, 1.5, .5, 1e-3, 0x1F, 1L, 2i
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] ?? ''))) {
      const start = i;
      if (ch === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
        i += 2;
        while (i < n && /[0-9A-Fa-f]/.test(text[i])) i++;
      } else {
        while (i < n && /[0-9]/.test(text[i])) i++;
        if (text[i] === '.') {
          i++;
          while (i < n && /[0-9]/.test(text[i])) i++;
        }
        if ((text[i] === 'e' || text[i] === 'E') && /[-+0-9]/.test(text[i + 1] ?? '')) {
          i++;
          if (text[i] === '+' || text[i] === '-') i++;
          while (i < n && /[0-9]/.test(text[i])) i++;
        }
      }
      if (text[i] === 'L' || text[i] === 'i') i++;
      push('num', text.slice(start, i), start);
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      while (i < n && isIdentPart(text[i])) i++;
      const word = text.slice(start, i);
      push(KEYWORDS.has(word) ? 'keyword' : 'ident', word, start);
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      const start = i;
      const quote = ch;
      i++;
      let value = '';
      let terminated = false;
      while (i < n) {
        const c = text[i];
        if (c === quote) {
          i++;
          terminated = true;
          break;
        }
        if (c === '\\' && i + 1 < n) {
          const e = text[i + 1];
          if (e in ESCAPES) {
            value += ESCAPES[e];
            i += 2;
          } else if (e === 'x') {
            const m = /^[0-9A-Fa-f]{1,2}/.exec(text.slice(i + 2, i + 4));
            value += m ? String.fromCharCode(parseInt(m[0], 16)) : 'x';
            i += 2 + (m ? m[0].length : 0);
          } else if (e === 'u' || e === 'U') {
            const m = /^\{?([0-9A-Fa-f]{1,8})\}?/.exec(text.slice(i + 2, i + 12));
            value += m ? String.fromCodePoint(Math.min(parseInt(m[1], 16), 0x10ffff)) : e;
            i += 2 + (m ? m[0].length : 0);
          } else if (/[0-7]/.test(e)) {
            const m = /^[0-7]{1,3}/.exec(text.slice(i + 1, i + 4))!;
            value += String.fromCharCode(parseInt(m[0], 8));
            i += 1 + m[0].length;
          } else {
            value += e;
            i += 2;
          }
          continue;
        }
        value += c;
        i++;
      }
      if (quote === '`') push('ident', value, start, { backtick: true, unterminated: !terminated });
      else push('str', value, start, { unterminated: !terminated });
      continue;
    }

    if (ch === '%') {
      const start = i;
      const close = text.indexOf('%', i + 1);
      const nl = text.indexOf('\n', i + 1);
      if (close > 0 && (nl < 0 || close < nl)) {
        i = close + 1;
        push('op', text.slice(start, i), start);
      } else {
        i++;
        push('error', '%', start);
      }
      continue;
    }

    if (PUNCT.has(ch)) {
      i++;
      push('punct', ch, i - 1);
      continue;
    }

    const op = OPERATORS.find((o) => text.startsWith(o, i));
    if (op) {
      const start = i;
      i += op.length;
      push('op', op, start);
      continue;
    }

    i++;
    push('error', ch, i - 1);
  }
  tokens.push({ type: 'eof', value: '', start: n, end: n });
  return { tokens, comments };
}
