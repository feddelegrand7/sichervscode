import * as vscode from 'vscode';
import { Diagnostic, Fix } from '../sicher/analyzer';
import { SicherWorkspace } from '../workspace';
import { toRange } from './common';

const UNTYPED = new Set(['untyped-variable', 'untyped-function', 'untyped-param']);

/** Quick fixes from the analyzer, plus ways to silence a line or a file. */
export class CodeActionsProvider implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Source.append('sicher')];

  constructor(private readonly ws: SicherWorkspace) {}

  provideCodeActions(doc: vscode.TextDocument, range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    if (!this.ws.isEnabled(doc.uri, doc.getText())) return [];
    const analysis = this.ws.analysis(doc);
    const actions: vscode.CodeAction[] = [];
    const only = context.only;

    if (!only || only.contains(vscode.CodeActionKind.QuickFix) || vscode.CodeActionKind.QuickFix.contains(only)) {
      const here = analysis.diagnostics.filter((d) => toRange(doc, d.span).intersection(range) !== undefined);
      for (const d of here) {
        const vsDiag = context.diagnostics.find((v) => v.source === 'sicher' && codeOf(v) === d.code && v.range.isEqual(toRange(doc, d.span)));
        for (const fix of d.fixes) actions.push(this.fixAction(doc, fix, vsDiag));
      }
      const untyped = here.filter((d) => UNTYPED.has(d.code));
      const errors = here.filter((d) => !UNTYPED.has(d.code));
      if (errors.length) actions.push(this.ignoreLine(doc, doc.positionAt(errors[0].span.start).line, 'Ignore sicher errors on this line'));
      if (untyped.length) {
        const all = analysis.diagnostics.filter((d) => d.code === 'untyped-variable' && d.fixes.length);
        if (all.length > 1) {
          const a = new vscode.CodeAction(`Add types to all ${all.length} untyped variables in this file`, vscode.CodeActionKind.QuickFix);
          a.command = { command: 'sicher.annotateFile', title: a.title, arguments: [doc.uri] };
          actions.push(a);
        }
        const relaxed = new vscode.CodeAction('Stop suggesting types in this file', vscode.CodeActionKind.QuickFix);
        relaxed.edit = new vscode.WorkspaceEdit();
        relaxed.edit.insert(doc.uri, new vscode.Position(0, 0), '# sicher: relaxed\n');
        actions.push(relaxed);
      }
    }
    if (only && vscode.CodeActionKind.Source.append('sicher').contains(only)) {
      const a = new vscode.CodeAction('Add sicher types to all untyped variables', vscode.CodeActionKind.Source.append('sicher').append('addTypes'));
      a.command = { command: 'sicher.annotateFile', title: a.title, arguments: [doc.uri] };
      actions.push(a);
    }
    return actions;
  }

  private fixAction(doc: vscode.TextDocument, fix: Fix, diag: vscode.Diagnostic | undefined): vscode.CodeAction {
    const a = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
    a.edit = new vscode.WorkspaceEdit();
    for (const e of fix.edits) a.edit.replace(doc.uri, toRange(doc, e.span), e.text);
    if (diag) a.diagnostics = [diag];
    a.isPreferred = fix.preferred;
    return a;
  }

  private ignoreLine(doc: vscode.TextDocument, line: number, title: string): vscode.CodeAction {
    const a = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    a.edit = new vscode.WorkspaceEdit();
    const text = doc.lineAt(line).text;
    const indent = /^\s*/.exec(text)![0];
    // A trailing comment would break code continued on the next line; put the directive above.
    a.edit.insert(doc.uri, new vscode.Position(line, 0), `${indent}# sicher-ignore-next-line\n`);
    return a;
  }
}

function codeOf(d: vscode.Diagnostic): string | undefined {
  const c = d.code;
  return typeof c === 'object' ? String(c.value) : c === undefined ? undefined : String(c);
}

/** Edits that add every inferred annotation, for "Add Types to All Untyped Variables". */
export function annotateAllEdits(diagnostics: Diagnostic[]): Fix['edits'] {
  const edits = diagnostics.filter((d) => d.code === 'untyped-variable' && d.fixes[0]).flatMap((d) => d.fixes[0].edits);
  // Drop overlapping edits (cannot happen today, but a WorkspaceEdit would reject them).
  edits.sort((a, b) => a.span.start - b.span.start);
  return edits.filter((e, i) => i === 0 || e.span.start >= edits[i - 1].span.end);
}
