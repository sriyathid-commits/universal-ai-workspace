const assert = require('node:assert/strict')
const test = require('node:test')

const {
  assertTrustedIpcSender,
  isTrustedIpcSender,
  resolveDevelopmentRendererUrl,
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

test('only trusts loopback HTTP renderer URLs in unpackaged development', () => {
  assert.equal(
    resolveDevelopmentRendererUrl(
      'http://localhost:5173/',
      false,
    ),
    'http://localhost:5173/',
  )
  assert.equal(
    resolveDevelopmentRendererUrl(
      'http://127.0.0.2:5173/',
      false,
    ),
    'http://127.0.0.2:5173/',
  )
  assert.equal(
    resolveDevelopmentRendererUrl(
      'http://[::1]:5173/',
      false,
    ),
    'http://[::1]:5173/',
  )
  assert.equal(
    resolveDevelopmentRendererUrl(
      'https://attacker.example/',
      true,
    ),
    undefined,
  )
  for (const value of [
    'https://attacker.example/',
    'http://attacker.example/',
    'file:///tmp/renderer.html',
    'http://user:password@localhost:5173/',
  ]) {
    assert.throws(
      () => resolveDevelopmentRendererUrl(value, false),
      /loopback HTTP/,
    )
  }
})
