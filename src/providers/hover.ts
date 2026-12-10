import * as vscode from 'vscode';
import { Span } from '../r/ast';
import { Binding, Ref, signatureText } from '../sicher/analyzer';
import { CATALOG_BY_NAME, CatalogEntry } from '../sicher/catalog';
import { prettyType, SType, typeName } from '../sicher/types';
import { SicherWorkspace } from '../workspace';
import { locationOf, relativeName } from './common';

/** Types of variables, fields, parameters and functions, and sicher's documentation. */
export class HoverProvider implements vscode.HoverProvider {
  constructor(private readonly ws: SicherWorkspace) {}

  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    if (!this.ws.isEnabled(doc.uri, doc.getText())) return undefined;
    const offset = doc.offsetAt(pos);
    const analysis = this.ws.analysis(doc);
    // The innermost reference under the cursor.
    let ref: Ref | undefined;
    for (const r of analysis.refs) {
      if (r.span.start <= offset && offset < r.span.end && (!ref || r.span.end - r.span.start < ref.span.end - ref.span.start)) ref = r;
    }
    if (ref) {
      const md = this.describe(ref, doc);
      if (md) return new vscode.Hover(md, new vscode.Range(doc.positionAt(ref.span.start), doc.positionAt(ref.span.end)));
    }
    // sicher functions and operators (check_type, %:%, ...).
    const range = doc.getWordRangeAtPosition(pos, /%[^%\s]*%|[A-Za-z.][\w.]*/);
    const entry = range && CATALOG_BY_NAME.get(doc.getText(range));
    if (entry && entry.kind !== 'type') return new vscode.Hover(catalogDoc(entry), range);
    return undefined;
  }

  private describe(ref: Ref, doc: vscode.TextDocument): vscode.MarkdownString | undefined {
    switch (ref.kind) {
      case 'builtin': {
        const entry = CATALOG_BY_NAME.get(ref.name);
        if (!entry) return undefined;
        const md = catalogDoc(entry);
        if (ref.type && entry.kind === 'constructor' && ref.type.k !== 'unknown') md.appendMarkdown(`\n\n---\n\nHere: \`${typeName(ref.type)}\``);
        return md;
      }
      case 'field': {
        const md = new vscode.MarkdownString();
        const owner = ref.owner.meta?.label ?? 'list';
        md.appendCodeblock(`(field) ${owner}$${ref.field}: ${ref.type ? prettyType(ref.type) : 'any'}`, 'r');
        appendDescription(md, ref.type);
        return md;
      }
      case 'binding':
        return this.describeBinding(ref.binding, doc);
      default:
        return undefined;
    }
  }

  private describeBinding(b: Binding, doc: vscode.TextDocument): vscode.MarkdownString | undefined {
    const md = new vscode.MarkdownString();
    switch (b.kind) {
      case 'typedVar': {
        const label = b.type.meta?.label && b.type.meta.label !== b.name ? b.type.meta.label : undefined;
        md.appendCodeblock(`${b.name} %:% ${label ?? prettyType(b.type)}`, 'r');
        if (label) md.appendCodeblock(`${label} = ${prettyType(b.type)}`, 'r');
        md.appendMarkdown(b.readonly ? 'Readonly typed variable: it cannot be reassigned.' : 'Typed variable: every assignment is checked.');
        appendDescription(md, b.type);
        const def = b.type.meta?.definedIn;
        if (label && def?.file && def.file !== doc.uri.toString()) {
          md.appendMarkdown(`\n\n\`${label}\` is defined in ${this.link(def.file, def.span)}`);
        }
        break;
      }
      case 'type':
        md.appendCodeblock(`${b.name} <- ${prettyType(b.type)}`, 'r');
        md.appendMarkdown(`sicher type \`${typeName(b.type)}\``);
        appendDescription(md, b.type);
        break;
      case 'factory':
        md.appendCodeblock(`${b.name}(${b.fn.params.map((p) => p.name).join(', ')})`, 'r');
        md.appendMarkdown('Generic type: a function that builds a sicher type from its arguments.');
        break;
      case 'typedFn':
        md.appendCodeblock(signatureText(b.sig, b.name), 'r');
        md.appendMarkdown('Typed function: arguments' + (b.sig.ret ? ' and the return value are' : ' are') + ' checked on every call.');
        break;
      case 'param':
        if (!b.type) return undefined;
        md.appendCodeblock(`(parameter) ${b.name}: ${prettyType(b.type)}`, 'r');
        appendDescription(md, b.type);
        break;
      default:
        return undefined;
    }
    if (b.file && b.file !== doc.uri.toString()) md.appendMarkdown(`\n\nDefined in ${this.link(b.file, b.span)}`);
    return md;
  }

  private link(file: string, span: Span): string {
    const loc = locationOf(this.ws, file, span);
    const target = vscode.Uri.parse(file).with({ fragment: loc ? `L${loc.range.start.line + 1}` : '' });
    return `[${relativeName(file)}](${target.toString()})`;
  }
}

function appendDescription(md: vscode.MarkdownString, t: SType | undefined): void {
  if (t?.meta?.description) md.appendMarkdown(`\n\n${t.meta.description}`);
}

export function catalogDoc(entry: CatalogEntry): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendCodeblock(entry.signature, 'r');
  md.appendMarkdown(entry.doc);
  if (entry.example) {
    md.appendMarkdown('\n\n');
    md.appendCodeblock(entry.example, 'r');
  }
  return md;
}
