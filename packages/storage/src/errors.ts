export class StorageError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'StorageError'
  }
}

export class MigrationError extends StorageError {
  constructor(message: string, cause?: unknown) {
    super(message, cause)
    this.name = 'MigrationError'
  }
}

export class StorageNotFoundError extends StorageError {
  constructor(message: string) {
    super(message)
    this.name = 'StorageNotFoundError'
  }
}

export function wrapStorageError(
  operation: string,
  error: unknown,
): StorageError {
  if (error instanceof StorageError) return error
  return new StorageError(`Unable to ${operation}.`, error)
}
