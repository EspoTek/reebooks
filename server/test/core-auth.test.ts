// The owner claim, signing in, and the guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_URL, call, makeApp, owner, sessionCookie } from './core-helpers.ts';
import { createClaimToken } from '../src/auth/tokens.ts';

test('a new server needs an owner; the claim link works once and signs the owner in', async () => {
  const t = await makeApp();
  const me = await t.app.inject({ method: 'GET', url: '/api/auth/me' });
  assert.deepEqual(me.json(), { needsOwner: true });
  const { cookie } = await owner(t);
  assert.equal((await call(t, cookie, 'GET', '/api/auth/me')).json().email, 'sam@example.test');
  const { token } = createClaimToken(t.db);
  const again = await t.app.inject({
    method: 'POST', url: '/api/auth/owner', headers: { origin: PUBLIC_URL },
    payload: { claim: token, name: 'Someone Else', email: 'else@example.test', password: 'another long one' },
  });
  assert.equal(again.statusCode, 409, 'there is only ever one owner');
});

test('sign in, sign out, and a wrong password', async () => {
  const t = await makeApp();
  await owner(t);
  const login = (password: string) => t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { origin: PUBLIC_URL }, payload: { email: 'sam@example.test', password } });
  const wrong = await login('nope');
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.json().error, 'That email address and password do not match.');
  const right = await login('correct horse battery');
  assert.equal(right.statusCode, 200, right.body);
  const cookie = sessionCookie(right);
  assert.equal((await call(t, cookie, 'GET', '/api/state')).statusCode, 200);
  assert.equal((await call(t, cookie, 'POST', '/api/auth/logout')).statusCode, 200);
  assert.equal((await call(t, cookie, 'GET', '/api/state')).statusCode, 401);
});

test('changes need the server\'s own Origin, and reads need a sign-in', async () => {
  const t = await makeApp();
  const { cookie } = await owner(t);
  const cross = await t.app.inject({ method: 'POST', url: '/api/bank-accounts', headers: { cookie, origin: 'https://evil.test' }, payload: { name: 'X' } });
  assert.equal(cross.statusCode, 403);
  assert.equal((await t.app.inject({ method: 'GET', url: '/api/state' })).statusCode, 401);
  const doc = await t.app.inject({ method: 'GET', url: '/api/openapi.json' });
  assert.equal(doc.statusCode, 200);
  assert.ok(doc.json().paths['/api/actions'], 'the OpenAPI document lists the routes');
});
