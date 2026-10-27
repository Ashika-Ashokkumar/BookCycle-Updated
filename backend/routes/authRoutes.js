const express = require('express');
const {
  registerUser,
  loginUser,
  forgotPassword,
  resetPassword
} = require('../controllers/authController');

const router = express.Router();

// POST /register - Register a new user
router.post('/register', registerUser);

// POST /login - Log in an existing user
router.post('/login', loginUser);

// POST /forgot-password - Request password recovery email
router.post('/forgot-password', forgotPassword);

// POST /reset-password - Set new password using recovery access token
router.post('/reset-password', resetPassword);

module.exports = router;
