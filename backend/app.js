const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const authRoutes = require('./routes/authRoutes');
const materialRoutes = require('./routes/materialRoutes');
const requestRoutes = require('./routes/requestRoutes');
const collectionRoutes = require('./routes/collectionRoutes');

// Load environment variables from backend/.env if present
dotenv.config({ path: path.resolve(__dirname, '.env') });
const diagRoutes = require('./routes/diagRoutes');

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Mount API routes (supporting both with and without /api prefix for serverless compatibility)
app.use(['/api/auth', '/auth'], authRoutes);
app.use(['/api/materials', '/materials'], materialRoutes);
app.use(['/api/requests', '/requests'], requestRoutes);
app.use(['/api/collections', '/collections'], collectionRoutes);
app.use(['/api/diag', '/diag'], diagRoutes);

// Health check endpoint
app.get(['/api/health', '/health'], (req, res) => {
  res.json({
    success: true,
    message: 'BookCycle backend is running'
  });
});

// JSON error handler so API clients never receive HTML error pages
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  const statusCode = err && err.status ? err.status : 500;
  return res.status(statusCode).json({
    success: false,
    message: statusCode === 400 ? 'Invalid JSON request payload.' : 'Internal server error.'
  });
});

module.exports = app;
