require('dotenv').config();
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3001;
const APP_NAME = process.env.APP_NAME || 'test-project-node-env';
const APP_VERSION = process.env.APP_VERSION || '1.0.0';
const ENVIRONMENT = process.env.ENVIRONMENT || 'development';
const MESSAGE_PREFIX = process.env.MESSAGE_PREFIX || 'Hello';

app.get('/', (req, res) => {
  res.json({
    app: APP_NAME,
    version: APP_VERSION,
    environment: ENVIRONMENT,
    message: `${MESSAGE_PREFIX} from test-project-node-env!`,
  });
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    environment: ENVIRONMENT,
    timestamp: new Date().toISOString(),
  });
});

app.get('/config', (req, res) => {
  res.json({
    appName: APP_NAME,
    version: APP_VERSION,
    environment: ENVIRONMENT,
    port: PORT,
    messagePrefix: MESSAGE_PREFIX,
  });
});

app.listen(PORT, () => {
  console.log(`${APP_NAME} v${APP_VERSION} running in ${ENVIRONMENT} mode`);
  console.log(`Server listening on http://localhost:${PORT}`);
});

module.exports = app;
