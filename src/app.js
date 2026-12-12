const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// --- middleware: проверка токена HR-пользователя ---
function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}

// --- регистрация / вход HR ---
app.post('/api/auth/register', (req, res) => {
  const { email, password } = req.body || {};
  if (!EMAIL_RE.test(email || '')) return res.status(400).json({ error: 'bad email' });
  if (typeof password !== 'string' || password.length < 8)
    return res.status(400).json({ error: 'password must be 8+ chars' });
  try {
    const hash = bcrypt.hashSync(password, 10); // пароль в БД только в виде хэша
    db.prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)').run(email.toLowerCase(), hash);
    res.status(201).json({ ok: true });
  } catch {
    res.status(409).json({ error: 'email already registered' });
  }
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').toLowerCase());
  // одинаковый ответ на "нет пользователя" и "неверный пароль"
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash))
    return res.status(401).json({ error: 'invalid credentials' });
  const token = jwt.sign({ id: user.id }, SECRET, { expiresIn: '8h' });
  res.json({ token });
});

// --- HR: тесты ---
app.post('/api/tests', auth, (req, res) => {
  const { title, questions } = req.body || {};
  const valid =
    typeof title === 'string' && title.trim() &&
    Array.isArray(questions) && questions.length > 0 &&
    questions.every(q =>
      typeof q.text === 'string' && q.text.trim() &&
      Array.isArray(q.options) && q.options.length >= 2 &&
      Number.isInteger(q.correct) && q.correct >= 0 && q.correct < q.options.length);
  if (!valid) return res.status(400).json({ error: 'invalid test' });

  const create = db.transaction(() => {
    const { lastInsertRowid: testId } = db
      .prepare('INSERT INTO tests (owner_id, title) VALUES (?, ?)')
      .run(req.user.id, title.trim());
    const ins = db.prepare('INSERT INTO questions (test_id, text, options, correct) VALUES (?, ?, ?, ?)');
    for (const q of questions) ins.run(testId, q.text, JSON.stringify(q.options), q.correct);
    return testId;
  });
  res.status(201).json({ id: create() });
});

app.get('/api/tests', auth, (req, res) => {
  res.json(db.prepare('SELECT id, title FROM tests WHERE owner_id = ?').all(req.user.id));
});

// результаты видит только владелец теста (чужой -> 404, а не 403, чтобы не раскрывать существование)
app.get('/api/tests/:id/results', auth, (req, res) => {
  const test = db.prepare('SELECT id FROM tests WHERE id = ? AND owner_id = ?').get(req.params.id, req.user.id);
  if (!test) return res.status(404).json({ error: 'not found' });
  res.json(db.prepare('SELECT id, name, email, score, total, created_at FROM results WHERE test_id = ?').all(test.id));
});

// удаление персональных данных кандидата
app.delete('/api/results/:id', auth, (req, res) => {
  const info = db.prepare(
    'DELETE FROM results WHERE id = ? AND test_id IN (SELECT id FROM tests WHERE owner_id = ?)'
  ).run(req.params.id, req.user.id);
  if (!info.changes) return res.status(404).json({ error: 'not found' });
  res.json({ ok: true });
});

// --- кандидат: публичные эндпоинты ---
app.get('/api/public/tests/:id', (req, res) => {
  const test = db.prepare('SELECT id, title FROM tests WHERE id = ?').get(req.params.id);
  if (!test) return res.status(404).json({ error: 'not found' });
  const questions = db.prepare('SELECT id, text, options FROM questions WHERE test_id = ?').all(test.id)
    .map(q => ({ id: q.id, text: q.text, options: JSON.parse(q.options) })); // поле correct НЕ отдаём
  res.json({ ...test, questions });
});

app.post('/api/public/tests/:id/submit', (req, res) => {
  const { name, email, answers } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || !EMAIL_RE.test(email || '') || !Array.isArray(answers))
    return res.status(400).json({ error: 'invalid input' });
  const test = db.prepare('SELECT id FROM tests WHERE id = ?').get(req.params.id);
  if (!test) return res.status(404).json({ error: 'not found' });

  const questions = db.prepare('SELECT correct FROM questions WHERE test_id = ? ORDER BY id').all(test.id);
  const score = questions.filter((q, i) => answers[i] === q.correct).length; // оценка считается на сервере
  db.prepare('INSERT INTO results (test_id, name, email, score, total) VALUES (?, ?, ?, ?, ?)')
    .run(test.id, name.trim(), email.toLowerCase(), score, questions.length);
  res.status(201).json({ score, total: questions.length });
});

module.exports = app;
