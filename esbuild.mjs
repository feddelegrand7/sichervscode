import * as esbuild from 'esbuild';
import { existsSync, readdirSync } from 'node:fs';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');

/** @type {esbuild.BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: !production,
  minify: production,
  external: ['vscode'],
  logLevel: 'warning',
};

const builds = [];
if (tests) {
  const unit = readdirSync('test/unit').filter((f) => f.endsWith('.test.ts')).map((f) => `test/unit/${f}`);
  builds.push({ ...common, entryPoints: unit, outdir: 'out/unit' });
  const integration = ['test/integration/runTests.ts', 'test/integration/suite/index.ts', 'test/integration/suite/extension.test.ts'];
  if (integration.every((f) => existsSync(f))) {
    builds.push({
      ...common,
      entryPoints: integration,
      outdir: 'out/integration',
      outbase: 'test/integration',
      external: ['vscode', 'mocha', '@vscode/test-electron'],
    });
  }
} else {
  builds.push({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js' });
}

if (watch) {
  for (const b of builds) {
    const ctx = await esbuild.context(b);
    await ctx.watch();
  }
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
