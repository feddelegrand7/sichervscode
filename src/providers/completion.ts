import * as vscode from 'vscode';
import { Analysis, Binding, Ref } from '../sicher/analyzer';
import { inTypePosition, openCalls } from '../sicher/callContext';
import { CATALOG, CatalogEntry } from '../sicher/catalog';
import { objectType, prettyType, SType, typeName } from '../sicher/types';
import { SicherWorkspace } from '../workspace';
import { catalogDoc } from './hover';

export const SIGNATURES = new Map(CATALOG.map((e) => [e.name, e.signature]));
const RETRIGGER: vscode.Command = { command: 'editor.action.triggerSuggest', title: 'Suggest types' };

/** Types after %:% and in type arguments, fields after x$, match_type() cases and typed_function() params. */
export class CompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly ws: SicherWorkspace) {}

  provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position): vscode.CompletionItem[] | undefined {
    const text = doc.getText();
    if (!this.ws.isEnabled(doc.uri, text)) return undefined;
    const offset = doc.offsetAt(pos);
    const lineBefore = doc.lineAt(pos.line).text.slice(0, pos.character);
    if (/#/.test(lineBefore.replace(/"[^"]*"|'[^']*'/g, ''))) return undefined; // in a comment

    const analysis = this.ws.analysis(doc);
    const field = /([A-Za-z.][\w.]*)\$`?([\w.]*)$/.exec(lineBefore);
    if (field) return this.fields(analysis, text, field[1], offset - field[2].length);

    const items: vscode.CompletionItem[] = [];
    const [inner] = openCalls(text, offset);
    if (inner?.atArgStart) {
      for (const site of analysis.completionSites) {
        if (site.span.start !== inner.open) continue;
        for (const name of site.names) {
          if (site.used.includes(name)) continue;
          const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Property);
          item.sortText = `0${name}`;
          if (site.kind === 'cases') {
            item.detail = 'match_type() handler';
            item.insertText = new vscode.SnippetString(`${quoteName(name)} = function(x) {\n\t\${0}\n}`);
          } else {
            item.detail = 'parameter type';
            item.insertText = new vscode.SnippetString(`${quoteName(name)} = `);
            item.command = RETRIGGER;
          }
          items.push(item);
        }
      }
    }
    if (inTypePosition(text, offset, SIGNATURES)) items.push(...this.types(doc, analysis));
    return items;
  }

  private types(doc: vscode.TextDocument, analysis: Analysis): vscode.CompletionItem[] {
    const items: vscode.CompletionItem[] = [];
    for (const entry of CATALOG) {
      if (entry.kind === 'type') items.push(catalogItem(entry, vscode.CompletionItemKind.TypeParameter, '1'));
      else if (entry.producesType && entry.name !== 'type_of' && entry.name !== 'create_type') items.push(catalogItem(entry, vscode.CompletionItemKind.Constructor, '2'));
    }
    // Types of this file (in any scope) and of the workspace.
    const seen = new Set<string>();
    const add = (b: Binding) => {
      if (seen.has(b.name) || (b.kind !== 'type' && b.kind !== 'factory')) return;
      seen.add(b.name);
      const item = new vscode.CompletionItem(b.name, b.kind === 'factory' ? vscode.CompletionItemKind.Class : objectType(b.type) ? vscode.CompletionItemKind.Struct : vscode.CompletionItemKind.Interface);
      item.sortText = `0${b.name}`;
      if (b.kind === 'type') {
        item.detail = typeName(b.type);
        item.documentation = typeDoc(b.name, b.type);
      } else {
        item.detail = `generic type (${b.fn.params.map((p) => p.name).join(', ')})`;
        item.insertText = new vscode.SnippetString(`${b.name}(\${1})`);
        item.command = RETRIGGER;
      }
      items.push(item);
    };
    for (const r of analysis.refs) if (r.kind === 'binding' && r.decl) add(r.binding);
    for (const b of analysis.topLevel.values()) add(b);
    for (const name of this.ws.typeNames(doc.uri.toString())) {
      if (seen.has(name)) continue;
      const b = this.ws.resolve(name, doc.uri.toString());
      if (b) add(b);
    }
    return items;
  }

  private fields(analysis: Analysis, text: string, name: string, offset: number): vscode.CompletionItem[] | undefined {
    // The last declaration or use of `name` before the cursor.
    let ref: Extract<Ref, { kind: 'binding' }> | undefined;
    for (const r of analysis.refs) {
      if (r.kind === 'binding' && r.span.end <= offset && text.slice(r.span.start, r.span.end) === name && (!ref || r.span.start > ref.span.start)) ref = r;
    }
    const b = ref?.binding;
    const type = b?.kind === 'typedVar' || b?.kind === 'param' ? b.type : undefined;
    const obj = type && objectType(type);
    if (!obj) return undefined;
    return obj.fields.map((f, i) => {
      const item = new vscode.CompletionItem(f.name, vscode.CompletionItemKind.Field);
      item.detail = `${f.optional ? 'optional ' : ''}${typeName(f.type)}`;
      item.documentation = new vscode.MarkdownString().appendCodeblock(`${f.name}${f.optional ? '?' : ''}: ${prettyType(f.type)}`, 'r');
      item.sortText = String(i).padStart(4, '0');
      if (quoteName(f.name) !== f.name) item.insertText = quoteName(f.name);
      return item;
    });
  }
}

function catalogItem(entry: CatalogEntry, kind: vscode.CompletionItemKind, sort: string): vscode.CompletionItem {
  const item = new vscode.CompletionItem(entry.name, kind);
  item.detail = entry.signature;
  item.documentation = catalogDoc(entry);
  item.sortText = `${sort}${entry.name}`;
  if (entry.snippet) {
    item.insertText = new vscode.SnippetString(entry.snippet);
    item.command = RETRIGGER;
  }
  return item;
}

function typeDoc(name: string, t: SType): vscode.MarkdownString {
  const md = new vscode.MarkdownString().appendCodeblock(`${name} <- ${prettyType(t)}`, 'r');
  if (t.meta?.description) md.appendMarkdown(t.meta.description);
  return md;
}

function quoteName(name: string): string {
  return /^[A-Za-z.][\w.]*$/.test(name) && !/^\.\d/.test(name) ? name : `\`${name}\``;
}
