import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const apkPath = process.argv[2] && resolve(process.argv[2]);
if (!apkPath) throw new Error('Usage: node serve-qa-update.mjs <higher-version QA APK>');
const apk = await readFile(apkPath);
if (!apk.length || apk.length > 100 * 1024 * 1024) throw new Error('Invalid QA APK size');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const aapt = sdk ? `${sdk}/build-tools/36.0.0/aapt${process.platform === 'win32' ? '.exe' : ''}` : 'aapt';
const inspect = spawnSync(aapt, ['dump', 'badging', apkPath], { encoding: 'utf8' });
if (inspect.status !== 0) throw new Error('aapt could not inspect the QA APK');
const match = inspect.stdout.match(/^package: name='app\.haykasa\.android\.debug' versionCode='(\d+)'/m);
if (!match) throw new Error('Expected a HayKasa debug APK');
const manifest = JSON.stringify({ versionCode: Number(match[1]), sha256: createHash('sha256').update(apk).digest('hex'), file: 'update.apk' });
createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (request.method !== 'GET') { response.writeHead(405).end(); return; }
  if (request.url === '/manifest.json') { response.writeHead(200, { 'Content-Type': 'application/json' }).end(manifest); return; }
  if (request.url === '/update.apk') { response.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': apk.length }).end(apk); return; }
  response.writeHead(404).end();
}).listen(8765, '127.0.0.1', () => console.log(`Serving QA APK versionCode ${match[1]} on loopback port 8765`));
