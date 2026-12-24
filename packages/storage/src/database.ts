import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { StorageError, wrapStorageError } from './errors.js'

export function desktopDatabasePath(userDataPath: string): string {
  return join(userDataPath, 'universal-ai-workspace.sqlite')
}

export function openSqliteDatabase(databasePath: string): DatabaseSync {
  let database: DatabaseSync | undefined

  try {
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(databasePath), { recursive: true })
    }

    database = new DatabaseSync(databasePath, {
      enableForeignKeyConstraints: true,
      allowExtension: false,
      readOnly: false,
    })

    database.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
    `)

    return database
  } catch (error) {
    if (database?.isOpen) {
      try {
        database.close()
      } catch (closeError) {
        throw new StorageError(
          'Unable to open the SQLite database and close the failed connection.',
          { initializationError: error, closeError },
        )
      }
    }
    throw wrapStorageError('open the SQLite database', error)
  }
}

export function closeSqliteDatabase(database: DatabaseSync): void {
  try {
    if (database.isOpen) database.close()
  } catch (error) {
    throw wrapStorageError('close the SQLite database', error)
  }
}

export function withTransaction<T>(
  database: DatabaseSync,
  operation: () => T,
): T {
  if (database.isTransaction) {
    throw new StorageError('A SQLite transaction is already active.')
  }

  database.exec('BEGIN IMMEDIATE')

  try {
    const result = operation()
    database.exec('COMMIT')
    return result
  } catch (error) {
    if (database.isTransaction) {
      try {
        database.exec('ROLLBACK')
      } catch (rollbackError) {
        throw new StorageError(
          'Unable to roll back the SQLite transaction.',
          rollbackError,
        )
      }
    }
    throw error
  }
}
