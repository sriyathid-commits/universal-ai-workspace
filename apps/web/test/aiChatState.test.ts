import assert from 'node:assert/strict'
import test from 'node:test'
import { applyAIChatEvent, type ChatMessage } from '../src/aiChatState.ts'

const requestId = 'request-1'
const initialMessages: ChatMessage[] = [
  {
    id: requestId,
    role: 'assistant',
    content: '',
    createdAt: '2026-12-25T10:00:00.000Z',
    status: 'streaming',
  },
]

test('applies matching deltas incrementally and ignores unrelated events', () => {
  const first = applyAIChatEvent(
    initialMessages,
    { type: 'delta', requestId, text: 'Hello ' },
    requestId,
    false,
  )
  const second = applyAIChatEvent(
    first.messages,
    { type: 'delta', requestId, text: 'world' },
    requestId,
    false,
  )
  const unrelated = applyAIChatEvent(
    second.messages,
    { type: 'delta', requestId: 'other', text: 'ignored' },
    requestId,
    false,
  )
  assert.equal(second.messages[0].content, 'Hello world')
  assert.equal(unrelated.messages, second.messages)
})

test('applies a terminal event only once and blocks output afterward', () => {
  const complete = applyAIChatEvent(
    initialMessages,
    { type: 'complete', requestId, finishReason: 'stop' },
    requestId,
    false,
  )
  const lateDelta = applyAIChatEvent(
    complete.messages,
    { type: 'delta', requestId, text: 'late' },
    requestId,
    complete.terminal,
  )
  assert.equal(complete.terminal, true)
  assert.equal(complete.messages[0].status, 'complete')
  assert.equal(lateDelta.messages[0].content, '')
  assert.equal(lateDelta.terminal, true)
})

test('renders cancellation and safe error messages as terminal states', () => {
  const cancelled = applyAIChatEvent(
    initialMessages,
    { type: 'cancelled', requestId },
    requestId,
    false,
  )
  const failed = applyAIChatEvent(
    initialMessages,
    {
      type: 'error',
      requestId,
      error: { message: 'The provider is unavailable.' },
    },
    requestId,
    false,
  )
  assert.equal(cancelled.messages[0].status, 'cancelled')
  assert.equal(failed.messages[0].status, 'error')
  assert.equal(failed.messages[0].content, 'The provider is unavailable.')
})
