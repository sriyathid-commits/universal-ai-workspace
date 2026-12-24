const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  MAX_EDITOR_FILE_BYTES,
  listProjectFiles,
  readProjectFile,
  writeProjectFile,
} = require('../project-files.cjs')

async function temporaryProject(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-editor-'),
  )
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

async function write(root, relativePath, content) {
  const filePath = path.join(root, relativePath)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

function fakeStore(rootPath) {
  return {
    projects: {
      getById: async (projectId) =>
        projectId === 'project-1'
          ? { id: projectId, rootPath }
          : undefined,
    },
  }
}

test('lists project files and directories', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'src/index.ts', 'export {}')
  await write(root, 'README.md', '# Project')
  await write(root, '.env', 'SECRET=hidden')
  await write(root, 'node_modules/pkg/index.js', 'ignored')

  const result = await listProjectFiles(fakeStore(root), 'project-1')

  assert.deepEqual(result.entries, [
    { path: 'README.md', type: 'file' },
    { path: 'src', type: 'directory' },
    { path: 'src/index.ts', type: 'file' },
  ])
  assert.equal(result.truncated, false)
})

test('reads and writes a project file', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'src/index.ts', 'const value = 1')
  const store = fakeStore(root)

  const read = await readProjectFile(
    store,
    'project-1',
    'src/index.ts',
  )
  assert.equal(read.content, 'const value = 1')

  const saved = await writeProjectFile(
    store,
    'project-1',
    'src/index.ts',
    'const value = 2',
  )
  assert.equal(saved.path, 'src/index.ts')
  assert.equal(
    await fs.readFile(path.join(root, 'src/index.ts'), 'utf8'),
    'const value = 2',
  )
})

test('rejects traversal and absolute file paths', async (t) => {
  const root = await temporaryProject(t)
  const store = fakeStore(root)

  await assert.rejects(
    readProjectFile(store, 'project-1', '../outside.txt'),
    /invalid/,
  )
  await assert.rejects(
    readProjectFile(store, 'project-1', 'C:\\outside.txt'),
    /Absolute/,
  )
})

test('rejects sensitive files and binary files', async (t) => {
  const root = await temporaryProject(t)
  await write(root, '.env', 'SECRET=hidden')
  await fs.writeFile(path.join(root, 'binary.dat'), Buffer.from([0, 1, 2]))
  const store = fakeStore(root)

  await assert.rejects(
    readProjectFile(store, 'project-1', '.env'),
    /Sensitive/,
  )
  await assert.rejects(
    readProjectFile(store, 'project-1', 'binary.dat'),
    /Binary/,
  )
})

test('rejects symlink files and project roots', async (t) => {
  const root = await temporaryProject(t)
  const outside = await temporaryProject(t)
  await write(outside, 'outside.txt', 'outside')
  await fs.symlink(
    outside,
    path.join(root, 'outside-link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  await assert.rejects(
    readProjectFile(
      fakeStore(root),
      'project-1',
      'outside-link/outside.txt',
    ),
    /escapes|Symbolic link/,
  )

  const link = path.join(
    path.dirname(root),
    `project-link-${path.basename(root)}`,
  )
  await fs.symlink(root, link, process.platform === 'win32' ? 'junction' : 'dir')
  t.after(() => fs.rm(link, { recursive: true, force: true }))

  await assert.rejects(
    listProjectFiles(fakeStore(link), 'project-1'),
    /symbolic link/,
  )
})

test('rejects missing projects and oversized files', async (t) => {
  const root = await temporaryProject(t)
  await write(root, 'large.txt', 'x'.repeat(MAX_EDITOR_FILE_BYTES + 1))
  const store = fakeStore(root)

  await assert.rejects(
    readProjectFile(store, 'missing-project', 'large.txt'),
    /not found/,
  )
  await assert.rejects(
    readProjectFile(store, 'project-1', 'large.txt'),
    /too large/,
  )
})
