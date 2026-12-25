const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

test('terminal panel is outside the file explorer aside', () => {
  const appPath = path.join(
    __dirname,
    '..',
    '..',
    'web',
    'src',
    'App.tsx',
  )
  const source = fs.readFileSync(appPath, 'utf8')
  const explorerStart = source.indexOf(
    '<aside className="file-explorer"',
  )
  const explorerEnd = source.indexOf('</aside>', explorerStart)
  const terminalPanel = source.indexOf(
    '<section className="terminal-panel"',
  )

  assert.ok(explorerStart >= 0)
  assert.ok(explorerEnd > explorerStart)
  assert.ok(terminalPanel > explorerEnd)
})

test('project switch cancels the previous project terminal runs', () => {
  const appPath = path.join(
    __dirname,
    '..',
    '..',
    'web',
    'src',
    'App.tsx',
  )
  const source = fs.readFileSync(appPath, 'utf8')

  assert.match(source, /const projectId = selectedProjectId/)
  assert.match(
    source,
    /cancelProjectTerminalRuns\(projectId\)/,
  )
})

test('renderer does not approve project-defined commands', () => {
  const appPath = path.join(
    __dirname,
    '..',
    '..',
    'web',
    'src',
    'App.tsx',
  )
  const source = fs.readFileSync(appPath, 'utf8')
  const start = source.indexOf('const startTerminalRun')
  const end = source.indexOf('const cancelTerminalRun', start)
  const functionSource = source.slice(start, end)

  assert.equal(functionSource.includes('window.confirm'), false)
})

test('main process owns project-command approval', () => {
  const mainPath = path.join(
    __dirname,
    '..',
    'main.cjs',
  )
  const source = fs.readFileSync(mainPath, 'utf8')

  assert.match(source, /dialog\.showMessageBox/)
  assert.match(source, /requiresProjectApproval/)
  assert.doesNotMatch(source, /request\.approved/)
})

test('build and test controls execute only from explicit user actions', () => {
  const appPath = path.join(
    __dirname,
    '..',
    '..',
    'web',
    'src',
    'App.tsx',
  )
  const source = fs.readFileSync(appPath, 'utf8')
  const start = source.indexOf('const startBuildTest')
  const end = source.indexOf('const cancelBuildTest', start)
  const startFunction = source.slice(start, end)
  const discoveryEffect = source.slice(
    source.indexOf('getBuildTestOperations({ projectId: selectedProject.id })'),
    source.indexOf('const unsubscribe = window.workspaceApi.onTerminalEvent'),
  )

  assert.ok(start >= 0)
  assert.match(startFunction, /window\.workspaceApi\.runBuildTest/)
  assert.match(startFunction, /status: 'waiting-for-approval'/)
  assert.doesNotMatch(discoveryEffect, /runBuildTest/)
  assert.match(source, /onClick=\{\(\) => void startBuildTest\(operation\)\}/)
})

test('build and test output is correlated and renders each terminal state', () => {
  const appPath = path.join(
    __dirname,
    '..',
    '..',
    'web',
    'src',
    'App.tsx',
  )
  const source = fs.readFileSync(appPath, 'utf8')

  for (const status of [
    'waiting-for-approval',
    'running',
    'passed',
    'failed',
    'cancelled',
    'timed-out',
  ]) {
    assert.match(source, new RegExp(`'${status}'`))
  }
  assert.match(source, /current\.runId !== event\.runId/)
  assert.match(source, /buildTestRun\.runId\.slice\(0, 8\)/)
})
