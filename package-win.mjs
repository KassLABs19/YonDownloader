// Packages dist/ into a portable Windows x64 app: release/YonDownloader/YonDownloader.exe
// Works from Linux or Windows; no Wine needed (the icon and version info are written with resedit).
import { downloadArtifact } from '@electron/get';
import { createPackage } from '@electron/asar';
import * as ResEdit from 'resedit';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync('node_modules/electron/package.json', 'utf8')).version;
const OUT = path.resolve('release', 'YonDownloader');
const STAGE = path.resolve('release', '_app');

fs.rmSync('release', { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 1. Electron runtime for Windows x64
const zip = await downloadArtifact({ version: electronVersion, platform: 'win32', arch: 'x64', artifactName: 'electron' });
if (process.platform === 'win32') {
  execFileSync('tar', ['-xf', zip, '-C', OUT]);
} else {
  execFileSync('unzip', ['-q', zip, '-d', OUT]);
}
fs.renameSync(path.join(OUT, 'electron.exe'), path.join(OUT, 'YonDownloader.exe'));
fs.rmSync(path.join(OUT, 'resources', 'default_app.asar'), { force: true });

// 2. App code -> resources/app.asar
fs.mkdirSync(STAGE, { recursive: true });
fs.cpSync('dist', path.join(STAGE, 'dist'), { recursive: true });
fs.cpSync('assets', path.join(STAGE, 'assets'), { recursive: true });
fs.writeFileSync(
  path.join(STAGE, 'package.json'),
  JSON.stringify({ name: pkg.name, productName: pkg.productName, version: pkg.version, main: 'dist/main.js' }, null, 2),
);
await createPackage(STAGE, path.join(OUT, 'resources', 'app.asar'));
fs.rmSync(STAGE, { recursive: true, force: true });

// 3. Icon + version info on the .exe
const exePath = path.join(OUT, 'YonDownloader.exe');
const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync('assets/icon.ico'));
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
const iconId = groups.length ? groups[0].id : 1;
const lang = groups.length ? groups[0].lang : 1033;
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, iconId, lang, ico.icons.map((i) => i.data));

const [vi] = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
const [maj, min, pat] = pkg.version.split('.').map(Number);
vi.setFileVersion(maj, min, pat, 0, 1033);
vi.setProductVersion(maj, min, pat, 0, 1033);
vi.setStringValues({ lang: 1033, codepage: 1200 }, {
  FileDescription: 'YonDownloader',
  ProductName: 'YonDownloader',
  CompanyName: 'Yonathan Nigussie',
  OriginalFilename: 'YonDownloader.exe',
  InternalName: 'YonDownloader',
  LegalCopyright: `© ${new Date().getFullYear()} Yonathan Nigussie`,
});
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));

console.log('Packaged', exePath);
