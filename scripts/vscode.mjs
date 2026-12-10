// Launches the VS Code that @vscode/test-electron downloaded into .vscode-test, through Playwright,
// with a throwaway profile. Used by render-icon.mjs and screenshots.mjs.
import { _electron as electron } from 'playwright-core';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '..');

export async function launchVSCode({ folder, settings = {}, extension = true } = {}) {
  const executablePath = await downloadAndUnzipVSCode({ version: '1.150.0', cachePath: join(root, '.vscode-test') });
  const profile = mkdtempSync(join(tmpdir(), 'sicher-shots-'));
  mkdirSync(join(profile, 'data/User'), { recursive: true });
  writeFileSync(join(profile, 'data/User/settings.json'), JSON.stringify(settings, null, 2));
  const args = [
    `--user-data-dir=${join(profile, 'data')}`,
    `--extensions-dir=${join(profile, 'extensions')}`,
    '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--disable-updates',
    '--disable-workspace-trust', '--no-cached-data', '--disable-gpu-sandbox',
  ];
  if (extension) args.push(`--extensionDevelopmentPath=${root}`);
  if (folder) args.push(folder);
  const app = await electron.launch({ executablePath, args, env: { ...process.env, VSCODE_SKIP_PRELAUNCH: '1' } });
  const page = await app.firstWindow();
  return { app, page };
}
