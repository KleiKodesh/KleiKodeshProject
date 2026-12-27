#!/usr/bin/env node
/**
 * The builds the hosted rig runs (run-hosted-rig.mjs): the native AOT service, the desktop host, and the frontend with the test hooks.
 * By itself, for a workflow that builds once and tests in several jobs (notebook-live.yml), which then name the folder with --built:
 *   node e2e-hosted/rig-builds.mjs <folder> service|host|frontend|frontend-names ...
 *   -> <folder>/service, /host, /frontend, /frontend-names (the function names kept, for the runs that take a CPU profile)
 * notebook-live-plan.mjs has this file in the key of the kept service: a service built in another way is another one.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const frontendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = path.resolve(frontendDir, '..', 'CSharpBackend')

function runStep(log, name, cmd, args, opts = {}) {
  log(`${name}: ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false, ...opts })
  if (r.status !== 0) throw new Error(`${name} failed (exit ${r.status})`)
}

function findMsBuild() {
  const vswhere = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe'
  const r = spawnSync(vswhere, ['-latest', '-requires', 'Microsoft.Component.MSBuild', '-find', 'MSBuild\\**\\Bin\\MSBuild.exe'], { encoding: 'utf8' })
  const found = r.stdout?.split(/\r?\n/).find((l) => l.trim())
  if (!found) throw new Error('MSBuild not found (vswhere)')
  return found.trim()
}

/** The desktop host, with no service of its own (the rig runs its own copy) and no frontend: buildFrontend's goes in its KitveiHakodesh folder. */
export function buildHost({ to, config = 'Debug', log }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-rig-host-build-'))
  // VueBuildStamp points at a file newer than every source, so the csproj's BuildVue target skips npm run build;
  // SyncVue then copies this one page, in place of a whole build of dist that would be thrown away.
  const stamp = path.join(temp, 'vue.stamp')
  fs.writeFileSync(stamp, '')
  const future = new Date(Date.now() + 10 * 365 * 86_400_000) // newer than any in-progress edit
  fs.utimesSync(stamp, future, future)
  const noFrontend = path.join(temp, 'no-frontend')
  fs.mkdirSync(noFrontend)
  fs.writeFileSync(path.join(noFrontend, 'index.html'), '')
  // KhsPublishedElsewhere: the library publishes no service into the shared folder (a payload that is there, bin/LibPayload, is only
  // copied); KhsPublishedExe is the file it then looks for.
  const khsStamp = path.join(temp, 'khs.stamp')
  fs.writeFileSync(khsStamp, '')
  try {
    runStep(log, 'host build', findMsBuild(), [
      path.join(backendDir, 'KitveiHakodeshDesktopApp', 'KitveiHakodeshDesktopApp.csproj'),
      `/p:Configuration=${config}`, `/p:OutDir=${to}\\`, `/p:VueBuildStamp=${stamp}`, `/p:VueDistDir=${noFrontend}`,
      `/p:KhsPublishedExe=${khsStamp}`, '/p:KhsPublishedElsewhere=true',
      '/v:m', '/nr:false', '/m:1', '/restore',
    ])
  } finally { fs.rmSync(temp, { recursive: true, force: true }) }
}

/** The production build plus the test hooks (VITE_KH_TEST_HOOKS=1). `stdio`: where what it tells goes. */
export function buildFrontend({ to, keepsNames = false, log, stdio = 'inherit' }) {
  runStep(log, 'frontend build', process.execPath, [
    path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build',
    '--outDir', to, '--emptyOutDir',
    ...(keepsNames ? ['--minify', 'false'] : []),
  ], { cwd: frontendDir, env: { ...process.env, VITE_KH_TEST_HOOKS: '1' }, stdio })
}

export function publishService({ to, log }) {
  // The ILCompiler's link step runs vswhere by name, so its folder must be on PATH.
  const vsInstaller = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer'
  runStep(log, 'service AOT publish', 'dotnet', [
    'publish', path.join(backendDir, 'KitveiHakodeshService', 'KitveiHakodeshService.csproj'),
    '-c', 'Release', '-r', 'win-x64', '-o', to, '-nologo', '-v', 'q',
  ], { env: { ...process.env, PATH: `${process.env.PATH};${vsInstaller}` } })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, ...parts] = process.argv.slice(2)
  const builds = {
    service: publishService,
    host: buildHost,
    frontend: buildFrontend,
    'frontend-names': (options) => buildFrontend({ ...options, keepsNames: true }),
  }
  const unknown = parts.filter((part) => !builds[part])
  if (!folder || parts.length === 0 || unknown.length > 0) {
    console.log(`rig-builds.mjs <folder> ${Object.keys(builds).join('|')} ...${unknown.length ? `; unknown: ${unknown.join(' ')}` : ''}`)
    process.exit(2)
  }
  const log = (message) => console.log(`[build ${new Date().toISOString().slice(11, 19)}] ${message}`)
  for (const part of parts) { builds[part]({ to: path.join(path.resolve(folder), part), log }); log(`${part} built`) }
}
