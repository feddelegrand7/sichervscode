// Renders media/icon.svg to media/icon.png (256 px, transparent) with VS Code's Chromium.
//   node scripts/render-icon.mjs [size]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchVSCode, root } from './vscode.mjs';

const size = Number(process.argv[2] ?? 256);
const svg = readFileSync(join(root, 'media/icon.svg'), 'utf8');
const { app } = await launchVSCode({ extension: false });
try {
  const png = await app.evaluate(async ({ BrowserWindow }, { svg, size }) => {
    const win = new BrowserWindow({ width: size, height: size, show: false, transparent: true, frame: false });
    const html = `<html><body style="margin:0;background:transparent"><canvas id="c" width="${size}" height="${size}"></canvas></body></html>`;
    await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
    const dataUrl = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
      await img.decode();
      const c = document.getElementById('c');
      c.getContext('2d').drawImage(img, 0, 0, ${size}, ${size});
      return c.toDataURL('image/png');
    })()`);
    win.destroy();
    return dataUrl.split(',')[1];
  }, { svg, size });
  const out = join(root, size === 256 ? 'media/icon.png' : `media/icon-${size}.png`);
  writeFileSync(out, Buffer.from(png, 'base64'));
  console.log('wrote', out);
} finally {
  await app.close();
}
