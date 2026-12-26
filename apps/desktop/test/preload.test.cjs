const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const Module = require('node:module')
const path = require('node:path')
const test = require('node:test')

test('exposes narrow AI and orchestration IPC methods and disposes listeners', async () => {
  const ipcRenderer = new EventEmitter()
  const invocations = []
  ipcRenderer.invoke = async (channel, payload) => {
    invocations.push({ channel, payload })
    if (channel === 'workspace:save-ai-provider-key') {
      return { saved: true }
    }
    if (channel === 'workspace:get-ai-provider-settings') {
      return {
        providers: [
          {
            provider: 'openai',
            configured: true,
            credentialRequired: true,
            credentialSaved: true,
            models: ['gpt-4o-mini'],
            model: 'gpt-4o-mini',
          },
        ],
      }
    }
    return { channel, payload }
  }
  let exposedApi
  const originalLoad = Module._load
  const preloadPath = path.join(__dirname, '..', 'preload.cjs')

  delete require.cache[preloadPath]
  Module._load = function load(request, parent, isMain) {
    if (request === 'electron') {
      return {
        contextBridge: {
          exposeInMainWorld: (name, api) => {
            assert.equal(name, 'workspaceApi')
            exposedApi = api
          },
        },
        ipcRenderer,
      }
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  try {
    require(preloadPath)
  } finally {
    Module._load = originalLoad
    delete require.cache[preloadPath]
  }

  assert.equal(typeof exposedApi.startAIRequest, 'function')
  assert.equal(typeof exposedApi.cancelAIRequest, 'function')
  assert.equal(typeof exposedApi.cancelProjectAIRequests, 'function')
  assert.equal(typeof exposedApi.onAIStreamEvent, 'function')
  assert.equal(typeof exposedApi.saveAIProviderKey, 'function')
  assert.equal(typeof exposedApi.removeAIProviderKey, 'function')
  assert.equal(typeof exposedApi.getAIProviderSettings, 'function')
  assert.equal(typeof exposedApi.saveAIProviderModel, 'function')
  assert.equal(typeof exposedApi.saveAILocalProvider, 'function')
  assert.equal(typeof exposedApi.testAIProviderConnection, 'function')
  assert.equal(typeof exposedApi.getAIConversationHistory, 'function')
  assert.equal(typeof exposedApi.startOrchestration, 'function')
  assert.equal(typeof exposedApi.cancelOrchestration, 'function')
  assert.equal(typeof exposedApi.subscribeOrchestration, 'function')
  assert.equal(typeof exposedApi.unsubscribeOrchestration, 'function')
  assert.equal(typeof exposedApi.getOrchestrationStatus, 'function')
  assert.equal(typeof exposedApi.getOrchestrationHistory, 'function')
  assert.equal(typeof exposedApi.onOrchestrationEvent, 'function')
  assert.equal('executeAgent' in exposedApi, false)
  assert.equal('orchestrator' in exposedApi, false)
  assert.equal('send' in exposedApi, false)
  assert.throws(
    () =>
      exposedApi.startAIRequest({
        projectId: 'project-1',
        provider: 'openai',
        model: 'gpt-4o-mini',
        role: 'coder',
        message: 'Hello',
        apiKey: 'not-allowed',
      }),
    /AI request is invalid/,
  )

  const request = {
    projectId: 'project-1',
    provider: 'openai',
    model: 'gpt-4o-mini',
    role: 'coder',
    message: 'Hello',
  }
  assert.deepEqual(await exposedApi.startAIRequest(request), {
    channel: 'workspace:start-ai-request',
    payload: request,
  })
  const orchestrationRequest = {
    projectId: 'project-1',
    userRequest: 'Prepare a bounded proposal.',
    provider: 'openai',
    model: 'gpt-4o-mini',
  }
  assert.deepEqual(
    await exposedApi.startOrchestration(orchestrationRequest),
    {
      channel: 'workspace:start-orchestration',
      payload: orchestrationRequest,
    },
  )
  assert.throws(
    () =>
      exposedApi.startOrchestration({
        ...orchestrationRequest,
        contextSnapshot: { projectRoot: 'not-allowed' },
      }),
    /settings request is invalid/,
  )
  const syntheticKey = 'test-key-never-returned'
  assert.deepEqual(
    await exposedApi.saveAIProviderKey({
      provider: 'openai',
      apiKey: syntheticKey,
    }),
    { saved: true },
  )
  const settings = await exposedApi.getAIProviderSettings()
  assert.equal(settings.providers[0].credentialSaved, true)
  assert.doesNotMatch(JSON.stringify(settings), /test-key-never-returned/)
  assert.throws(
    () =>
      exposedApi.saveAIProviderKey({
        provider: 'local',
        apiKey: syntheticKey,
      }),
    /does not use an API key/,
  )
  assert.throws(
    () =>
      exposedApi.saveAILocalProvider({
        model: 'local-model',
        baseUrl: 'http://127.0.0.1/v1',
        headers: { Authorization: 'not-allowed' },
      }),
    /settings request is invalid/,
  )
  assert.equal(
    invocations.find(
      (call) => call.channel === 'workspace:save-ai-provider-key',
    ).payload.apiKey,
    syntheticKey,
  )

  let received
  const dispose = exposedApi.onAIStreamEvent((event) => {
    received = event
  })
  const event = { type: 'start', requestId: 'manager-generated-id' }
  ipcRenderer.emit('workspace:ai-event', {}, event)
  assert.equal(received, event)
  assert.equal(ipcRenderer.listenerCount('workspace:ai-event'), 1)
  dispose()
  assert.equal(ipcRenderer.listenerCount('workspace:ai-event'), 0)

  let orchestrationEvent
  const disposeOrchestration = exposedApi.onOrchestrationEvent((value) => {
    orchestrationEvent = value
  })
  const progressEvent = {
    type: 'run.state',
    runId: '123e4567-e89b-42d3-a456-426614174000',
    sequence: 1,
  }
  ipcRenderer.emit('workspace:orchestration-event', {}, progressEvent)
  assert.equal(orchestrationEvent, progressEvent)
  assert.equal(ipcRenderer.listenerCount('workspace:orchestration-event'), 1)
  disposeOrchestration()
  assert.equal(ipcRenderer.listenerCount('workspace:orchestration-event'), 0)
})
