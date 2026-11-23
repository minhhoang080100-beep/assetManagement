import assert from 'node:assert/strict';
import test from 'node:test';
import errorHandler from './errorHandler.js';

test('streaming errors after headers are sent delegate without a second response', () => {
  const error = new Error('stream failed');
  let delegated;
  let responseAttempted = false;
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    errorHandler(
      error,
      { method: 'GET', originalUrl: '/api/attachments/example.pdf' },
      {
        headersSent: true,
        status: () => {
          responseAttempted = true;
          return { json: () => {} };
        },
      },
      (received) => { delegated = received; },
    );
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(delegated, error);
  assert.equal(responseAttempted, false);
});
