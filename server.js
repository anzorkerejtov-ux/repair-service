const express = require('express');
const Database = require('better-sqlite3');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

// Инициализация БД
const db = new Database('repair.db');

// Создание таблиц
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('dispatcher', 'master')),
    password TEXT NOT NULL DEFAULT '123456'
  );

  CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    clientName TEXT NOT NULL,
    phone TEXT NOT NULL,
    address TEXT NOT NULL,
    problemText TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'assigned', 'in_progress', 'done', 'canceled')),
    assignedTo INTEGER,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (assignedTo) REFERENCES users(id)
  );

  -- Сиды: диспетчеры и мастера
  INSERT OR IGNORE INTO users (name, role, password) VALUES ('dispatcher1', 'dispatcher', '123456');
  INSERT OR IGNORE INTO users (name, role, password) VALUES ('dispatcher2', 'dispatcher', '123456');
  INSERT OR IGNORE INTO users (name, role, password) VALUES ('master1', 'master', '123456');
  INSERT OR IGNORE INTO users (name, role, password) VALUES ('master2', 'master', '123456');
  INSERT OR IGNORE INTO users (name, role, password) VALUES ('master3', 'master', '123456');
`);

// Middleware для сессии (упрощённая авторизация)
app.use((req, res, next) => {
  const userId = req.headers['x-user-id'];
  if (userId) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (user) {
      req.user = user;
    }
  }
  next();
});

// ===== API =====

// Логин
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  
  if (!username || !password) {
    return res.status(400).json({ error: 'Введите логин и пароль' });
  }

  const user = db.prepare('SELECT id, name, role FROM users WHERE name = ? AND password = ?').get(username, password);
  
  if (!user) {
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }

  res.json(user);
});

// Получить всех пользователей (для формы выбора)
app.get('/api/users', (req, res) => {
  const users = db.prepare('SELECT id, name, role FROM users').all();
  res.json(users);
});

// Создать заявку
app.post('/api/requests', (req, res) => {
  const { clientName, phone, address, problemText } = req.body;
  
  if (!clientName || !phone || !address || !problemText) {
    return res.status(400).json({ error: 'Все поля обязательны' });
  }

  const stmt = db.prepare(`
    INSERT INTO requests (clientName, phone, address, problemText, status)
    VALUES (?, ?, ?, ?, 'new')
  `);
  
  const result = stmt.run(clientName, phone, address, problemText);
  const newRequest = db.prepare('SELECT * FROM requests WHERE id = ?').get(result.lastInsertRowid);
  
  res.status(201).json(newRequest);
});

// Получить все заявки (для диспетчера)
app.get('/api/requests', (req, res) => {
  const { status } = req.query;
  let query = `
    SELECT r.*, u.name as assignedToName 
    FROM requests r 
    LEFT JOIN users u ON r.assignedTo = u.id
  `;
  
  if (status) {
    query += ' WHERE r.status = ?';
    const requests = db.prepare(query).all(status);
    res.json(requests);
  } else {
    const requests = db.prepare(query).all();
    res.json(requests);
  }
});

// Получить заявки для мастера
app.get('/api/my-requests', (req, res) => {
  if (!req.user || req.user.role !== 'master') {
    return res.status(403).json({ error: 'Только для мастеров' });
  }
  
  const requests = db.prepare(`
    SELECT r.*, u.name as assignedToName 
    FROM requests r 
    LEFT JOIN users u ON r.assignedTo = u.id
    WHERE r.assignedTo = ?
    ORDER BY r.status, r.createdAt DESC
  `).all(req.user.id);
  
  res.json(requests);
});

// Назначить мастера (диспетчер)
app.patch('/api/requests/:id/assign', (req, res) => {
  if (!req.user || req.user.role !== 'dispatcher') {
    return res.status(403).json({ error: 'Только для диспетчеров' });
  }
  
  const { masterId } = req.body;
  const requestId = req.params.id;
  
  if (!masterId) {
    return res.status(400).json({ error: 'masterId обязателен' });
  }

  // Проверка: заявка должна быть в статусе new или assigned
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) {
    return res.status(404).json({ error: 'Заявка не найдена' });
  }
  
  if (request.status === 'done' || request.status === 'canceled') {
    return res.status(400).json({ error: 'Нельзя изменить завершённую или отменённую заявку' });
  }

  db.prepare(`
    UPDATE requests 
    SET assignedTo = ?, status = 'assigned', updatedAt = CURRENT_TIMESTAMP 
    WHERE id = ?
  `).run(masterId, requestId);

  const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  res.json(updated);
});

// Отменить заявку (диспетчер)
app.patch('/api/requests/:id/cancel', (req, res) => {
  if (!req.user || req.user.role !== 'dispatcher') {
    return res.status(403).json({ error: 'Только для диспетчеров' });
  }
  
  const requestId = req.params.id;
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  
  if (!request) {
    return res.status(404).json({ error: 'Заявка не найдена' });
  }
  
  if (request.status === 'done') {
    return res.status(400).json({ error: 'Нельзя отменить завершённую заявку' });
  }

  db.prepare(`
    UPDATE requests 
    SET status = 'canceled', updatedAt = CURRENT_TIMESTAMP 
    WHERE id = ?
  `).run(requestId);

  const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  res.json(updated);
});

// Взять в работу (мастер) - с защитой от гонки
app.patch('/api/requests/:id/start', (req, res) => {
  if (!req.user || req.user.role !== 'master') {
    return res.status(403).json({ error: 'Только для мастеров' });
  }
  
  const requestId = req.params.id;
  
  // Транзакция с проверкой статуса для защиты от race condition
  const startTransaction = db.transaction(() => {
    // Блокирующее чтение (в better-sqlite3 это синхронно)
    const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
    
    if (!request) {
      throw new Error('Заявка не найдена');
    }

    if (request.status !== 'assigned') {
      throw new Error(`Заявка уже в статусе "${request.status}". Только assigned можно взять в работу.`);
    }
    
    if (request.assignedTo !== req.user.id) {
      throw new Error('Заявка назначена другому мастеру');
    }
    
    db.prepare(`
      UPDATE requests 
      SET status = 'in_progress', updatedAt = CURRENT_TIMESTAMP 
      WHERE id = ?
    `).run(requestId);
    
    return db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  });

  try {
    const updated = startTransaction();
    res.json(updated);
  } catch (err) {
    if (err.message.includes('уже в статусе')) {
      return res.status(409).json({ error: err.message });
    }
    return res.status(400).json({ error: err.message });
  }
});

// Завершить заявку (мастер)
app.patch('/api/requests/:id/complete', (req, res) => {
  if (!req.user || req.user.role !== 'master') {
    return res.status(403).json({ error: 'Только для мастеров' });
  }
  
  const requestId = req.params.id;
  
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  
  if (!request) {
    return res.status(404).json({ error: 'Заявка не найдена' });
  }
  
  if (request.status !== 'in_progress') {
    return res.status(400).json({ error: 'Можно завершить только заявку в работе' });
  }
  
  if (request.assignedTo !== req.user.id) {
    return res.status(403).json({ error: 'Заявка назначена другому мастеру' });
  }

  db.prepare(`
    UPDATE requests 
    SET status = 'done', updatedAt = CURRENT_TIMESTAMP 
    WHERE id = ?
  `).run(requestId);

  const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  res.json(updated);
});

// Получить текущую заявку
app.get('/api/requests/:id', (req, res) => {
  const request = db.prepare(`
    SELECT r.*, u.name as assignedToName 
    FROM requests r 
    LEFT JOIN users u ON r.assignedTo = u.id
    WHERE r.id = ?
  `).get(req.params.id);
  
  if (!request) {
    return res.status(404).json({ error: 'Заявка не найдена' });
  }
  
  res.json(request);
});

// Статические файлы (после API маршрутов)
app.use(express.static('public'));

// Редирект с корня на главную страницу с выбором роли
app.get('/', (req, res) => {
  res.redirect('/index.html');
});

app.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});
