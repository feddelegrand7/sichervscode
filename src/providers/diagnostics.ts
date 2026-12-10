import * as vscode from 'vscode';
import { Diagnostic as SicherDiagnostic } from '../sicher/analyzer';
import { isRDocument, SicherWorkspace } from '../workspace';
import { toRange } from './common';

const SEVERITY: Record<SicherDiagnostic['severity'], vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
};

const DOCS = 'https://github.com/feddelegrand7/sicher';

/** Live diagnostics for open R documents: re-checked as you type, and when other files change. */
export class DiagnosticsController implements vscode.Disposable {
  readonly collection = vscode.languages.createDiagnosticCollection('sicher');
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly ws: SicherWorkspace) {
    this.disposables.push(
      this.collection,
      vscode.workspace.onDidOpenTextDocument((d) => this.schedule(d, 0)),
      vscode.workspace.onDidChangeTextDocument((e) => this.schedule(e.document, 250)),
      vscode.workspace.onDidCloseTextDocument((d) => {
        clearTimeout(this.timers.get(d.uri.toString()));
        this.collection.delete(d.uri);
      }),
      ws.onDidChange((uri) => this.refreshAll(uri)),
    );
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    for (const d of this.disposables) d.dispose();
  }

  refreshAll(except?: vscode.Uri): void {
    for (const doc of vscode.workspace.textDocuments) {
      if (doc.uri.toString() !== except?.toString()) this.schedule(doc, 0);
    }
  }

  schedule(doc: vscode.TextDocument, delay: number): void {
    if (!isRDocument(doc)) return;
    const key = doc.uri.toString();
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        if (!doc.isClosed) this.refresh(doc);
      }, delay),
    );
  }

  refresh(doc: vscode.TextDocument): void {
    if (!this.ws.isEnabled(doc.uri, doc.getText())) {
      this.collection.delete(doc.uri);
      return;
    }
    const analysis = this.ws.analysis(doc);
    this.collection.set(doc.uri, analysis.diagnostics.map((d) => toVscode(doc, d)));
  }
}

export function toVscode(doc: vscode.TextDocument, d: SicherDiagnostic): vscode.Diagnostic {
  const diag = new vscode.Diagnostic(toRange(doc, d.span), d.message, SEVERITY[d.severity]);
  diag.source = 'sicher';
  diag.code = { value: d.code, target: vscode.Uri.parse(`${DOCS}#readme`) };
  return diag;
}
