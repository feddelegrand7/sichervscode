import * as vscode from 'vscode';
import { Binding, Signature, SymbolInfo } from '../sicher/analyzer';
import { openCalls, signatureParams } from '../sicher/callContext';
import { CATALOG_BY_NAME } from '../sicher/catalog';
import { objectType, shortName, typeName } from '../sicher/types';
import { SicherWorkspace } from '../workspace';
import { locationOf } from './common';
import { catalogDoc } from './hover';

/** Parameter types while typing a call to a typed function or a sicher constructor. */
export class SignatureHelpProvider implements vscode.SignatureHelpProvider {
  constructor(private readonly ws: SicherWorkspace) {}

  provideSignatureHelp(doc: vscode.TextDocument, pos: vscode.Position): vscode.SignatureHelp | undefined {
    const text = doc.getText();
    if (!this.ws.isEnabled(doc.uri, text)) return undefined;
    const offset = doc.offsetAt(pos);
    const call = openCalls(text, offset).find((c) => c.name !== '');
    if (!call) return undefined;

    const typed = this.typedFunction(doc, call.name, call.open);
    let label: string;
    let params: { name: string; label: string; doc?: string }[];
    let documentation: vscode.MarkdownString | undefined;
    if (typed) {
      params = typed.params.map((p) => ({ name: p.name, label: `${p.name}${p.hasDefault ? '?' : ''}: ${p.type ? shortName(p.type) : 'any'}`, doc: p.type ? typeName(p.type) : undefined }));
      if (typed.hasDots) params.push({ name: '...', label: '...' });
      label = `${call.name}(${params.map((p) => p.label).join(', ')}) → ${typed.ret ? shortName(typed.ret) : 'any'}`;
    } else {
      const entry = CATALOG_BY_NAME.get(call.name);
      if (!entry || entry.kind === 'type' || entry.kind === 'operator') return undefined;
      label = entry.signature;
      params = signatureParams(entry.signature).map((p) => ({ name: p, label: p }));
      documentation = catalogDoc(entry);
    }

    const sig = new vscode.SignatureInformation(label, documentation);
    let at = label.indexOf('(') + 1;
    sig.parameters = params.map((p) => {
      const start = label.indexOf(p.label, at);
      at = start + p.label.length;
      return new vscode.ParameterInformation([start, at], p.doc);
    });
    // Active parameter: by name, else the n-th positional one that was not given by name.
    let active = call.argName !== undefined ? params.findIndex((p) => p.name === call.argName) : Math.min(call.positional, params.length - 1);
    const dots = params.findIndex((p) => p.name === '...');
    if (active < 0) active = dots;
    if (dots >= 0 && call.argName === undefined && call.positional >= dots) active = dots;
    sig.activeParameter = Math.max(0, active);

    const help = new vscode.SignatureHelp();
    help.signatures = [sig];
    help.activeSignature = 0;
    help.activeParameter = sig.activeParameter;
    return help;
  }

  private typedFunction(doc: vscode.TextDocument, name: string, offset: number): Signature | undefined {
    const analysis = this.ws.analysis(doc);
    let best: Binding | undefined;
    let bestStart = -1;
    for (const r of analysis.refs) {
      if (r.kind === 'binding' && r.binding.name === name && r.span.start < offset && r.span.start > bestStart) {
        best = r.binding;
        bestStart = r.span.start;
      }
    }
    best ??= analysis.topLevel.get(name) ?? this.ws.resolve(name, doc.uri.toString());
    if (best?.kind === 'typedFn') return best.sig;
    if (best?.kind === 'typedVar') {
      const t = best.type.k === 'readonly' ? best.type.of : best.type;
      if (t.k === 'functionOf') return { params: t.params.map((p) => ({ name: p.name, type: p.type, hasDefault: false })), ret: t.ret, hasDots: false };
    }
    return undefined;
  }
}

/** Go to the declaration of a list field: `person$name` → `name = String` in create_list_type(). */
export class FieldDefinitionProvider implements vscode.DefinitionProvider {
  constructor(private readonly ws: SicherWorkspace) {}

  provideDefinition(doc: vscode.TextDocument, pos: vscode.Position): vscode.Location | undefined {
    if (!this.ws.isEnabled(doc.uri, doc.getText())) return undefined;
    const offset = doc.offsetAt(pos);
    for (const r of this.ws.analysis(doc).refs) {
      if (r.kind !== 'field' || offset < r.span.start || offset >= r.span.end) continue;
      const field = objectType(r.owner)?.fields.find((f) => f.name === r.field);
      if (!field?.span) return undefined;
      return locationOf(this.ws, r.owner.meta?.definedIn?.file, field.span, doc);
    }
    return undefined;
  }
}

const SYMBOL_KIND: Record<SymbolInfo['kind'], vscode.SymbolKind> = {
  type: vscode.SymbolKind.Struct,
  typedVar: vscode.SymbolKind.Variable,
  readonlyVar: vscode.SymbolKind.Constant,
  typedFn: vscode.SymbolKind.Function,
  factory: vscode.SymbolKind.Class,
};

/** Ctrl+T: types, typed functions and typed variables of the whole workspace. */
export class WorkspaceSymbolProvider implements vscode.WorkspaceSymbolProvider {
  constructor(private readonly ws: SicherWorkspace) {}

  async provideWorkspaceSymbols(query: string, token: vscode.CancellationToken): Promise<vscode.SymbolInformation[]> {
    await this.ws.ready;
    const q = query.toLowerCase();
    const out: vscode.SymbolInformation[] = [];
    for (const uri of this.ws.indexedFiles()) {
      if (token.isCancellationRequested || out.length >= 500) break;
      if (!this.ws.isEnabled(uri)) continue;
      for (const s of this.ws.analysis(uri).symbols) {
        if (q && !fuzzy(s.name.toLowerCase(), q)) continue;
        const loc = locationOf(this.ws, uri.toString(), s.nameSpan);
        if (loc) out.push(new vscode.SymbolInformation(s.name, SYMBOL_KIND[s.kind], s.detail, loc));
      }
    }
    return out;
  }
}

function fuzzy(name: string, query: string): boolean {
  let i = 0;
  for (const c of name) if (c === query[i]) i++;
  return i === query.length;
}
