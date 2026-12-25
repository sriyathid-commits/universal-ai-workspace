const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const SECRET_STORAGE_FILENAME = 'ai-provider-secrets.v1.json'
const SECRET_STORAGE_VERSION = 1
const MAX_API_KEY_BYTES = 4096
const MAX_STORAGE_BYTES = 1024 * 1024
const PROVIDER_NAMES = new Set([
  'openai',
  'anthropic',
  'claude',
  'gemini',
  'local',
])

class AISecretStoreError extends Error {
  constructor(message = 'Provider secret storage is unavailable.') {
    super(message)
  }
}

function validateProviderName(provider) {
  if (
    typeof provider !== 'string' ||
    !PROVIDER_NAMES.has(provider)
  ) {
    throw new AISecretStoreError(
      'The provider name is invalid.',
    )
  }
}

function validateApiKey(apiKey) {
  if (typeof apiKey !== 'string') {
    throw new AISecretStoreError(
      'The provider API key is invalid.',
    )
  }
  if (apiKey.length === 0 || apiKey.trim().length === 0) {
    throw new AISecretStoreError(
      'The provider API key is empty.',
    )
  }
  let hasControlCharacter = false
  for (const character of apiKey) {
    const codePoint = character.codePointAt(0)
    if (codePoint <= 31 || codePoint === 127) {
      hasControlCharacter = true
      break
    }
  }
  if (apiKey.trim() !== apiKey || hasControlCharacter) {
    throw new AISecretStoreError(
      'The provider API key is malformed.',
    )
  }
  if (Buffer.byteLength(apiKey, 'utf8') > MAX_API_KEY_BYTES) {
    throw new AISecretStoreError(
      'The provider API key exceeds the supported size limit.',
    )
  }
}

function strictBase64(value) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 2 * MAX_STORAGE_BYTES ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new AISecretStoreError(
      'Encrypted provider secret storage is corrupted.',
    )
  }
  const decoded = Buffer.from(value, 'base64')
  if (
    decoded.length === 0 ||
    decoded.length > MAX_STORAGE_BYTES ||
    decoded.toString('base64').replace(/=+$/, '') !==
      value.replace(/=+$/, '')
  ) {
    throw new AISecretStoreError(
      'Encrypted provider secret storage is corrupted.',
    )
  }
  return decoded
}

function createAISecretStore(options = {}) {
  const safeStorage = options.safeStorage
  const fsImpl = options.fs ?? fs
  const platform = options.platform ?? process.platform
  const userDataPath = options.userDataPath

  if (
    !safeStorage ||
    typeof safeStorage.isEncryptionAvailable !== 'function' ||
    typeof safeStorage.encryptString !== 'function' ||
    typeof safeStorage.decryptString !== 'function'
  ) {
    throw new AISecretStoreError(
      'Provider secret encryption is unavailable.',
    )
  }
  if (
    typeof userDataPath !== 'string' ||
    userDataPath.trim().length === 0
  ) {
    throw new AISecretStoreError(
      'The provider secret storage directory is invalid.',
    )
  }

  const directory = path.resolve(userDataPath)
  const storagePath = path.join(directory, SECRET_STORAGE_FILENAME)

  function assertEncryptionAvailable() {
    let available
    try {
      available = safeStorage.isEncryptionAvailable()
    } catch {
      throw new AISecretStoreError(
        'Provider secret encryption is unavailable.',
      )
    }
    if (available !== true) {
      throw new AISecretStoreError(
        'Provider secret encryption is unavailable.',
      )
    }
    if (platform === 'linux') {
      let backend
      try {
        if (typeof safeStorage.getSelectedStorageBackend !== 'function') {
          throw new Error('The selected storage backend is unavailable.')
        }
        backend = safeStorage.getSelectedStorageBackend()
      } catch {
        throw new AISecretStoreError(
          'Provider secret encryption is unavailable.',
        )
      }
      if (
        !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
          backend,
        )
      ) {
        throw new AISecretStoreError(
          'Provider secret encryption is unavailable.',
        )
      }
    }
  }

  function assertStorageDirectory() {
    let stat
    try {
      stat = fsImpl.lstatSync(directory)
    } catch {
      throw new AISecretStoreError(
        'Provider secret storage directory is unavailable.',
      )
    }
    if (stat.isSymbolicLink()) {
      throw new AISecretStoreError(
        'Provider secret storage directory is unsafe.',
      )
    }
    if (!stat.isDirectory()) {
      throw new AISecretStoreError(
        'Provider secret storage directory is invalid.',
      )
    }

    const canonicalDirectory = fsImpl.realpathSync(directory)
    if (path.resolve(canonicalDirectory) !== directory) {
      throw new AISecretStoreError(
        'Provider secret storage directory is unsafe.',
      )
    }
  }

  function readEnvelope() {
    assertEncryptionAvailable()
    assertStorageDirectory()

    let stat
    try {
      stat = fsImpl.lstatSync(storagePath)
    } catch (error) {
      if (error && error.code === 'ENOENT') return null
      throw new AISecretStoreError(
        'Provider secret storage could not be read.',
      )
    }

    if (stat.isSymbolicLink()) {
      throw new AISecretStoreError(
        'Provider secret storage is unsafe.',
      )
    }
    if (!stat.isFile()) {
      throw new AISecretStoreError(
        'Provider secret storage has an invalid file type.',
      )
    }
    if (stat.size > MAX_STORAGE_BYTES) {
      throw new AISecretStoreError(
        'Provider secret storage is too large.',
      )
    }

    const canonicalStoragePath = fsImpl.realpathSync(storagePath)
    if (
      path.dirname(canonicalStoragePath) !== directory ||
      canonicalStoragePath !== storagePath
    ) {
      throw new AISecretStoreError(
        'Provider secret storage is unsafe.',
      )
    }

    let text
    try {
      text = fsImpl.readFileSync(storagePath, 'utf8')
    } catch {
      throw new AISecretStoreError(
        'Provider secret storage could not be read.',
      )
    }

    if (Buffer.byteLength(text, 'utf8') > MAX_STORAGE_BYTES) {
      throw new AISecretStoreError(
        'Provider secret storage is too large.',
      )
    }

    let envelope
    try {
      envelope = JSON.parse(text)
    } catch {
      throw new AISecretStoreError(
        'Provider secret storage is corrupted.',
      )
    }
    if (
      !envelope ||
      typeof envelope !== 'object' ||
      Array.isArray(envelope) ||
      Object.keys(envelope).sort().join(',') !==
        'ciphertext,version'
    ) {
      throw new AISecretStoreError(
        'Provider secret storage is corrupted.',
      )
    }
    if (envelope.version !== SECRET_STORAGE_VERSION) {
      throw new AISecretStoreError(
        'Provider secret storage uses an unsupported format.',
      )
    }

    return strictBase64(envelope.ciphertext)
  }

  function decryptSecrets() {
    const ciphertext = readEnvelope()
    if (ciphertext === null) return {}

    let plaintext
    try {
      plaintext = safeStorage.decryptString(ciphertext)
    } catch {
      throw new AISecretStoreError(
        'Provider secret storage could not be decrypted.',
      )
    }
    if (
      typeof plaintext !== 'string' ||
      Buffer.byteLength(plaintext, 'utf8') > MAX_STORAGE_BYTES
    ) {
      throw new AISecretStoreError(
        'Provider secret storage is corrupted.',
      )
    }

    let secrets
    try {
      secrets = JSON.parse(plaintext)
    } catch {
      throw new AISecretStoreError(
        'Provider secret storage is corrupted.',
      )
    }
    if (
      !secrets ||
      typeof secrets !== 'object' ||
      Array.isArray(secrets)
    ) {
      throw new AISecretStoreError(
        'Provider secret storage is corrupted.',
      )
    }

    const result = {}
    for (const [provider, apiKey] of Object.entries(secrets)) {
      try {
        validateProviderName(provider)
        validateApiKey(apiKey)
      } catch {
        throw new AISecretStoreError(
          'Provider secret storage is corrupted.',
        )
      }
      result[provider] = apiKey
    }
    return result
  }

  function persistSecrets(secrets) {
    assertEncryptionAvailable()
    assertStorageDirectory()

    let plaintext
    try {
      plaintext = JSON.stringify(secrets)
    } catch {
      throw new AISecretStoreError(
        'Provider secrets could not be serialized.',
      )
    }
    if (Buffer.byteLength(plaintext, 'utf8') > MAX_STORAGE_BYTES) {
      throw new AISecretStoreError(
        'Provider secret storage is too large.',
      )
    }

    let ciphertext
    try {
      ciphertext = safeStorage.encryptString(plaintext)
    } catch {
      throw new AISecretStoreError(
        'Provider secrets could not be encrypted.',
      )
    }
    if (
      !Buffer.isBuffer(ciphertext) ||
      ciphertext.length === 0 ||
      ciphertext.length > MAX_STORAGE_BYTES
    ) {
      throw new AISecretStoreError(
        'Provider secrets could not be encrypted.',
      )
    }

    const envelope = JSON.stringify({
      version: SECRET_STORAGE_VERSION,
      ciphertext: ciphertext.toString('base64'),
    })
    const tempPath = path.join(
      directory,
      `.ai-provider-secrets-${process.pid}-${randomUUID()}.tmp`,
    )

    let descriptor
    try {
      descriptor = fsImpl.openSync(tempPath, 'wx', 0o600)
      fsImpl.writeFileSync(descriptor, envelope, 'utf8')
      if (typeof fsImpl.fchmodSync === 'function') {
        fsImpl.fchmodSync(descriptor, 0o600)
      } else if (process.platform !== 'win32') {
        fsImpl.chmodSync(tempPath, 0o600)
      }
      fsImpl.closeSync(descriptor)
      descriptor = undefined

      const tempStat = fsImpl.lstatSync(tempPath)
      if (tempStat.isSymbolicLink() || !tempStat.isFile()) {
        throw new AISecretStoreError(
          'Provider secret temporary storage is unsafe.',
        )
      }

      fsImpl.renameSync(tempPath, storagePath)
    } catch (error) {
      if (descriptor !== undefined) {
        try {
          fsImpl.closeSync(descriptor)
        } catch {}
      }
      try {
        fsImpl.rmSync(tempPath, { force: true })
      } catch {}
      if (error instanceof AISecretStoreError) throw error
      throw new AISecretStoreError(
        'Provider secrets could not be persisted safely.',
      )
    }

    let tempStat
    try {
      tempStat = fsImpl.lstatSync(tempPath)
      if (!tempStat.isSymbolicLink()) {
        fsImpl.rmSync(tempPath, { force: true })
      }
    } catch {}
  }

  function saveSecret(provider, apiKey) {
    validateProviderName(provider)
    validateApiKey(apiKey)
    const secrets = decryptSecrets()
    const nextSecrets = { ...secrets, [provider]: apiKey }
    persistSecrets(nextSecrets)
  }

  function hasSecret(provider) {
    validateProviderName(provider)
    const secrets = decryptSecrets()
    return Object.prototype.hasOwnProperty.call(secrets, provider)
  }

  function removeSecret(provider) {
    validateProviderName(provider)
    const secrets = decryptSecrets()
    if (!Object.prototype.hasOwnProperty.call(secrets, provider)) {
      return false
    }
    delete secrets[provider]
    persistSecrets(secrets)
    return true
  }

  function getSecret(provider) {
    validateProviderName(provider)
    const secrets = decryptSecrets()
    const apiKey = Object.prototype.hasOwnProperty.call(secrets, provider)
      ? secrets[provider]
      : undefined
    return typeof apiKey === 'string' ? apiKey : undefined
  }

  return Object.freeze({
    saveSecret,
    hasSecret,
    removeSecret,
    getSecret,
  })
}

module.exports = {
  AISecretStoreError,
  MAX_API_KEY_BYTES,
  PROVIDER_NAMES,
  SECRET_STORAGE_FILENAME,
  createAISecretStore,
}
