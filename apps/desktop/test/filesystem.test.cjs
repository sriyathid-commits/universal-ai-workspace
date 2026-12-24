const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  MAX_FILE_BYTES,
  MAX_PROJECT_FILES,
  MAX_TOTAL_BYTES,
  createProjectAtParent,
  projectSlug,
  resolveProjectRoot,
  validateProjectRequest,
} = require('../filesystem.cjs')

async function temporaryDirectory(t) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-filesystem-'),
  )
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}

test('creates a project in a direct child folder', async (t) => {
  const parent = await temporaryDirectory(t)
  const root = await createProjectAtParent(parent, {
    name: 'Research Assistant',
    files: [
      { path: 'README.md', content: '# Research Assistant' },
      { path: 'src/index.js', content: 'console.log("ready")' },
    ],
  })

  assert.equal(root, path.join(parent, 'research-assistant'))
  assert.equal(
    await fs.readFile(path.join(root, 'README.md'), 'utf8'),
    '# Research Assistant',
  )
  assert.equal(
    await fs.readFile(path.join(root, 'src/index.js'), 'utf8'),
    'console.log("ready")',
  )
})

test('rejects traversal and absolute file paths', () => {
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Safe Project',
        files: [{ path: '../outside.txt', content: 'bad' }],
      }),
    /invalid segment/,
  )
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Safe Project',
        files: [{ path: 'C:\\outside.txt', content: 'bad' }],
      }),
    /Absolute/,
  )
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Safe Project',
        files: [{ path: 'C:outside.txt', content: 'bad' }],
      }),
    /invalid segment/,
  )
})

test('rejects reserved Windows names and duplicate paths', () => {
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Safe Project',
        files: [{ path: 'CON.txt', content: 'bad' }],
      }),
    /reserved/,
  )
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Safe Project',
        files: [
          { path: 'src/index.js', content: 'one' },
          { path: 'src\\index.js', content: 'two' },
        ],
      }),
    /duplicate/,
  )
})

test('enforces file count and file size limits', () => {
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Too Many Files',
        files: Array.from({ length: MAX_PROJECT_FILES + 1 }, (_, index) => ({
          path: `file-${index}.txt`,
          content: 'x',
        })),
      }),
    /too many/,
  )
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Too Large',
        files: [
          {
            path: 'large.txt',
            content: 'x'.repeat(MAX_FILE_BYTES + 1),
          },
        ],
      }),
    /too large/,
  )
  assert.throws(
    () =>
      validateProjectRequest({
        name: 'Too Much Data',
        files: Array.from(
          { length: 11 },
          (_, index) => ({
            path: `file-${index}.txt`,
            content: 'x'.repeat(MAX_FILE_BYTES),
          }),
        ),
      }),
    /too much/,
  )
  assert.ok(MAX_TOTAL_BYTES < MAX_FILE_BYTES * 11)
})

test('does not overwrite an existing project folder', async (t) => {
  const parent = await temporaryDirectory(t)
  await fs.mkdir(path.join(parent, 'existing-project'))

  await assert.rejects(
    createProjectAtParent(parent, {
      name: 'Existing Project',
      files: [{ path: 'README.md', content: '# Existing' }],
    }),
    /already exists/,
  )
})

test('keeps project roots confined to the selected parent', () => {
  const parent = path.resolve('C:\\workspace')
  assert.equal(
    resolveProjectRoot(parent, 'My Project').root,
    path.join(parent, 'my-project'),
  )
  assert.equal(projectSlug('My Project'), 'my-project')
})
