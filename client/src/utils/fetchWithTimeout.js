/**
 * fetch With Timeout
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export const DEFAULT_API_REQUEST_TIMEOUT_MS = 30_000;

// Optional consumeResponse keeps the deadline and cancellation active while a
// response body is consumed. Without it, this behaves like ordinary fetch and
// resolves as soon as response headers arrive.
export async function fetchWithTimeout(input, init = {}, timeoutMs = DEFAULT_API_REQUEST_TIMEOUT_MS, consumeResponse) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('Request timeout must be a positive number of milliseconds.');
  }

  const callerSignal = init.signal;
  const controller = new AbortController();
  let timeoutId;
  let callerAbortHandler;
  let timedOut = false;

  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      const timeoutError = new Error('The API request timed out. Please try again.');
      timeoutError.name = 'TimeoutError';
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  // Do not invoke fetch at all for a request cancelled before it starts.
  if (callerSignal?.aborted) {
    clearTimeout(timeoutId);
    const reason = callerSignal.reason;
    throw reason instanceof Error && reason.name && reason.name !== 'Error'
      ? reason
      : Object.assign(new Error(reason instanceof Error ? reason.message : 'The API request was cancelled.'), { name: 'AbortError' });
  }

  let callerAbortPromise = null;
  if (callerSignal) {
    callerAbortPromise = new Promise((_, reject) => {
      callerAbortHandler = () => {
        const reason = callerSignal.reason;
        const abortError = reason instanceof Error && reason.name && reason.name !== 'Error'
          ? reason
          : Object.assign(new Error(reason instanceof Error ? reason.message : 'The API request was cancelled.'), { name: 'AbortError' });
        controller.abort(abortError);
        reject(abortError);
      };

      if (callerSignal.aborted) callerAbortHandler();
      else callerSignal.addEventListener('abort', callerAbortHandler, { once: true });
    });
  }

  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(input, { ...init, signal: controller.signal });
        if (controller.signal.aborted) throw controller.signal.reason;
        return consumeResponse ? consumeResponse(response) : response;
      })(),
      timeoutPromise,
      ...(callerAbortPromise ? [callerAbortPromise] : [])
    ]);
  } catch (error) {
    if (timedOut && error?.name !== 'TimeoutError') {
      const timeoutError = new Error('The API request timed out. Please try again.');
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (callerSignal && callerAbortHandler) {
      callerSignal.removeEventListener('abort', callerAbortHandler);
    }
  }
}
