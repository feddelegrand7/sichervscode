import * as vscode from 'vscode';
import { SicherWorkspace } from '../workspace';

export const LEGEND = new vscode.SemanticTokensLegend(
  ['sicherType', 'sicherOperator', 'variable', 'parameter', 'function'],
  ['declaration', 'readonly', 'typed', 'defaultLibrary'],
);

/** Colours types, the annotation operators, and typed variables, parameters and functions. */
export class SemanticTokensProvider implements vscode.DocumentSemanticTokensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeSemanticTokens = this.changed.event;

  constructor(private readonly ws: SicherWorkspace) {
    // Types defined in other files change how this file is coloured.
    ws.onDidChange(() => this.changed.fire());
  }

  provideDocumentSemanticTokens(doc: vscode.TextDocument): vscode.SemanticTokens {
    const builder = new vscode.SemanticTokensBuilder(LEGEND);
    if (!this.ws.isEnabled(doc.uri, doc.getText())) return builder.build();
    let last = -1;
    for (const t of this.ws.analysis(doc).tokens) {
      if (t.span.start < last) continue; // overlapping tokens are not allowed
      const start = doc.positionAt(t.span.start);
      const end = doc.positionAt(t.span.end);
      if (start.line !== end.line) continue; // tokens cannot span lines
      builder.push(new vscode.Range(start, end), t.type, t.modifiers);
      last = t.span.end;
    }
    return builder.build();
  }
}
