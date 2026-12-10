import * as vscode from 'vscode';
import { SicherWorkspace } from '../workspace';

/** Inferred types of untyped variables (double-click to annotate) and typed_function() signatures. */
export class InlayHintsProvider implements vscode.InlayHintsProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeInlayHints = this.changed.event;

  constructor(private readonly ws: SicherWorkspace) {
    ws.onDidChange(() => this.changed.fire());
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('sicher.inlayHints')) this.changed.fire();
    });
  }

  provideInlayHints(doc: vscode.TextDocument, range: vscode.Range): vscode.InlayHint[] {
    if (!this.ws.isEnabled(doc.uri, doc.getText())) return [];
    const cfg = vscode.workspace.getConfiguration('sicher.inlayHints', doc.uri);
    const inferred = cfg.get<boolean>('inferredTypes', true);
    const signatures = cfg.get<boolean>('functionSignatures', true);
    const from = doc.offsetAt(range.start);
    const to = doc.offsetAt(range.end);
    const out: vscode.InlayHint[] = [];
    for (const h of this.ws.analysis(doc).hints) {
      if (h.offset < from || h.offset > to) continue;
      if (h.kind === 'inferred' ? !inferred : !signatures) continue;
      const hint = new vscode.InlayHint(doc.positionAt(h.offset), h.label, vscode.InlayHintKind.Type);
      hint.tooltip = new vscode.MarkdownString(h.tooltip.replace(/\n/g, '  \n'));
      if (h.edits) {
        hint.textEdits = h.edits.map((e) => vscode.TextEdit.replace(new vscode.Range(doc.positionAt(e.span.start), doc.positionAt(e.span.end)), e.text));
      }
      out.push(hint);
    }
    return out;
  }
}
