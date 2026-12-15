// Takes the README screenshots: opens examples/ in VS Code with the extension and drives the editor.
//   npm run compile && node scripts/screenshots.mjs [scene ...]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchVSCode, root } from './vscode.mjs';

const OUT = join(root, 'images');
const WIDTH = 1400, HEIGHT = 780;
const only = new Set(process.argv.slice(2));
mkdirSync(OUT, { recursive: true });

const settings = {
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.layoutControl.enabled': false,
  'workbench.editor.enablePreview': false,
  'window.commandCenter': false,
  'chat.disableAIFeatures': true,
  'chat.commandCenter.enabled': false,
  'extensions.ignoreRecommendations': true,
  'git.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'editor.fontSize': 14,
  'editor.lineHeight': 22,
  'editor.minimap.enabled': false,
  'editor.hover.delay': 50,
  'editor.inlayHints.enabled': 'on',
  'editor.stickyScroll.enabled': false,
  'editor.renderWhitespace': 'none',
  'editor.guides.indentation': false,
  'breadcrumbs.enabled': false,
  'explorer.compactFolders': false,
};

const { app, page } = await launchVSCode({ folder: join(root, 'examples'), settings });
const wait = (ms) => page.waitForTimeout(ms);
const press = async (...keys) => { for (const k of keys) { await page.keyboard.press(k); await wait(80); } };

async function command(title) {
  await press('Meta+Shift+P');
  await page.keyboard.type(title, { delay: 5 });
  await wait(400);
  await press('Enter');
  await wait(400);
}
async function open(file, line = 1, col = 1) {
  await press('Meta+P');
  await page.keyboard.type(`${file}:${line}:${col}`, { delay: 5 });
  await wait(500);
  await press('Enter');
  await wait(900);
}
async function goto(line, col) {
  await press('Control+G');
  await page.keyboard.type(`${line}:${col}`, { delay: 5 });
  await press('Enter');
  await wait(200);
}
async function hover() {
  await press('Meta+K', 'Meta+I');
  await wait(1200);
}
async function shot(name, clip) {
  await wait(300);
  await page.screenshot({ path: join(OUT, `${name}.png`), clip });
  console.log('wrote', `images/${name}.png`);
}
async function reset() {
  await press('Escape', 'Escape');
  await command('File: Revert File');
  await command('View: Close All Editors');
  if (await page.locator('.part.panel').isVisible()) await press('Meta+J');
}
const scene = async (name, fn) => {
  if (only.size && !only.has(name)) return;
  try { await fn(); } catch (e) { console.error(name, 'failed:', e.message); }
  await reset();
};

try {
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(w, h);
    win.center();
  }, [WIDTH, HEIGHT]);
  await page.setViewportSize?.({ width: WIDTH, height: HEIGHT }).catch(() => {});
  await page.locator('.monaco-workbench').waitFor();
  await wait(2500);
  if (await page.locator('.part.auxiliarybar').isVisible()) await press('Alt+Meta+B');
  await wait(500);

  // 1. Live checks: squiggles, the Problems panel and a hover on an error.
  await scene('live-checks', async () => {
    await open('01-live-checks.R', 5, 30);
    await page.locator('.statusbar').getByText(/typed/).waitFor({ timeout: 20000 });
    await press('Meta+Shift+M');
    await wait(800);
    await open('01-live-checks.R', 5, 35);
    await hover();
    await shot('live-checks');
  });

  // 2. Hover on a typed function call, inlay hints on the definitions.
  await scene('hover', async () => {
    await open('02-typed-functions.R', 15, 3);
    await hover();
    await shot('hover');
  });

  // 3. Field completion after `x$`.
  await scene('completion', async () => {
    await open('01-live-checks.R', 14, 1);
    await press('End', 'Enter', 'Enter');
    await page.keyboard.type('grace$', { delay: 40 });
    await wait(1200);
    await shot('completion-fields');
  });

  // 4. Type completion after `%:%`.
  await scene('type-completion', async () => {
    await open('01-live-checks.R', 14, 1);
    await press('End', 'Enter', 'Enter');
    await page.keyboard.type('owner %:% ', { delay: 40 });
    await press('Control+Space');
    await wait(1200);
    await shot('completion-types');
  });

  // 5. Untyped code: inlay hints and the quick fix.
  await scene('quick-fix', async () => {
    await open('03-untyped-code.R', 6, 1);
    await wait(800);
    await press('Meta+.');
    await wait(1200);
    await shot('quick-fix');
  });

  // 6. match_type(): the missing case, and its completion.
  await scene('match-type', async () => {
    await open('04-match-type.R', 7, 33);
    await press('End');
    await page.keyboard.type(',', { delay: 40 });
    await wait(300);
    await press('Escape', 'Escape', 'Enter');
    await wait(300);
    await press('Control+Space');
    await wait(1200);
    await shot('match-type');
  });

  // 7. Signature help for a typed function.
  await scene('signature-help', async () => {
    await open('02-typed-functions.R', 16, 1);
    await press('End', 'Enter', 'Enter');
    await page.keyboard.type('area(3, ', { delay: 40 });
    await wait(1200);
    await shot('signature-help');
  });

  // 8. Generate a type from an R expression (needs R and sicher).
  await scene('generate-type', async () => {
    await open('05-generate-type.R', 7, 11);
    for (let i = 0; i < 6; i++) await press('Shift+ArrowDown');
    await press('Shift+End');
    await command('sicher: Generate Type from R Expression');
    await wait(500);
    await press('Enter'); // accept the suggested name
    await page.locator('.monaco-editor .view-line').getByText('create_dataframe_type').first().waitFor({ timeout: 30000 });
    await press('Escape');
    await goto(1, 1);
    await wait(1500);
    await shot('generate-type');
  });

  // 9. The Variables view, with nested fields and the assignments of a variable with an error.
  await scene('variables', async () => {
    await open('06-variables.R', 7, 1);
    await command('sicher: Focus on Variables View');
    await wait(1200);
    const row = (name) => page.getByRole('treeitem', { name: new RegExp('^' + name + ',') }).first();
    for (const name of ['config', 'ada', 'settings', 'paths']) {
      await row(name).click();
      await press('ArrowRight');
    }
    await row('a').hover();
    await wait(1800);
    await shot('variables');
    await command('View: Show Explorer');
  });
} finally {
  await app.close();
}
