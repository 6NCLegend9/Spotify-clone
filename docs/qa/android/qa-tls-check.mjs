// Guards the website QA TLS setup: no private key in Git, a fresh disposable pair works for loopback,
// and the Android QA build takes its trust anchor from that pair, never from a committed file.
// Run: node docs/qa/android/qa-tls-check.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const tracked = execFileSync('git', ['ls-files', '--', 'docs/qa', 'android'], { cwd: root, encoding: 'utf8' }).split('\n');
assert.ok(!tracked.some((file) => /\.(key|pem|p12|jks|keystore)$/i.test(file) || /PRIVATE KEY/.test(file)), 'no TLS key or keystore is tracked under docs/qa or android');
assert.ok(!tracked.includes('android/app/src/websiteQaRelease/res/raw/website_qa_cert.crt'), 'the QA trust anchor is generated, not committed');
for (const file of tracked.filter((f) => /\.crt$/.test(f))) assert.fail(`committed certificate: ${file}`);

execFileSync(process.execPath, [join(here, 'make-qa-tls.mjs')], { stdio: 'ignore' });
const local = join(here, 'tls', 'local');
const raw = join(local, 'res', 'raw');
assert.deepEqual(readdirSync(join(local, 'res')), ['raw']);
assert.deepEqual(readdirSync(raw), ['website_qa_cert.crt'], 'only the public QA certificate is a resource');
const certPath = join(raw, 'website_qa_cert.crt');
const cert = new X509Certificate(readFileSync(certPath));
assert.ok(cert.checkIP('127.0.0.1'), 'certificate is for loopback');
assert.ok(cert.subject.includes('CN=127.0.0.1'));
assert.ok(cert.checkPrivateKey(createPrivateKey(readFileSync(join(local, 'website-qa.key')))), 'QA server key matches the Android certificate');
assert.ok(Date.parse(cert.validTo) - Date.now() < 31 * 86400e3, 'disposable: valid at most 30 days');

const gradle = readFileSync(join(root, 'android/app/build.gradle'), 'utf8');
assert.ok(gradle.includes("sourceSets.websiteQaRelease.res.srcDir(rootProject.file('../docs/qa/android/tls/local/res'))"), 'QA reads the prepared resource directory');
const ignore = readFileSync(join(here, '.gitignore'), 'utf8');
assert.ok(/^tls\/local\/$/m.test(ignore), 'the generated pair is git-ignored');
const server = readFileSync(join(here, 'serve-website-qa-update.mjs'), 'utf8');
assert.ok(server.includes("'tls', 'local'") && server.includes("join(directory, 'res', 'raw', 'website_qa_cert.crt')"), 'server uses the same disposable certificate');
console.log('PASS: QA TLS key is disposable, loopback-only and never committed');
