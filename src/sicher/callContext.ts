/**
 * Where is the cursor, in terms of calls? Works on code being typed (unclosed
 * parentheses, missing values), so it uses the lexer rather than the parser.
 */
import { lex, Token } from '../r/lexer';

export interface OpenCall {
  /** Function name, without namespace. */
  name: string;
  /** Offset of the `(`. */
  open: number;
  /** Index of the argument the cursor is in (counting all arguments). */
  argIndex: number;
  /** Index among unnamed arguments, if the current one has no name. */
  positional: number;
  /** Name of the current argument, once `name =` has been typed. */
  argName?: string;
  /** The cursor is where an argument name could go (nothing but an identifier typed yet). */
  atArgStart: boolean;
}

/** The calls around `offset`, innermost first. Brackets that are not calls get name ''. */
export function openCalls(text: string, offset: number): OpenCall[] {
  const { tokens } = lex(text.slice(0, offset));
  const stack: { name: string; open: number; parts: Token[][] }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'eof') break;
    const top = stack[stack.length - 1];
    if (t.type === 'punct' && (t.value === '(' || t.value === '[' || t.value === '{')) {
      const prev = tokens[i - 1];
      const name = t.value === '(' && prev?.type === 'ident' ? prev.value : '';
      stack.push({ name: t.value === '(' ? name : t.value === '{' ? '{' : '', open: t.start, parts: [[]] });
      continue;
    }
    if (t.type === 'punct' && (t.value === ')' || t.value === ']' || t.value === '}')) {
      stack.pop();
      continue;
    }
    if (!top) continue;
    if (t.type === 'punct' && t.value === ',' && top.name !== '{') {
      top.parts.push([]);
      continue;
    }
    if (t.type !== 'newline') top.parts[top.parts.length - 1].push(t);
  }
  const out: OpenCall[] = [];
  for (let s = stack.length - 1; s >= 0; s--) {
    const { name, open, parts } = stack[s];
    if (name === '{') break; // statements inside a block are not arguments of the outer call
    const named = (p: Token[]) => p.length >= 2 && (p[0].type === 'ident' || p[0].type === 'str') && p[1].type === 'op' && p[1].value === '=';
    const current = parts[parts.length - 1];
    const positional = parts.slice(0, -1).filter((p) => !named(p)).length;
    out.push({
      name,
      open,
      argIndex: parts.length - 1,
      positional,
      argName: named(current) ? current[0].value : undefined,
      atArgStart: current.length === 0 || (current.length === 1 && current[0].type === 'ident' && current[0].end === offset),
    });
  }
  return out;
}

const TYPE_PARAMS = new Set(['type', 'element_type', 'keys', 'values', 'base']);
const DOTS_ARE_TYPES = new Set(['Tuple', 'Pipe', 'DiscriminatedUnion', 'Pick', 'Omit']);

/** Parameter names of a catalog signature `Name(a, b = 1, ...)`. */
export function signatureParams(signature: string): string[] {
  const m = /\((.*)\)\s*$/.exec(signature);
  if (!m || !m[1].trim()) return [];
  return m[1].split(',').map((p) => p.trim().split(/\s*=/)[0]);
}

/**
 * Is the cursor where a sicher type goes?
 * `signatures` gives the catalog signature of sicher functions by name.
 */
export function inTypePosition(text: string, offset: number, signatures: Map<string, string>): boolean {
  const before = text.slice(Math.max(0, offset - 300), offset);
  // x %:% |    x %:% Optional(String) | |
  if (/%:%\s*\(?\s*[\w.]*$/.test(before) || /%:%[^\n]*[|&]\s*[\w.]*$/.test(before)) return true;
  const calls = openCalls(text, offset);
  const [inner, outer] = calls;
  if (!inner) return false;
  // typed_function(f, params = list(x = |), .return = |) and FunctionOf(), create_list_type(list(x = |))
  if (inner.name === 'list' && inner.argName && outer) {
    if ((outer.name === 'typed_function' || outer.name === 'FunctionOf') && (outer.argName === 'params' || (outer.name === 'typed_function' && !outer.argName && outer.positional === 1) || (outer.name === 'FunctionOf' && !outer.argName && outer.positional === 0))) return true;
    if ((outer.name === 'create_list_type' || outer.name === 'create_dataframe_type') && (outer.argName === 'type_spec' || (!outer.argName && outer.positional === 0))) return true;
    if (outer.name === 'extend' && (outer.argName === 'extra' || (!outer.argName && outer.positional === 1))) return true;
  }
  if (inner.argName === '.return' && (inner.name === 'typed_function' || inner.name === 'FunctionOf')) return true;
  const sig = signatures.get(inner.name);
  if (!sig) return false;
  const params = signatureParams(sig);
  if (inner.argName) {
    // A name that is not a declared parameter goes to `...`: DiscriminatedUnion("kind", circle = Circle).
    if (!params.includes(inner.argName) && params.includes('...')) return inner.name === 'DiscriminatedUnion' || inner.name === 'Tuple' || inner.name === 'Pipe';
    return TYPE_PARAMS.has(inner.argName);
  }
  const param = params[Math.min(inner.positional, params.length - 1)];
  if (param === '...') {
    if (!DOTS_ARE_TYPES.has(inner.name)) return false;
    // DiscriminatedUnion(key, ...): the key is a string. Pick/Omit(type, ...): field names.
    return inner.name === 'Tuple' || inner.name === 'Pipe' || (inner.name === 'DiscriminatedUnion' && inner.positional > 0);
  }
  return param !== undefined && TYPE_PARAMS.has(param);
}
