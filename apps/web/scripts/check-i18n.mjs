#!/usr/bin/env node
/**
 * i18n guard over the per-area catalogue src/messages/<locale>/<area>.json (UI v2):
 *  1. every area file exists for every locale and is valid JSON;
 *  2. per file: en and ta have exactly the same keys (parity), no empty strings, matching placeholders;
 *  3. namespace ownership: each top-level namespace is defined in exactly one area file, and no leaf key
 *     is defined twice across files (so the deep merge in src/messages/index.ts never overwrites);
 *  4. across the merged set: parity again (guards a key moved between files on one side only);
 *  5. every literal key used in source via useTranslations/getTranslations exists in the merged English set.
 * Exit code 1 on any problem. Also imported by the Vitest suite.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

export function placeholders(msg) {
  const names = new Set();
  // top-level ICU arguments: {name} or {name, plural, ...}
  let depth = 0;
  for (let i = 0; i < msg.length; i++) {
    if (msg[i] === '{') {
      if (depth === 0) {
        const m = /^\{\s*([a-zA-Z_][\w]*)\s*[,}]/.exec(msg.slice(i));
        if (m) names.add(m[1]);
      }
      depth++;
    } else if (msg[i] === '}') depth--;
  }
  return names;
}

function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, files);
    else if (/\.(tsx?|mjs)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
  }
  return files;
}

export function usedKeys(srcDir) {
  const used = [];
  for (const file of walk(srcDir)) {
    const src = readFileSync(file, 'utf8');
    // Declarations in source order; a call binds to the nearest preceding declaration of that name
    // (components in one file are sequential, so this approximates lexical scope).
    const decls = [];
    const decl = /const\s+(\w+)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\(\s*(?:'([^']*)')?\s*\)/g;
    let m;
    while ((m = decl.exec(src))) decls.push({ name: m[1], ns: m[2] ?? '', at: m.index });
    const inline = /\(await getTranslations\('([^']+)'\)\)\('([^']+)'\)/g;
    while ((m = inline.exec(src))) used.push({ file, key: `${m[1]}.${m[2]}` });
    for (const name of new Set(decls.map((d) => d.name))) {
      const call = new RegExp(`(?<![\\w.])${name}\\(\\s*'([^']+)'`, 'g');
      while ((m = call.exec(src))) {
        const at = m.index;
        const d = decls.filter((x) => x.name === name && x.at < at).pop();
        if (!d) continue;
        used.push({ file, key: d.ns ? `${d.ns}.${m[1]}` : m[1] });
      }
    }
  }
  return used;
}

/** Area files, in merge order (must match src/messages/index.ts). */
export const MESSAGE_AREAS = ['core', 'auth-shared', 'monitor', 'configure', 'org', 'admin', 'dealer-tech'];
export const LOCALES = ['en', 'ta'];

function parity(en, ta, label, problems) {
  for (const k of Object.keys(en)) if (!(k in ta)) problems.push(`${label('ta')} missing key: ${k}`);
  for (const k of Object.keys(ta)) if (!(k in en)) problems.push(`${label('ta')} has extra key not in ${label('en')}: ${k}`);
  for (const [k, v] of Object.entries(en)) {
    if (typeof v !== 'string' || v.trim() === '') problems.push(`${label('en')} empty value: ${k}`);
    if (k in ta) {
      if (typeof ta[k] !== 'string' || ta[k].trim() === '') problems.push(`${label('ta')} empty value: ${k}`);
      else for (const p of placeholders(v)) if (!placeholders(ta[k]).has(p)) problems.push(`${label('ta')} ${k} lacks placeholder {${p}}`);
    }
  }
}

/** Reads every area file: { [locale]: { [area]: tree } } plus problems for missing / invalid files. */
export function loadCatalogue(problems = []) {
  const out = {};
  for (const loc of LOCALES) {
    out[loc] = {};
    for (const area of MESSAGE_AREAS) {
      const file = join(root, 'src/messages', loc, `${area}.json`);
      try {
        out[loc][area] = JSON.parse(readFileSync(file, 'utf8'));
      } catch (e) {
        problems.push(`src/messages/${loc}/${area}.json: ${e.code === 'ENOENT' ? 'missing' : `invalid JSON (${e.message})`}`);
        out[loc][area] = {};
      }
    }
  }
  return out;
}

/** Merged flat English / Tamil key sets (what next-intl sees at runtime). */
export function mergedFlat(cat = loadCatalogue()) {
  const res = {};
  for (const loc of LOCALES) res[loc] = Object.assign({}, ...MESSAGE_AREAS.map((a) => flatten(cat[loc][a])));
  return res;
}

export function checkI18n() {
  const problems = [];
  const cat = loadCatalogue(problems);
  // 1–2. per-file parity
  for (const area of MESSAGE_AREAS) {
    parity(flatten(cat.en[area]), flatten(cat.ta[area]), (loc) => `${loc}/${area}.json`, problems);
  }
  // 3. namespace ownership + no leaf defined twice
  for (const loc of LOCALES) {
    const owner = new Map();
    const leaf = new Map();
    for (const area of MESSAGE_AREAS) {
      for (const ns of Object.keys(cat[loc][area])) {
        if (owner.has(ns)) problems.push(`${loc}: namespace "${ns}" is defined in both ${owner.get(ns)}.json and ${area}.json (each namespace belongs to one area)`);
        else owner.set(ns, area);
      }
      for (const k of Object.keys(flatten(cat[loc][area]))) {
        if (leaf.has(k)) problems.push(`${loc}: key "${k}" is defined in both ${leaf.get(k)}.json and ${area}.json`);
        else leaf.set(k, area);
      }
    }
  }
  // 4. merged parity
  const { en, ta } = mergedFlat(cat);
  parity(en, ta, (loc) => `merged ${loc}`, []);
  for (const k of Object.keys(en)) if (!(k in ta)) problems.push(`merged ta missing key: ${k}`);
  for (const k of Object.keys(ta)) if (!(k in en)) problems.push(`merged ta has extra key: ${k}`);
  // 5. keys used in code exist
  const prefixes = new Set(Object.keys(en).flatMap((k) => k.split('.').map((_, i, a) => a.slice(0, i + 1).join('.'))));
  for (const { file, key } of usedKeys(join(root, 'src'))) {
    if (!(key in en) && !prefixes.has(key)) problems.push(`${file.replace(root + '/', '')}: missing message "${key}"`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkI18n();
  if (problems.length) {
    console.error(problems.join('\n'));
    console.error(`\n${problems.length} i18n problem(s)`);
    process.exit(1);
  }
  process.stdout.write('i18n OK\n');
}
