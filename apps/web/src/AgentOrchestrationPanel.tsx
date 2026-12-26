import { useEffect, useRef, useState } from 'react'
import {
  applyOrchestrationEvent,
  type OrchestrationEvent,
  type OrchestrationProgress,
  type OrchestrationRun,
  type OrchestrationState,
  type TaskOutcome,
} from './agentOrchestrationState'

type ProviderStatus = {
  provider: 'openai' | 'anthropic' | 'gemini' | 'local'
  configured: boolean
  models: string[]
  model?: string
}

type AgentWorkspaceApi = {
  startOrchestration: (request: {
    projectId: string
    userRequest: string
    provider: ProviderStatus['provider']
    model: string
  }) => Promise<{ runId: string }>
  cancelOrchestration: (runId: string) => Promise<{ cancelled: boolean }>
  subscribeOrchestration: (runId: string) => Promise<{
    run: OrchestrationRun
    events: OrchestrationEvent[]
  }>
  unsubscribeOrchestration: (runId: string) => Promise<{ unsubscribed: boolean }>
  getOrchestrationStatus: (runId: string) => Promise<OrchestrationRun>
  getOrchestrationHistory: (projectId: string) => Promise<{
    runs: OrchestrationRun[]
    omittedInvalidRuns?: number
  }>
  onOrchestrationEvent: (
    callback: (event: OrchestrationEvent) => void,
  ) => () => void
}

type Props = {
  projectId?: string
  projectName?: string
  providers: ProviderStatus[]
  api?: AgentWorkspaceApi
}

const ACTIVE_STATES = new Set<OrchestrationState>([
  'queued',
  'planning',
  'running',
  'reviewing',
])

const PROVIDER_LABELS: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  local: 'Local model',
}

function initialProvider(providers: ProviderStatus[]): ProviderStatus | undefined {
  return providers.find((provider) => provider.configured && provider.model)
}

function outcomeFor(run: OrchestrationRun, taskId: string): TaskOutcome | undefined {
  return run.outcomes.find((outcome) => outcome.taskId === taskId)
}

function statusLabel(status: string): string {
  return status.replace(/-/g, ' ')
}

function resultText(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

export default function AgentOrchestrationPanel({
  projectId,
  projectName,
  providers,
  api,
}: Props) {
  const firstProvider = initialProvider(providers)
  const [provider, setProvider] = useState<
    ProviderStatus['provider'] | ''
  >(firstProvider?.provider ?? '')
  const [model, setModel] = useState(firstProvider?.model ?? '')
  const [request, setRequest] = useState('')
  const [progress, setProgress] = useState<OrchestrationProgress>({
    run: null,
    events: [],
  })
  const [history, setHistory] = useState<OrchestrationRun[]>([])
  const [historyProjectId, setHistoryProjectId] = useState('')
  const [omittedInvalidRuns, setOmittedInvalidRuns] = useState(0)
  const [selectedRunSelection, setSelectedRunSelection] = useState<{
    projectId: string
    runId: string
  } | null>(null)
  const [starting, setStarting] = useState(false)
  const [awaitingRun, setAwaitingRun] = useState(false)
  const [pendingRunId, setPendingRunId] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(false)
  const [error, setError] = useState('')
  const projectIdRef = useRef(projectId)
  const activeRunIdRef = useRef('')
  const startingRef = useRef(false)
  const selectedProviderOption = providers.find(
    (item) => item.provider === provider && item.configured,
  )
  const selectedProvider = selectedProviderOption ?? initialProvider(providers)
  const effectiveProvider = selectedProvider?.provider ?? ''
  const effectiveModel = selectedProvider?.models.includes(model)
    ? model
    : selectedProvider?.model ?? selectedProvider?.models[0] ?? ''
  const selectedRunId =
    selectedRunSelection && selectedRunSelection.projectId === projectId
      ? selectedRunSelection.runId
      : ''
  const activeRun =
    progress.run?.projectId === projectId ? progress.run : null
  const active = activeRun ? ACTIVE_STATES.has(activeRun.state) : false
  const showLoadingHistory = Boolean(api && projectId && loadingHistory)

  useEffect(() => {
    if (!api || !projectId) {
      return
    }
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      setLoadingHistory(true)
      setError('')
    })
    api
      .getOrchestrationHistory(projectId)
      .then(({ runs, omittedInvalidRuns: invalidRunCount = 0 }) => {
        if (cancelled || projectIdRef.current !== projectId) return
        setHistory(runs)
        setHistoryProjectId(projectId)
        setOmittedInvalidRuns(invalidRunCount)
        if (runs.length > 0) {
          setSelectedRunSelection((current) =>
            current?.projectId === projectId && current.runId
              ? current
              : { projectId, runId: runs[0].runId },
          )
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHistoryProjectId(projectId)
          setError('Run history could not be loaded.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, projectId])

  useEffect(() => {
    const previousProjectId = projectIdRef.current
    projectIdRef.current = projectId
    if (previousProjectId && previousProjectId !== projectId) {
      if (activeRunIdRef.current && api) {
        void api.cancelOrchestration(activeRunIdRef.current).catch(() => {})
      }
      activeRunIdRef.current = ''
      setProgress({ run: null, events: [] })
      setRequest('')
      setAwaitingRun(false)
      setPendingRunId('')
    }
  }, [api, projectId])

  useEffect(() => {
    const run =
      progress.run?.projectId === projectId ? progress.run : null
    if (!run) return
    activeRunIdRef.current = ACTIVE_STATES.has(run.state)
      ? run.runId
      : ''
  }, [progress.run, projectId])

  useEffect(() => {
    if (!api || !selectedRunId || !projectId) return
    let cancelled = false
    const unsubscribeEvents = api.onOrchestrationEvent((event) => {
      if (cancelled || event.runId !== selectedRunId) return
      setProgress((current) => applyOrchestrationEvent(current, event))
      if (
        event.type === 'run.state' &&
        ['completed', 'failed', 'cancelled', 'interrupted'].includes(
          String(event.state),
        )
      ) {
        void api
          .getOrchestrationStatus(selectedRunId)
          .then((run) => {
            if (cancelled || projectIdRef.current !== run.projectId) return
            setProgress((current) => ({
              ...current,
              run,
            }))
            setPendingRunId('')
            void api.getOrchestrationHistory(run.projectId).then((value) => {
              if (!cancelled) {
                setHistory(value.runs)
                setHistoryProjectId(run.projectId)
                setOmittedInvalidRuns(value.omittedInvalidRuns ?? 0)
              }
            })
            setAwaitingRun(false)
          })
          .catch(() => {
            if (!cancelled) setError('The completed run status could not be loaded.')
          })
      }
    })
    api
      .subscribeOrchestration(selectedRunId)
      .then(({ run, events }) => {
        if (cancelled || projectIdRef.current !== run.projectId) return
        const latestAgentEvent = [...events]
          .reverse()
          .find((event) => event.type === 'agent.result')
        setProgress({
          run,
          events: events.slice(-64),
          ...(latestAgentEvent &&
          typeof latestAgentEvent.role === 'string' &&
          typeof latestAgentEvent.stage === 'string' &&
          typeof latestAgentEvent.summary === 'string'
            ? {
                latestAgentActivity: {
                  role: latestAgentEvent.role as NonNullable<
                    OrchestrationProgress['latestAgentActivity']
                  >['role'],
                  stage: latestAgentEvent.stage,
                  summary: latestAgentEvent.summary,
                },
              }
            : {}),
        })
        setAwaitingRun(false)
        setPendingRunId('')
      })
      .catch(() => {
        void api
          .getOrchestrationStatus(selectedRunId)
          .then((run) => {
            if (!cancelled && projectIdRef.current === run.projectId) {
              setProgress({ run, events: [] })
              setAwaitingRun(false)
              setPendingRunId('')
            }
          })
          .catch(() => {
            if (!cancelled) {
              setAwaitingRun(false)
              setPendingRunId('')
              setError('The selected run could not be loaded.')
            }
          })
      })
    return () => {
      cancelled = true
      unsubscribeEvents()
      void api.unsubscribeOrchestration(selectedRunId).catch(() => {})
    }
  }, [api, projectId, selectedRunId])

  const startRun = async () => {
    if (
      !api ||
      !projectId ||
      !request.trim() ||
      !effectiveProvider ||
      !effectiveModel ||
      startingRef.current
    ) {
      return
    }
    startingRef.current = true
    setStarting(true)
    setAwaitingRun(true)
    setError('')
    try {
      const result = await api.startOrchestration({
        projectId,
        userRequest: request.trim(),
        provider: effectiveProvider,
        model: effectiveModel,
      })
      activeRunIdRef.current = result.runId
      setProgress({ run: null, events: [] })
      setPendingRunId(result.runId)
      setSelectedRunSelection({ projectId, runId: result.runId })
    } catch (startError) {
      setAwaitingRun(false)
      setPendingRunId('')
      setError(
        startError instanceof Error
          ? startError.message
          : 'The orchestration run could not be started.',
      )
    } finally {
      startingRef.current = false
      setStarting(false)
    }
  }

  const cancelRun = async () => {
    const runId = activeRun?.runId ?? pendingRunId
    if (!api || !runId || cancelling) return
    setCancelling(true)
    setError('')
    try {
      await api.cancelOrchestration(runId)
    } catch {
      setError('The orchestration run could not be cancelled.')
    } finally {
      setCancelling(false)
    }
  }

  const selectRun = async (runId: string) => {
    if (!api) return
    setSelectedRunSelection({ projectId: projectId ?? '', runId })
    setError('')
    try {
      const run = await api.getOrchestrationStatus(runId)
      if (projectIdRef.current !== run.projectId) return
      setProgress({ run, events: [] })
    } catch {
      setError('The selected run could not be loaded.')
    }
  }

  return (
    <section className="agent-workspace">
      <header className="agent-workspace-heading">
        <div>
          <p className="eyebrow">Proposal-only agent workflow</p>
          <h2>{projectName ? `Work on ${projectName}` : 'Multi-agent workspace'}</h2>
          <p>
            The Planner creates a bounded task plan, specialists prepare
            proposals, and a Reviewer checks each result. No files or commands
            are executed.
          </p>
        </div>
        {((activeRun && active) || awaitingRun) && (
          <button
            className="secondary-button"
            type="button"
            onClick={() => void cancelRun()}
            disabled={cancelling}
          >
            {cancelling ? 'Cancelling…' : 'Cancel run'}
          </button>
        )}
      </header>

      {error && <p className="agent-error" role="alert">{error}</p>}

      <div className="agent-workspace-grid">
        <section className="agent-request-panel" aria-labelledby="agent-request-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">New request</p>
              <h3 id="agent-request-title">Describe the engineering work</h3>
            </div>
          </div>
          {!projectId && (
            <p className="agent-muted" role="status">
              Select an imported project to start an agent workflow.
            </p>
          )}
          {!api && (
            <p className="agent-muted" role="status">
              Agent workflows are available in the Windows desktop app.
            </p>
          )}
          <label className="agent-field">
            Engineering request
            <textarea
              value={request}
              onChange={(event) => setRequest(event.target.value)}
              placeholder="Describe the change, investigation, or new project work you want proposed."
              maxLength={1024 * 1024}
              rows={5}
              disabled={!projectId || !api || starting || awaitingRun || active}
            />
          </label>
          <div className="agent-provider-fields">
            <label className="agent-field">
              Provider
              <select
                value={effectiveProvider}
                onChange={(event) => {
                  const nextProvider = providers.find(
                    (item) => item.provider === event.target.value,
                  )
                  setProvider(
                    event.target.value as ProviderStatus['provider'],
                  )
                  setModel(nextProvider?.model ?? nextProvider?.models[0] ?? '')
                }}
                disabled={!api || starting || awaitingRun || active}
              >
                {providers
                  .filter((item) => item.configured && item.models.length > 0)
                  .map((item) => (
                    <option key={item.provider} value={item.provider}>
                      {PROVIDER_LABELS[item.provider] ?? item.provider}
                    </option>
                  ))}
              </select>
            </label>
            <label className="agent-field">
              Model
              <select
                value={effectiveModel}
                onChange={(event) => setModel(event.target.value)}
                disabled={!api || !selectedProvider || starting || awaitingRun || active}
              >
                {selectedProvider?.models.map((item) => (
                  <option key={item} value={item}>{item}</option>
                ))}
              </select>
            </label>
          </div>
          {providers.every((item) => !item.configured) && (
            <p className="agent-muted">
              Configure a provider and model in AI providers before starting.
            </p>
          )}
          <button
            className="primary-button"
            type="button"
            onClick={() => void startRun()}
            disabled={
              !api ||
              !projectId ||
              !request.trim() ||
              !selectedProvider?.configured ||
              !effectiveModel ||
              starting ||
              awaitingRun ||
              active
            }
          >
            {starting ? 'Starting…' : 'Start agent workflow'}
          </button>
        </section>

        <section className="agent-history-panel" aria-labelledby="agent-history-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Saved runs</p>
              <h3 id="agent-history-title">Project history</h3>
            </div>
            {showLoadingHistory && <span className="agent-muted">Loading…</span>}
          </div>
          {!projectId && (
            <p className="agent-muted">Select an imported project to view run history.</p>
          )}
          {projectId &&
            !showLoadingHistory &&
            historyProjectId === projectId &&
            history.length === 0 && (
              <p className="agent-muted">No orchestration runs for this project yet.</p>
          )}
          {historyProjectId === projectId && omittedInvalidRuns > 0 && (
            <p className="agent-error" role="status">
              {omittedInvalidRuns} saved run{omittedInvalidRuns === 1 ? '' : 's'} could not be validated and {omittedInvalidRuns === 1 ? 'was' : 'were'} omitted.
            </p>
          )}
          <ul className="agent-history-list">
            {(historyProjectId === projectId ? history : []).map((run) => (
              <li key={run.runId}>
                <button
                  className={`agent-history-item ${run.runId === selectedRunId ? 'selected' : ''}`}
                  type="button"
                  onClick={() => void selectRun(run.runId)}
                  aria-current={run.runId === selectedRunId ? 'true' : undefined}
                >
                  <span>{statusLabel(run.state)}</span>
                  <small>{new Date(run.createdAt).toLocaleString()}</small>
                  <span className="agent-history-request">{run.userRequest}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {activeRun && (
        <section className="agent-run-panel" aria-labelledby="agent-run-title">
          <div className="section-heading">
            <div>
              <p className="eyebrow">Run status · {statusLabel(activeRun.state)}</p>
              <h3 id="agent-run-title">Workflow progress</h3>
            </div>
            <span className="agent-run-model">
              {PROVIDER_LABELS[activeRun.provider] ?? activeRun.provider} · {activeRun.model}
            </span>
          </div>
          {activeRun.failureCode && (
            <p className="agent-error" role="status">
              {activeRun.failureCode === 'interrupted'
                ? 'This run was interrupted and will not restart automatically.'
                : activeRun.failureCode === 'persistence_failed'
                  ? 'The run could not be saved; completion was not recorded.'
                  : 'The run ended before all proposals completed.'}
            </p>
          )}
          {activeRun.taskPlan.length === 0 ? (
            <p className="agent-muted" aria-live="polite">
              {activeRun.state === 'planning'
                ? 'Planner is preparing a validated task breakdown…'
                : 'Waiting for the Planner to start…'}
            </p>
          ) : (
            <>
              <div className="agent-planner-summary">
                <h4>Planner task breakdown</h4>
                {progress.latestAgentActivity?.role === 'planner' && (
                  <p>{progress.latestAgentActivity.summary}</p>
                )}
                <ol className="agent-task-list">
                  {activeRun.taskPlan.map((task) => {
                    const taskState = activeRun.taskStates.find(
                      (item) => item.id === task.id,
                    )
                    const outcome = outcomeFor(activeRun, task.id)
                    return (
                      <li key={task.id}>
                        <article className="agent-task">
                          <div className="agent-task-heading">
                            <div>
                              <span className="agent-role">{task.role}</span>
                              <h4>{task.title}</h4>
                            </div>
                            <span className={`agent-task-status status-${taskState?.status ?? 'queued'}`}>
                              {statusLabel(taskState?.status ?? 'queued')}
                            </span>
                          </div>
                          <p>{task.objective}</p>
                          {task.dependsOn.length > 0 && (
                            <small>Depends on: {task.dependsOn.join(', ')}</small>
                          )}
                          {outcome?.response && (
                            <div className="agent-result">
                              <h5>{task.role} proposal</h5>
                              <p>{outcome.response.summary}</p>
                              <details>
                                <summary>View structured proposal</summary>
                                <pre>{resultText(outcome.response.proposal)}</pre>
                              </details>
                              {outcome.review && (
                                <div className="agent-review">
                                  <h5>Reviewer feedback</h5>
                                  <p>{outcome.review.summary}</p>
                                  <details>
                                    <summary>View review details</summary>
                                    <pre>{resultText(outcome.review.proposal)}</pre>
                                  </details>
                                </div>
                              )}
                            </div>
                          )}
                          {outcome?.error && (
                            <p className="agent-task-error" role="status">
                              {outcome.error.message}
                            </p>
                          )}
                        </article>
                      </li>
                    )
                  })}
                </ol>
              </div>
              {progress.latestAgentActivity &&
                progress.latestAgentActivity.role !== 'planner' && (
                  <p className="agent-activity" aria-live="polite">
                    <strong>
                      {progress.latestAgentActivity.role} · {progress.latestAgentActivity.stage}
                    </strong>
                    <span>{progress.latestAgentActivity.summary}</span>
                  </p>
                )}
            </>
          )}
          {activeRun.finalResult && (
            <section className="agent-final-result" aria-labelledby="agent-final-title">
              <p className="eyebrow">Completed response</p>
              <h3 id="agent-final-title">Final orchestration result</h3>
              <p>{activeRun.finalResult.plannerSummary}</p>
            </section>
          )}
        </section>
      )}
    </section>
  )
}
