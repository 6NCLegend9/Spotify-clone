// Makes a disposable self-signed TLS pair for the loopback website QA feed (serve-website-qa-update.mjs).
// Output: docs/qa/android/tls/local/{website-qa.key,website-qa.crt} (git-ignored). The QA Android build
// copies the certificate into its trust resource, so each environment trusts only its own pair.
// Run: node docs/qa/android/make-qa-tls.mjs   (needs openssl on PATH; re-run to rotate)
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const QA_TLS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'tls', 'local');
mkdirSync(QA_TLS_DIR, { recursive: true });
const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', join(QA_TLS_DIR, 'website-qa.key'), '-out', join(QA_TLS_DIR, 'website-qa.crt')], { stdio: 'inherit' });
if (result.status !== 0) throw new Error('openssl failed to make the QA TLS pair');
console.log(`QA TLS pair written to ${QA_TLS_DIR} (valid 30 days, loopback only)`);
