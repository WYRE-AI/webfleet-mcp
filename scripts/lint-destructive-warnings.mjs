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

// [start, end] of every object literal, from a real TypeScript parse so
// braces in strings, templates, comments and regex literals never count.
function objectRanges(file, src) {
  const ranges = [];
  const visit = (node) => {
    if (ts.isObjectLiteralExpression(node)) ranges.push([node.getStart(sf), node.end - 1]);
    ts.forEachChild(node, visit);
  };
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  visit(sf);
  return ranges;
}

// The innermost object literal containing `index`, i.e. the tool definition
// that owns the matched `name:`, whatever order its properties are in.
function enclosingObject(src, pairs, index) {
  let best = null;
  for (const [open, close] of pairs) {
    if (open < index && index < close && (!best || open > best[0])) best = [open, close];
  }
  return best ? src.slice(best[0], best[1] + 1) : null;
}

const roots = process.argv.slice(2);
if (roots.length === 0) roots.push('.');

let violations = 0;

for (const root of roots) {
  for (const file of walk(resolve(root))) {
    const src = readFileSync(file, 'utf8');
    const pairs = objectRanges(file, src);
    const nameRegex = /name:\s*['"]([a-zA-Z0-9_]+)['"]/g;
    let match;
    while ((match = nameRegex.exec(src)) !== null) {
      const toolName = match[1];
      const lower = toolName.toLowerCase();

      if (SKIP_PATTERNS.some(p => p.test(lower))) continue;
      if (!DESTRUCTIVE_VERBS.some(v => lower.includes(v))) continue;

      // Check only the tool's own object literal so it cannot borrow a neighbour's annotations.
      const window = enclosingObject(src, pairs, match.index) ?? '';
      const hasWarningPrefix = /⚠\s*(DESTRUCTIVE|HIGH-IMPACT)/.test(window);
      const hasDestructiveHint = /destructiveHint\s*:\s*true/.test(window);

      if (!hasWarningPrefix || !hasDestructiveHint) {
        violations++;
        const lineNum = src.slice(0, match.index).split('\n').length;
        const missing = [
          !hasWarningPrefix && 'description prefix (⚠ DESTRUCTIVE/HIGH-IMPACT)',
          !hasDestructiveHint && 'annotations.destructiveHint: true',
        ].filter(Boolean).join(' + ');
        console.error(`${file}:${lineNum}  ${toolName}  missing: ${missing}`);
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
