import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  INITIAL_MIGRATIONS,
  MigrationError,
  openDesktopWorkspaceStore,
  openSqliteWorkspaceStore,
  runMigrations,
  openSqliteDatabase,
} from '../dist/index.js'

function temporaryDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), 'universal-ai-storage-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'workspace.sqlite')
}

function projectFixture(id = 'project-1') {
  return {
    id,
    name: 'Research Assistant',
    description: 'A project for research workflows.',
    projectType: 'web',
    framework: 'react-typescript',
    status: 'planning',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  }
}

test('initializes the database and runs migrations', (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  assert.equal(store.isOpen, true)
  assert.equal(store.schemaVersion, 3)
  store.close()
  assert.equal(store.isOpen, false)
})

test('stores desktop metadata in the application userData directory', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'universal-ai-user-data-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const store = openDesktopWorkspaceStore(directory)
  assert.equal(
    store.databasePath,
    join(directory, 'universal-ai-workspace.sqlite'),
  )
  store.close()
})

test('creates, retrieves, lists, and updates projects', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()

  await store.projects.create(project)
  assert.deepEqual(await store.projects.getById(project.id), project)
  assert.deepEqual(await store.projects.list(), [project])

  const updated = {
    ...project,
    name: 'Updated Research Assistant',
    status: 'ready',
    rootPath: 'C:\\\\projects\\\\research',
    updatedAt: '2026-12-24T01:00:00.000Z',
  }
  await store.projects.update(updated)
  assert.deepEqual(await store.projects.getById(project.id), updated)
  store.close()
})

test('persists an imported project with unknown metadata', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const imported = {
    ...projectFixture('imported-project'),
    projectType: 'unknown',
    framework: 'unknown',
    rootPath: 'C:\\\\projects\\\\unknown',
    importedAt: '2026-12-24T00:00:00.000Z',
    gitStatus: 'repository-directory',
    languages: ['JavaScript', 'Python'],
    manifestInfo: {
      names: ['package.json', 'pyproject.toml'],
      packageName: 'unknown-project',
      dependencyCount: 3,
      scriptNames: ['build'],
    },
    directoryTree: ['package.json', 'pyproject.toml', 'src/', 'src/index.js'],
  }

  await store.projects.create(imported)
  assert.deepEqual(
    await store.projects.getById(imported.id),
    imported,
  )
  store.close()
})

test('migrates an existing v1 database to project metadata', async (t) => {
  const databasePath = temporaryDatabase(t)
  const first = openSqliteWorkspaceStore(databasePath, {
    migrations: [INITIAL_MIGRATIONS[0]],
  })
  assert.equal(first.schemaVersion, 1)
  first.close()

  const raw = openSqliteDatabase(databasePath)
  const project = projectFixture()
  raw
    .prepare(
      `INSERT INTO projects(
         id, name, description, project_type, framework, status,
         root_path, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      project.id,
      project.name,
      project.description,
      project.projectType,
      project.framework,
      project.status,
      null,
      project.createdAt,
      project.updatedAt,
    )
  raw.close()

  const second = openSqliteWorkspaceStore(databasePath)
  assert.equal(second.schemaVersion, 3)
  assert.deepEqual(
    await second.projects.getById('project-1'),
    projectFixture(),
  )
  second.close()
})

test('prevents duplicate root paths at the database boundary', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const first = {
    ...projectFixture('first-project'),
    rootPath: 'C:\\\\projects\\\\research',
  }
  const duplicate = {
    ...projectFixture('duplicate-project'),
    rootPath: 'c:\\\\projects\\\\research',
  }

  await store.projects.create(first)
  await assert.rejects(store.projects.create(duplicate))
  store.close()
})

test('persists and updates project tasks', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)

  const task = {
    id: 'task-1',
    projectId: project.id,
    title: 'Create architecture plan',
    status: 'pending',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  }
  await store.tasks.create(task)
  assert.deepEqual(await store.tasks.listByProject(project.id), [task])

  const updated = {
    ...task,
    status: 'completed',
    updatedAt: '2026-12-24T01:00:00.000Z',
  }
  await store.tasks.update(updated)
  assert.deepEqual(await store.tasks.listByProject(project.id), [updated])
  store.close()
})

test('persists and updates project memory', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)

  const memory = {
    id: 'memory-1',
    projectId: project.id,
    type: 'decision',
    content: 'Use a local-first architecture.',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  }
  await store.memory.create(memory)
  assert.deepEqual(await store.memory.listByProject(project.id), [memory])

  const updated = {
    ...memory,
    content: 'Use a modular local-first architecture.',
    source: 'architecture-review',
    updatedAt: '2026-12-24T01:00:00.000Z',
  }
  await store.memory.update(updated)
  assert.deepEqual(await store.memory.listByProject(project.id), [updated])
  store.close()
})

test('creates project settings atomically', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()

  await store.createProjectWithSettings(project, {
    theme: 'dark',
    editor: 'compact',
  })
  assert.deepEqual(
    store.settings.listByProject(project.id).map((setting) => [
      setting.key,
      setting.value,
    ]),
    [
      ['editor', 'compact'],
      ['theme', 'dark'],
    ],
  )

  await assert.rejects(
    store.createProjectWithSettings(project, { theme: 'light' }),
  )
  assert.equal(
    store.settings.listByProject(project.id).find(
      (setting) => setting.key === 'theme',
    ).value,
    'dark',
  )
  store.close()
})

test('persists agent tasks and provider configs', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)

  const agentTask = {
    id: 'agent-task-1',
    projectId: project.id,
    role: 'planner',
    title: 'Plan the project',
    status: 'queued',
    provider: 'local',
    model: 'qwen',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  }
  await store.agentTasks.create(agentTask)
  assert.deepEqual(
    await store.agentTasks.listByProject(project.id),
    [agentTask],
  )

  const providers = [
    {
      id: 'provider-local',
      provider: 'local',
      model: 'qwen',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    },
    {
      id: 'provider-anthropic',
      provider: 'anthropic',
      model: 'claude-test',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    },
  ]
  for (const provider of providers) {
    await store.providers.create(provider)
    assert.deepEqual(
      await store.providers.getById(provider.id),
      provider,
    )
  }
  assert.deepEqual(
    new Set((await store.providers.list()).map(({ provider }) => provider)),
    new Set(['local', 'anthropic']),
  )
  store.close()
})

test('persists conversation history', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)

  const entry = {
    id: 'conversation-1',
    projectId: project.id,
    role: 'user',
    content: 'Build a research assistant.',
    provider: 'local',
    model: 'qwen',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  }
  store.conversationHistory.create(entry)
  assert.deepEqual(
    store.conversationHistory.listByProject(project.id),
    [entry],
  )
  store.close()
})

test('persists orchestration runs and their final conversation entry atomically', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)
  const now = '2026-12-24T00:00:00.000Z'
  const run = {
    runId: '123e4567-e89b-42d3-a456-426614174000',
    projectId: project.id,
    userRequest: 'Prepare a project proposal.',
    provider: 'openai',
    model: 'gpt-test',
    state: 'running',
    taskPlanJson: '[]',
    taskStatesJson: '[]',
    outcomesJson: '[]',
    checkpoint: '{"version":1}',
    createdAt: now,
    updatedAt: now,
  }
  const requestEntry = {
    id: `${run.runId}-request`,
    projectId: project.id,
    role: 'user',
    content: run.userRequest,
    provider: run.provider,
    model: run.model,
    source: 'orchestration',
    createdAt: now,
    updatedAt: now,
  }
  await store.orchestrationRuns.create(run, requestEntry)
  assert.deepEqual(await store.orchestrationRuns.getById(run.runId), run)
  assert.equal((await store.orchestrationRuns.listActive()).length, 1)

  const finalEntry = {
    id: `${run.runId}-final`,
    projectId: project.id,
    role: 'assistant',
    content: 'Proposal completed.',
    provider: run.provider,
    model: run.model,
    source: 'orchestration',
    createdAt: now,
    updatedAt: now,
  }
  const completed = {
    ...run,
    state: 'completed',
    finalResultJson: '{"state":"completed"}',
    updatedAt: now,
    completedAt: now,
  }
  await store.orchestrationRuns.update(completed, finalEntry)
  await store.orchestrationRuns.update(completed, finalEntry)
  assert.equal(
    store.conversationHistory.listByProject(project.id).length,
    2,
  )
  assert.equal(
    (await store.orchestrationRuns.getById(run.runId)).state,
    'completed',
  )
  await assert.rejects(
    store.orchestrationRuns.create(
      {
        ...run,
        runId: '123e4567-e89b-42d3-a456-426614174002',
        checkpoint: 'x'.repeat(8193),
      },
      {
        ...requestEntry,
        id: '123e4567-e89b-42d3-a456-426614174002-request',
      },
    ),
  )
  store.close()
})

test('rolls back a completed run update when the final conversation entry conflicts', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)
  const now = '2026-12-24T00:00:00.000Z'
  const run = {
    runId: '123e4567-e89b-42d3-a456-426614174001',
    projectId: project.id,
    userRequest: 'Prepare a project proposal.',
    provider: 'openai',
    model: 'gpt-test',
    state: 'running',
    taskPlanJson: '[]',
    taskStatesJson: '[]',
    outcomesJson: '[]',
    checkpoint: '{"version":1}',
    createdAt: now,
    updatedAt: now,
  }
  await store.orchestrationRuns.create(run, {
    id: `${run.runId}-request`,
    projectId: project.id,
    role: 'user',
    content: run.userRequest,
    createdAt: now,
    updatedAt: now,
  })
  store.conversationHistory.create({
    id: `${run.runId}-final`,
    projectId: project.id,
    role: 'assistant',
    content: 'Conflicting result.',
    createdAt: now,
    updatedAt: now,
  })
  await assert.rejects(
    store.orchestrationRuns.update(
      { ...run, state: 'completed', updatedAt: now, completedAt: now },
      {
        id: `${run.runId}-final`,
        projectId: project.id,
        role: 'assistant',
        content: 'Expected result.',
        createdAt: now,
        updatedAt: now,
      },
    ),
  )
  assert.equal(
    (await store.orchestrationRuns.getById(run.runId)).state,
    'running',
  )
  store.close()
})

test('enforces foreign keys and cascades project deletion', async (t) => {
  const store = openSqliteWorkspaceStore(temporaryDatabase(t))
  const project = projectFixture()
  await store.projects.create(project)

  await assert.rejects(
    store.tasks.create({
      id: 'orphan-task',
      projectId: 'missing-project',
      title: 'Orphan',
      status: 'pending',
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
    }),
  )

  await store.tasks.create({
    id: 'task-1',
    projectId: project.id,
    title: 'Persisted task',
    status: 'pending',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  })
  await store.memory.create({
    id: 'memory-1',
    projectId: project.id,
    type: 'note',
    content: 'Persisted memory',
    createdAt: '2026-12-24T00:00:00.000Z',
    updatedAt: '2026-12-24T00:00:00.000Z',
  })
  store.settings.set(project.id, 'theme', 'dark')

  await store.projects.delete(project.id)
  assert.equal(await store.projects.getById(project.id), undefined)
  assert.deepEqual(await store.tasks.listByProject(project.id), [])
  assert.deepEqual(await store.memory.listByProject(project.id), [])
  assert.deepEqual(store.settings.listByProject(project.id), [])
  store.close()
})

test('reopens the database without losing projects', async (t) => {
  const databasePath = temporaryDatabase(t)
  const first = openSqliteWorkspaceStore(databasePath)
  await first.projects.create(projectFixture())
  first.close()

  const second = openSqliteWorkspaceStore(databasePath)
  assert.deepEqual(
    await second.projects.getById('project-1'),
    projectFixture(),
  )
  second.close()
})

test('rolls back a failed migration', (t) => {
  const databasePath = temporaryDatabase(t)
  assert.throws(
    () =>
      openSqliteWorkspaceStore(databasePath, {
        migrations: [
          {
            version: 1,
            name: 'broken-migration',
            sql: `
              CREATE TABLE broken_migration(id TEXT PRIMARY KEY);
              SELECT * FROM table_that_does_not_exist;
            `,
          },
        ],
      }),
    MigrationError,
  )

  const reopened = openSqliteWorkspaceStore(databasePath)
  assert.equal(reopened.schemaVersion, 3)
  reopened.close()
})

test('runs migration failure checks in a transaction', () => {
  const database = openSqliteDatabase(':memory:')
  assert.throws(
    () =>
      runMigrations(database, [
        {
          version: 1,
          name: 'broken-migration',
          sql: `
            CREATE TABLE broken_migration(id TEXT PRIMARY KEY);
            SELECT * FROM table_that_does_not_exist;
          `,
        },
      ]),
    MigrationError,
  )

  assert.equal(
    database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sqlite_master
         WHERE type = 'table' AND name = 'broken_migration'`,
      )
      .get().count,
    0,
  )
  assert.equal(
    database
      .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
      .get().count,
    0,
  )
  database.close()
})
