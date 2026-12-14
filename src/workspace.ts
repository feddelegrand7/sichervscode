/**
 * The workspace as sicher sees it: the text of every R file (open editors win
 * over the disk), which files are checked, and cross-file name lookups.
 *
 * Analyses are cheap (well under 1 ms per file on average), so they are cached
 * by a global generation number that changes whenever any file or setting
 * changes, instead of tracking fine-grained dependencies between files.
 */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { analyze, Analysis, AnalyzerOptions, Binding, usesSicher } from './sicher/analyzer';
import { parse } from './r/parser';
import { unparen } from './r/ast';

interface FileEntry {
  uri: vscode.Uri;
  text: string;
  /** Top-level names assigned in the file, for cross-file lookups. */
  names: Set<string>;
  analysis?: Analysis;
  analysisKey?: string;
}

const MAX_FILES = 5000;
const R_GLOB = '**/*.{R,r}';

export function isRDocument(doc: vscode.TextDocument): boolean {
  return doc.languageId === 'r' && (doc.uri.scheme === 'file' || doc.uri.scheme === 'untitled' || doc.uri.scheme === 'vscode-vfs' || doc.uri.scheme === 'vscode-remote');
}

export function isTestFile(uri: vscode.Uri): boolean {
  return /[\\/]tests[\\/]/.test(uri.path) || /^(test|helper|setup)[-_]/.test(path.basename(uri.path));
}

export class SicherWorkspace implements vscode.Disposable {
  private readonly files = new Map<string, FileEntry>();
  private readonly byName = new Map<string, Set<string>>();
  private readonly analyzing = new Set<string>();
  private readonly descriptionCache = new Map<string, boolean>();
  private generation = 0;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly changed = new vscode.EventEmitter<vscode.Uri | undefined>();
  private changeTimer: NodeJS.Timeout | undefined;
  private pendingChanges = new Set<string>();
  /** Fires (debounced) when a file or setting changes: other files' results may change too. */
  readonly onDidChange = this.changed.event;
  ready: Promise<void> = Promise.resolve();

  constructor(private readonly log: vscode.LogOutputChannel) {
    this.disposables.push(
      this.changed,
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (!isRDocument(e.document) || e.contentChanges.length === 0) return;
        this.setText(e.document.uri, e.document.getText());
      }),
      vscode.workspace.onDidOpenTextDocument((doc) => {
        if (isRDocument(doc)) this.setText(doc.uri, doc.getText());
      }),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        // The editor may have held unsaved text: go back to the file on disk.
        if (isRDocument(doc) && doc.uri.scheme !== 'untitled') void this.readFromDisk(doc.uri);
        else if (doc.uri.scheme === 'untitled') this.remove(doc.uri);
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('sicher')) {
          if (e.affectsConfiguration('sicher.exclude')) void this.reindex();
          else this.touch(undefined);
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.reindex()),
    );
    if (vscode.workspace.workspaceFolders?.length) {
      const watcher = vscode.workspace.createFileSystemWatcher(R_GLOB);
      const descriptions = vscode.workspace.createFileSystemWatcher('**/DESCRIPTION');
      const reload = (uri: vscode.Uri) => {
        if (!this.isOpen(uri) && !this.isExcluded(uri)) void this.readFromDisk(uri);
      };
      const forgetDescriptions = () => {
        this.descriptionCache.clear();
        this.touch(undefined);
      };
      this.disposables.push(
        watcher,
        watcher.onDidCreate(reload),
        watcher.onDidChange(reload),
        watcher.onDidDelete((uri) => this.remove(uri)),
        descriptions,
        descriptions.onDidCreate(forgetDescriptions),
        descriptions.onDidChange(forgetDescriptions),
        descriptions.onDidDelete(forgetDescriptions),
      );
    }
  }

  dispose(): void {
    clearTimeout(this.changeTimer);
    for (const d of this.disposables) d.dispose();
  }

  // ---------------------------------------------------------------------------
  // Indexing
  // ---------------------------------------------------------------------------

  /** Reads every R file of the workspace (open documents first). */
  reindex(): Promise<void> {
    this.ready = (async () => {
      const started = Date.now();
      this.files.clear();
      this.byName.clear();
      this.descriptionCache.clear();
      for (const doc of vscode.workspace.textDocuments) if (isRDocument(doc)) this.setText(doc.uri, doc.getText(), false);
      if (vscode.workspace.workspaceFolders?.length) {
        const exclude = this.excludeGlob();
        const uris = await vscode.workspace.findFiles(R_GLOB, exclude, MAX_FILES);
        if (uris.length >= MAX_FILES) this.log.warn(`Indexed the first ${MAX_FILES} R files only.`);
        await Promise.all(uris.filter((u) => !this.files.has(u.toString())).map((u) => this.readFromDisk(u, false)));
      }
      this.log.info(`Indexed ${this.files.size} R files in ${Date.now() - started} ms.`);
      this.touch(undefined);
    })();
    return this.ready;
  }

  private excludeGlob(): string | undefined {
    const patterns = vscode.workspace.getConfiguration('sicher').get<string[]>('exclude', []);
    return patterns.length ? `{${patterns.join(',')}}` : undefined;
  }

  private isExcluded(uri: vscode.Uri): boolean {
    const patterns = vscode.workspace.getConfiguration('sicher', uri).get<string[]>('exclude', []);
    const p = uri.path;
    return patterns.some((g) => globToRegExp(g).test(p));
  }

  private isOpen(uri: vscode.Uri): boolean {
    const key = uri.toString();
    return vscode.workspace.textDocuments.some((d) => d.uri.toString() === key && !d.isClosed);
  }

  private async readFromDisk(uri: vscode.Uri, notify = true): Promise<void> {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > 2_000_000) return; // generated or data files
      this.setText(uri, new TextDecoder('utf-8').decode(bytes), notify);
    } catch {
      this.remove(uri);
    }
  }

  private setText(uri: vscode.Uri, text: string, notify = true): void {
    const key = uri.toString();
    const old = this.files.get(key);
    if (old && old.text === text) return;
    if (old) for (const n of old.names) this.byName.get(n)?.delete(key);
    const names = topLevelNames(text);
    this.files.set(key, { uri, text, names });
    for (const n of names) {
      let set = this.byName.get(n);
      if (!set) this.byName.set(n, (set = new Set()));
      set.add(key);
    }
    if (notify) this.touch(uri);
    else this.generation++;
  }

  private remove(uri: vscode.Uri): void {
    const key = uri.toString();
    const old = this.files.get(key);
    if (!old) return;
    for (const n of old.names) this.byName.get(n)?.delete(key);
    this.files.delete(key);
    this.touch(uri);
  }

  private touch(uri: vscode.Uri | undefined): void {
    this.generation++;
    this.pendingChanges.add(uri?.toString() ?? '*');
    clearTimeout(this.changeTimer);
    this.changeTimer = setTimeout(() => {
      const all = this.pendingChanges.has('*') || this.pendingChanges.size > 1;
      const only = [...this.pendingChanges][0];
      this.pendingChanges.clear();
      this.changed.fire(all ? undefined : vscode.Uri.parse(only));
    }, 300);
  }

  // ---------------------------------------------------------------------------
  // Analysis
  // ---------------------------------------------------------------------------

  textOf(uri: vscode.Uri): string | undefined {
    return this.files.get(uri.toString())?.text;
  }

  options(uri: vscode.Uri): AnalyzerOptions {
    const cfg = vscode.workspace.getConfiguration('sicher', uri);
    const test = isTestFile(uri);
    return {
      file: uri.toString(),
      untyped: cfg.get<AnalyzerOptions['untyped']>('untypedCode', 'information'),
      strictInference: cfg.get<boolean>('inference.strict', false),
      isTestFile: test && !cfg.get<boolean>('untypedCodeInTests', false),
    };
  }

  /** The analysis of an open document, or of an indexed file. */
  analysis(doc: vscode.TextDocument | vscode.Uri, overrides: Partial<AnalyzerOptions> = {}): Analysis {
    const uri = doc instanceof vscode.Uri ? doc : doc.uri;
    const key = uri.toString();
    let entry = this.files.get(key);
    if (!(doc instanceof vscode.Uri)) {
      const text = doc.getText();
      if (!entry || entry.text !== text) {
        this.setText(uri, text);
        entry = this.files.get(key)!;
      }
    }
    if (!entry) return analyze('', { file: key, untyped: 'off' });
    const custom = Object.keys(overrides).length > 0;
    const cacheKey = `${this.generation}`;
    if (!custom && entry.analysis && entry.analysisKey === cacheKey) return entry.analysis;
    this.analyzing.add(key);
    try {
      const result = analyze(entry.text, {
        ...this.options(uri),
        ...overrides,
        workspace: {
          resolve: (name) => this.resolve(name, key),
          typeNames: () => this.typeNames(key),
        },
      });
      if (!custom) {
        entry.analysis = result;
        entry.analysisKey = cacheKey;
      }
      return result;
    } finally {
      this.analyzing.delete(key);
    }
  }

  /** A type, typed function or typed variable defined at the top level of another file. */
  resolve(name: string, from: string): Binding | undefined {
    const keys = this.byName.get(name);
    if (!keys) return undefined;
    const fromDir = path.posix.dirname(vscode.Uri.parse(from).path);
    // Prefer definitions close to the file asking (same package or folder).
    const ordered = [...keys].filter((k) => k !== from && !this.analyzing.has(k)).sort((a, b) => closeness(b, fromDir) - closeness(a, fromDir));
    for (const k of ordered) {
      const entry = this.files.get(k);
      if (!entry) continue;
      const b = this.analysis(entry.uri).topLevel.get(name);
      if (b && (b.kind === 'type' || b.kind === 'factory' || b.kind === 'typedFn' || b.kind === 'typedVar')) return b;
    }
    return undefined;
  }

  typeNames(from?: string): string[] {
    const out: string[] = [];
    for (const [name, keys] of this.byName) {
      if (!/^[A-Z]/.test(name)) continue; // sicher types are capitalised by convention; avoids analysing every file
      for (const k of keys) {
        if (k === from || this.analyzing.has(k)) continue;
        const entry = this.files.get(k);
        const b = entry && this.analysis(entry.uri).topLevel.get(name);
        if (b && (b.kind === 'type' || b.kind === 'factory')) {
          out.push(name);
          break;
        }
      }
    }
    return out;
  }

  /** Every indexed file, for workspace-wide commands. */
  indexedFiles(): vscode.Uri[] {
    return [...this.files.values()].map((f) => f.uri);
  }

  // ---------------------------------------------------------------------------
  // Enablement
  // ---------------------------------------------------------------------------

  /** Does sicher check this file? */
  isEnabled(uri: vscode.Uri, text = this.textOf(uri)): boolean {
    const setting = vscode.workspace.getConfiguration('sicher', uri).get<string>('enable', 'auto');
    if (setting === 'never') return false;
    if (/^#+\s*sicher\s*:\s*off\b/im.test(text ?? '')) return false;
    if (setting === 'always') return true;
    if (/^#+\s*sicher\s*:\s*(on|strict)\b/im.test(text ?? '')) return true;
    return usesSicher(text ?? '') || this.packageUsesSicher(uri);
  }

  /** Is the file part of an R package that is sicher or depends on it? */
  packageUsesSicher(uri: vscode.Uri): boolean {
    if (uri.scheme !== 'file') return false;
    const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    const visited: string[] = [];
    const finish = (value: boolean) => {
      for (const d of visited) this.descriptionCache.set(d, value);
      return value;
    };
    let dir = path.dirname(uri.fsPath);
    for (let i = 0; i < 6; i++) {
      const cached = this.descriptionCache.get(dir);
      if (cached !== undefined) return finish(cached);
      visited.push(dir);
      const description = readIfExists(path.join(dir, 'DESCRIPTION'));
      if (description !== undefined) return finish(dependsOnSicher(description));
      if (dir === root || path.dirname(dir) === dir) break;
      dir = path.dirname(dir);
    }
    return finish(false);
  }
}

function readIfExists(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

export function dependsOnSicher(description: string): boolean {
  if (/^Package:\s*sicher\s*$/m.test(description)) return true;
  // Fields continue on indented lines.
  const fields = description.replace(/\r/g, '').split(/\n(?=\S)/);
  return fields.some((f) => /^(Depends|Imports|Suggests|LinkingTo|Config\/Needs\/\w+):/.test(f) && /(^|[\s,:])sicher(\s|\(|,|$)/m.test(f.replace(/^[^:]+:/, ' ')));
}

function topLevelNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const stmt of parse(text).body) {
    let s = unparen(stmt);
    if (s.kind === 'binary' && s.op === '%<-%') {
      const ann = unparen(s.left);
      if (ann.kind === 'binary' && ann.op === '%:%' && ann.left.kind === 'ident') names.add(ann.left.name);
      continue;
    }
    if (s.kind === 'binary' && s.op === '%:%') {
      if (s.left.kind === 'ident') names.add(s.left.name);
      continue;
    }
    if (s.kind === 'binary' && (s.op === '<-' || s.op === '=' || s.op === '<<-')) {
      s = unparen(s.left);
      if (s.kind === 'ident') names.add(s.name);
      else if (s.kind === 'str') names.add(s.value);
    }
  }
  return names;
}

/** Length of the common directory prefix: definitions in the same package or folder win. */
function closeness(key: string, dir: string): number {
  const p = path.posix.dirname(vscode.Uri.parse(key).path);
  let i = 0;
  while (i < p.length && i < dir.length && p[i] === dir[i]) i++;
  return i;
}

function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') re += '(?:';
    else if (c === '}') re += ')';
    else if (c === ',') re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
