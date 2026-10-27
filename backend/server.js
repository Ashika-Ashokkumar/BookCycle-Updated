const app = require('./app');
const { testConnection } = require('./config/db');

// Server port for local development
const PORT = process.env.PORT || 5000;

// Start server and test database connection
app.listen(PORT, async () => {
  console.log(`Server is running on port ${PORT}`);
  await testConnection();
});
