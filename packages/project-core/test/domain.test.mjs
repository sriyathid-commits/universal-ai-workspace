import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createProjectId,
  isSupportedFramework,
  normalizeProjectName,
} from '../dist/domain.js'

test('normalizeProjectName trims, collapses, and limits names', () => {
  assert.equal(normalizeProjectName('  Research   Assistant  '), 'Research Assistant')
  assert.equal(normalizeProjectName('x'.repeat(100)).length, 80)
})

test('isSupportedFramework accepts only known templates', () => {
  assert.equal(isSupportedFramework('react-typescript'), true)
  assert.equal(isSupportedFramework('python-fastapi'), true)
  assert.equal(isSupportedFramework('node-express'), true)
  assert.equal(isSupportedFramework('next-js'), false)
})

test('createProjectId returns a UUID', () => {
  assert.match(
    createProjectId(),
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  )
})
