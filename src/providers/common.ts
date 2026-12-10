import * as vscode from 'vscode';
import { Span } from '../r/ast';
import { SicherWorkspace } from '../workspace';

export const SELECTOR: vscode.DocumentSelector = [
  { language: 'r', scheme: 'file' },
  { language: 'r', scheme: 'untitled' },
  { language: 'r', scheme: 'vscode-vfs' },
  { language: 'r', scheme: 'vscode-remote' },
];

export function toRange(doc: vscode.TextDocument, span: Span): vscode.Range {
  return new vscode.Range(doc.positionAt(span.start), doc.positionAt(span.end));
}

/** Offset → position in a text that is not open in an editor. */
export function positionIn(text: string, offset: number): vscode.Position {
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return new vscode.Position(line, offset - lineStart);
}

/** Location of a span in any indexed file. */
export function locationOf(ws: SicherWorkspace, file: string | undefined, span: Span, current?: vscode.TextDocument): vscode.Location | undefined {
  if (!file) return current ? new vscode.Location(current.uri, toRange(current, span)) : undefined;
  const uri = vscode.Uri.parse(file);
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === file);
  if (open) return new vscode.Location(uri, toRange(open, span));
  const text = ws.textOf(uri);
  if (text === undefined) return undefined;
  return new vscode.Location(uri, new vscode.Range(positionIn(text, span.start), positionIn(text, span.end)));
}

export function relativeName(file: string | undefined): string {
  if (!file) return '';
  return vscode.workspace.asRelativePath(vscode.Uri.parse(file), false);
}
