// Makes a disposable self-signed TLS pair for the loopback website QA feed (serve-website-qa-update.mjs).
// Only the public certificate goes in the QA resource tree. The key stays one level above it.
// Run: node docs/qa/android/make-qa-tls.mjs   (needs openssl on PATH; re-run to rotate)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const QA_TLS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'tls', 'local');
const raw = join(QA_TLS_DIR, 'res', 'raw');
mkdirSync(raw, { recursive: true });
const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', join(QA_TLS_DIR, 'website-qa.key'), '-out', join(raw, 'website_qa_cert.crt')], { stdio: 'inherit' });
if (result.status !== 0) throw new Error('openssl failed to make the QA TLS pair');
console.log(`QA TLS pair written to ${QA_TLS_DIR} (valid 30 days, loopback only)`);
