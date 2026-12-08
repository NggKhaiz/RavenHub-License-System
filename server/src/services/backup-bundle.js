/**
 * P8.4 — backup bundle builder extracted from routes/backup.js GET /backup
 * (byte-identical output; audit record stays in the route). Shared by the
 * DAV push path so both channels produce the SAME {v,files} shape.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { RavenError } from '../../../packages/core/src/errors.js';

const MAX_DB_RAW = 200 * 1024 * 1024;

const gzipB64 = (buf) => zlib.gzipSync(buf).toString('base64');
const sha256hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function walkFiles(dir, relBase = '', out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
    if (ent.isDirectory()) walkFiles(abs, rel, out);
    else out.push(rel);
  }
  return out;
}

/**
 * buildBackupBundle — consistent snapshot (VACUUM INTO) + secrets/master
 * pair + builds/. Returns the JSON-able bundle {v, app, created_at, files}.
 * Throws RavenError on incomplete pairs / oversized components.
 */
export function buildBackupBundle({ config, db }) {
  const tmp = path.join(config.dataDir, '.backup-tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
  try {
    const snap = path.join(tmp, 'snap.db');
    db.prepare('VACUUM INTO ?').run(snap);

    const files = {};
    const add = (name, buf) => {
      if (buf.length > MAX_DB_RAW) throw new RavenError('INVALID_ARGUMENT', 'component too large');
      files[name] = { b64: gzipB64(buf), sha256: sha256hex(buf), size: buf.length };
    };

    add('db', fs.readFileSync(snap));
    const dataFile = (name) => path.join(config.dataDir, name);
    const sec = dataFile('secrets.json');
    const mas = dataFile('.ffmaster');
    if (fs.existsSync(sec) !== fs.existsSync(mas)) {
      throw new RavenError('INVALID_FORMAT', 'secrets/master pair incomplete');
    }
    if (fs.existsSync(sec)) {
      add('secrets', fs.readFileSync(sec));
      add('master', fs.readFileSync(mas));
    }
    for (const rel of walkFiles(path.join(config.dataDir, 'builds'))) {
      add(`builds/${rel}`, fs.readFileSync(path.join(config.dataDir, 'builds', rel)));
    }

    return { v: 1, app: 'foxforge', created_at: Date.now(), files };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
