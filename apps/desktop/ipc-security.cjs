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
}
