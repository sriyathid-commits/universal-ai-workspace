# Universal AI Workspace v1.0 Architecture

## Product boundary

Universal AI Workspace is a local-first project-building and continuation
platform. The Windows desktop application is the full-capability client. The
web/PWA client provides project metadata and browser-supported project creation,
but it does not promise unrestricted filesystem or terminal access.

## Current modular monolith

The v1.0 MVP uses a modular monolith rather than microservices:

- React/PWA renderer for user interaction
- Electron main process for privileged operations
- Local SQLite database for durable project state
- Shared project-core package for domain types and repository contracts
- Template, filesystem, process, Git, provider, agent, and memory modules

The modules are separated by package and interface boundaries so they can be
deployed independently only when workload or reliability requirements justify
that extraction.

## Process boundaries

The renderer must not have direct Node.js, filesystem, process, or provider
credential access. It communicates through a narrow typed preload API.

The Electron main process owns:

- Project filesystem operations
- Local database access
- Terminal and build process execution
- Git operations
- Provider credentials and API calls
- Agent worker lifecycle

The web/PWA renderer should use the same UI and domain packages, while the
browser-specific storage and filesystem adapters remain separate.

## Persistence

The desktop application uses SQLite in the application data directory:

- WAL mode for concurrent reads and writes
- Versioned migrations
- Projects and tasks
- Agent runs and checkpoints
- Conversation and project memory
- Provider configuration metadata

Browser/PWA metadata may use IndexedDB as a fallback. LocalStorage is not a
database and must not be used for durable project memory.

## Security

- Context isolation and sandboxed renderer
- Narrow IPC operations with sender and origin validation
- Path confinement for project operations
- Command allowlisting and working-directory confinement
- Timeouts, output limits, and cancellation
- OS-protected provider credentials
- The local OpenAI-compatible provider reads its endpoint only from trusted
  main-process provider configuration. It accepts HTTP `/v1` URLs with literal
  IPv4 loopback or `::1` hosts only; it rejects DNS names, redirects,
  credentials, query strings, fragments, and custom headers. Requests use a
  dedicated direct HTTP dispatcher so environment proxy settings cannot route
  local inference traffic elsewhere.
- CSP for web and Electron renderer content
- Code signing for Windows installers

## Future scaling

The local database and in-process worker can be replaced by a networked storage
service and distributed queue after measurable demand. Provider, agent,
filesystem, and project-memory interfaces are intentionally defined before
that extraction so the product does not require a full rewrite.
