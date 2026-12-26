import type { DatabaseSync } from 'node:sqlite'

import { MigrationError, StorageError, wrapStorageError } from './errors.js'

export interface Migration {
  version: number
  name: string
  sql: string
}

export const INITIAL_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial-workspace-schema',
    sql: `
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        project_type TEXT NOT NULL,
        framework TEXT NOT NULL,
        status TEXT NOT NULL,
        root_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX idx_projects_updated_at
        ON projects(updated_at DESC);

      CREATE TABLE project_settings (
        project_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(project_id, key),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_project_settings_updated_at
        ON project_settings(updated_at DESC);

      CREATE TABLE project_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_project_tasks_project_updated_at
        ON project_tasks(project_id, updated_at DESC);

      CREATE TABLE agent_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        role TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        checkpoint TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_agent_tasks_project_updated_at
        ON agent_tasks(project_id, updated_at DESC);

      CREATE TABLE project_memory (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_project_memory_project_updated_at
        ON project_memory(project_id, updated_at DESC);

      CREATE TABLE conversation_history (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        source TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX idx_conversation_history_project_created_at
        ON conversation_history(project_id, created_at DESC);

      CREATE TABLE provider_configs (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        base_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX idx_provider_configs_updated_at
        ON provider_configs(updated_at DESC);
    `,
  },
  {
    version: 2,
    name: 'project-import-metadata',
    sql: `
      ALTER TABLE projects ADD COLUMN imported_at TEXT;
      ALTER TABLE projects ADD COLUMN git_status TEXT;
      ALTER TABLE projects ADD COLUMN languages_json TEXT;
      ALTER TABLE projects ADD COLUMN manifest_info_json TEXT;
      ALTER TABLE projects ADD COLUMN directory_tree_json TEXT;

      CREATE UNIQUE INDEX idx_projects_root_path_nocase
        ON projects(root_path COLLATE NOCASE)
        WHERE root_path IS NOT NULL;
    `,
  },
  {
    version: 3,
    name: 'agent-orchestration-runs',
    sql: `
        CREATE TABLE orchestration_runs (
          run_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          user_request TEXT NOT NULL
            CHECK (length(CAST(user_request AS BLOB)) <= 1048576),
          provider TEXT NOT NULL
            CHECK (provider IN ('openai', 'anthropic', 'gemini', 'local')),
          model TEXT NOT NULL
            CHECK (length(model) BETWEEN 1 AND 128),
          state TEXT NOT NULL
            CHECK (state IN (
              'queued', 'planning', 'running', 'reviewing', 'paused',
              'interrupted', 'completed', 'failed', 'cancelled'
            )),
          task_plan_json TEXT NOT NULL
            CHECK (length(CAST(task_plan_json AS BLOB)) <= 262144),
          task_states_json TEXT NOT NULL
            CHECK (length(CAST(task_states_json AS BLOB)) <= 131072),
          outcomes_json TEXT NOT NULL
            CHECK (length(CAST(outcomes_json AS BLOB)) <= 786432),
          checkpoint TEXT NOT NULL
            CHECK (length(CAST(checkpoint AS BLOB)) <= 8192),
          final_result_json TEXT
            CHECK (
              final_result_json IS NULL OR
              length(CAST(final_result_json AS BLOB)) <= 1048576
            ),
          failure_code TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE INDEX idx_orchestration_runs_project_created
          ON orchestration_runs(project_id, created_at DESC);

        CREATE INDEX idx_orchestration_runs_state
          ON orchestration_runs(state);
    `,
  },
]

function ensureMigrationTable(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
        DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `)
}

export function runMigrations(
  database: DatabaseSync,
  migrations: readonly Migration[],
): void {
  try {
    ensureMigrationTable(database)

    const appliedVersions = new Set(
      database
        .prepare('SELECT version FROM schema_migrations')
        .all()
        .map((row) => Number(row.version)),
    )
    const versions = new Set<number>()

    for (const migration of [...migrations].sort(
      (left, right) => left.version - right.version,
    )) {
      if (!Number.isInteger(migration.version) || migration.version <= 0) {
        throw new MigrationError(
          `Migration version must be a positive integer: ${migration.version}`,
        )
      }
      if (versions.has(migration.version)) {
        throw new MigrationError(
          `Duplicate migration version: ${migration.version}`,
        )
      }
      versions.add(migration.version)
      if (appliedVersions.has(migration.version)) continue

      database.exec('BEGIN IMMEDIATE')

      try {
        database.exec(migration.sql)
        database
          .prepare(
            'INSERT INTO schema_migrations(version, name) VALUES (?, ?)',
          )
          .run(migration.version, migration.name)
        database.exec('COMMIT')
      } catch (error) {
        if (database.isTransaction) {
          try {
            database.exec('ROLLBACK')
          } catch (rollbackError) {
            throw new MigrationError(
              `Migration ${migration.version} failed and could not be rolled back.`,
              rollbackError,
            )
          }
        }
        throw new MigrationError(
          `Migration ${migration.version} (${migration.name}) failed.`,
          error,
        )
      }
    }
  } catch (error) {
    if (error instanceof StorageError) throw error
    throw wrapStorageError('run SQLite migrations', error)
  }
}
