#!/usr/bin/env node
/**
 * i18n guard:
 *  1. en.json and ta.json have exactly the same keys (parity) and no empty strings;
 *  2. every placeholder {x} in English exists in Tamil;
 *  3. every literal key used in source via useTranslations/getTranslations exists in en.json.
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

export function checkI18n() {
  const en = flatten(JSON.parse(readFileSync(join(root, 'src/messages/en.json'), 'utf8')));
  const ta = flatten(JSON.parse(readFileSync(join(root, 'src/messages/ta.json'), 'utf8')));
  const problems = [];
  for (const k of Object.keys(en)) if (!(k in ta)) problems.push(`ta.json missing key: ${k}`);
  for (const k of Object.keys(ta)) if (!(k in en)) problems.push(`ta.json has extra key not in en.json: ${k}`);
  for (const [k, v] of Object.entries({ ...en })) {
    if (typeof v !== 'string' || v.trim() === '') problems.push(`en.json empty value: ${k}`);
    if (k in ta) {
      if (typeof ta[k] !== 'string' || ta[k].trim() === '') problems.push(`ta.json empty value: ${k}`);
      for (const p of placeholders(v)) if (!placeholders(ta[k]).has(p)) problems.push(`ta.json ${k} lacks placeholder {${p}}`);
    }
  }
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
