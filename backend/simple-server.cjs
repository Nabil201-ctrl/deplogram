const http = require('http');

const users = [
  { id: 'user_1', email: 'test@example.com', password: 'password123', name: 'Test User' }
];
const instances = [];

const NAIRACLOUD_API_URL = process.env.NAIRACLOUD_API_URL || 'https://api.nairacloud.xyz';
const PARTNER_TOKEN = process.env.NAIRACLOUD_PARTNER_TOKEN || '';

async function nairacloudRequest(method, path, body = null) {
  const url = NAIRACLOUD_API_URL + path;
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': 'Bearer ' + PARTNER_TOKEN,
  };
  const options = {
    method: method,
    headers: headers,
  };
  if (body) {
    body = JSON.stringify(body);
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: method, headers: headers }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        resolve({ status: res.statusCode, body: data ? JSON.parse(data) : {} });
      });
    });
    req.on('error', (err) => reject(err));
    if (body) req.write(body);
    req.end();
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', 'https://console.deplogram.app');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Cookie');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const url = req.url.split('?')[0];
  const method = req.method;

  if (req.url === '/v1/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  if (req.url === '/v1/auth/sign-in' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const { email, password } = JSON.parse(body);
      const user = users.find(u => u.email === email && u.password === password);
      if (user) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'deplogram_session=' + user.id + '; Path=/; HttpOnly; Max-Age=86400' });
        res.end(JSON.stringify({ id: user.id, name: user.name, email: user.email }));
      } else {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid credentials' }));
      }
    });
    return;
  }

  if (req.url === '/v1/auth/sign-up' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      const { name, email, password } = JSON.parse(body);
      if (users.find(u => u.email === email)) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Email already registered' }));
        return;
      }
      const user = { id: 'user_' + Math.random().toString(36).slice(2, 10), name, email, password };
      users.push(user);
      res.writeHead(201, { 'Content-Type': 'application/json', 'Set-Cookie': 'deplogram_session=' + user.id + '; Path=/; HttpOnly; Max-Age=86400' });
      res.end(JSON.stringify({ id: user.id, name: user.name, email: user.email }));
    });
    return;
  }

  if (req.url === '/v1/me' && req.method === 'GET') {
    const auth = req.headers.authorization || req.headers.cookie;
    if (!auth) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'No token' }));
      return;
    }
    const token = auth.replace('Bearer ', '') || auth.split('deplogram_session=')[1]?.split(';')[0];
    const user = users.find(u => u.id === token);
    if (!user) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid token' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: user.id, name: user.name, email: user.email }));
    return;
  }

  if (req.url === '/v1/infrastructure/instances' && req.method === 'GET') {
    const userId = 'user_1';
    const userInstances = instances.filter(i => i.userId === userId);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ items: userInstances, meta: { page: 1, limit: 20, total: userInstances.length } }));
    return;
  }

  if (req.url === '/v1/infrastructure/instances' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      const { planId, image, hostname } = JSON.parse(body);
      try {
        const result = await nairacloudRequest('POST', '/v1/instances', {
          planId,
          image,
          hostname: hostname || 'instance-' + Math.random().toString(36).slice(2, 6),
        });
        const instance = {
          id: result.id || ('inst_' + Math.random().toString(36).slice(2, 10)),
          hostname: result.hostname || hostname || 'instance-' + Math.random().toString(36).slice(2, 6),
          image: image || 'ubuntu-24.04',
          status: result.status || 'running',
          ip: result.ip || '203.0.113.' + Math.floor(Math.random() * 255),
          region: result.region || 'us-east-1',
          plan: result.plan || { name: planId || 'free', cpu: 1, ramMb: 1024, storageGb: 20 },
          usage: { cpu: 0, ram: 0, disk: 0 },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          userId: 'user_1',
        };
        instances.push(instance);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ instance }));
      } catch (err) {
        console.error('Instance creation error:', err);
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Infrastructure provider unavailable', detail: err.message }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(3201, '0.0.0.0', () => {
  console.log('Deplogram backend running on port 3201');
});
