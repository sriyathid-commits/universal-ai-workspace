const net = require('node:net')

function resolveDevelopmentRendererUrl(value, isPackaged) {
  if (isPackaged || value === undefined || value === '') {
    return undefined
  }
  if (typeof value !== 'string') {
    throw new Error('The development renderer URL is invalid.')
  }

  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error('The development renderer URL is invalid.')
  }
  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  const isLoopback =
    hostname === 'localhost' ||
    (net.isIP(hostname) === 4 && hostname.startsWith('127.')) ||
    (net.isIP(hostname) === 6 && hostname === '::1')
  if (
    url.protocol !== 'http:' ||
    url.username !== '' ||
    url.password !== '' ||
    !isLoopback
  ) {
    throw new Error('The development renderer URL must use loopback HTTP.')
  }
  return url.href
}

function isTrustedIpcSender(event, options) {
  if (
    !event ||
    !event.sender ||
    !event.senderFrame ||
    !options ||
    typeof options.mainWebContentsId !== 'number' ||
    typeof options.allowedRendererUrl !== 'string'
  ) {
    return false
  }

  return (
    event.sender.id === options.mainWebContentsId &&
    event.senderFrame.url === options.allowedRendererUrl
  )
}

function assertTrustedIpcSender(event, options) {
  if (!isTrustedIpcSender(event, options)) {
    throw new Error('IPC request rejected: untrusted renderer.')
  }
}

module.exports = {
  assertTrustedIpcSender,
  isTrustedIpcSender,
  resolveDevelopmentRendererUrl,
}
