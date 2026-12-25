import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AI_REQUEST_LIMITS,
  createAICancellationError,
  createProjectId,
  isSupportedFramework,
  normalizeProjectName,
  validateAIProviderRequest,
  validateAIStreamEvent,
  validateProjectContextSnapshot,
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

function contextSnapshotFixture(overrides = {}) {
  return {
    contextId: '123e4567-e89b-42d3-a456-426614174000',
    projectId: 'project-1',
    capturedAt: '2026-12-25T10:00:00.000Z',
    contextVersion: 1,
    contextHash: 'a'.repeat(64),
    context: {
      projectId: 'project-1',
      projectName: 'Research Assistant',
      projectDescription: 'Shared project context.',
      projectType: 'web',
      framework: 'react-typescript',
      languages: ['TypeScript'],
      tasks: [],
      memory: [],
      messages: [],
      includedFiles: [],
      omissions: [],
    },
    warnings: [],
    ...overrides,
  }
}

function providerRequestFixture(overrides = {}) {
  return {
    requestId: '123e4567-e89b-42d3-a456-426614174001',
    projectId: 'project-1',
    provider: 'openai',
    model: 'gpt-test',
    role: 'coder',
    messages: [{ role: 'user', content: 'Explain this project.' }],
    context: contextSnapshotFixture(),
    options: {
      temperature: 0.2,
      maxOutputTokens: 1024,
      timeoutMs: 30_000,
    },
    ...overrides,
  }
}

test('accepts valid provider-independent AI requests', () => {
  const request = providerRequestFixture()
  assert.deepEqual(validateAIProviderRequest(request), request)

  const withoutOptions = providerRequestFixture({ options: undefined })
  delete withoutOptions.options
  const normalized = validateAIProviderRequest(withoutOptions)
  assert.deepEqual(normalized.options, {})
})

test('rejects invalid provider requests and credential fields', () => {
  assert.throws(
    () => validateAIProviderRequest({}),
    /AI request ID|AI provider request/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({ requestId: 'not-a-uuid' }),
    ),
    /request ID/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({ provider: 'unknown-provider' }),
    ),
    /provider name/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({ role: 'unknown-role' }),
    ),
    /agent role/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({
        messages: [{ role: 'user', content: 'hello', apiKey: 'secret' }],
      }),
    ),
    /AI messages/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({ apiKey: 'sk-secret' }),
    ),
    /unsupported fields/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({
        options: { temperature: 3 },
      }),
    ),
    /temperature/,
  )
  assert.throws(
    () => validateAIProviderRequest(
      providerRequestFixture({
        options: {
          maxOutputTokens: AI_REQUEST_LIMITS.maxOutputTokens + 1,
        },
      }),
    ),
    /output-token/,
  )
})

test('rejects context snapshots that do not match their project', () => {
  const request = providerRequestFixture({
    context: contextSnapshotFixture({
      context: {
        projectId: 'other-project',
        projectName: 'Other',
        projectDescription: 'Mismatch.',
        projectType: 'unknown',
        framework: 'unknown',
        languages: [],
        tasks: [],
        memory: [],
        messages: [],
        includedFiles: [],
        omissions: [],
      },
    }),
  })
  assert.throws(
    () => validateAIProviderRequest(request),
    /snapshot project ID/,
  )
})

test('validates project context snapshots and rejects unsafe fields', () => {
  const snapshot = contextSnapshotFixture()
  assert.deepEqual(validateProjectContextSnapshot(snapshot), snapshot)
  const withRootIdentity = {
    ...snapshot,
    context: {
      ...snapshot.context,
      projectRootIdentity: 'b'.repeat(64),
    },
  }
  assert.deepEqual(
    validateProjectContextSnapshot(withRootIdentity),
    withRootIdentity,
  )
  assert.throws(
    () => validateProjectContextSnapshot({
      ...snapshot,
      context: {
        ...snapshot.context,
        projectRootIdentity: 'not-a-root-hash',
      },
    }),
    /root identity/,
  )
  assert.throws(
    () => validateProjectContextSnapshot({
      ...snapshot,
      contextVersion: 2,
    }),
    /version/,
  )
  assert.throws(
    () => validateProjectContextSnapshot({
      ...snapshot,
      contextHash: 'not-a-sha256',
    }),
    /hash/,
  )
  assert.throws(
    () => validateProjectContextSnapshot({
      ...snapshot,
      context: {
        ...snapshot.context,
        apiKey: 'must-not-enter-context',
      },
    }),
    /unsupported fields/,
  )
  assert.throws(
    () => validateProjectContextSnapshot({
      ...snapshot,
      context: {
        ...snapshot.context,
        includedFiles: [{
          path: '../outside.txt',
          content: 'secret',
        }],
      },
    }),
    /included files/,
  )
})

test('validates normalized stream event types and provider errors', () => {
  const requestId = '123e4567-e89b-42d3-a456-426614174001'
  assert.deepEqual(
    validateAIStreamEvent({ type: 'start', requestId }),
    { type: 'start', requestId },
  )
  assert.deepEqual(
    validateAIStreamEvent({ type: 'delta', requestId, text: 'hello' }),
    { type: 'delta', requestId, text: 'hello' },
  )
  assert.deepEqual(
    validateAIStreamEvent({
      type: 'usage',
      requestId,
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    }),
    {
      type: 'usage',
      requestId,
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    },
  )
  assert.deepEqual(
    validateAIStreamEvent({
      type: 'complete',
      requestId,
      finishReason: 'stop',
    }),
    { type: 'complete', requestId, finishReason: 'stop' },
  )
  assert.throws(
    () => validateAIStreamEvent({
      type: 'complete',
      requestId,
      finishReason: 'provider-specific-end',
    }),
    /complete event/,
  )
  assert.throws(
    () => validateAIStreamEvent({
      type: 'error',
      requestId,
      error: {
        code: 'invalid_response',
        message: 'bad response',
        retryable: false,
        apiKey: 'secret',
      },
    }),
    /unsupported fields/,
  )
})

test('defines a normalized cancellation contract', () => {
  const requestId = '123e4567-e89b-42d3-a456-426614174001'
  assert.deepEqual(
    createAICancellationError(requestId),
    {
      type: 'cancelled',
      requestId,
      reason: 'The AI request was cancelled.',
    },
  )
  assert.deepEqual(
    validateAIStreamEvent({
      type: 'cancelled',
      requestId,
      reason: 'Project switched.',
    }),
    {
      type: 'cancelled',
      requestId,
      reason: 'Project switched.',
    },
  )
  assert.throws(
    () => createAICancellationError('invalid'),
    /request ID/,
  )
})
