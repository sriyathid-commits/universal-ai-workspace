const assert = require('node:assert/strict')
const test = require('node:test')

const {
  assertTrustedIpcSender,
  isTrustedIpcSender,
} = require('../ipc-security.cjs')

const options = {
  mainWebContentsId: 42,
  allowedRendererUrl: 'file:///C:/workspace/apps/web/dist/index.html',
}

test('accepts the exact renderer frame and webContents id', () => {
  assert.equal(
    isTrustedIpcSender(
      {
        sender: { id: 42 },
        senderFrame: {
          url: 'file:///C:/workspace/apps/web/dist/index.html',
        },
      },
      options,
    ),
    true,
  )
})

test('rejects mismatched sender ids and renderer URLs', () => {
  assert.equal(
    isTrustedIpcSender(
      {
        sender: { id: 99 },
        senderFrame: {
          url: 'file:///C:/workspace/apps/web/dist/index.html',
        },
      },
      options,
    ),
    false,
  )
  assert.equal(
    isTrustedIpcSender(
      {
        sender: { id: 42 },
        senderFrame: { url: 'https://example.com/' },
      },
      options,
    ),
    false,
  )
})

test('throws an explicit error for an untrusted sender', () => {
  assert.throws(
    () =>
      assertTrustedIpcSender(
        {
          sender: { id: 42 },
          senderFrame: { url: 'https://example.com/' },
        },
        options,
      ),
    /untrusted renderer/,
  )
})
