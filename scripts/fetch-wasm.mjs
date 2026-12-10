// Fetches the Kaspa WASM SDK files this app needs from the official rusty-kaspa GitHub release.
//
//   node scripts/fetch-wasm.mjs            install the version in wasm.lock.json (skipped when already installed)
//   node scripts/fetch-wasm.mjs --force    reinstall the locked version
//   node scripts/fetch-wasm.mjs --update   switch to the latest stable release and rewrite wasm.lock.json
//
// Every download is checked against a SHA-256: the one in the lock, or for --update the digest GitHub publishes.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync } from 'fflate';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCK = path.join(ROOT, 'wasm.lock.json');
const TARGET = path.join(ROOT, 'src', 'wasm', 'kaspa');
const STAMP = path.join(TARGET, '.installed.json');

/** Exports the app uses. A release without one of them must not be installed silently. */
const REQUIRED_EXPORTS = [
  'RpcClient',
  'Resolver',
  'Encoding',
  'ScriptBuilder',
  'Opcodes',
  'payToScriptHashScript',
  'payToAddressScript',
  'addressFromScriptPublicKey',
  'createInputSignature',
  'Transaction',
  'TransactionInput',
  'TransactionOutput',
  'calculateTransactionMass',
  'signMessage',
  'verifyMessage',
  'XOnlyPublicKey',
  'Address',
  'SighashType',
  'Keypair',
  'PrivateKey',
  'sha256FromBinary',
  'NetworkType',
];

const args = new Set(process.argv.slice(2));
const lock = JSON.parse(await readFile(LOCK, 'utf8'));

async function installed() {
  try {
    const stamp = JSON.parse(await readFile(STAMP, 'utf8'));
    return stamp.tag === lock.tag && stamp.sha256 === lock.sha256;
  } catch {
    return false;
  }
}

async function latestRelease(repository) {
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'kaspa-taker-ui-fetch-wasm' },
  });
  if (!response.ok) throw new Error(`GitHub API: HTTP ${response.status}`);
  const release = await response.json();
  const asset = release.assets.find((a) => /^kaspa-wasm32-sdk-.*\.zip$/.test(a.name));
  if (!asset) throw new Error(`Release ${release.tag_name} has no kaspa-wasm32-sdk zip`);
  const sha256 = asset.digest?.startsWith('sha256:') ? asset.digest.slice(7) : null;
  if (!sha256) throw new Error(`GitHub publishes no SHA-256 digest for ${asset.name}`);
  return { tag: release.tag_name, asset: asset.name, sha256 };
}

function checkExports(dts) {
  const missing = REQUIRED_EXPORTS.filter(
    (name) => !new RegExp(`export (declare )?(class|function|enum|const) ${name}\\b`).test(dts),
  );
  if (missing.length) throw new Error(`The SDK no longer exports: ${missing.join(', ')}`);
}

async function install(spec) {
  const url = `https://github.com/${lock.repository}/releases/download/${spec.tag}/${spec.asset}`;
  console.log(`Downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const zip = Buffer.from(await response.arrayBuffer());
  const actual = createHash('sha256').update(zip).digest('hex');
  if (actual !== spec.sha256) throw new Error(`SHA-256 mismatch: expected ${spec.sha256}, got ${actual}`);

  const wanted = new Set(lock.files.map((file) => lock.prefix + file));
  const entries = unzipSync(zip, { filter: (file) => wanted.has(file.name) });
  for (const file of wanted) if (!entries[file]) throw new Error(`Missing from the zip: ${file}`);
  checkExports(Buffer.from(entries[`${lock.prefix}kaspa.d.ts`]).toString('utf8'));

  await rm(TARGET, { recursive: true, force: true });
  await mkdir(TARGET, { recursive: true });
  for (const file of lock.files) await writeFile(path.join(TARGET, file), entries[lock.prefix + file]);
  await writeFile(STAMP, JSON.stringify({ tag: spec.tag, sha256: spec.sha256 }, null, 2) + '\n');
  console.log(`Kaspa WASM SDK ${spec.tag} verified and installed in ${path.relative(ROOT, TARGET)}`);
}

if (args.has('--update')) {
  const latest = await latestRelease(lock.repository);
  if (latest.tag === lock.tag && latest.sha256 === lock.sha256 && (await installed())) {
    console.log(`Already on the latest release (${lock.tag})`);
  } else {
    await install(latest);
    Object.assign(lock, latest);
    await writeFile(LOCK, JSON.stringify(lock, null, 2) + '\n');
    console.log(`wasm.lock.json now points to ${latest.tag}`);
  }
} else if (args.has('--force') || !(await installed())) {
  await install(lock);
}
