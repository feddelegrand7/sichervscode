import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import type { SicherApi } from '../../../src/extension';

const root = process.env.SICHER_TEST_WORKSPACE!;
const file = (...p: string[]) => vscode.Uri.file(path.join(root, ...p));

async function api(): Promise<SicherApi> {
  const ext = vscode.extensions.getExtension<SicherApi>('feddelegrand7.sicher-vscode')!;
  const a = await ext.activate();
  await a.workspace.ready;
  return a;
}

/** Waits until the diagnostics of `uri` satisfy `ok`. */
async function diagnostics(uri: vscode.Uri, ok: (d: vscode.Diagnostic[]) => boolean = (d) => d.length > 0, ms = 10_000): Promise<vscode.Diagnostic[]> {
  const deadline = Date.now() + ms;
  for (;;) {
    const d = vscode.languages.getDiagnostics(uri).filter((x) => x.source === 'sicher');
    if (ok(d) || Date.now() > deadline) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const code = (d: vscode.Diagnostic) => (typeof d.code === 'object' ? String(d.code.value) : String(d.code));

function positionOf(doc: vscode.TextDocument, needle: string, delta = 0): vscode.Position {
  const i = doc.getText().indexOf(needle);
  assert.ok(i >= 0, `${needle} not found`);
  return doc.positionAt(i + delta);
}

suite('sicher extension', () => {
  suiteSetup(async () => {
    await api();
  });

  test('checks package files with types from other files of the package', async () => {
    const uri = file('demo', 'R', 'users.R');
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    const diags = await diagnostics(uri, (d) => d.filter((x) => !code(x).startsWith('untyped')).length >= 5);
    const errors = diags.filter((d) => !code(d).startsWith('untyped')).map((d) => `${code(d)}: ${d.message}`);
    assert.deepStrictEqual(errors, [
      `type-mismatch: Type error in 'user$status': Expected enum["active", "inactive"], got string. Did you mean "active"?`,
      "unknown-field: 'nmae' is not a field of User (fields: id, name, email, status): admin$nmae is always NULL. Did you mean 'name'?",
      "type-mismatch: Type error in 'last': Expected string, got double",
      "annotation-assign: Use %<-% to assign to a typed annotation: 'count %:% Integer <- …' fails with \"object 'count' not found\".",
      "not-exhaustive: match_type() is not exhaustive: no handler for 'inactive'. Add a handler for each case or a .default handler",
    ]);
    const untyped = diags.filter((d) => code(d) === 'untyped-function');
    assert.strictEqual(untyped.length, 1);
    assert.strictEqual(untyped[0].severity, vscode.DiagnosticSeverity.Information);
  });

  test('does not check R files that do not use sicher', async () => {
    const uri = file('scripts', 'plain.R');
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await new Promise((r) => setTimeout(r, 800));
    assert.deepStrictEqual(await diagnostics(uri, () => false, 0), []);
  });

  test('hover shows the type of a typed variable and of a field', async () => {
    const doc = await vscode.workspace.openTextDocument(file('demo', 'R', 'users.R'));
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, positionOf(doc, 'admin %:%', 1));
    const text = hovers.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : c.value))).join('\n');
    assert.match(text, /admin %:% User/);
    assert.match(text, /status: Status/);
    assert.match(text, /`User` is defined in \[demo\/R\/types\.R\]/);
  });

  test('completes types after %:% and fields after $', async () => {
    const doc = await vscode.workspace.openTextDocument({ language: 'r', content: 'library(sicher)\nPoint <- create_list_type(list(x = Numeric, y = Numeric))\np2 %:% Point %<-% list(x = 1, y = 2)\np2$\np %:% ' });
    const types = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(4, 6));
    const labels = types.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
    for (const l of ['String', 'Optional', 'Point']) assert.ok(labels.includes(l), `${l} in ${labels.slice(0, 20).join(', ')}`);
    const fields = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(3, 3));
    const fieldLabels = fields.items.filter((i) => i.kind === vscode.CompletionItemKind.Field).map((i) => i.label);
    assert.deepStrictEqual(fieldLabels, ['x', 'y']);
  });

  test('quick fix replaces <- with %<-%', async () => {
    const doc = await vscode.workspace.openTextDocument({ language: 'r', content: 'library(sicher)\ncount %:% Integer <- 0L\n' });
    await vscode.window.showTextDocument(doc);
    await diagnostics(doc.uri);
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, new vscode.Range(1, 18, 1, 20));
    const fix = actions.find((a) => a.title === 'Replace with %<-%');
    assert.ok(fix?.edit, actions.map((a) => a.title).join(', '));
    await vscode.workspace.applyEdit(fix.edit);
    assert.strictEqual(doc.lineAt(1).text, 'count %:% Integer %<-% 0L');
    await diagnostics(doc.uri, (d) => d.length === 0);
  });

  test('colours types and the annotation operators', async () => {
    const doc = await vscode.workspace.openTextDocument(file('demo', 'R', 'users.R'));
    const legend = await vscode.commands.executeCommand<vscode.SemanticTokensLegend>('vscode.provideDocumentSemanticTokensLegend', doc.uri);
    const tokens = await vscode.commands.executeCommand<vscode.SemanticTokens>('vscode.provideDocumentSemanticTokens', doc.uri);
    const found = new Set<string>();
    let line = 0;
    let char = 0;
    for (let i = 0; i < tokens.data.length; i += 5) {
      line += tokens.data[i];
      char = tokens.data[i] === 0 ? char + tokens.data[i + 1] : tokens.data[i + 1];
      const range = new vscode.Range(line, char, line, char + tokens.data[i + 2]);
      found.add(`${doc.getText(range)}:${legend.tokenTypes[tokens.data[i + 3]]}`);
    }
    for (const t of ['User:sicherType', '%:%:sicherOperator', '%<-%:sicherOperator', 'Status:sicherType']) assert.ok(found.has(t), `${t} in ${[...found].join(' ')}`);
  });

  test('the Variables view lists the variables of the active file', async () => {
    const a = await api();
    const uri = file('demo', 'R', 'users.R');
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    await vscode.commands.executeCommand('sicher.variables.focus');
    const deadline = Date.now() + 10_000;
    while (a.variables.document?.uri.toString() !== uri.toString() || !a.variables.nodes.length) {
      if (Date.now() > deadline) assert.fail('the Variables view did not show users.R');
      await new Promise((r) => setTimeout(r, 100));
    }
    const groups = a.variables.nodes;
    assert.deepStrictEqual(groups.map((g) => g.label), ['Typed', 'Untyped']);
    const admin = groups[0].children.find((n) => n.label === 'admin')!;
    assert.match(admin.description, /^User · line 6/);
    assert.deepStrictEqual(admin.children.map((n) => n.label), ['id', 'name', 'email', 'status']);
    const makeUser = groups[1].children.find((n) => n.label === 'make_user')!;
    assert.strictEqual(makeUser.children.find((n) => n.label === 'user')?.icon, 'error');
    assert.ok((a.variables.view.badge?.value ?? 0) > 0, 'error badge');
    assert.match(a.variables.view.message ?? '', /typed · .* untyped/);

    // A click goes to the variable.
    await vscode.commands.executeCommand('sicher.variables.reveal', admin);
    assert.strictEqual(editor.document.getText(editor.selection), 'admin');
  });

  test('re-checks a file when a type it uses changes in another file', async () => {
    const users = file('demo', 'R', 'users.R');
    await vscode.workspace.openTextDocument(users);
    const typesDoc = await vscode.workspace.openTextDocument(file('demo', 'R', 'types.R'));
    const editor = await vscode.window.showTextDocument(typesDoc);
    // Allow "actve" as a status: the error in users.R goes away.
    const range = new vscode.Range(positionOf(typesDoc, '"inactive"'), positionOf(typesDoc, '"inactive"', '"inactive"'.length));
    await editor.edit((b) => b.replace(range, '"inactive", "actve"'));
    const diags = await diagnostics(users, (d) => !d.some((x) => x.message.includes("'user$status'")));
    assert.ok(!diags.some((x) => x.message.includes("'user$status'")), diags.map((d) => d.message).join('\n'));
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });
});
