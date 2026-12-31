#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageJsonPath = resolve(projectRoot, 'package.json');
const workspacePath = resolve(projectRoot, 'pnpm-workspace.yaml');

function run(command, args) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: projectRoot,
      stdio: 'inherit',
      windowsHide: true,
      shell: process.platform === 'win32',
    });

    child.once('error', rejectRun);
    child.once('exit', (code, signal) => {
      if (code === 0) return resolveRun();
      rejectRun(new Error(
        `${command} ${args.join(' ')} failed${signal ? ` (signal ${signal})` : ` (exit ${code ?? 'unknown'})`}.`,
      ));
    });
  });
}

async function main() {
  await access(packageJsonPath, constants.R_OK);
  await access(workspacePath, constants.R_OK);

  const manifest = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  if (!manifest.name?.includes('axrnet')) {
    throw new Error(`Unexpected project root: ${projectRoot}`);
  }

  console.log('AXRNET dependency installer');
  console.log(`Workspace: ${projectRoot}`);
  console.log('Step 1/2: approving only esbuild build scripts in this pnpm workspace...');

  // Named approval is non-interactive and persists the decision in
  // pnpm-workspace.yaml (allowBuilds, or permissions.build on newer pnpm 12).
  await run('pnpm', ['approve-builds', 'esbuild']);

  console.log('Step 2/2: installing AXRNET dependencies...');
  await run('pnpm', ['install']);

  console.log('AXRNET dependency installation completed.');
}

main().catch((error) => {
  console.error('\nAXRNET dependency installation failed.');
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
