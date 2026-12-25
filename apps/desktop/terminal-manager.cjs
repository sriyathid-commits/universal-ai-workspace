const { randomUUID } = require('node:crypto')

const { runCommand } = require('./terminal-runner.cjs')

const MAX_CONCURRENT_RUNS = 4
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

class TerminalRunManager {
  constructor(options = {}) {
    this.runs = new Map()
    this.projectRuns = new Map()
    this.onEvent = options.onEvent
    this.maxConcurrentRuns =
      options.maxConcurrentRuns ?? MAX_CONCURRENT_RUNS
  }

  get activeCount() {
    return this.runs.size
  }

  start(request) {
    if (this.runs.size >= this.maxConcurrentRuns) {
      throw new Error(
        `The terminal run limit (${this.maxConcurrentRuns}) has been reached.`,
      )
    }

    const runId = request.runId ?? randomUUID()
    if (
      typeof runId !== 'string' ||
      !UUID_PATTERN.test(runId)
    ) {
      throw new Error('A valid terminal run ID is required.')
    }
    if (this.runs.has(runId)) {
      throw new Error('The terminal run ID already exists.')
    }
    const run = runCommand({
      ...request,
      runId,
      projectId: request.projectId,
      onEvent: (event) => {
        if (
          event.type === 'exit' ||
          event.type === 'error' ||
          event.type === 'cancelled' ||
          event.type === 'timeout'
        ) {
          this.runs.delete(runId)
          const projectId = request.projectId
          if (projectId) {
            const projectRunIds = this.projectRuns.get(projectId)
            projectRunIds?.delete(runId)
            if (projectRunIds?.size === 0) {
              this.projectRuns.delete(projectId)
            }
          }
        }
        this.onEvent?.(event)
      },
    })

    this.runs.set(runId, run)
    if (request.projectId) {
      const projectRunIds =
        this.projectRuns.get(request.projectId) ?? new Set()
      projectRunIds.add(runId)
      this.projectRuns.set(request.projectId, projectRunIds)
    }
    return runId
  }

  cancel(runId) {
    const run = this.runs.get(runId)
    if (!run) return false
    run.cancel()
    return true
  }

  cancelProject(projectId) {
    const runIds = this.projectRuns.get(projectId)
    if (!runIds) return 0

    let cancelled = 0
    for (const runId of runIds) {
      if (this.cancel(runId)) cancelled += 1
    }
    return cancelled
  }

  stopAll() {
    for (const run of this.runs.values()) {
      run.cancel()
    }
  }
}

module.exports = {
  MAX_CONCURRENT_RUNS,
  TerminalRunManager,
}
