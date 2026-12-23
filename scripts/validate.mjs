// Checks everything in this repository without installing packages. Run: node scripts/validate.mjs [previous registry.json]
import {createPublicKey, verify} from 'node:crypto';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = process.env.REGISTRY_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'); const problems = []; const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));

/** The JSON Schema keywords these schemas use. An unknown keyword is an error, so nothing is silently unchecked. */
function check(schema, value, at) {
  const out = []; const known = ['$schema', 'title', 'description', 'type', 'additionalProperties', 'required', 'properties', 'enum', 'pattern', 'minLength', 'minItems', 'minimum', 'items'];
  for (const k of Object.keys(schema)) if (!known.includes(k)) throw new Error(`Unsupported schema keyword ${k}`);
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value; if (schema.type && schema.type !== type && !(schema.type === 'number' && type === 'integer')) return [`${at}: expected ${schema.type}, found ${type}`];
  if (schema.enum && !schema.enum.includes(value)) out.push(`${at}: ${JSON.stringify(value)} is not allowed`); if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) out.push(`${at}: wrong format`); if (schema.minLength && value.length < schema.minLength) out.push(`${at}: empty`); if (schema.minItems && value.length < schema.minItems) out.push(`${at}: needs ${schema.minItems} item(s)`); if (schema.minimum !== undefined && value < schema.minimum) out.push(`${at}: below ${schema.minimum}`);
  if (type === 'object') { for (const k of schema.required || []) if (!(k in value)) out.push(`${at}.${k}: missing`); for (const [k, v] of Object.entries(value)) if (schema.properties?.[k]) out.push(...check(schema.properties[k], v, `${at}.${k}`)); else if (schema.additionalProperties === false) out.push(`${at}.${k}: unknown field`); }
  if (type === 'array' && schema.items) value.forEach((v, i) => out.push(...check(schema.items, v, `${at}[${i}]`))); return out;
}
function open(text) {
  const envelope = JSON.parse(text); problems.push(...check(read('schema/registry.schema.json'), envelope, 'registry.json')); const payload = Buffer.from(envelope.payload, 'base64');
  if (!verify('sha256', payload, createPublicKey(read('trust/registry-trust.json').publicKey), Buffer.from(envelope.signature, 'base64'))) throw new Error('registry.json: the signature is not valid');
  const registry = JSON.parse(payload); if (registry.kind !== 'naqla-printer-registry' || registry.schema_version !== 1 || !Number.isInteger(registry.sequence)) throw new Error('registry.json: unknown payload'); return registry;
}

try {
  const schema = read('schema/driver.schema.json'); const files = new Map();
  for (const entry of readdirSync(join(root, 'manufacturers'), {recursive: true, withFileTypes: true})) { if (!entry.isFile() || !entry.name.endsWith('.json')) continue; const file = relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'); const driver = read(file); problems.push(...check(schema, driver, file)); if (!file.endsWith(`/${driver.driver_id}/${driver.version}.json`)) problems.push(`${file}: path does not match driver_id and version`); if (driver.strategy === 'inf' && !/\.inf$/i.test(driver.inf_path)) problems.push(`${file}: inf_path is missing`); if (driver.source === 'github' && !driver.license_reference) problems.push(`${file}: redistribution needs a license reference`); files.set(`${driver.driver_id}@${driver.version}`, driver); }
  for (const file of readdirSync(join(root, 'profiles')).filter((f) => f.endsWith('.json'))) { const p = read(`profiles/${file}`); if (p.protocol !== file.replace('.json', '')) problems.push(`profiles/${file}: protocol does not match the file name`); }
  if (existsSync(join(root, 'registry.json'))) {
    const registry = open(readFileSync(join(root, 'registry.json'), 'utf8')); const active = new Map(); const owners = new Map();
    for (const d of registry.drivers) {
      problems.push(...check(schema, d, `registry ${d.driver_id}@${d.version}`)); if (JSON.stringify(files.get(`${d.driver_id}@${d.version}`)) !== JSON.stringify(d)) problems.push(`${d.driver_id}@${d.version}: the readable file differs from the signed registry`); if (d.status !== 'published') continue;
      if (active.has(d.driver_id)) problems.push(`${d.driver_id}: two published versions`); active.set(d.driver_id, d);
      for (const id of d.hardware_ids.filter((h) => /^USBPRINT\\/i.test(h))) for (const os of d.operating_systems) for (const arch of d.architectures) { const key = `${id.toUpperCase()}|${os}|${arch}`; if (owners.has(key) && owners.get(key) !== d.driver_id) problems.push(`${id}: claimed by ${owners.get(key)} and ${d.driver_id}`); owners.set(key, d.driver_id); }
    }
    if (process.argv[2] && existsSync(process.argv[2])) { const before = open(readFileSync(process.argv[2], 'utf8')); if (registry.sequence < before.sequence) problems.push(`registry.json: sequence went back from ${before.sequence} to ${registry.sequence}`); }
  } else if (files.size) problems.push('registry.json is missing while driver files exist');
} catch (error) { problems.push(error.message); }
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('Printer library is valid.');
