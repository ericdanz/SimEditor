import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getExtraCertHosts, getLanIps } from './platform-utils.mjs';

const CERT_DIR = path.resolve(process.cwd(), '.certs');
const KEY_PATH = path.join(CERT_DIR, 'dev-key.pem');
const CERT_PATH = path.join(CERT_DIR, 'dev-cert.pem');
const CONFIG_PATH = path.join(CERT_DIR, 'openssl.cnf');

const force = process.argv.includes('--force');

function getDesiredSans() {
  const dnsSet = new Set(['localhost']);
  const hostname = os.hostname()?.trim();
  if (hostname && hostname !== 'localhost') {
    dnsSet.add(hostname);
    if (!hostname.includes('.')) {
      dnsSet.add(`${hostname}.local`);
    }
  }

  const ipSet = new Set(['127.0.0.1', ...getLanIps()]);
  const extra = getExtraCertHosts();
  for (const host of extra.dnsNames) dnsSet.add(host);
  for (const ip of extra.ips) ipSet.add(ip);

  return {
    dnsNames: [...dnsSet],
    ips: [...ipSet],
  };
}

function existingConfigCoversSans(configPath, desired) {
  if (!fs.existsSync(configPath)) return false;
  try {
    const content = fs.readFileSync(configPath, 'utf8');
    const existingDns = new Set();
    const existingIps = new Set();
    for (const line of content.split(/\r?\n/)) {
      const dnsMatch = line.match(/^\s*DNS\.\d+\s*=\s*(.+?)\s*$/);
      if (dnsMatch) existingDns.add(dnsMatch[1]);
      const ipMatch = line.match(/^\s*IP\.\d+\s*=\s*(.+?)\s*$/);
      if (ipMatch) existingIps.add(ipMatch[1]);
    }
    return (
      desired.dnsNames.every((d) => existingDns.has(d)) &&
      desired.ips.every((ip) => existingIps.has(ip))
    );
  } catch {
    return false;
  }
}

const desiredSans = getDesiredSans();

if (
  !force &&
  fs.existsSync(KEY_PATH) &&
  fs.existsSync(CERT_PATH) &&
  existingConfigCoversSans(CONFIG_PATH, desiredSans)
) {
  process.exit(0);
}

const isRegenerating = !force && fs.existsSync(CERT_PATH);

fs.mkdirSync(CERT_DIR, { recursive: true });

const altNames = [
  ...desiredSans.dnsNames.map((dns, index) => `DNS.${index + 1} = ${dns}`),
  ...desiredSans.ips.map((ip, index) => `IP.${index + 1} = ${ip}`),
];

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
  const allSans = [...desiredSans.dnsNames, ...desiredSans.ips].join(', ');
  console.log(
    `[SimEditor] ${
      isRegenerating
        ? 'Host IP/hostname changed — regenerated'
        : 'Generated'
    } local HTTPS certificate in .certs/ (SANs: ${allSans})`
  );
} catch (error) {
  console.error('[SimEditor] Failed to generate HTTPS certificate via openssl:', error.message);
  console.error('You can still run over HTTP locally with: npm run dev:http');
  process.exit(1);
}
