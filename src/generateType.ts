/**
 * "sicher: Generate Type from R Expression": runs R on an expression (a
 * selection such as `read.csv("users.csv")` or `api_response()`), and inserts
 * a type describing its value. Runs only on explicit request, in trusted workspaces.
 */
import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { findRscript } from './rscript';

const NAME = /^[A-Za-z.][\w.]*$/;

export async function generateType(context: vscode.ExtensionContext, log: vscode.LogOutputChannel): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'r') {
    void vscode.window.showInformationMessage('Open an R file to generate a sicher type.');
    return;
  }
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage('Generating a type runs R code, which needs a trusted workspace.');
    return;
  }
  const doc = editor.document;

  // The expression: the selection (the right-hand side of an assignment), or typed in.
  let expression = doc.getText(editor.selection).trim();
  const target = assignmentTarget(doc, editor.selection);
  const suggested = target ? typeNameFor(target.variable) : 'NewType';
  if (target?.inSelection) expression = expression.slice(expression.indexOf(target.operatorText) + target.operatorText.length).trim();
  if (!expression) {
    const typed = await vscode.window.showInputBox({
      title: 'Generate sicher Type',
      prompt: 'R expression whose value the type describes (it is evaluated by R)',
      placeHolder: 'read.csv("data/users.csv")',
      ignoreFocusOut: true,
    });
    if (!typed?.trim()) return;
    expression = typed.trim();
  }
  const name = await vscode.window.showInputBox({
    title: 'Generate sicher Type',
    prompt: 'Name of the new type',
    value: suggested,
    validateInput: (v) => (NAME.test(v) ? undefined : 'Use a syntactic R name, e.g. User or ApiResponse'),
  });
  if (!name) return;

  const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
  const cfg = vscode.workspace.getConfiguration('sicher', doc.uri);
  const rscript = findRscript(cfg.get<string>('rPath', '').trim(), folder);
  if (!rscript.path) {
    const msg = rscript.invalidSetting ? `Rscript not found at ${rscript.invalidSetting} (sicher.rPath).` : 'Rscript not found. Set sicher.rPath to your Rscript.';
    const pick = await vscode.window.showErrorMessage(msg, 'Open Settings');
    if (pick) void vscode.commands.executeCommand('workbench.action.openSettings', 'sicher.rPath');
    return;
  }
  const cwd = packageRoot(doc.uri, folder) ?? folder?.uri.fsPath ?? (doc.uri.scheme === 'file' ? path.dirname(doc.uri.fsPath) : undefined);
  const isPackage = !!cwd && fs.existsSync(path.join(cwd, 'DESCRIPTION'));
  const script = context.asAbsolutePath(path.join('r', 'infer.R'));

  log.info(`Generating type ${name} from \`${expression}\` with ${rscript.path} in ${cwd ?? '(no folder)'}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sicher-'));
  const exprFile = path.join(tmp, 'expression.R');
  fs.writeFileSync(exprFile, expression + '\n');
  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Evaluating ${expression.length > 40 ? expression.slice(0, 40) + '…' : expression} in R…`, cancellable: true },
    (_progress, token) =>
      new Promise<{ code?: string; error?: string }>((resolve) => {
        const child = cp.execFile(
          rscript.path!,
          ['--vanilla', script],
          {
            cwd,
            timeout: 120_000,
            maxBuffer: 10 * 1024 * 1024,
            env: { ...process.env, SICHER_EXPR_FILE: exprFile, SICHER_STRICT: String(cfg.get<boolean>('inference.strict', false)), SICHER_PKG: String(isPackage) },
          },
          (err, stdout, stderr) => {
            const m = /<<<SICHER>>>\n([\s\S]*?)\n<<<END>>>/.exec(stdout);
            if (m) resolve({ code: m[1] });
            else resolve({ error: (stderr || err?.message || 'R printed no type').trim() });
          },
        );
        token.onCancellationRequested(() => child.kill());
      }),
  );
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!result.code) {
    log.error(result.error ?? '');
    const lines = (result.error ?? '').split('\n').filter((l) => l.trim());
    const pick = await vscode.window.showErrorMessage(`R could not evaluate the expression: ${lines.slice(-2).join(' ')}`, 'Show Log');
    if (pick) log.show();
    return;
  }

  // Insert above the line of the selection, with its indentation.
  const line = doc.lineAt(editor.selection.start.line);
  const indent = line.text.slice(0, line.firstNonWhitespaceCharacterIndex);
  const code = result.code.replace(/\n/g, `\n${indent}`);
  const snippet = `${indent}${name} <- ${code}\n`;
  // One edit, so one undo: the type above, and `x <- value` becomes `x %:% Name %<-% value`.
  await editor.edit((b) => {
    b.insert(line.range.start, snippet);
    if (target) b.replace(target.operator, `%:% ${name} %<-%`);
  });
  const end = doc.positionAt(doc.offsetAt(line.range.start) + snippet.length - 1);
  editor.selection = new vscode.Selection(line.range.start, end);
  editor.revealRange(new vscode.Range(line.range.start, end));
}

interface AssignmentTarget {
  variable: string;
  /** Range of `<-` or `=` in the document. */
  operator: vscode.Range;
  operatorText: string;
  /** Whether the selection holds the whole assignment, not only its value. */
  inSelection: boolean;
}

/**
 * The plain assignment `x <- value` whose value is selected: either the whole
 * assignment is selected, or only the value and `x <-` precedes it on its line.
 */
function assignmentTarget(doc: vscode.TextDocument, selection: vscode.Selection): AssignmentTarget | undefined {
  if (selection.isEmpty) return undefined;
  const line = doc.lineAt(selection.start.line).text;
  const pattern = /^(\s*)([A-Za-z.][\w.]*)(\s*)(<-|=)/;
  const before = line.slice(0, selection.start.character);
  const selected = doc.getText(selection);
  let m: RegExpExecArray | null;
  if ((m = /^(\s*)([A-Za-z.][\w.]*)(\s*)(<-|=)\s*$/.exec(before))) {
    return target(m, false);
  }
  if (/^\s*$/.test(before) && (m = pattern.exec(before + selected)) && selected.slice(m[0].length - before.length).trim()) {
    return target(m, true);
  }
  return undefined;

  function target(m: RegExpExecArray, inSelection: boolean): AssignmentTarget {
    const start = m[1].length + m[2].length + m[3].length;
    const range = new vscode.Range(selection.start.line, start, selection.start.line, start + m[4].length);
    return { variable: m[2], operator: range, operatorText: m[4], inSelection };
  }
}

function typeNameFor(variable: string): string {
  const words = variable.split(/[._]+/).filter(Boolean);
  const pascal = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return NAME.test(pascal) && pascal !== variable ? pascal : `${pascal || 'New'}Type`;
}

function packageRoot(uri: vscode.Uri, folder: vscode.WorkspaceFolder | undefined): string | undefined {
  if (uri.scheme !== 'file') return undefined;
  let dir = path.dirname(uri.fsPath);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'DESCRIPTION'))) return dir;
    if (dir === folder?.uri.fsPath || path.dirname(dir) === dir) break;
    dir = path.dirname(dir);
  }
  return undefined;
}
