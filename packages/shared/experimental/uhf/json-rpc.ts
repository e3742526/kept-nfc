const MAX_FRAME_BYTES = 64 * 1024;
const MAX_PENDING = 32;
const MAX_TIMEOUT_MS = 30_000;
const utf8 = new TextEncoder();

type Params = Record<string, unknown> | readonly unknown[];
type RpcNotification = Readonly<{ method: string; params?: Params }>;
type RequestOptions = Readonly<{ timeoutMs?: number; signal?: AbortSignal }>;
type RpcTransport = (frame: string, signal: AbortSignal) => Promise<void>;
type Completion = { result: unknown } | { error: JsonRpcError };

export class JsonRpcError extends Error {
  readonly code:
    | 'invalid-request'
    | 'busy'
    | 'closed'
    | 'timeout'
    | 'aborted'
    | 'transport-error'
    | 'remote-error';
  readonly rpcCode?: number;

  constructor(code: JsonRpcError['code'], message: string, rpcCode?: number) {
    super(message);
    this.name = 'JsonRpcError';
    this.code = code;
    this.rpcCode = rpcCode;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isParams(value: unknown): value is Params {
  return Array.isArray(value) || isObject(value);
}

function validMethod(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    !value.startsWith('rpc.')
  );
}

function fitsFrame(frame: string): boolean {
  return frame.length <= MAX_FRAME_BYTES && utf8.encode(frame).byteLength <= MAX_FRAME_BYTES;
}

/** Experimental single-message JSON-RPC 2.0 client. The caller owns the transport and its
 * routing. Request IDs and parameters here have no H3000-specific meaning. */
export class JsonRpcClient {
  readonly #send: RpcTransport;
  readonly #pending = new Map<string, (outcome: Completion) => void>();
  #closed = false;

  constructor(send: RpcTransport) {
    this.#send = send;
  }

  async request(method: string, params?: Params, options: RequestOptions = {}): Promise<unknown> {
    const { timeoutMs = 5000, signal } = options;
    if (this.#closed) throw new JsonRpcError('closed', 'The JSON-RPC client is closed.');
    if (signal?.aborted) throw new JsonRpcError('aborted', 'The JSON-RPC request was cancelled.');
    if (this.#pending.size >= MAX_PENDING)
      throw new JsonRpcError('busy', 'Too many pending JSON-RPC requests.');
    if (
      !validMethod(method) ||
      (params !== undefined && !isParams(params)) ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > MAX_TIMEOUT_MS
    ) {
      throw new JsonRpcError('invalid-request', 'Invalid JSON-RPC request.');
    }
    const id = crypto.randomUUID();
    let frame: string;
    try {
      frame = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    } catch {
      throw new JsonRpcError('invalid-request', 'The JSON-RPC parameters could not be encoded.');
    }
    if (!fitsFrame(frame))
      throw new JsonRpcError('invalid-request', 'The JSON-RPC request is too large.');

    return new Promise((resolve, reject) => {
      const send = new AbortController();
      const finish = (outcome: Completion) => {
        if (!this.#pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if ('error' in outcome) {
          send.abort();
          reject(outcome.error);
        } else {
          resolve(outcome.result);
        }
      };
      const cancel = () =>
        finish({ error: new JsonRpcError('aborted', 'The JSON-RPC request was cancelled.') });
      const timer = setTimeout(
        () => finish({ error: new JsonRpcError('timeout', 'The JSON-RPC request timed out.') }),
        timeoutMs,
      );
      const failedSend = () =>
        finish({
          error: new JsonRpcError('transport-error', 'The JSON-RPC request could not be sent.'),
        });
      this.#pending.set(id, finish);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) {
        cancel();
        return;
      }
      try {
        void this.#send(frame, send.signal).catch(failedSend);
      } catch {
        failedSend();
      }
    });
  }

  /** Resolve a matching request or return a valid notification. Ignore all other frames. */
  receive(frame: string): RpcNotification | null {
    if (this.#closed || !fitsFrame(frame)) return null;
    let message: unknown;
    try {
      message = JSON.parse(frame);
    } catch {
      return null;
    }
    if (!isObject(message) || message.jsonrpc !== '2.0') return null;

    const { id, method, params, error } = message;
    const hasResult = Object.hasOwn(message, 'result');
    const hasError = Object.hasOwn(message, 'error');
    if (Object.hasOwn(message, 'method')) {
      if (!validMethod(method) || Object.hasOwn(message, 'id') || hasResult || hasError)
        return null;
      if (!Object.hasOwn(message, 'params')) return { method };
      return isParams(params) ? { method, params } : null;
    }
    if (typeof id !== 'string' || hasResult === hasError || Object.hasOwn(message, 'params'))
      return null;
    const finish = this.#pending.get(id);
    if (!finish) return null;
    if (hasResult) {
      finish({ result: message.result });
    } else if (
      isObject(error) &&
      typeof error.code === 'number' &&
      Number.isSafeInteger(error.code) &&
      typeof error.message === 'string'
    ) {
      finish({
        error: new JsonRpcError('remote-error', 'The JSON-RPC peer returned an error.', error.code),
      });
    }
    return null;
  }

  close(): void {
    this.#closed = true;
    for (const finish of this.#pending.values()) {
      finish({ error: new JsonRpcError('closed', 'The JSON-RPC client is closed.') });
    }
  }
}
