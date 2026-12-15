import * as path from 'path';
import * as vscode from 'vscode';
import { indexTree, nodeAtLine, VarIcon, VariableFilter, VarNode, variableTree } from '../sicher/variables';
import { isRDocument, SicherWorkspace } from '../workspace';
import { locationOf, toRange } from './common';

const ICONS: Record<VarIcon, [string, string?]> = {
  'group-typed': ['shield', 'symbolIcon.variableForeground'],
  'group-untyped': ['circle-large-outline', 'descriptionForeground'],
  'group-types': ['symbol-class', 'symbolIcon.classForeground'],
  typed: ['symbol-variable', 'symbolIcon.variableForeground'],
  readonly: ['lock', 'symbolIcon.variableForeground'],
  unset: ['warning', 'problemsWarningIcon.foreground'],
  error: ['error', 'problemsErrorIcon.foreground'],
  field: ['symbol-field', 'symbolIcon.fieldForeground'],
  inferred: ['symbol-variable', 'descriptionForeground'],
  typedFunction: ['symbol-function', 'symbolIcon.functionForeground'],
  function: ['symbol-function', 'descriptionForeground'],
  param: ['symbol-parameter', 'symbolIcon.variableForeground'],
  type: ['symbol-class', 'symbolIcon.classForeground'],
  assignments: ['history', 'descriptionForeground'],
  ok: ['pass', 'testing.iconPassed'],
};

const FILTERS: { value: VariableFilter; label: string; description: string }[] = [
  { value: 'all', label: 'All Variables', description: 'typed and untyped, and the types of the file' },
  { value: 'typed', label: 'Typed Only', description: 'variables and functions with a sicher type, and types' },
  { value: 'untyped', label: 'Untyped Only', description: 'variables and functions without a type' },
];

type ViewState = 'noFile' | 'notChecked' | 'empty' | 'ready';

/** The Variables view: every variable of the active R file, with its sicher type, value and assignments. */
export class VariablesView implements vscode.TreeDataProvider<VarNode>, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<VarNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly view: vscode.TreeView<VarNode>;
  private roots: VarNode[] = [];
  private parents = new Map<VarNode, VarNode | undefined>();
  private doc: vscode.TextDocument | undefined;
  private filter: VariableFilter;
  private refreshTimer: NodeJS.Timeout | undefined;
  private followTimer: NodeJS.Timeout | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly ws: SicherWorkspace,
    private readonly memento: vscode.Memento,
  ) {
    this.filter = memento.get<VariableFilter>('sicher.variables.filter', 'all');
    this.view = vscode.window.createTreeView('sicher.variables', { treeDataProvider: this, showCollapseAll: true });
    this.disposables.push(
      this.view,
      this.changed,
      vscode.window.onDidChangeActiveTextEditor((e) => this.setEditor(e)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === this.doc) this.schedule();
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        if (d === this.doc) {
          this.doc = undefined;
          this.schedule(0);
        }
      }),
      ws.onDidChange(() => this.schedule()),
      vscode.window.onDidChangeTextEditorSelection((e) => this.follow(e)),
      this.view.onDidChangeVisibility((e) => {
        const editor = vscode.window.activeTextEditor;
        if (e.visible && editor) this.selectAt(editor, editor.selections);
      }),
      { dispose: () => (clearTimeout(this.refreshTimer), clearTimeout(this.followTimer)) },
    );
    this.setEditor(vscode.window.activeTextEditor);
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
  }

  /** The nodes shown, for tests. */
  get nodes(): VarNode[] {
    return this.roots;
  }

  get document(): vscode.TextDocument | undefined {
    return this.doc;
  }

  // ---------------------------------------------------------------------------
  // Following the active editor
  // ---------------------------------------------------------------------------

  private setEditor(editor: vscode.TextEditor | undefined): void {
    // Focus moving to the view itself (or a panel) leaves no active editor: keep the file.
    if (!editor) return;
    const doc = isRDocument(editor.document) ? editor.document : undefined;
    if (doc === this.doc && doc) return;
    this.doc = doc;
    this.schedule(0);
  }

  private schedule(delay = 300): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), delay);
  }

  refresh(): void {
    clearTimeout(this.refreshTimer);
    const doc = this.doc;
    let state: ViewState = 'ready';
    let errors = 0;
    this.roots = [];
    this.view.message = undefined;
    if (!doc) state = 'noFile';
    else if (!this.ws.isEnabled(doc.uri, doc.getText())) state = 'notChecked';
    else {
      const { roots, summary } = variableTree(this.ws.analysis(doc), doc.getText(), this.filter, doc.uri.toString());
      this.roots = roots;
      errors = summary.errors;
      if (!summary.typed && !summary.untyped && !roots.length) state = 'empty';
      else {
        const parts = [`${summary.typed} typed`, `${summary.untyped} untyped`];
        if (errors) parts.push(`${errors} type error${errors === 1 ? '' : 's'}`);
        this.view.message = parts.join(' · ');
      }
    }
    const filterLabel = this.filter === 'all' ? '' : ` · ${this.filter} only`;
    this.view.description = doc ? `${path.posix.basename(doc.uri.path)}${filterLabel}` : undefined;
    this.view.badge = errors ? { value: errors, tooltip: `${errors} sicher type error${errors === 1 ? '' : 's'} in this file` } : undefined;
    void vscode.commands.executeCommand('setContext', 'sicher.variables.state', state);
    this.parents = indexTree(this.roots);
    this.changed.fire(undefined);
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document === doc) this.selectAt(editor, editor.selections);
  }

  /** Moving the cursor selects the variable on that line. */
  private follow(e: vscode.TextEditorSelectionChangeEvent): void {
    if (e.textEditor.document !== this.doc) return;
    clearTimeout(this.followTimer);
    this.followTimer = setTimeout(() => this.selectAt(e.textEditor, e.selections), 150);
  }

  private selectAt(editor: vscode.TextEditor, selections: readonly vscode.Selection[]): void {
    const doc = this.doc;
    if (!doc || editor.document !== doc || !this.view.visible || !selections.length) return;
    const sel = selections[0];
    const node = nodeAtLine(this.roots, doc.getText(), { start: doc.offsetAt(sel.start), end: doc.offsetAt(sel.end) });
    if (node && this.view.selection[0]?.id !== node.id) void this.view.reveal(node, { select: true, focus: false, expand: false }).then(undefined, () => undefined);
  }

  // ---------------------------------------------------------------------------
  // TreeDataProvider
  // ---------------------------------------------------------------------------

  getChildren(node?: VarNode): VarNode[] {
    return node ? node.children : this.roots;
  }

  getParent(node: VarNode): VarNode | undefined {
    return this.parents.get(node);
  }

  getTreeItem(n: VarNode): vscode.TreeItem {
    const state = n.children.length ? (n.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed) : vscode.TreeItemCollapsibleState.None;
    const item = new vscode.TreeItem(n.label, state);
    item.id = n.id;
    item.description = n.description;
    if (n.tooltip) item.tooltip = new vscode.MarkdownString(n.tooltip);
    const [icon, color] = ICONS[n.icon];
    item.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
    if (n.span) item.command = { command: 'sicher.variables.reveal', title: 'Go to', arguments: [n] };
    const flags: string[] = [];
    if (n.addType) flags.push('addType');
    if (n.typeText) flags.push('copyType');
    if (n.path) flags.push('copyPath');
    if (n.definition) flags.push('definition');
    item.contextValue = flags.join(' ');
    item.accessibilityInformation = { label: n.description ? `${n.label}, ${n.description}` : n.label };
    return item;
  }

  // ---------------------------------------------------------------------------
  // Commands
  // ---------------------------------------------------------------------------

  async reveal(n: VarNode): Promise<void> {
    const doc = this.doc;
    if (!doc || !n.span) return;
    const range = toRange(doc, n.span);
    await vscode.window.showTextDocument(doc, { selection: range, preserveFocus: true, preview: false });
  }

  async addType(n: VarNode): Promise<void> {
    const doc = this.doc;
    if (!doc || !n.addType) return;
    const edit = new vscode.WorkspaceEdit();
    for (const e of n.addType.edits) edit.replace(doc.uri, toRange(doc, e.span), e.text);
    if (await vscode.workspace.applyEdit(edit)) vscode.window.setStatusBarMessage(`$(check) sicher: ${n.addType.title}`, 4000);
  }

  async goToTypeDefinition(n: VarNode): Promise<void> {
    if (!n.definition) return;
    const loc = locationOf(this.ws, n.definition.file, n.definition.span, this.doc);
    if (loc) await vscode.window.showTextDocument(loc.uri, { selection: loc.range });
  }

  async copy(text: string | undefined, what: string): Promise<void> {
    if (!text) return;
    await vscode.env.clipboard.writeText(text);
    vscode.window.setStatusBarMessage(`$(clippy) Copied ${what}: ${text}`, 3000);
  }

  async pickFilter(): Promise<void> {
    const pick = await vscode.window.showQuickPick(
      FILTERS.map((f) => ({ ...f, label: `${f.value === this.filter ? '$(check) ' : ''}${f.label}` })),
      { title: 'sicher: Show in the Variables view' },
    );
    if (!pick) return;
    this.filter = pick.value;
    await this.memento.update('sicher.variables.filter', pick.value);
    this.refresh();
  }

  register(): vscode.Disposable[] {
    return [
      vscode.commands.registerCommand('sicher.variables.reveal', (n: VarNode) => this.reveal(n)),
      vscode.commands.registerCommand('sicher.variables.addType', (n: VarNode) => this.addType(n)),
      vscode.commands.registerCommand('sicher.variables.goToTypeDefinition', (n: VarNode) => this.goToTypeDefinition(n)),
      vscode.commands.registerCommand('sicher.variables.copyType', (n: VarNode) => this.copy(n.typeText, 'type')),
      vscode.commands.registerCommand('sicher.variables.copyPath', (n: VarNode) => this.copy(n.path, 'path')),
      vscode.commands.registerCommand('sicher.variables.filter', () => this.pickFilter()),
    ];
  }
}
