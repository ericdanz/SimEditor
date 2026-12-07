import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CERT_DIR = path.resolve(process.cwd(), '.certs');
const KEY_PATH = path.join(CERT_DIR, 'dev-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'dev-cert.pem');
const CONFIG_PATH = path.join(CERT_DIR, 'openssl.cnf');

const force = process.argv.includes('--force');

if (!force && fs.existsSync(KEY_PATH) && fs.existsSync(CERT_PATH)) {
  process.exit(0);
}

function getLanIps() {
  const interfaces = os.networkInterfaces();
  const ips = new Set();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.add(entry.address);
      }
    }
  }
  return [...ips];
}

fs.mkdirSync(CERT_DIR, { recursive: true });

const lanIps = getLanIps();
const altNames = ['DNS.1 = localhost', 'IP.1 = 127.0.0.1'];
lanIps.forEach((ip, index) => {
  altNames.push(`IP.${index + 2} = ${ip}`);
});

const opensslConfig = `[req]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
x509_extensions = v3_req

[dn]
CN = SimEditor Local Dev

[v3_req]
subjectAltName = @alt_names
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth

[alt_names]
${altNames.join('\n')}
`;

fs.writeFileSync(CONFIG_PATH, opensslConfig, 'utf8');

try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '365',
      '-keyout',
      KEY_PATH,
      '-out',
      CERT_PATH,
      '-config',
      CONFIG_PATH,
    ],
    { stdio: 'pipe' }
  );
  console.log(
    `[SimEditor] Generated local HTTPS certificate in .certs/ (SANs: localhost, 127.0.0.1${
      lanIps.length ? `, ${lanIps.join(', ')}` : ''
    })`
  );
} catch (error) {
  console.error('[SimEditor] Failed to generate HTTPS certificate via openssl:', error.message);
  console.error('You can still run over HTTP locally with: npm run dev:http');
  process.exit(1);
}
