const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  createIgnoreMatcher,
  isDuplicateProjectRoot,
  isSensitivePath,
  isWithinRoot,
  projectRootsEqual,
  scanProject,
} = require('../project-importer.cjs')

async function temporaryProject(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-import-'),
  )
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

async function write(root, relativePath, content) {
  const filePath = path.join(root, relativePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

test('detects a React TypeScript Vite project', async (t) => {
  const root = await temporaryProject(t)
  await write(
    root,
    'package.json',
    JSON.stringify({
      name: 'research-app',
      version: '1.0.0',
      dependencies: { react: '^19.0.0', vite: '^8.0.0' },
      scripts: { build: 'vite build' },
    }),
  )
  await write(root, 'tsconfig.json', '{}')
  await write(root, 'src/App.tsx', 'export default function App() {}')
  await write(root, 'node_modules/react/index.js', 'ignored')

  const result = await scanProject(root)

  assert.equal(result.framework, 'React + TypeScript + Vite')
  assert.equal(result.frameworkKey, 'react-typescript')
  assert.equal(result.projectTypeKey, 'web')
  assert.deepEqual(result.languages, ['TypeScript', 'JavaScript'])
  assert.equal(result.fileCount, 3)
  assert.equal(result.truncated, false)
  assert.equal(result.manifestInfo.packageName, 'research-app')
  assert.equal(result.manifestInfo.dependencyCount, 2)
  assert.deepEqual(result.manifestInfo.scriptNames, ['build'])
  assert.equal(result.gitStatus, 'not-repository')
  assert.match(result.importedAt, /^\d{4}-/)
})

test('detects Next.js, Node.js and Python FastAPI projects', async (t) => {
  const nextRoot = await temporaryProject(t)
  await write(
    nextRoot,
    'package.json',
    JSON.stringify({ dependencies: { next: '^16.0.0' } }),
  )
  await write(nextRoot, 'app/page.tsx', 'export default function Page() {}')
  assert.equal((await scanProject(nextRoot)).framework, 'Next.js')

  const nodeRoot = await temporaryProject(t)
  await write(
    nodeRoot,
    'package.json',
    JSON.stringify({ dependencies: { express: '^5.0.0' } }),
  )
  await write(nodeRoot, 'src/index.js', 'console.log("ready")')
  assert.equal(
    (await scanProject(nodeRoot)).framework,
    'Node.js + Express',
  )

  const pythonRoot = await temporaryProject(t)
  await write(
    pythonRoot,
    'pyproject.toml',
    '[project]\nrequires-python=">=3.11"\ndependencies=["fastapi>=0.115"]',
  )
  await write(pythonRoot, 'app/main.py', 'from fastapi import FastAPI')
  const python = await scanProject(pythonRoot)
  assert.equal(python.framework, 'Python + FastAPI')
  assert.equal(python.frameworkKey, 'python-fastapi')
  assert.equal(python.projectTypeKey, 'full-stack')
  assert.deepEqual(python.languages, ['Python'])
  assert.equal(python.manifestInfo.pythonRequires, '>=3.11')
})

test('detects requirements.txt and Cargo.toml manifests', async (t) => {
  const pythonRoot = await temporaryProject(t)
  await write(pythonRoot, 'requirements.txt', 'fastapi>=0.115\nuvicorn')
  await write(pythonRoot, 'app/main.py', 'from fastapi import FastAPI')
  assert.equal(
    (await scanProject(pythonRoot)).framework,
    'Python + FastAPI',
  )

  const rustRoot = await temporaryProject(t)
  await write(
    rustRoot,
    'Cargo.toml',
    '[package]\nname="research"\nversion="0.1.0"',
  )
  await write(rustRoot, 'src/main.rs', 'fn main() {}')
  const rust = await scanProject(rustRoot)
  assert.equal(rust.framework, 'Rust')
  assert.equal(rust.manifestInfo.rustPackageName, 'research')
  assert.deepEqual(rust.languages, ['Rust'])
})

test('handles an empty directory', async (t) => {
  const root = await temporaryProject(t)
  const result = await scanProject(root)

  assert.equal(result.fileCount, 0)
  assert.deepEqual(result.languages, [])
  assert.deepEqual(result.directoryTree, [])
  assert.equal(result.framework, 'Unknown')
  assert.equal(result.gitStatus, 'not-repository')
})

test('respects gitignore rules and excludes sensitive files', async (t) => {
  const root = await temporaryProject(t)
  await write(root, '.gitignore', '*.log\nignored/\n!important.log')
  await write(root, 'debug.log', 'ignored')
  await write(root, 'important.log', 'keep')
  await write(root, 'ignored/file.txt', 'ignored')
  await write(root, '.env', 'SECRET=hidden')
  await write(root, '.env.production', 'SECRET=hidden')
  await write(root, 'credentials.json', '{}')
  await write(root, 'client_secrets.json', '{}')
  await write(root, 'private_key.json', '{}')
  await write(root, 'src/index.js', 'keep')

  const result = await scanProject(root)

  assert.equal(result.fileCount, 3)
  assert.deepEqual(result.languages, ['JavaScript'])
  assert.equal(result.directoryTree.includes('.env'), false)
  assert.equal(result.directoryTree.includes('credentials.json'), false)
  assert.equal(result.directoryTree.includes('client_secrets.json'), false)
  assert.equal(result.directoryTree.includes('private_key.json'), false)
})

test('does not follow symlinks or junctions', async (t) => {
  const root = await temporaryProject(t)
  const outside = await temporaryProject(t)
  await write(outside, 'secret.txt', 'outside')
  await write(root, 'src/index.js', 'inside')

  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await fs.symlink(outside, path.join(root, 'outside-link'), linkType)

  const result = await scanProject(root)

  assert.equal(result.fileCount, 1)
  assert.equal(result.directoryTree.includes('outside-link'), false)
  assert.ok(
    result.warnings.some((warning) =>
      warning.includes('symbolic link or junction'),
    ),
  )
})

test('rejects a selected symlink or junction root', async (t) => {
  const target = await temporaryProject(t)
  const link = path.join(
    path.dirname(target),
    `selected-link-${path.basename(target)}`,
  )
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await fs.symlink(target, link, linkType)
  t.after(() => fs.rm(link, { recursive: true, force: true }))

  await assert.rejects(scanProject(link), /symbolic link or junction/)
})

test('enforces file count and scan size limits', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'one.txt', '123')
  await write(root, 'two.txt', '456')
  await write(root, 'three.txt', '789')

  const countLimited = await scanProject(root, { maxFiles: 2 })
  assert.equal(countLimited.fileCount, 2)
  assert.equal(countLimited.truncated, true)

  const sizeLimited = await scanProject(root, { maxBytes: 5 })
  assert.equal(sizeLimited.fileCount, 1)
  assert.equal(sizeLimited.truncated, true)
})

test('reports malformed package JSON without failing the scan', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'package.json', '{ invalid')
  await write(root, 'src/index.js', 'console.log("ready")')

  const result = await scanProject(root)

  assert.equal(result.framework, 'Unknown')
  assert.equal(result.frameworkKey, 'unknown')
  assert.deepEqual(result.warnings, [
    'package.json contains invalid JSON.',
  ])
  assert.deepEqual(result.languages, ['JavaScript'])
})

test('detects Git repository metadata without executing Git', async (t) => {
  const root = await temporaryProject(t)
  await fs.mkdir(path.join(root, '.git'))
  await write(root, 'README.md', '# Project')

  const result = await scanProject(root)

  assert.equal(result.gitStatus, 'repository-directory')
  assert.equal(result.fileCount, 1)
})

test('matches gitignore patterns in order', () => {
  const isIgnored = createIgnoreMatcher('*.log\n!important.log')

  assert.equal(isIgnored('debug.log', false), true)
  assert.equal(isIgnored('important.log', false), false)
})

test('detects sensitive paths', () => {
  assert.equal(isSensitivePath('.env.production'), true)
  assert.equal(isSensitivePath('config/private.key'), true)
  assert.equal(isSensitivePath('.ssh/id_rsa'), true)
  assert.equal(isSensitivePath('src/index.js'), false)
})

test('canonicalizes project roots for duplicate detection', () => {
  const left = path.resolve('C:\\projects\\research')
  const right = path.resolve('c:\\projects\\research')
  assert.equal(projectRootsEqual(left, right), true)
  assert.equal(
    isDuplicateProjectRoot([{ rootPath: left }], right),
    true,
  )
})

test('checks canonical path containment', () => {
  const root = path.resolve('C:\\projects\\research')
  assert.equal(
    isWithinRoot(root, path.join(root, 'src', 'index.ts')),
    true,
  )
  assert.equal(
    isWithinRoot(root, path.resolve('C:\\projects\\outside')),
    false,
  )
})
