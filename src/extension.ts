import * as vscode from 'vscode';
import { Coverage } from './sicher/analyzer';
import { generateType } from './generateType';
import { annotateAllEdits, CodeActionsProvider } from './providers/codeActions';
import { SELECTOR, toRange } from './providers/common';
import { CompletionProvider } from './providers/completion';
import { DiagnosticsController } from './providers/diagnostics';
import { HoverProvider } from './providers/hover';
import { InlayHintsProvider } from './providers/inlayHints';
import { FieldDefinitionProvider, SignatureHelpProvider, WorkspaceSymbolProvider } from './providers/navigation';
import { LEGEND, SemanticTokensProvider } from './providers/semanticTokens';
import { VariablesView } from './providers/variablesView';
import { isRDocument, SicherWorkspace } from './workspace';

export interface SicherApi {
  workspace: SicherWorkspace;
  diagnostics: DiagnosticsController;
  variables: VariablesView;
}

export function activate(context: vscode.ExtensionContext): SicherApi {
  const log = vscode.window.createOutputChannel('sicher', { log: true });
  const ws = new SicherWorkspace(log);
  const diagnostics = new DiagnosticsController(ws);
  context.subscriptions.push(log, ws, diagnostics);
  void vscode.commands.executeCommand('setContext', 'sicher.loaded', true);

  // The Variables view in the sicher activity bar container.
  const variables = new VariablesView(ws, context.workspaceState);
  context.subscriptions.push(variables, ...variables.register());

  context.subscriptions.push(
    vscode.languages.registerDocumentSemanticTokensProvider(SELECTOR, new SemanticTokensProvider(ws), LEGEND),
    vscode.languages.registerHoverProvider(SELECTOR, new HoverProvider(ws)),
    vscode.languages.registerCompletionItemProvider(SELECTOR, new CompletionProvider(ws), '$', '(', ',', ' '),
    vscode.languages.registerCodeActionsProvider(SELECTOR, new CodeActionsProvider(ws), { providedCodeActionKinds: CodeActionsProvider.kinds }),
    vscode.languages.registerInlayHintsProvider(SELECTOR, new InlayHintsProvider(ws)),
    vscode.languages.registerSignatureHelpProvider(SELECTOR, new SignatureHelpProvider(ws), { triggerCharacters: ['(', ','], retriggerCharacters: [','] }),
    vscode.languages.registerDefinitionProvider(SELECTOR, new FieldDefinitionProvider(ws)),
    vscode.languages.registerWorkspaceSymbolProvider(new WorkspaceSymbolProvider(ws)),
  );

  // ---------------------------------------------------------------------------
  // Status bar: type coverage of the current file
  // ---------------------------------------------------------------------------
  const status = vscode.window.createStatusBarItem('sicher.status', vscode.StatusBarAlignment.Right, 100);
  status.name = 'sicher';
  status.command = 'sicher.menu';
  context.subscriptions.push(status);

  const updateStatus = () => {
    const editor = vscode.window.activeTextEditor;
    const doc = editor?.document;
    const show = vscode.workspace.getConfiguration('sicher').get<boolean>('statusBar', true);
    if (!doc || !isRDocument(doc)) {
      status.hide();
      void vscode.commands.executeCommand('setContext', 'sicher.active', false);
      return;
    }
    const enabled = ws.isEnabled(doc.uri, doc.getText());
    void vscode.commands.executeCommand('setContext', 'sicher.active', enabled);
    if (!show) {
      status.hide();
      return;
    }
    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.isTrusted = { enabledCommands: ['sicher.annotateFile', 'sicher.showCoverage', 'sicher.enableWorkspace', 'sicher.disableWorkspace'] };
    if (enabled) {
      const a = ws.analysis(doc);
      const pct = percent(a.coverage);
      const errors = a.diagnostics.filter((d) => d.severity === 'error').length;
      status.text = `$(shield) ${pct === undefined ? 'sicher' : `${pct}% typed`}${errors ? ` $(error) ${errors}` : ''}`;
      tooltip.appendMarkdown('**sicher** is checking this file\n\n');
      tooltip.appendMarkdown(`Typed variables: ${a.coverage.typedVariables} of ${a.coverage.typedVariables + a.coverage.untypedVariables}  \n`);
      tooltip.appendMarkdown(`Typed functions: ${a.coverage.typedFunctions} of ${a.coverage.typedFunctions + a.coverage.untypedFunctions}\n\n`);
      if (a.coverage.untypedVariables) tooltip.appendMarkdown('[$(wand) Add types to untyped variables](command:sicher.annotateFile) · ');
      tooltip.appendMarkdown('[$(graph) Workspace coverage](command:sicher.showCoverage)');
      status.backgroundColor = undefined;
    } else {
      status.text = '$(circle-slash) sicher';
      tooltip.appendMarkdown('**sicher** is not checking this file: it does not use sicher (no `library(sicher)`, `%:%`, `typed_function()`, ...) and its package does not depend on sicher.\n\n');
      tooltip.appendMarkdown('[Check all R files of this workspace](command:sicher.enableWorkspace)');
    }
    status.tooltip = tooltip;
    status.show();
  };
  let statusTimer: NodeJS.Timeout | undefined;
  const scheduleStatus = () => {
    clearTimeout(statusTimer);
    statusTimer = setTimeout(updateStatus, 300);
  };
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(updateStatus),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document === vscode.window.activeTextEditor?.document) scheduleStatus();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('sicher')) scheduleStatus();
    }),
    ws.onDidChange(scheduleStatus),
    { dispose: () => clearTimeout(statusTimer) },
  );

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------
  const setEnable = async (value: 'always' | 'never' | 'auto') => {
    if (!vscode.workspace.workspaceFolders?.length) {
      await vscode.workspace.getConfiguration('sicher').update('enable', value, vscode.ConfigurationTarget.Global);
      void vscode.window.showInformationMessage(`sicher.enable is now "${value}" in your user settings (no folder is open).`);
      return;
    }
    await vscode.workspace.getConfiguration('sicher').update('enable', value, vscode.ConfigurationTarget.Workspace);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('sicher.enableWorkspace', () => setEnable('always')),
    vscode.commands.registerCommand('sicher.disableWorkspace', () => setEnable('never')),
    vscode.commands.registerCommand('sicher.reindex', () =>
      vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'sicher: indexing R files' }, () => ws.reindex()),
    ),
    vscode.commands.registerCommand('sicher.generateType', () => generateType(context, log)),
    vscode.commands.registerCommand('sicher.annotateFile', async (uri?: vscode.Uri) => {
      const doc = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document;
      if (!doc || !isRDocument(doc)) return;
      const analysis = ws.analysis(doc, { untyped: 'information', isTestFile: false });
      const edits = annotateAllEdits(analysis.diagnostics);
      if (!edits.length) {
        void vscode.window.showInformationMessage('No untyped variables whose type can be inferred in this file.');
        return;
      }
      const edit = new vscode.WorkspaceEdit();
      for (const e of edits) edit.replace(doc.uri, toRange(doc, e.span), e.text);
      await vscode.workspace.applyEdit(edit);
      vscode.window.setStatusBarMessage(`$(check) sicher: annotated ${edits.length} variable${edits.length > 1 ? 's' : ''}`, 4000);
    }),
    vscode.commands.registerCommand('sicher.showCoverage', async () => {
      await ws.ready;
      const rows: { uri: vscode.Uri; c: Coverage; pct: number }[] = [];
      const total: Coverage = { typedVariables: 0, untypedVariables: 0, typedFunctions: 0, untypedFunctions: 0 };
      for (const uri of ws.indexedFiles()) {
        if (!ws.isEnabled(uri)) continue;
        const c = ws.analysis(uri).coverage;
        for (const k of Object.keys(total) as (keyof Coverage)[]) total[k] += c[k];
        const pct = percent(c);
        if (pct !== undefined) rows.push({ uri, c, pct });
      }
      if (!rows.length) {
        void vscode.window.showInformationMessage('No R file checked by sicher has variables or functions yet.');
        return;
      }
      rows.sort((a, b) => a.pct - b.pct);
      const pick = await vscode.window.showQuickPick(
        rows.map((r) => ({
          label: `${r.pct}%`,
          description: vscode.workspace.asRelativePath(r.uri),
          detail: `variables ${r.c.typedVariables}/${r.c.typedVariables + r.c.untypedVariables} · functions ${r.c.typedFunctions}/${r.c.typedFunctions + r.c.untypedFunctions}`,
          uri: r.uri,
        })),
        { title: `sicher type coverage: ${percent(total)}% of variables and functions in ${rows.length} files`, placeHolder: 'Least typed files first: pick one to open it', matchOnDescription: true },
      );
      if (pick) await vscode.window.showTextDocument(pick.uri);
    }),
    vscode.commands.registerCommand('sicher.menu', async () => {
      const doc = vscode.window.activeTextEditor?.document;
      const enabled = !!doc && isRDocument(doc) && ws.isEnabled(doc.uri, doc.getText());
      const setting = vscode.workspace.getConfiguration('sicher', doc?.uri).get<string>('enable', 'auto');
      const items: (vscode.QuickPickItem & { run: () => unknown })[] = [];
      if (enabled) items.push({ label: '$(wand) Add Types to All Untyped Variables', run: () => vscode.commands.executeCommand('sicher.annotateFile') });
      if (vscode.workspace.isTrusted) items.push({ label: '$(beaker) Generate Type from R Expression…', run: () => vscode.commands.executeCommand('sicher.generateType') });
      items.push({ label: '$(graph) Show Workspace Type Coverage', run: () => vscode.commands.executeCommand('sicher.showCoverage') });
      if (setting !== 'always') items.push({ label: '$(check-all) Check All R Files in This Workspace', run: () => vscode.commands.executeCommand('sicher.enableWorkspace') });
      if (setting !== 'never') items.push({ label: '$(circle-slash) Disable sicher in This Workspace', run: () => vscode.commands.executeCommand('sicher.disableWorkspace') });
      if (setting !== 'auto') items.push({ label: '$(debug-restart) Back to Automatic (files that use sicher)', run: () => vscode.workspace.getConfiguration('sicher').update('enable', undefined, vscode.ConfigurationTarget.Workspace) });
      items.push({ label: '$(gear) Settings', run: () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`) });
      items.push({ label: '$(output) Show Log', run: () => log.show() });
      const pick = await vscode.window.showQuickPick(items, { title: enabled ? 'sicher: checking this file' : 'sicher: not checking this file' });
      await pick?.run();
    }),
  );

  void ws.reindex().then(() => {
    diagnostics.refreshAll();
    updateStatus();
  });
  for (const doc of vscode.workspace.textDocuments) diagnostics.schedule(doc, 0);
  updateStatus();

  return { workspace: ws, diagnostics, variables };
}

export function deactivate(): void {
  // Everything is disposed through context.subscriptions.
}

function percent(c: Coverage): number | undefined {
  const typed = c.typedVariables + c.typedFunctions;
  const total = typed + c.untypedVariables + c.untypedFunctions;
  return total ? Math.round((100 * typed) / total) : undefined;
}
