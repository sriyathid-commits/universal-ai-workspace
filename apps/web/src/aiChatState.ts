export type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: string
  provider?: string
  model?: string
  status?: 'streaming' | 'complete' | 'cancelled' | 'error'
}

export type AIChatEvent = {
  type: 'start' | 'delta' | 'usage' | 'complete' | 'cancelled' | 'error'
  requestId: string
  text?: string
  reason?: string
  finishReason?: string
  error?: { message: string }
}

export function applyAIChatEvent(
  messages: ChatMessage[],
  event: AIChatEvent,
  requestId: string,
  terminal: boolean,
): { messages: ChatMessage[]; terminal: boolean } {
  if (event.requestId !== requestId || terminal) {
    return { messages, terminal }
  }

  if (event.type === 'delta' && typeof event.text === 'string') {
    return {
      messages: messages.map((message) =>
        message.id === requestId && message.role === 'assistant'
          ? { ...message, content: message.content + event.text }
          : message,
      ),
      terminal: false,
    }
  }

  if (event.type === 'complete' || event.type === 'cancelled' || event.type === 'error') {
    const status =
      event.type === 'complete'
        ? 'complete'
        : event.type === 'cancelled'
          ? 'cancelled'
          : 'error'
    return {
      messages: messages.map((message) =>
        message.id === requestId && message.role === 'assistant'
          ? {
              ...message,
              status,
              ...(event.type === 'error'
                ? {
                    content: message.content
                      ? `${message.content}\n\n${event.error?.message ?? 'The request failed.'}`
                      : event.error?.message ?? 'The request failed.',
                  }
                : {}),
            }
          : message,
      ),
      terminal: true,
    }
  }

  return { messages, terminal: false }
}
