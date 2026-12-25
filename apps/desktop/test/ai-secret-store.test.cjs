const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsPromises = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  MAX_API_KEY_BYTES,
  PROVIDER_NAMES,
  SECRET_STORAGE_FILENAME,
  createAISecretStore,
} = require('../ai-secret-store.cjs')

async function temporaryDirectory(t) {
  const directory = await fsPromises.mkdtemp(
    path.join(os.tmpdir(), 'universal-ai-secrets-'),
  )
  t.after(() =>
    fsPromises.rm(directory, { recursive: true, force: true }),
  )
  return directory
}

function mockSafeStorage(overrides = {}) {
  return {
    isEncryptionAvailable: () =>
      overrides.available ?? true,
    getSelectedStorageBackend: () =>
      overrides.backend ?? 'gnome_libsecret',
    encryptString: (plaintext) => {
      if (overrides.encryptThrows) {
        throw new Error('sensitive encryption internals')
      }
      if (overrides.encryptValue) {
        return Buffer.from(overrides.encryptValue)
      }
      return Buffer.from(
        `encrypted:${Buffer.from(plaintext, 'utf8').toString('base64')}`,
        'utf8',
      )
    },
    decryptString: (ciphertext) => {
      if (overrides.decryptThrows) {
        throw new Error('sensitive decryption internals')
      }
      const text = ciphertext.toString('utf8')
      if (!text.startsWith('encrypted:')) {
        throw new Error('bad ciphertext')
      }
      return Buffer.from(text.slice('encrypted:'.length), 'base64').toString(
        'utf8',
      )
    },
  }
}

test('saves and retrieves secrets for multiple providers', async (t) => {
  const directory = await temporaryDirectory(t)
  const safeStorage = mockSafeStorage()
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage,
  })

  assert.equal(store.hasSecret('openai'), false)
  store.saveSecret('openai', 'test-openai-key')
  store.saveSecret('anthropic', 'test-anthropic-key')

  assert.equal(store.hasSecret('openai'), true)
  assert.equal(store.hasSecret('anthropic'), true)
  assert.equal(store.getSecret('openai'), 'test-openai-key')
  assert.equal(store.getSecret('anthropic'), 'test-anthropic-key')
  assert.equal(store.getSecret('gemini'), undefined)
})

test('removes one provider secret without exposing internal storage', async (t) => {
  const directory = await temporaryDirectory(t)
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
  })

  store.saveSecret('gemini', 'test-gemini-key')
  assert.equal(store.removeSecret('gemini'), true)
  assert.equal(store.removeSecret('gemini'), false)
  assert.equal(store.hasSecret('gemini'), false)
  assert.equal(store.getSecret('gemini'), undefined)

  const storageText = await fsPromises.readFile(
    path.join(directory, SECRET_STORAGE_FILENAME),
    'utf8',
  )
  assert.doesNotMatch(storageText, /test-gemini-key/)
})

test('fails closed when encryption is unavailable', async (t) => {
  const directory = await temporaryDirectory(t)
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage({ available: false }),
  })

  assert.throws(
    () => store.saveSecret('openai', 'test-key'),
    /unavailable/,
  )
  assert.throws(
    () => store.hasSecret('openai'),
    /unavailable/,
  )
  assert.throws(
    () => store.getSecret('openai'),
    /unavailable/,
  )
  await assert.rejects(
    fsPromises.access(path.join(directory, SECRET_STORAGE_FILENAME)),
  )
})

test('fails closed on Linux when safeStorage uses the basic_text backend', async (t) => {
  const directory = await temporaryDirectory(t)
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage({ backend: 'basic_text' }),
    platform: 'linux',
  })

  assert.throws(
    () => store.saveSecret('openai', 'test-key'),
    /encryption is unavailable/,
  )
  await assert.rejects(fsPromises.access(path.join(directory, SECRET_STORAGE_FILENAME)))
})

test('rejects invalid provider names and malformed or oversized keys', async (t) => {
  const directory = await temporaryDirectory(t)
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
  })

  assert.throws(
    () => store.saveSecret('other', 'test-key'),
    /provider name/,
  )
  assert.throws(
    () => store.saveSecret('openai', ''),
    /empty/,
  )
  assert.throws(
    () => store.saveSecret('openai', ' test-key'),
    /malformed/,
  )
  assert.throws(
    () => store.saveSecret('openai', `key\nline`),
    /malformed/,
  )
  assert.throws(
    () => store.saveSecret(
      'openai',
      'x'.repeat(MAX_API_KEY_BYTES + 1),
    ),
    /size limit/,
  )

  assert.equal(PROVIDER_NAMES.size, 5)
})

test('rejects unexpected storage file types and symlinks', async (t) => {
  const directory = await temporaryDirectory(t)
  const storagePath = path.join(directory, SECRET_STORAGE_FILENAME)
  await fsPromises.mkdir(storagePath)
  const directoryStore = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
  })
  assert.throws(
    () => directoryStore.hasSecret('openai'),
    /invalid file type/,
  )

  await fsPromises.rm(storagePath, { recursive: true })
  const outside = await temporaryDirectory(t)
  await fsPromises.writeFile(
    path.join(outside, 'outside.json'),
    '{}',
    'utf8',
  )
  try {
    await fsPromises.symlink(
      outside,
      storagePath,
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  } catch (error) {
    if (['EACCES', 'EPERM', 'ENOTSUP'].includes(error.code)) {
      t.skip('The platform does not permit creating test symlinks.')
      return
    }
    throw error
  }
  const symlinkStore = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
  })
  assert.throws(
    () => symlinkStore.hasSecret('openai'),
    /unsafe/,
  )
})

test('handles corrupted storage and decryption failures safely', async (t) => {
  const directory = await temporaryDirectory(t)
  const storagePath = path.join(directory, SECRET_STORAGE_FILENAME)

  await fsPromises.writeFile(storagePath, '{"version":1}', 'utf8')
  const corruptedStore = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
  })
  assert.throws(
    () => corruptedStore.hasSecret('openai'),
    /corrupted/,
  )

  await fsPromises.writeFile(
    storagePath,
    JSON.stringify({
      version: 1,
      ciphertext: Buffer.from('not-valid-encrypted-data').toString('base64'),
    }),
    'utf8',
  )
  const decryptStore = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage({ decryptThrows: true }),
  })
  assert.throws(
    () => decryptStore.getSecret('openai'),
    /could not be decrypted/,
  )
})

test('does not persist plaintext keys and uses restrictive file mode', async (t) => {
  const directory = await temporaryDirectory(t)
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
  })

  store.saveSecret('openai', 'plaintext-marker-key')
  const storagePath = path.join(directory, SECRET_STORAGE_FILENAME)
  const storageText = await fsPromises.readFile(storagePath, 'utf8')
  assert.doesNotMatch(storageText, /plaintext-marker-key/)

  if (process.platform !== 'win32') {
    const stat = await fsPromises.stat(storagePath)
    assert.equal(stat.mode & 0o777, 0o600)
  }
})

test('cleans the temporary file after atomic-write failure', async (t) => {
  const directory = await temporaryDirectory(t)
  const failingFs = {
    ...fs,
    writeFileSync: () => {
      throw new Error('write marker with sensitive internals')
    },
  }
  const store = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage(),
    fs: failingFs,
  })

  assert.throws(
    () => store.saveSecret('openai', 'test-key'),
    /persisted safely/,
  )

  const entries = await fsPromises.readdir(directory)
  assert.equal(
    entries.some((entry) => entry.endsWith('.tmp')),
    false,
  )
  await assert.rejects(
    fsPromises.access(path.join(directory, SECRET_STORAGE_FILENAME)),
  )
})

test('encryption and decryption operations do not expose sensitive errors', async (t) => {
  const directory = await temporaryDirectory(t)
  const encryptStore = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage({ encryptThrows: true }),
  })
  assert.throws(
    () => encryptStore.saveSecret('openai', 'test-key'),
    (error) => {
      assert.equal(error instanceof Error, true)
      assert.doesNotMatch(error.message, /test-key|sensitive/)
      return true
    },
  )

  await fsPromises.writeFile(
    path.join(directory, SECRET_STORAGE_FILENAME),
    JSON.stringify({
      version: 1,
      ciphertext: Buffer.from('encrypted:bad').toString('base64'),
    }),
    'utf8',
  )
  const decryptStore = createAISecretStore({
    userDataPath: directory,
    safeStorage: mockSafeStorage({ decryptThrows: true }),
  })
  assert.throws(
    () => decryptStore.getSecret('openai'),
    (error) => {
      assert.doesNotMatch(
        error.message,
        /test-key|sensitive|encrypted:bad/,
      )
      return true
    },
  )
})
