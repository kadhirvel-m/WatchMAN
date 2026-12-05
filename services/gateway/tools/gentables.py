#!/usr/bin/env python3
"""Generate internal/tables/tables_gen.go from supabase/migrations/*.sql.

Keeps the gateway's repository layer aligned with the real table and column
names (run `make gen-tables` after migrations change). Only `public.*` tables
are emitted; columns of unsupported types (pgvector) are skipped.
"""
import glob, os, re, subprocess, sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
mig = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, "..", "..", "supabase", "migrations")
out = os.path.join(root, "internal", "tables", "tables_gen.go")

def parse_default(c):
    m = re.search(r"\bdefault\s+(.+?)(\s+(check|references|not null|null|unique|primary|generated|constraint)\b|$)", c, re.I)
    if not m:
        return None
    d = m.group(1).strip()
    low = d.lower()
    if low in ("true", "false"):
        return low
    if re.fullmatch(r"-?\d+", d):
        return f"int64({d})"
    if re.fullmatch(r"-?\d+\.\d+", d):
        return f"float64({d})"
    if low == "now()":
        return '"now()"'
    mm = re.fullmatch(r"'(.*)'(::[a-z_.\[\]]+)*", d, re.S)
    if mm:
        lit, cast = mm.group(1), (mm.group(2) or "").lower()
        if "jsonb" in cast:
            if lit in ("{}",):
                return "map[string]any{}"
            if lit in ("[]",):
                return "[]any{}"
            if lit == "null":
                return None
            return None
        if lit == "{}":
            return "[]string{}"
        return '"' + lit.replace('"', '\\"') + '"'
    mm = re.fullmatch(r"array\[(.*)\](::[a-z_.\[\]]+)?", d, re.I)
    if mm:
        items = re.findall(r"'([^']*)'", mm.group(1))
        return "[]string{" + ", ".join('"' + i + '"' for i in items) + "}"
    return None


tables = {}
inline_pk = {}
alters = []
dropped_defaults = []
for f in sorted(glob.glob(os.path.join(mig, "*.sql"))):
    sql = open(f, encoding="utf-8").read()
    sql = re.sub(r"--[^\n]*", "", sql)
    for m in re.finditer(r"create table (?:if not exists )?(public\.[a-z_0-9]+)\s*\((.*?)\n\)\s*(partition by[^;]*)?;", sql, re.S):
        name, body = m.group(1), m.group(2)
        cols = []
        depth = 0
        cur = ""
        for ch in body:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
            if ch == "," and depth == 0:
                cols.append(cur); cur = ""
            else:
                cur += ch
        cols.append(cur)
        parsed = []
        for c in cols:
            c = " ".join(c.split())
            if not c:
                continue
            first = c.split(" ")[0].lower()
            if first in ("constraint", "primary", "unique", "foreign", "check", "exclude", "like"):
                continue
            parts = c.split(" ")
            if len(parts) < 2:
                continue
            col, typ = parts[0], parts[1].lower()
            if len(parts) > 2 and parts[2].lower() == "precision":
                typ = "double precision"
            generated = " generated always as (" in c.lower() or "generated always as identity" in c.lower()
            if "primary key" in c.lower():
                inline_pk[name] = col
            parsed.append((col, typ, generated, parse_default(c)))
        tables[name] = parsed
    for m in re.finditer(r"alter table (?:only )?(public\.[a-z_0-9]+)\s+alter column\s+([a-z_0-9]+)\s+drop default", sql):
        dropped_defaults.append((m.group(1), m.group(2)))
    for m in re.finditer(r"alter table (?:only )?(public\.[a-z_0-9]+)\s+add column\s+(if not exists\s+)?([a-z_0-9]+)\s+([a-z_.0-9\[\]]+)([^;,]*)", sql):
        rest = " ".join((m.group(4) + m.group(5)).split())
        gen = " generated always as " in rest.lower()
        alters.append((m.group(1), m.group(3), m.group(4).lower(), gen, parse_default(rest)))
for t, col, typ, gen, dflt in alters:
    if t in tables and col not in [c[0] for c in tables[t]]:
        tables[t].append((col, typ, gen, dflt))
# alter column ... drop default (applied after every add column)
for t, col in dropped_defaults:
    if t in tables:
        tables[t] = [(c, ty, g, None if c == col else d) for (c, ty, g, d) in tables[t]]

def gotype(typ):
    arr = typ.endswith("[]")
    base = typ[:-2] if arr else typ
    base = re.sub(r"\(.*\)", "", base)
    simple = {"uuid": "TUUID", "text": "TText", "integer": "TInt", "int": "TInt", "smallint": "TInt", "bigint": "TBigInt",
              "numeric": "TFloat", "real": "TFloat", "double precision": "TFloat", "boolean": "TBool", "bool": "TBool",
              "timestamptz": "TTime", "date": "TDate", "time": "TClock", "jsonb": "TJSON", "inet": "TInet", "cidr": "TInet",
              "bytea": "TBytes", "citext": "TText"}
    if base.startswith("extensions.vector"):
        return None, None
    if arr:
        if base == "uuid":
            return "TUUIDArr", ""
        if base in ("text",):
            return "TTextArr", ""
        if base in ("cidr", "inet"):
            return "TEnumArr", base
        if base.startswith("public."):
            return "TEnumArr", base
        return "TTextArr", ""
    if base in simple:
        return simple[base], ""
    if base.startswith("public."):
        return "TEnum", base
    raise SystemExit(f"unsupported type {typ}")

def camel(s):
    return "".join(p.capitalize() for p in s.replace("public.", "").split("_"))

lines = ["// Code generated by tools/gentables.py from supabase/migrations; DO NOT EDIT.", "",
         "package tables", "", "import \"github.com/watchman/gateway/internal/ports\"", ""]
names = []
for name in sorted(tables):
    cols = tables[name]
    colnames = [c[0] for c in cols]
    tenant = "tenant_id" if "tenant_id" in colnames else ""
    site = "site_id" if "site_id" in colnames else ""
    if name == "public.tenants":
        tenant = "id"
    if name == "public.sites":
        site = "id"
    pk = inline_pk.get(name, "id" if "id" in colnames else "")
    var = camel(name)
    names.append((var, name))
    lines.append(f"// {var} is {name}.")
    lines.append(f"var {var} = &ports.Table{{")
    lines.append(f"\tName: \"{name}\", PK: \"{pk}\", TenantCol: \"{tenant}\", SiteCol: \"{site}\", SoftDelete: {str('deleted_at' in colnames).lower()},")
    lines.append(f"\tAppendOnly: {str(name == 'public.audit_logs').lower()},")
    lines.append("\tCols: []ports.Col{")
    for col, typ, gen, dflt in cols:
        gt, pg = gotype(typ)
        if gt is None:
            continue
        extra = f", PGType: \"{pg}\"" if pg else ""
        if dflt is not None and not gen:
            extra += f", Default: {dflt}"
        lines.append(f"\t\t{{Name: \"{col}\", Type: ports.{gt}{extra}}},")
    lines.append("\t},")
    lines.append("}")
    lines.append("")
lines.append("// All lists every generated table.")
lines.append("var All = map[string]*ports.Table{")
for var, name in names:
    lines.append(f"\t\"{name}\": {var},")
lines.append("}")
gen = {n: [c[0] for c in tables[n] if c[2]] for n in tables}
lines.append("")
lines.append("// Generated lists columns computed by the database (never written).")
lines.append("var Generated = map[string][]string{")
for n in sorted(gen):
    if gen[n]:
        lines.append(f"\t\"{n}\": {{" + ", ".join(f'"{c}"' for c in gen[n]) + "},")
lines.append("}")
open(out, "w").write("\n".join(lines) + "\n")
subprocess.run(["gofmt", "-w", out], check=True)
print(f"wrote {len(tables)} tables to {out}")
