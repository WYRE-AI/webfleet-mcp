#!/usr/bin/env node
// Lint MCP tool definitions for missing destructive-action warnings.
// Usage: node scripts/lint-destructive-warnings.mjs [path ...]
// Exits 1 if any tool whose name matches a destructive verb lacks both
// (a) a "⚠ DESTRUCTIVE" or "⚠ HIGH-IMPACT" prefix in its description, AND
// (b) annotations.destructiveHint: true.
//
// Convention: see ~/.claude/skills/mcp-vendor-scaffolding/SKILL.md §2.7b.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

const DESTRUCTIVE_VERBS = [
  'delete', 'remove', 'destroy', 'wipe', 'purge', 'drop',
  'disable', 'deactivate', 'suspend',
  'revoke', 'reset_password', 'reset_mfa',
  'offboard', 'terminate',
  'archive', 'unarchive',
  'quarantine_delete', 'quarantine_release',
];

const SKIP_PATTERNS = [
  /_dropdown\b/, /_list\b/, /_search\b/, /_get\b/,
  /quarantine_list/, /quarantine_search/,
  /messages_blocked/, /clicks_blocked/,
];

const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', '.git', 'docs', 'docs-repo']);

function* walk(dir) {
  let entries;
  try { entries = readdirSync(dir); } catch { return; }
  for (const entry of entries) {
    const full = join(dir, entry);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      yield* walk(full);
    } else if (
      entry.endsWith('.ts') &&
      !entry.endsWith('.d.ts') &&
      !entry.endsWith('.test.ts')
    ) {
      yield full;
    }
  }
}

// Static text of a string or template literal (a template's leading chunk), else null.
function literalText(node) {
  if (!node || node === UNRESOLVED) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  return null;
}

// Marks a property whose final value cannot be read statically.
const UNRESOLVED = Symbol('unresolved');

function isKey(p, key) {
  return p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === key;
}

// The initializer of the object literal's own top-level property `key`, as
// the first explicit assignment. Used only to identify tools by name.
function ownProp(obj, key) {
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && isKey(p, key)) return p.initializer;
  }
  return undefined;
}

// The effective initializer of `key` after applying properties and spreads in
// source order, as JavaScript does. A later spread of an object literal is
// resolved recursively; any other spread (identifier, call, conditional) or a
// non-literal member for `key` could replace the value, so it yields
// UNRESOLVED and the check it feeds fails.
function prop(obj, key) {
  let value;
  for (const p of obj.properties) {
    if (ts.isSpreadAssignment(p)) {
      let e = p.expression;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      if (ts.isObjectLiteralExpression(e)) {
        const inner = prop(e, key);
        if (inner !== undefined) value = inner;
      } else {
        value = UNRESOLVED;
      }
    } else if (isKey(p, key)) {
      value = ts.isPropertyAssignment(p) ? p.initializer : UNRESOLVED;
    }
  }
  return value;
}

// Every object literal with a string `name` property, from a real TypeScript
// parse. Checks read only that object's own top-level `description` and
// `annotations.destructiveHint`, so nested schema text, comments, strings in
// other properties, and neighbouring tools can never satisfy them.
function toolObjects(file, src) {
  const out = [];
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const name = ownProp(node, 'name');
      if (name && (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name))) {
        const description = literalText(prop(node, 'description'));
        const annotations = prop(node, 'annotations');
        const hint = annotations && ts.isObjectLiteralExpression(annotations) ? prop(annotations, 'destructiveHint') : undefined;
        out.push({
          name: name.text,
          line: sf.getLineAndCharacterOfPosition(name.getStart(sf)).line + 1,
          hasWarningPrefix: description !== null && /^\s*⚠\s*(DESTRUCTIVE|HIGH-IMPACT)/.test(description),
          hasDestructiveHint: hint !== undefined && hint !== UNRESOLVED && hint.kind === ts.SyntaxKind.TrueKeyword,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

const roots = process.argv.slice(2);
if (roots.length === 0) roots.push('.');

let violations = 0;

for (const root of roots) {
  for (const file of walk(resolve(root))) {
    for (const tool of toolObjects(file, readFileSync(file, 'utf8'))) {
      const lower = tool.name.toLowerCase();
      if (!/^[a-z0-9_]+$/.test(lower)) continue;
      if (SKIP_PATTERNS.some(p => p.test(lower))) continue;
      if (!DESTRUCTIVE_VERBS.some(v => lower.includes(v))) continue;

      if (!tool.hasWarningPrefix || !tool.hasDestructiveHint) {
        violations++;
        const missing = [
          !tool.hasWarningPrefix && 'description prefix (⚠ DESTRUCTIVE/HIGH-IMPACT)',
          !tool.hasDestructiveHint && 'annotations.destructiveHint: true',
        ].filter(Boolean).join(' + ');
        console.error(`${file}:${tool.line}  ${tool.name}  missing: ${missing}`);
      }
    }
  }
}

if (violations > 0) {
  console.error(`\n${violations} destructive tool(s) missing warnings.`);
  console.error('See ~/.claude/skills/mcp-vendor-scaffolding/SKILL.md §2.7b for the convention.');
  process.exit(1);
}
console.log('All destructive tools carry the required warnings.');
