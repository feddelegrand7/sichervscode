// Records the README animations: drives VS Code with the extension like screenshots.mjs, captures
// frames while typing and writes them as images/*.gif (the Marketplace plays GIFs, not videos).
//   npm run compile && node scripts/recordings.mjs [scene ...]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import gifenc from 'gifenc';
import { PNG } from 'pngjs';
import { launchVSCode, root } from './vscode.mjs';

const { GIFEncoder, quantize } = gifenc;
const OUT = join(root, 'images');
const WIDTH = 1000, HEIGHT = 560, TITLE_BAR = 28;
const only = new Set(process.argv.slice(2));
mkdirSync(OUT, { recursive: true });

// What each recording starts from, in a throwaway folder. Every type a recording uses is defined
// in the file on screen, so that viewers see where it comes from.
const user = `library(sicher)

User <- create_list_type(list(
  id = Integer,
  name = String,
  status = Enum("active", "paused")
))

`;
const files = {
  'live-checks.R': user + '\n',
  'hover.R': `${user}greet <- typed_function(
  function(user) paste0("Hello, ", user$name),
  params = list(user = User),
  .return = String
)

ada %:% User %<-% list(id = 1L, name = "Ada", status = "active")

greet(ada)
`,
  'completion.R': user + '\n',
  'signature-help.R': `library(sicher)

area <- typed_function(
  function(width, height) width * height,
  params = list(width = Numeric, height = Numeric),
  .return = Numeric
)

`,
  'match-type.R': `library(sicher)

Status <- Enum("active", "paused", "closed")

label <- match_type(Status,
  active = function(x) "Running",
  paused = function(x) "On hold"
)
`,
  'quick-fix.R': `library(sicher)

retries <- 3L
scores <- c(9.5, 7, 8.25)
tags <- c("r", "types")
`,
  'generate-type.R': `library(sicher)

orders <- data.frame(
  id = 1:3,
  customer = c("Ada", "Grace", "Linus"),
  total = c(19.99, 5.50, 42),
  placed = as.Date(c("2026-01-03", "2026-01-04", "2026-01-09"))
)
`,
};
const folder = mkdtempSync(join(tmpdir(), 'sicher-demo-'));

const settings = {
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.activityBar.location': 'hidden',
  'workbench.layoutControl.enabled': false,
  'workbench.editor.enablePreview': false,
  'workbench.reduceMotion': 'on',
  'window.commandCenter': false,
  'chat.disableAIFeatures': true,
  'chat.commandCenter.enabled': false,
  'extensions.ignoreRecommendations': true,
  'git.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'files.autoSave': 'off',
  'editor.fontSize': 15,
  'editor.lineHeight': 24,
  'editor.minimap.enabled': false,
  'editor.hover.delay': 50,
  'editor.inlayHints.enabled': 'on',
  'editor.stickyScroll.enabled': false,
  'editor.renderWhitespace': 'none',
  'editor.guides.indentation': false,
  'editor.cursorBlinking': 'solid',
  'editor.wordBasedSuggestions': 'off',
  'editor.acceptSuggestionOnCommitCharacter': false,
  'editor.occurrencesHighlight': 'off',
  'breadcrumbs.enabled': false,
};

const { app, page } = await launchVSCode({ folder, settings });
const wait = (ms) => page.waitForTimeout(ms);
const press = async (...keys) => { for (const k of keys) { await page.keyboard.press(k); await wait(80); } };
const type = (text, delay = 60) => page.keyboard.type(text, { delay });

async function command(title) {
  await press('Meta+Shift+P');
  await type(title, 5);
  await wait(400);
  await press('Enter');
  await wait(400);
}
async function open(file, line = 1, col = 1) {
  // Only this file: completion would also offer the types of the other ones.
  for (const name of Object.keys(files)) rmSync(join(folder, name), { force: true });
  writeFileSync(join(folder, file), files[file]);
  await wait(1200);
  await press('Meta+P');
  await type(file, 5);
  await wait(500);
  await press('Enter');
  await wait(900);
  await press('Control+G');
  await type(`${line}:${col}`, 5);
  await press('Enter');
  await wait(300);
  await press('Meta+PageUp'); // scroll to the top, where the types are defined; the cursor stays
  await wait(500);
}
// A caption in the corner for what the viewer cannot see: a shortcut, or what is going on.
async function caption(text) {
  await page.evaluate((text) => {
    let el = document.getElementById('demo-caption');
    if (!el) {
      el = document.createElement('div');
      el.id = 'demo-caption';
      Object.assign(el.style, {
        position: 'fixed', right: '24px', bottom: '40px', zIndex: '100000', padding: '7px 14px', borderRadius: '7px',
        background: '#2b4a6f', color: '#fff', font: '600 15px -apple-system, sans-serif', pointerEvents: 'none',
      });
      document.querySelector('.monaco-workbench').append(el);
    }
    el.textContent = text;
    el.style.display = text ? 'block' : 'none';
  }, text);
}
const line = (text) => page.locator('.monaco-editor .view-line').getByText(text).first();
const squiggle = () => page.locator('.monaco-editor .squiggly-error').first();

async function record(name, fn) {
  const frames = [];
  let recording = true;
  const clip = { x: 0, y: TITLE_BAR, width: WIDTH, height: HEIGHT - TITLE_BAR };
  const capture = (async () => {
    while (recording) {
      const at = Date.now();
      const png = await page.screenshot({ clip, scale: 'css', caret: 'initial' });
      if (!frames.length || !png.equals(frames.at(-1).png)) frames.push({ at, png });
      await new Promise((r) => setTimeout(r, Math.max(0, 80 - (Date.now() - at))));
    }
  })();
  try { await fn(); } finally { recording = false; await capture; }
  const end = Date.now();
  const gif = encode(frames, end);
  writeFileSync(join(OUT, `${name}.gif`), gif);
  console.log(`wrote images/${name}.gif`, `${((end - frames[0].at) / 1000).toFixed(1)} s, ${frames.length} frames, ${Math.round(statSync(join(OUT, `${name}.gif`)).size / 1024)} KB`);
}

// One palette for the whole animation, and only the pixels that changed in each frame.
function encode(frames, end) {
  const images = frames.map((f) => PNG.sync.read(f.png));
  const { width, height } = images[0];
  const step = Math.max(1, Math.floor(images.length / 12));
  const sample = images.filter((_, i) => i % step === 0 || i === images.length - 1);
  const pixels = Buffer.concat(sample.map((i) => i.data));
  // The most used colors exactly (backgrounds, text), the rest (antialiasing) approximated.
  const counts = new Map();
  for (let p = 0; p < pixels.length; p += 4) {
    const rgb = (pixels[p] << 16) | (pixels[p + 1] << 8) | pixels[p + 2];
    counts.set(rgb, (counts.get(rgb) ?? 0) + 1);
  }
  const exact = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 127).map(([c]) => [c >> 16, (c >> 8) & 255, c & 255]);
  const palette = [...exact, ...quantize(pixels, 128, { format: 'rgb565' })];
  const transparentIndex = palette.length;
  const nearest = new Map();
  const toIndex = (r, g, b) => {
    const rgb = (r << 16) | (g << 8) | b;
    let best = nearest.get(rgb);
    if (best === undefined) {
      let distance = Infinity;
      for (let k = 0; k < transparentIndex; k++) {
        const d = (palette[k][0] - r) ** 2 + (palette[k][1] - g) ** 2 + (palette[k][2] - b) ** 2;
        if (d < distance) { distance = d; best = k; }
      }
      nearest.set(rgb, best);
    }
    return best;
  };
  palette.push([0, 0, 0]);
  const gif = GIFEncoder();
  let previous;
  images.forEach((image, i) => {
    const indexed = new Uint8Array(width * height);
    for (let p = 0, q = 0; p < indexed.length; p++, q += 4) indexed[p] = toIndex(image.data[q], image.data[q + 1], image.data[q + 2]);
    const delta = previous ? indexed.map((v, p) => (v === previous[p] ? transparentIndex : v)) : indexed;
    const delay = Math.max(20, (frames[i + 1]?.at ?? end) - frames[i].at);
    gif.writeFrame(delta, width, height, { palette: i ? undefined : palette, delay, transparent: i > 0, transparentIndex, dispose: 1 });
    previous = indexed;
  });
  gif.finish();
  return Buffer.from(gif.bytes());
}

let failed = false;
const scene = async (name, fn) => {
  if (only.size && !only.has(name)) return;
  try { await fn(); } catch (e) { failed = true; console.error(name, 'failed:', e.message); }
  await caption('');
  await press('Escape', 'Escape');
  await command('File: Revert File');
  await command('View: Close All Editors');
  if (await page.locator('.part.panel').isVisible()) await press('Meta+J');
};

try {
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(w, h);
    win.center();
  }, [WIDTH, HEIGHT]);
  await page.locator('.monaco-workbench').waitFor();
  await wait(2500);
  if (await page.locator('.part.auxiliarybar').isVisible()) await press('Alt+Meta+B');
  if (await page.locator('.part.sidebar').isVisible()) await press('Meta+B');
  await wait(500);

  // 1. A declaration with two typos: errors while typing, then fixed from the keyboard.
  await scene('live-checks', async () => {
    await open('live-checks.R', 9, 1);
    await wait(2000); // let the extension activate
    await press('Meta+Shift+M');
    await wait(600);
    await press('Meta+1');
    await wait(600);
    await record('live-checks', async () => {
      await wait(500);
      await type('ada %:% User');
      await press('Escape');
      await type(' %<-% list(id = 1L, nmae = "Ada", status = "actve")');
      await press('Escape');
      await squiggle().waitFor({ timeout: 10000 });
      await wait(2600);
      for (const text of ['nmae', 'actve']) {
        await press('Home');
        const col = (await line('ada').evaluate((el) => el.textContent)).replace(/ /g, ' ').indexOf(text);
        for (let i = 0; i <= col; i++) await page.keyboard.press('ArrowRight');
        await caption('⌘.  /  Ctrl+.   Quick Fix');
        await press('Meta+.');
        await wait(1300);
        await press('Enter');
        await caption('');
        await wait(900);
      }
      await press('End');
      await wait(1800);
    });
  });

  // 2. Hovers on a typed function and on a typed variable.
  await scene('hover', async () => {
    await open('hover.R', 17, 3);
    await wait(800);
    await record('hover', async () => {
      await wait(900);
      await press('Meta+K', 'Meta+I');
      await wait(2400);
      await press('Escape');
      for (let i = 0; i < 5; i++) await press('ArrowRight');
      await press('Meta+K', 'Meta+I');
      await wait(2600);
    });
  });

  // 3. Type completion after `%:%`, then field completion after `x$`.
  await scene('completion', async () => {
    await open('completion.R', 9, 1);
    await record('completion', async () => {
      await wait(500);
      await type('owner %:% ');
      await press('Control+Space');
      await wait(1500);
      await type('Us', 180);
      await wait(700);
      await press('Enter');
      await wait(300);
      await press('Escape');
      await type(' %<-% list(id = 2L, name = "Grace", status = "active")', 35);
      await press('Escape', 'End', 'Enter');
      await type('owner$', 90);
      await wait(1900);
      await type('na', 180);
      await wait(700);
      await press('Enter');
      await wait(1500);
    });
  });

  // 4. Signature help, and an argument of the wrong type.
  await scene('signature-help', async () => {
    await open('signature-help.R', 9, 1);
    await record('signature-help', async () => {
      await wait(500);
      await type('area(', 110);
      await wait(1300);
      await type('3, ', 160);
      await wait(1300);
      await type('"4")', 160);
      await press('Escape');
      await squiggle().waitFor({ timeout: 10000 });
      await press('ArrowLeft', 'ArrowLeft');
      await press('Meta+K', 'Meta+I');
      await wait(2800);
    });
  });

  // 5. match_type() without a case: the error and the fix that adds the handler.
  await scene('match-type', async () => {
    await open('match-type.R', 5, 14);
    await squiggle().waitFor({ timeout: 10000 });
    await record('match-type', async () => {
      await wait(900);
      await press('Meta+K', 'Meta+I');
      await wait(2400);
      await press('Escape');
      await caption('⌘.  /  Ctrl+.   Quick Fix');
      await press('Meta+.');
      await wait(1500);
      await press('Enter');
      await caption('');
      await line('closed =').waitFor({ timeout: 10000 });
      await wait(2300);
    });
  });

  // 6. Untyped code: annotate one variable, then the rest of the file.
  await scene('quick-fix', async () => {
    await open('quick-fix.R', 3, 1);
    await wait(800);
    await record('quick-fix', async () => {
      await wait(1200);
      await caption('⌘.  /  Ctrl+.   Quick Fix');
      await press('Meta+.');
      await wait(1500);
      await press('Enter');
      await caption('');
      await wait(1300);
      await press('ArrowDown', 'Home');
      await wait(400);
      await caption('⌘.  /  Ctrl+.   Quick Fix');
      await press('Meta+.');
      await wait(1000);
      await press('ArrowDown');
      await wait(1000);
      await press('Enter');
      await caption('');
      await wait(2400);
    });
  });

  // 7. Generate a type from an R expression (needs R and sicher).
  await scene('generate-type', async () => {
    await open('generate-type.R', 3, 11);
    await record('generate-type', async () => {
      await wait(700);
      for (let i = 0; i < 5; i++) await press('Shift+ArrowDown');
      await press('Shift+End');
      await wait(700);
      await press('Meta+Shift+P');
      await type('sicher: Generate Type', 35);
      await wait(800);
      await press('Enter');
      await wait(1300);
      await press('Enter'); // accept the suggested name
      await line('create_dataframe_type').waitFor({ timeout: 30000 });
      await wait(3000);
    });
  });
} finally {
  await app.close();
}
if (failed) process.exitCode = 1;
