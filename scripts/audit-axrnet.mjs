#!/usr/bin/env node
/**
 * AXRNET static framework audit (read-only).
 * Run from the repository root: node scripts/audit-axrnet.mjs [--require-built] [--out reports]
 * Writes reports/axrnet-audit-report.md and reports/axrnet-audit-report.json.
 * It does not read .env files, connect to databases, or modify source files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..');
const args = process.argv.slice(2);
const outArgIndex = args.indexOf('--out');
const outputDir = outArgIndex >= 0 && args[outArgIndex + 1]
  ? path.resolve(root, args[outArgIndex + 1])
  : path.join(root, 'reports');
const require = createRequire(import.meta.url);
const requireBuiltOutput = args.includes('--require-built');

const EXCLUDED_DIRS = new Set([
  'node_modules', '.git', '.next', '.turbo', '.cache', '.axrnet', '.pnpm-store',
  'coverage', 'dist', 'build', 'out', 'tmp', 'temp', 'reports', 'artifacts',
  'test-results', 'playwright-report'
]);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const TEST_NAME = /(?:^|[./_-])(?:test|tests|spec|specs)(?:[./_-]|$)/i;
const findings = [];
const packageRecords = [];
const sourceFiles = [];
const tsconfigRecords = [];
const testFiles = [];
let ts;
let parserMode = 'regex-fallback';

function rel(file) {
  return path.relative(root, file).split(path.sep).join('/');
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    addFinding('HIGH', 'invalid-json', rel(file), 1, `Cannot parse JSON: ${error.message}`);
    return null;
  }
}
function addFinding(severity, category, file, line, detail, packageName = null) {
  findings.push({ severity, category, file, line: Number(line) || 1, detail, package: packageName });
}
function walk(dir, callback, depth = 0) {
  if (!fs.existsSync(dir) || depth > 30) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch { return; }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) walk(path.join(dir, entry.name), callback, depth + 1);
    } else if (entry.isFile()) callback(path.join(dir, entry.name));
  }
}
function lineAt(text, index) { return text.slice(0, index).split('\n').length; }
function countMatches(text, regex) { return [...text.matchAll(regex)].length; }
function hasPath(p) { try { return fs.existsSync(p); } catch { return false; } }
function addRegexFinding(text, file, packageName, regex, severity, category, detailBuilder) {
  for (const match of text.matchAll(regex)) {
    const line = lineAt(text, match.index ?? 0);
    const detail = typeof detailBuilder === 'function' ? detailBuilder(match) : detailBuilder;
    addFinding(severity, category, file, line, detail, packageName);
  }
}

function hasCompatibleTypeScriptCompilerApi(api) {
  // TypeScript releases and repackaged compiler distributions may expose a
  // package named `typescript` without the traditional compiler API surface.
  // Validate every enum/function used below before enabling AST parsing.
  if (!api || !api.ScriptKind || !api.ScriptTarget || !api.SyntaxKind) return false;
  if (![api.ScriptKind.TS, api.ScriptKind.TSX, api.ScriptKind.JS, api.ScriptKind.JSX]
    .every(value => typeof value === 'number')) return false;
  if (api.ScriptTarget.Latest === undefined) return false;
  const requiredFunctions = [
    'createSourceFile', 'forEachChild', 'isCatchClause',
    'isFunctionDeclaration', 'isMethodDeclaration', 'isFunctionExpression',
    'isArrowFunction', 'isGetAccessorDeclaration', 'isSetAccessorDeclaration',
    'isBlock', 'isThrowStatement', 'isReturnStatement', 'isIdentifier',
    'isCallExpression', 'isNewExpression', 'isStringLiteral', 'isPropertyAccessExpression',
  ];
  return requiredFunctions.every(name => typeof api[name] === 'function');
}

try {
  const tsPath = require.resolve('typescript', { paths: [root] });
  const candidate = require(tsPath);
  if (hasCompatibleTypeScriptCompilerApi(candidate)) {
    ts = candidate;
    parserMode = `typescript-${ts.version ?? 'compiler-api'}`;
  } else {
    ts = null;
    parserMode = `regex-fallback (incompatible TypeScript compiler API${candidate?.version ? `; detected ${candidate.version}` : ''})`;
  }
} catch {
  // Regex fallback still reports textual markers and package metadata.
}

function parseSource(text, file, packageName) {
  const fileFindings = [];
  const push = (severity, category, line, detail) => {
    fileFindings.push({ severity, category, file, line, detail, package: packageName });
  };
  const lines = text.split(/\r?\n/);
  const markers = [
    { re: /\bTODO\b/, severity: 'MEDIUM', category: 'todo', detail: 'TODO marker requires review.' },
    { re: /\bFIXME\b/i, severity: 'MEDIUM', category: 'fixme', detail: 'FIXME marker indicates a known issue.' },
    { re: /\bXXX\b/, severity: 'LOW', category: 'xxx-marker', detail: 'XXX marker requires review.' },
    { re: /\bHACK\b/i, severity: 'LOW', category: 'hack-marker', detail: 'HACK marker indicates a workaround.' },
    { re: /\bthrow\s+(?:new\s+)?(?:Error|TypeError)\s*\([^\n]*(?:not implemented|implementation pending|placeholder implementation|stub implementation)/i, severity: 'HIGH', category: 'unimplemented-marker', detail: 'A runtime throw explicitly reports an unimplemented/placeholder operation.' },
    { re: /@ts-ignore\b/, severity: 'HIGH', category: 'ts-ignore', detail: 'TypeScript diagnostic suppressed with @ts-ignore.' },
    { re: /@ts-nocheck\b/, severity: 'HIGH', category: 'ts-nocheck', detail: 'Type checking disabled for this file.' },
    { re: /eslint-disable(?:-next-line|-line)?\b/, severity: 'LOW', category: 'eslint-disabled', detail: 'ESLint rule suppression requires review.' },
    { re: /\b(?:debugger)\s*;?/, severity: 'MEDIUM', category: 'debugger-statement', detail: 'Debugger statement remains in source.' },
    { re: /\bconsole\.(?:debug|trace)\s*\(/, severity: 'LOW', category: 'console-debug', detail: 'Explicit console debugging call remains in source.' },
    { re: /(?<![\w$.])eval\s*\((?!\s*[A-Za-z_$][\w$]*\s*:)|\bnew\s+Function\s*\(|\b(?:globalThis|window|self)\.eval\s*\(/, severity: 'HIGH', category: 'dynamic-code-execution', detail: 'JavaScript dynamic code execution primitive requires security review.' },
    { re: /\bMath\.random\s*\(/, severity: 'MEDIUM', category: 'non-cryptographic-random', detail: 'Math.random() found; do not use for secrets, tokens, or security-sensitive identifiers.' },
    { re: /\b(?:innerHTML|outerHTML)\s*=/, severity: 'MEDIUM', category: 'html-injection-sink', detail: 'HTML injection sink assignment requires taint/sanitization review.' },
    { re: /dangerouslySetInnerHTML\s*=/, severity: 'MEDIUM', category: 'react-html-injection-sink', detail: 'dangerouslySetInnerHTML requires taint/sanitization review.' },
    { re: /\bas\s+any\b|:\s*any\b|<any>/, severity: 'LOW', category: 'any-type', detail: 'Use of any weakens static type guarantees; review necessity.' },
    { re: /\b(?:secret|api[_-]?key|access[_-]?token|private[_-]?key|password)\s*[:=]\s*['"][^'"]{8,}['"]/i, severity: 'CRITICAL', category: 'possible-hardcoded-secret', detail: 'Possible hard-coded credential. Value intentionally omitted; inspect locally and rotate if real.' },
  ];
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i];
    for (const marker of markers) {
      if (ts && marker.category === 'dynamic-code-execution') continue;
      if (marker.re.test(lineText)) push(marker.severity, marker.category, i + 1, marker.detail);
    }
  }

  if (!ts) {
    for (const match of text.matchAll(/\bcatch\s*(?:\([^)]*\))?\s*\{([\s\S]*?)\}/g)) {
      const body = match[1] ?? '';
      const codeOnly = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim();
      if (!codeOnly) {
        const documented = /\/\*|\/\//.test(body);
        push(documented ? 'LOW' : 'HIGH', documented ? 'documented-empty-catch' : 'empty-catch',
          lineAt(text, match.index ?? 0), documented
            ? 'Catch intentionally ignores an error with an explanatory comment; verify the documented condition.'
            : 'Empty catch block silently discards failures.');
      }
    }
  }

  if (ts) {
    const scriptKind = /\.tsx$/i.test(file) ? ts.ScriptKind.TSX
      : /\.jsx$/i.test(file) ? ts.ScriptKind.JSX
      : /\.js$|\.mjs$|\.cjs$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind);
    const visit = (node) => {
      const kindName = ts.SyntaxKind[node.kind] ?? '';
      if (ts.isCatchClause(node) && node.block.statements.length === 0) {
        const catchText = node.block.getText(sf);
        const documented = /\/\*|\/\//.test(catchText);
        push(documented ? 'LOW' : 'HIGH', documented ? 'documented-empty-catch' : 'empty-catch',
          sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          documented
            ? 'Catch intentionally ignores an error with an explanatory comment; verify the documented condition.'
            : 'Empty catch block silently discards failures.');
      }
      const callable = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
        || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
        || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node);
      if (callable && node.body && ts.isBlock(node.body)) {
        const statements = node.body.statements;
        const thrownText = statements.length === 1 && ts.isThrowStatement(statements[0])
          ? statements[0].expression?.getText(sf) ?? '' : '';
        const isDefinitelyStub = statements.length === 1 && ts.isThrowStatement(statements[0])
          && /not implemented|implementation pending|placeholder|stub/i.test(thrownText);
        if (isDefinitelyStub) {
          push('CRITICAL', 'throwing-stub-function', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            `Callable ${kindName} always throws an explicit unimplemented/stub error.`);
        } else if (statements.length === 0) {
          push('LOW', 'empty-callable-body', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            `Empty ${kindName} body. May be intentional (for example, an optional hook); verify manually.`);
        } else if (statements.length === 1 && ts.isReturnStatement(statements[0])) {
          const expr = statements[0].expression;
          if (!expr || expr.kind === ts.SyntaxKind.UndefinedKeyword
            || (ts.isIdentifier(expr) && expr.text === 'undefined')) {
            push('MEDIUM', 'no-op-return', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
              `Callable ${kindName} only returns undefined; verify this is not an unfinished implementation.`);
          }
        }
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'eval') {
        push('HIGH', 'dynamic-code-execution', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          'Direct JavaScript eval() call requires security review.');
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Function') {
        push('HIGH', 'dynamic-code-execution', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          'JavaScript Function constructor requires security review.');
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'eval' && ['globalThis', 'window', 'self'].includes(node.expression.expression.getText(sf))) {
        push('HIGH', 'dynamic-code-execution', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          'Global JavaScript eval() call requires security review.');
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require'
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'child_process') {
        push('MEDIUM', 'child-process-access', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          'child_process access requires command-injection and permission review.');
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && node.expression.name.text === 'exec' && node.expression.expression.getText(sf).includes('child_process')) {
        push('MEDIUM', 'shell-execution', sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          'Shell execution call requires command-injection review.');
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  findings.push(...fileFindings);
}

function collectPackages() {
  const candidates = new Set();
  const packagesDir = path.join(root, 'packages');
  if (hasPath(packagesDir)) {
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !EXCLUDED_DIRS.has(entry.name)) candidates.add(path.join(packagesDir, entry.name));
    }
  }
  // Include top-level workspace packages such as create-axrnet, when present.
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || EXCLUDED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const dir = path.join(root, entry.name);
    if (hasPath(path.join(dir, 'package.json')) && entry.name !== 'packages') candidates.add(dir);
  }
  // Honor simple pnpm-workspace.yaml package globs as well.
  const workspaceFile = path.join(root, 'pnpm-workspace.yaml');
  if (hasPath(workspaceFile)) {
    const yaml = fs.readFileSync(workspaceFile, 'utf8');
    const patterns = [...yaml.matchAll(/^\s*-\s*["']?([^"'\s#]+)["']?\s*(?:#.*)?$/gm)]
      .map(m => m[1]).filter(p => !p.startsWith('!'));
    function globToRegExp(glob) {
      const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\?/g, '[^/]');
      return new RegExp(`^${escaped}$`);
    }
    const regexes = patterns.map(globToRegExp);
    if (regexes.length) {
      walk(root, file => {
        if (path.basename(file) !== 'package.json' || file === path.join(root, 'package.json')) return;
        const dir = path.dirname(file);
        const relDir = rel(dir);
        if (regexes.some(re => re.test(relDir))) candidates.add(dir);
      });
    }
  }
  for (const dir of [...candidates].sort()) {
    const manifestPath = path.join(dir, 'package.json');
    if (!hasPath(manifestPath)) {
      // A packages/* directory without a manifest is worth recording.
      if (rel(dir).startsWith('packages/')) addFinding('LOW', 'package-manifest-missing', rel(dir), 1, 'Directory under packages/ has no package.json.');
      continue;
    }
    const manifest = readJson(manifestPath);
    if (!manifest) continue;
    const record = {
      folder: path.basename(dir),
      name: manifest.name ?? null,
      version: manifest.version ?? null,
      path: rel(dir),
      description: manifest.description ?? null,
      scripts: manifest.scripts ?? {},
      dependencies: { ...(manifest.dependencies ?? {}), ...(manifest.peerDependencies ?? {}), ...(manifest.optionalDependencies ?? {}) },
      sourceFiles: [], testFiles: [], exports: [], hasReadme: ['README.md', 'readme.md', 'README.MD'].some(n => hasPath(path.join(dir, n))),
      hasTsconfig: ['tsconfig.json', 'tsconfig.build.json'].some(n => hasPath(path.join(dir, n))),
      hasSourceIndex: ['src/index.ts', 'src/index.tsx', 'src/index.js', 'index.ts'].some(n => hasPath(path.join(dir, n))),
      generatedEntrypointsMissing: [],
    };
    packageRecords.push(record);
    const names = ['main', 'module', 'types', 'typings'];
    for (const field of names) {
      if (typeof manifest[field] === 'string') {
        const target = path.resolve(dir, manifest[field]);
        if (!hasPath(target)) {
          const generated = /^(?:\.\/)?(?:dist|build)\//.test(manifest[field]) && typeof manifest.scripts?.build === 'string';
          if (generated && !requireBuiltOutput) record.generatedEntrypointsMissing.push(manifest[field]);
          else addFinding('HIGH', 'missing-package-entrypoint', rel(manifestPath), 1,
            `${field} points to a missing file: ${manifest[field]}`, record.name);
        }
      }
    }
    function inspectExports(value, trail = 'exports') {
      if (typeof value === 'string') {
        if (value.startsWith('./') && !value.includes('*')) {
          const target = path.resolve(dir, value);
          if (!hasPath(target)) {
            const generated = /^(?:\.\/)?(?:dist|build)\//.test(value) && typeof manifest.scripts?.build === 'string';
            if (generated && !requireBuiltOutput) record.generatedEntrypointsMissing.push(value);
            else addFinding('HIGH', 'missing-export-target', rel(manifestPath), 1,
              `${trail} points to a missing file: ${value}`, record.name);
          }
        }
        record.exports.push({ path: trail, target: value });
      } else if (value && typeof value === 'object') {
        for (const [key, nested] of Object.entries(value)) inspectExports(nested, `${trail}.${key}`);
      }
    }
    if (manifest.exports) inspectExports(manifest.exports);
    // Monorepo tests live centrally under /tests rather than in each package.
    // Do not emit one redundant finding per package for that intentional layout.
    const isPublicFrameworkPackage = record.name?.startsWith('@axrnet/') || record.name === 'create-axrnet';
    const hasDeclaredEntrypoint = ['main', 'module', 'types', 'typings', 'exports', 'bin']
      .some(field => typeof manifest[field] === 'string' || field === 'exports' && manifest.exports && Object.keys(manifest.exports).length > 0 || field === 'bin' && manifest.bin && (typeof manifest.bin === 'string' || Object.keys(manifest.bin).length > 0));
    if (isPublicFrameworkPackage && !record.hasSourceIndex && !hasDeclaredEntrypoint) {
      addFinding('LOW', 'source-entrypoint-not-obvious', rel(manifestPath), 1,
        'No conventional source index or declared package entrypoint detected; verify package entry structure.', record.name);
    }
  }
}
function collectSource() {
  const scanRoots = new Set(['packages', 'apps', 'examples', 'templates', 'scripts', 'tests']);
  // Also scan workspace package roots outside the conventional folders (for example create-axrnet/).
  for (const pkg of packageRecords) {
    if (!['packages/', 'apps/', 'examples/', 'templates/'].some(prefix => pkg.path.startsWith(prefix))) {
      scanRoots.add(pkg.path);
    }
  }
  for (const folder of scanRoots) {
    const dir = path.join(root, folder);
    if (!hasPath(dir)) continue;
    walk(dir, (file) => {
      const ext = path.extname(file).toLowerCase();
      if (!SOURCE_EXTENSIONS.has(ext)) return;
      const relative = rel(file);
      // Do not audit this utility's own rule definitions as project findings.
      if (path.resolve(file) === path.resolve(fileURLToPath(import.meta.url))) return;
      const packageRecord = packageRecords.find(p => relative.startsWith(`${p.path}/`));
      const packageName = packageRecord?.name ?? null;
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
      sourceFiles.push({ file: relative, package: packageName, bytes: Buffer.byteLength(text), lines: text.split(/\r?\n/).length });
      const sourceBaseName = path.basename(relative);
      const isTestFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(sourceBaseName)
        || /(?:^|\/)__tests__(?:\/|$)/i.test(relative);
      if (isTestFile) {
        testFiles.push(relative);
        if (packageRecord) packageRecord.testFiles.push(relative);
      } else if (packageRecord) {
        packageRecord.sourceFiles.push(relative);
      }
      if (!isTestFile) parseSource(text, relative, packageName);
    });
  }
}

function resolveTsConfigOptions(file, seen = new Set()) {
  const absolute = path.resolve(file);
  if (seen.has(absolute)) return {};
  seen.add(absolute);
  let data;
  try { data = JSON.parse(fs.readFileSync(absolute, 'utf8')); }
  catch { return {}; }
  const inherited = {};
  const bases = data.extends === undefined ? [] : Array.isArray(data.extends) ? data.extends : [data.extends];
  for (const base of bases) {
    if (typeof base !== 'string') continue;
    let basePath;
    if (base.startsWith('.') || path.isAbsolute(base)) {
      basePath = path.resolve(path.dirname(absolute), base);
      if (!path.extname(basePath)) basePath += '.json';
    } else {
      try { basePath = require.resolve(base, { paths: [path.dirname(absolute)] }); }
      catch { continue; }
    }
    Object.assign(inherited, resolveTsConfigOptions(basePath, seen));
  }
  return { ...inherited, ...(data.compilerOptions ?? {}) };
}

function collectTsconfigs() {
  walk(root, (file) => {
    const base = path.basename(file).toLowerCase();
    if (base !== 'tsconfig.json' && !/^tsconfig\..+\.json$/.test(base)) return;
    const compiler = resolveTsConfigOptions(file);
    const record = { file: rel(file), strict: compiler.strict === true, noImplicitAny: compiler.noImplicitAny, skipLibCheck: compiler.skipLibCheck, strictNullChecks: compiler.strictNullChecks };
    tsconfigRecords.push(record);
    if (compiler.strict !== true) addFinding('LOW', 'typescript-strict-not-enabled', rel(file), 1,
      'Effective compilerOptions.strict is not true after resolving inherited tsconfig files.');
    if (compiler.noImplicitAny === false) addFinding('MEDIUM', 'no-implicit-any-disabled', rel(file), 1,
      'Effective compilerOptions.noImplicitAny is explicitly false.');
  });
}

function analyzeDependencies() {
  const byName = new Map();
  for (const pkg of packageRecords) {
    if (!pkg.name) continue;
    if (byName.has(pkg.name)) addFinding('CRITICAL', 'duplicate-package-name', pkg.path, 1,
      `Duplicate workspace package name also used by ${byName.get(pkg.name)}.`, pkg.name);
    else byName.set(pkg.name, pkg.path);
  }
  const graph = new Map(packageRecords.map(p => [p.name, []]));
  for (const pkg of packageRecords) {
    for (const [dep, version] of Object.entries(pkg.dependencies)) {
      if (!dep.startsWith('@axrnet/')) continue;
      if (!byName.has(dep)) {
        addFinding('HIGH', 'unresolved-internal-dependency', `${pkg.path}/package.json`, 1,
          `Internal dependency ${dep} (${version}) is not a discovered package under packages/.`, pkg.name);
      } else {
        graph.get(pkg.name)?.push(dep);
      }
    }
  }
  const visited = new Set();
  const active = new Set();
  const stack = [];
  const cycles = [];
  function dfs(node) {
    if (active.has(node)) {
      const start = stack.indexOf(node);
      const cycle = [...stack.slice(start), node];
      if (!cycles.some(c => c.join(' -> ') === cycle.join(' -> '))) cycles.push(cycle);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node); active.add(node); stack.push(node);
    for (const next of graph.get(node) ?? []) dfs(next);
    stack.pop(); active.delete(node);
  }
  for (const node of graph.keys()) dfs(node);
  for (const cycle of cycles) addFinding('HIGH', 'workspace-dependency-cycle', 'packages/', 1,
    `Internal dependency cycle: ${cycle.join(' -> ')}`);
  return { internalPackageCount: byName.size, dependencyCycles: cycles };
}

function packageSummary() {
  const duplicated = new Map();
  for (const p of packageRecords) duplicated.set(p.name, (duplicated.get(p.name) ?? 0) + 1);
  return packageRecords.map(p => ({
    package: p.name ?? p.folder,
    version: p.version,
    sourceFiles: p.sourceFiles.length,
    testFiles: p.testFiles.length,
    hasPackageTestScript: p.scripts.test !== undefined,
    hasBuildScript: p.scripts.build !== undefined,
    hasReadme: p.hasReadme,
    hasTsconfig: p.hasTsconfig,
    hasSourceIndex: p.hasSourceIndex,
    generatedEntrypointsMissing: [...new Set(p.generatedEntrypointsMissing)].length,
    internalDependencies: Object.keys(p.dependencies).filter(n => n.startsWith('@axrnet/')),
    duplicateName: (duplicated.get(p.name) ?? 0) > 1,
  })).sort((a, b) => a.package.localeCompare(b.package));
}

function makeMarkdown(report) {
  const counts = report.summary.severityCounts;
  const lines = [
    '# AXRNET — Static Framework Audit',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Repository: ${report.repositoryRoot}`,
    `- Parser: ${report.parserMode}`,
    `- TypeScript declared by the repository: ${report.declaredTypeScriptVersion ?? 'not declared'}`,
    '- Scope: static source and package metadata scan only; no database/network execution.',
    '- Safety: `.env*`, credentials files and `node_modules` are not scanned.',
    '',
    '## Executive summary',
    '',
    `- Workspace packages discovered: **${report.summary.packageCount}**`,
    `- Source files scanned: **${report.summary.sourceFileCount}** (${report.summary.sourceLines.toLocaleString('en-US')} lines)`,
    `- Test files discovered across the workspace: **${report.summary.testFileCount}** (${report.summary.rootTestFileCount} under tests/, ${report.summary.packageTestFileCount} inside packages)`,
    `- Integration test files: **${report.summary.integrationTestFileCount}**; E2E specs: **${report.summary.e2eTestFileCount}**`,
    `- Generated package entrypoints not present in this source-only tree: **${report.summary.generatedEntrypointsMissing}** (run with --require-built after pnpm build to require them)`,
    `- Findings: **${report.summary.findingCount}**`,
    `- Severity: Critical **${counts.CRITICAL}**, High **${counts.HIGH}**, Medium **${counts.MEDIUM}**, Low **${counts.LOW}**`,
    '',
    '> This is a triage report, not proof that every flagged item is a defect or that unflagged code is correct. Findings need source-level review and runtime tests.',
    '',
    '## Package inventory',
    '',
    '| Package | Version | Source files | Test files | Build script | Test script | README |',
    '|---|---:|---:|---:|---|---|---|',
    ...report.packages.map(p => `| ${p.package} | ${p.version ?? '—'} | ${p.sourceFiles} | ${p.testFiles} | ${p.hasBuildScript ? 'yes' : 'no'} | ${p.hasPackageTestScript ? 'yes' : 'no'} | ${p.hasReadme ? 'yes' : 'no'} |`),
    '',
    '## Findings by severity',
    ''
  ];
  for (const severity of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']) {
    const bucket = report.findings.filter(f => f.severity === severity);
    lines.push(`### ${severity} (${bucket.length})`, '');
    if (!bucket.length) { lines.push('No findings.\n'); continue; }
    lines.push('| File:line | Category | Package | Observation |', '|---|---|---|---|');
    for (const f of bucket) {
      const detail = f.detail.replaceAll('|', '\\|').replaceAll('\n', ' ');
      lines.push(`| ${f.file}:${f.line} | ${f.category} | ${f.package ?? '—'} | ${detail} |`);
    }
    lines.push('');
  }
  lines.push('## TypeScript configurations', '', '| Config | strict | noImplicitAny | skipLibCheck | strictNullChecks |', '|---|---|---|---|---|');
  for (const c of report.tsconfigs) lines.push(`| ${c.file} | ${c.strict} | ${c.noImplicitAny ?? 'default'} | ${c.skipLibCheck ?? 'default'} | ${c.strictNullChecks ?? 'default'} |`);
  lines.push('', '## Next manual-review priorities', '',
    '1. Resolve all CRITICAL and HIGH findings; distinguish real defects from deliberate extension hooks and test fixtures.',
    '2. Tests are centralized under tests/; add package-focused tests where ownership or isolation would benefit, but do not mistake this layout for missing test coverage.',
    '3. Review runtime error handling, cancellation/timeouts, resource ownership, concurrency and security boundaries in core/auth/security/database/queue/cache/storage/realtime.',
    '4. Compare public documentation and exported APIs against actual behavior; static scanning cannot verify feature completeness.',
    '5. After corrections, rerun `pnpm build`, `pnpm test`, the real database suites and dedicated runtime smoke tests.',
    '',
    '## Scope limitations', '',
    '- Does not prove functional correctness, API compatibility, performance, security, or production readiness.',
    '- Does not infer that a feature is missing merely because no keyword or export was found.',
    '- Does not scan generated output, dependencies, hidden files, environment files, or external services. Generated package entrypoints are counted separately and are required only with --require-built.',
    '- Empty functions, `any`, TODOs and disabled lint rules may be intentional; each requires context.',
    ''
  );
  return lines.join('\n');
}

function main() {
  if (!hasPath(path.join(root, 'package.json'))) {
    console.error('ERROR: package.json not found at repository root. Run this script from the AXRNET repository using node scripts/audit-axrnet.mjs.');
    process.exitCode = 2;
    return;
  }
  collectPackages();
  collectSource();
  collectTsconfigs();
  const dependencyAnalysis = analyzeDependencies();
  const packages = packageSummary();
  const sourceLines = sourceFiles.reduce((sum, f) => sum + f.lines, 0);
  const severityCounts = Object.fromEntries(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map(s => [s, findings.filter(f => f.severity === s).length]));
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    repositoryRoot: root,
    parserMode,
    declaredTypeScriptVersion: readJson(path.join(root, 'package.json'))?.devDependencies?.typescript ?? null,
    summary: {
      packageCount: packageRecords.length,
      sourceFileCount: sourceFiles.length,
      sourceLines,
      packageTestFileCount: packages.reduce((sum, p) => sum + p.testFiles, 0),
      testFileCount: testFiles.length,
      rootTestFileCount: testFiles.filter(file => file.startsWith('tests/')).length,
      integrationTestFileCount: testFiles.filter(file => file.startsWith('tests/integration/')).length,
      e2eTestFileCount: testFiles.filter(file => /^tests\/e2e\/.*\.spec\.[cm]?[jt]sx?$/i.test(file)).length,
      generatedEntrypointsMissing: packages.reduce((sum, p) => sum + p.generatedEntrypointsMissing, 0),
      findingCount: findings.length,
      severityCounts,
      ...dependencyAnalysis,
    },
    packages,
    tsconfigs: tsconfigRecords.sort((a, b) => a.file.localeCompare(b.file)),
    findings: findings.sort((a, b) => ['CRITICAL','HIGH','MEDIUM','LOW'].indexOf(a.severity) - ['CRITICAL','HIGH','MEDIUM','LOW'].indexOf(b.severity)
      || a.file.localeCompare(b.file) || a.line - b.line),
    sourceFiles,
  };
  fs.mkdirSync(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, 'axrnet-audit-report.json');
  const mdPath = path.join(outputDir, 'axrnet-audit-report.md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, makeMarkdown(report), 'utf8');
  console.log('\nAXRNET static audit completed.');
  console.log(`Packages: ${report.summary.packageCount}`);
  console.log(`Source files: ${report.summary.sourceFileCount} (${report.summary.sourceLines} lines)`);
  console.log(`Workspace test files: ${report.summary.testFileCount} (package-local ${report.summary.packageTestFileCount}, centralized ${report.summary.rootTestFileCount})`);
  console.log(`Generated package entrypoints currently absent: ${report.summary.generatedEntrypointsMissing}${requireBuiltOutput ? ' (required)' : ' (deferred until build)'}`);
  console.log(`Findings: ${report.summary.findingCount} | Critical ${severityCounts.CRITICAL}, High ${severityCounts.HIGH}, Medium ${severityCounts.MEDIUM}, Low ${severityCounts.LOW}`);
  console.log(`Parser: ${parserMode}`);
  console.log(`Markdown report: ${mdPath}`);
  console.log(`JSON report: ${jsonPath}`);
  console.log('\nThis is a static triage report. Review findings before treating them as defects.');
}

main();
