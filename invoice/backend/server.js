const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

// Middleware
app.use(cors());
app.use(express.json());

// Database setup
const dbPath = path.join(__dirname, 'database.sqlite');
const db = new sqlite3.Database(dbPath);

// Initialize database tables
db.serialize(() => {
  // Users table
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // Invoices table
  db.run(`CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_number TEXT UNIQUE NOT NULL,
    client_name TEXT NOT NULL,
    date TEXT NOT NULL,
    amount REAL NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('Paid', 'Unpaid', 'Pending')),
    user_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);
});

// Authentication middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Invalid or expired token' });
    }
    req.user = user;
    next();
  });
};

// Helper function to promisify database operations
const dbRun = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      if (err) reject(err);
      else resolve({ id: this.lastID, changes: this.changes });
    });
  });
};

const dbGet = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

const dbAll = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
};

// Auth Routes
// Sign up
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, name } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({ error: 'Email, password, and name are required' });
    }

    // Check if user exists
    const existingUser = await dbGet('SELECT id FROM users WHERE email = ?', [email]);
    if (existingUser) {
      return res.status(400).json({ error: 'User with this email already exists' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert user
    await dbRun('INSERT INTO users (email, password, name) VALUES (?, ?, ?)', 
      [email, hashedPassword, name]);

    res.status(201).json({ message: 'User created successfully' });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    // Find user
    const user = await dbGet('SELECT * FROM users WHERE email = ?', [email]);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Verify password
    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Generate token
    const token = jwt.sign(
      { id: user.id, email: user.email, name: user.name },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Invoice Routes
// Create invoice
app.post('/api/invoices', authenticateToken, async (req, res) => {
  try {
    const { invoice_number, client_name, date, amount, status } = req.body;

    if (!invoice_number || !client_name || !date || !amount || !status) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (!['Paid', 'Unpaid', 'Pending'].includes(status)) {
      return res.status(400).json({ error: 'Status must be Paid, Unpaid, or Pending' });
    }

    // Check if invoice number already exists
    const existing = await dbGet(
      'SELECT id FROM invoices WHERE invoice_number = ? AND user_id = ?',
      [invoice_number, req.user.id]
    );
    if (existing) {
      return res.status(400).json({ error: 'Invoice number already exists' });
    }

    await dbRun(
      'INSERT INTO invoices (invoice_number, client_name, date, amount, status, user_id) VALUES (?, ?, ?, ?, ?, ?)',
      [invoice_number, client_name, date, amount, status, req.user.id]
    );

    res.status(201).json({ message: 'Invoice created successfully' });
  } catch (error) {
    console.error('Create invoice error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get all invoices
app.get('/api/invoices', authenticateToken, async (req, res) => {
  try {
    const { sortBy = 'date', sortOrder = 'desc', status } = req.query;
    
    let sql = 'SELECT * FROM invoices WHERE user_id = ?';
    const params = [req.user.id];

    if (status && ['Paid', 'Unpaid', 'Pending'].includes(status)) {
      sql += ' AND status = ?';
      params.push(status);
    }

    const validSortFields = ['date', 'amount', 'client_name', 'status', 'invoice_number'];
    const sortField = validSortFields.includes(sortBy) ? sortBy : 'date';
    const order = sortOrder.toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    
    sql += ` ORDER BY ${sortField} ${order}`;

    const invoices = await dbAll(sql, params);
    res.json(invoices);
  } catch (error) {
    console.error('Get invoices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single invoice
app.get('/api/invoices/:id', authenticateToken, async (req, res) => {
  try {
    const invoice = await dbGet(
      'SELECT * FROM invoices WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    res.json(invoice);
  } catch (error) {
    console.error('Get invoice error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update invoice
app.put('/api/invoices/:id', authenticateToken, async (req, res) => {
  try {
    const { invoice_number, client_name, date, amount, status } = req.body;

    if (!invoice_number || !client_name || !date || !amount || !status) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    if (!['Paid', 'Unpaid', 'Pending'].includes(status)) {
      return res.status(400).json({ error: 'Status must be Paid, Unpaid, or Pending' });
    }

    // Check if invoice exists and belongs to user
    const invoice = await dbGet(
      'SELECT id FROM invoices WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    // Check if invoice number conflicts with another invoice
    const existing = await dbGet(
      'SELECT id FROM invoices WHERE invoice_number = ? AND user_id = ? AND id != ?',
      [invoice_number, req.user.id, req.params.id]
    );
    if (existing) {
      return res.status(400).json({ error: 'Invoice number already exists' });
    }

    await dbRun(
      'UPDATE invoices SET invoice_number = ?, client_name = ?, date = ?, amount = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?',
      [invoice_number, client_name, date, amount, status, req.params.id, req.user.id]
    );

    res.json({ message: 'Invoice updated successfully' });
  } catch (error) {
    console.error('Update invoice error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete invoice
app.delete('/api/invoices/:id', authenticateToken, async (req, res) => {
  try {
    const invoice = await dbGet(
      'SELECT id FROM invoices WHERE id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );

    if (!invoice) {
      return res.status(404).json({ error: 'Invoice not found' });
    }

    await dbRun('DELETE FROM invoices WHERE id = ? AND user_id = ?', 
      [req.params.id, req.user.id]);

    res.json({ message: 'Invoice deleted successfully' });
  } catch (error) {
    console.error('Delete invoice error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

// Graceful shutdown
process.on('SIGINT', () => {
  db.close((err) => {
    if (err) {
      console.error(err.message);
    }
    console.log('Database connection closed.');
    process.exit(0);
  });
});

