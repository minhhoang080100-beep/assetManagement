import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INVALID_LOGIN_MESSAGE,
  INVALID_LOGIN_STATUS,
  rejectInvalidLogin,
} from './loginSecurity.js';

test('missing, invalid and locked accounts share one public login failure', () => {
  const response = {
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return body;
    },
  };

  rejectInvalidLogin(response);
  assert.equal(response.statusCode, INVALID_LOGIN_STATUS);
  assert.equal(response.statusCode, 401);
  assert.deepEqual(response.body, { message: INVALID_LOGIN_MESSAGE });
});
