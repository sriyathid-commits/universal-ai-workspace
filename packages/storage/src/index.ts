import type { DatabaseSync } from 'node:sqlite'

import {
  closeSqliteDatabase,
  desktopDatabasePath,
  openSqliteDatabase,
} from './database.js'
import { StorageError, wrapStorageError } from './errors.js'
import {
  INITIAL_MIGRATIONS,
  runMigrations,
  type Migration,
} from './migrations.js'
import { SqliteWorkspaceStore } from './repositories.js'

export interface OpenWorkspaceStoreOptions {
  migrations?: readonly Migration[]
}

export function openSqliteWorkspaceStore(
  databasePath: string,
  options: OpenWorkspaceStoreOptions = {},
): SqliteWorkspaceStore {
  let database: DatabaseSync | undefined

  try {
    database = openSqliteDatabase(databasePath)
    runMigrations(database, options.migrations ?? INITIAL_MIGRATIONS)
    return new SqliteWorkspaceStore(database, databasePath)
  } catch (error) {
    if (database?.isOpen) {
      try {
        closeSqliteDatabase(database)
      } catch (closeError) {
        throw new StorageError(
          'Unable to close the database after initialization failed.',
          closeError,
        )
      }
    }
    throw wrapStorageError('initialize the workspace database', error)
  }
}

export function openDesktopWorkspaceStore(
  userDataPath: string,
): SqliteWorkspaceStore {
  return openSqliteWorkspaceStore(desktopDatabasePath(userDataPath))
}

export * from './database.js'
export * from './errors.js'
export * from './migrations.js'
export * from './repositories.js'
export * from './types.js'
