process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const app = require('../src/app');

let server, base;
before(() => new Promise(r => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); }));
after(() => server.close());

const api = (path, { method = 'GET', body, token } = {}) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });

async function hrToken(email) {
  await api('/api/auth/register', { method: 'POST', body: { email, password: 'password123' } });
  const res = await api('/api/auth/login', { method: 'POST', body: { email, password: 'password123' } });
  return (await res.json()).token;
}

const sampleTest = {
  title: 'JS basics',
  questions: [
    { text: 'typeof null?', options: ['null', 'object', 'undefined'], correct: 1 },
    { text: '2 + "2"?', options: ['4', '22'], correct: 1 },
  ],
};

test('слабый пароль отклоняется', async () => {
  const res = await api('/api/auth/register', { method: 'POST', body: { email: 'a@b.co', password: '123' } });
  assert.strictEqual(res.status, 400);
});

test('без токена API HR закрыт', async () => {
  assert.strictEqual((await api('/api/tests')).status, 401);
});

test('неверный пароль -> 401', async () => {
  await hrToken('hr1@test.kz');
  const res = await api('/api/auth/login', { method: 'POST', body: { email: 'hr1@test.kz', password: 'wrongwrong' } });
  assert.strictEqual(res.status, 401);
});

test('публичный тест не раскрывает правильные ответы', async () => {
  const token = await hrToken('hr2@test.kz');
  const { id } = await (await api('/api/tests', { method: 'POST', token, body: sampleTest })).json();
  const pub = await (await api(`/api/public/tests/${id}`)).json();
  assert.ok(!JSON.stringify(pub).includes('correct'));
});

test('подсчёт баллов на сервере', async () => {
  const token = await hrToken('hr3@test.kz');
  const { id } = await (await api('/api/tests', { method: 'POST', token, body: sampleTest })).json();
  const res = await api(`/api/public/tests/${id}/submit`, {
    method: 'POST', body: { name: 'Ali', email: 'ali@mail.kz', answers: [1, 0] },
  });
  assert.deepStrictEqual(await res.json(), { score: 1, total: 2 });
});

test("SQL-инъекция в email не ломает вход", async () => {
  const res = await api('/api/auth/login', { method: 'POST', body: { email: "' OR 1=1 --", password: 'x' } });
  assert.strictEqual(res.status, 401);
});

test('чужой HR не видит результаты и не может удалить кандидата', async () => {
  const owner = await hrToken('owner@test.kz');
  const other = await hrToken('other@test.kz');
  const { id } = await (await api('/api/tests', { method: 'POST', token: owner, body: sampleTest })).json();
  await api(`/api/public/tests/${id}/submit`, { method: 'POST', body: { name: 'Bek', email: 'bek@mail.kz', answers: [1, 1] } });

  assert.strictEqual((await api(`/api/tests/${id}/results`, { token: other })).status, 404);

  const results = await (await api(`/api/tests/${id}/results`, { token: owner })).json();
  assert.strictEqual(results.length, 1);
  assert.strictEqual((await api(`/api/results/${results[0].id}`, { method: 'DELETE', token: other })).status, 404);
  assert.strictEqual((await api(`/api/results/${results[0].id}`, { method: 'DELETE', token: owner })).status, 200);
});
