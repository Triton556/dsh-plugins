// Errors that reach the agent: a stable code, what happened, and the next step.
// `next` is written for the agent that has to decide what to do now.

export class BridgeError extends Error {
  constructor(code, message, { next, data } = {}) {
    super(message);
    this.code = code;
    this.next = next;
    this.data = data;
  }
}

export function toWire(error) {
  if (error instanceof BridgeError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.next ? { next: error.next } : {}),
      ...(error.data ? { data: error.data } : {}),
    };
  }
  return { code: 'INTERNAL', message: String((error && error.message) || error).slice(0, 300) };
}
