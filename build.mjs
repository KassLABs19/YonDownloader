// Bundles main, preload and the React UI into dist/ with esbuild.
import * as esbuild from 'esbuild';
import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist', { recursive: true });

const common = { bundle: true, minify: true, sourcemap: false, logLevel: 'warning' };

await esbuild.build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js', platform: 'node', target: 'node20', external: ['electron', 'electron-updater'], format: 'cjs' });
await esbuild.build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.js', platform: 'node', target: 'node20', external: ['electron'], format: 'cjs' });
await esbuild.build({ ...common, entryPoints: ['src/renderer/index.tsx'], outfile: 'dist/renderer.js', platform: 'browser', target: 'chrome120', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
fs.copyFileSync('src/renderer/index.html', 'dist/index.html');
console.log('built dist/');
