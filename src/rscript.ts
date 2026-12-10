import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const isWindows = process.platform === 'win32';
const exe = isWindows ? 'Rscript.exe' : 'Rscript';

function isFile(p: string | undefined): p is string {
  if (!p) return false;
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function expand(p: string, folder?: vscode.WorkspaceFolder): string {
  let out = p.replace(/^~(?=$|[\\/])/, os.homedir());
  if (folder) out = out.replace(/\$\{workspaceFolder\}/g, folder.uri.fsPath);
  return out.replace(/\$\{env:([^}]+)\}/g, (_, name: string) => process.env[name] ?? '');
}

/** Rscript next to an R executable configured for vscode-R (`r.rpath.*`). */
function fromVscodeR(): string | undefined {
  const key = isWindows ? 'rpath.windows' : process.platform === 'darwin' ? 'rpath.mac' : 'rpath.linux';
  const rpath = vscode.workspace.getConfiguration('r').get<string>(key, '').trim();
  if (!rpath) return undefined;
  const candidate = path.join(path.dirname(expand(rpath)), exe);
  return isFile(candidate) ? candidate : undefined;
}

function fromPath(): string | undefined {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, exe);
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function newestVersionDir(parent: string, prefix: string): string[] {
  try {
    return fs
      .readdirSync(parent)
      .filter((d) => d.startsWith(prefix))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((d) => path.join(parent, d));
  } catch {
    return [];
  }
}

function fromCommonLocations(): string | undefined {
  const candidates: string[] = [];
  if (isWindows) {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')];
    for (const root of roots) {
      if (!root) continue;
      for (const dir of newestVersionDir(path.join(root, 'R'), 'R-')) {
        candidates.push(path.join(dir, 'bin', exe));
      }
    }
  } else {
    candidates.push(
      '/opt/homebrew/bin/Rscript',
      '/usr/local/bin/Rscript',
      '/Library/Frameworks/R.framework/Resources/bin/Rscript',
      '/usr/bin/Rscript',
      '/usr/lib/R/bin/Rscript',
    );
    for (const dir of newestVersionDir('/opt/R', '')) candidates.push(path.join(dir, 'bin', 'Rscript'));
  }
  return candidates.find(isFile);
}

export interface RscriptLookup {
  path?: string;
  /** Where the path came from, for log messages. */
  source: string;
  /** Set when the user configured a path that does not exist. */
  invalidSetting?: string;
}

export function findRscript(configured: string, folder?: vscode.WorkspaceFolder): RscriptLookup {
  if (configured) {
    const p = expand(configured, folder);
    if (isFile(p)) return { path: p, source: 'sicher.rPath' };
    // Allow pointing at the R bin folder or at R itself.
    const sibling = path.join(fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : path.dirname(p), exe);
    if (isFile(sibling)) return { path: sibling, source: 'sicher.rPath' };
    return { source: 'sicher.rPath', invalidSetting: p };
  }
  const r = fromVscodeR();
  if (r) return { path: r, source: 'r.rpath (vscode-R)' };
  const onPath = fromPath();
  if (onPath) return { path: onPath, source: 'PATH' };
  const common = fromCommonLocations();
  if (common) return { path: common, source: 'default install location' };
  return { source: 'none' };
}
