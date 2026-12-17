import { createServer } from 'node:https';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const apkPath = process.argv[2] && resolve(process.argv[2]);
if (!apkPath) throw new Error('Usage: node serve-website-qa-update.mjs <higher-version websiteQaRelease APK>');
const apk = await readFile(apkPath);
if (!apk.length || apk.length > 100 * 1024 * 1024) throw new Error('Invalid website QA APK size');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const aapt = sdk ? `${sdk}/build-tools/36.0.0/aapt${process.platform === 'win32' ? '.exe' : ''}` : 'aapt';
const inspect = spawnSync(aapt, ['dump', 'badging', apkPath], { encoding: 'utf8' });
if (inspect.status !== 0 || !/^package: name='app\.haykasa\.android' versionCode='\d+'/m.test(inspect.stdout))
  throw new Error('Expected a regular HeyKasa Android APK');
// Disposable pair from make-qa-tls.mjs; never a committed key.
const directory = join(dirname(fileURLToPath(import.meta.url)), 'tls', 'local');
const key = await readFile(join(directory, 'website-qa.key')).catch(() => { throw new Error('Run node docs/qa/android/make-qa-tls.mjs first'); });
const cert = await readFile(join(directory, 'res', 'raw', 'website_qa_cert.crt'));
const manifest = JSON.stringify({ available: true, sizeBytes: apk.length,
  sha256: createHash('sha256').update(apk).digest('hex') });
createServer({ key, cert }, (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (request.method !== 'GET') { response.writeHead(405).end(); return; }
  if (request.url === '/api/android/manifest') {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(manifest); return;
  }
  if (request.url === '/api/android/download') {
    response.writeHead(302, { Location: '/asset.apk' }).end(); return;
  }
  if (request.url === '/asset.apk') {
    response.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': apk.length }).end(apk); return;
  }
  response.writeHead(404).end();
}).listen(8766, '127.0.0.1', () => console.log('Website QA HTTPS feed on loopback port 8766'));
