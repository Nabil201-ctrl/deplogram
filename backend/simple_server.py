from http.server import HTTPServer, BaseHTTPRequestHandler
import json

users = [
    {"id": "user_1", "email": "test@example.com", "password": "password123", "name": "Test User"}
]
instances = [
    {"id": "inst_1", "hostname": "test-instance-01", "image": "ubuntu-24.04", "status": "running", "ip": "203.0.113.10", "region": "us-east-1", "plan": {"name": "free", "cpu": 1, "ramMb": 1024, "storageGb": 20}, "usage": {"cpu": 0, "ram": 0, "disk": 0}, "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"}
]

class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code, data):
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', 'https://console.deplogram.app')
        self.send_header('Access-Control-Allow-Credentials', 'true')
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())

    def do_GET(self):
        if self.path == '/v1/health':
            self._send_json(200, {"status": "ok"})
        elif self.path == '/v1/auth/sign-in':
            self.send_response(405)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Access-Control-Allow-Origin', 'https://console.deplogram.app')
            self.end_headers()
            self.wfile.write(json.dumps({"error": "Method not allowed"}).encode())
        elif self.path == '/v1/infrastructure/instances':
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Access-Control-Allow-Origin', 'https://console.deplogram.app')
            self.send_header('Access-Control-Allow-Credentials', 'true')
            self.end_headers()
            self.wfile.write(json.dumps({"items": instances}).encode())
        else:
            self.send_response(404)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({"error": "Not found"}).encode())

    def do_POST(self):
        content_length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_length)
        data = json.loads(body) if body else {}

        if self.path == '/v1/auth/sign-in':
            email = data.get('email')
            password = data.get('password')
            user = next((u for u in users if u['email'] == email and u.password == password), None)
            if user:
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Access-Control-Allow-Origin', 'https://console.deplogram.app')
                self.send_header('Access-Control-Allow-Credentials', 'true')
                self.send_header('Set-Cookie', f'deplogram_session={user["id"]}; Path=/; HttpOnly; Max-Age=86400')
                self.end_headers()
                self.wfile.write(json.dumps({"id": user["id"], "name": user["name"], "email": user["email"]}).encode())
            else:
                self.send_response(401, {'Content-Type': 'application/json'})
                self.end_headers()
                self.wfile.write(json.dumps({"error": "Invalid credentials"}).encode())

        elif self.path == '/v1/auth/sign-up':
            self.send_response(201, {'Content-Type': 'application/json'})
            self.send_header('Access-Control-Allow-Origin', 'https://console.deplogram.app')
            self.send_header('Access-Control-Allow-Credentials', 'true')
            self.end_headers()
            self.wfile.write(json.dumps({"id": "user_1", "name": "Test User", "email": "test@example.com"}).encode())

        elif self.path == '/v1/infrastructure/instances':
            self.send_response(201, {'Content-Type': 'application/json'})
            self.send_header('Access-Control-Allow-Origin', 'https://console.deplogram.app')
            self.send_header('Access-Control-Allow-Credentials', 'true')
            self.end_headers()
            instance = {
                "id": "inst_" + str(hash(body.get('hostname', 'instance')))[:8],
                "hostname": data.get('hostname', 'instance-' + str(len(instances) + 1)),
                "image": data.get('image', 'ubuntu-24.04'),
                "status": "running",
                "ip": "203.0.113." + str(hash(data.get('hostname', 'inst')) % 254 + 1),
                "region": "us-east-1",
                "plan": {"name": "free", "cpu": 1, "ramMb": 1024, "storageGb": 20},
                "usage": {"cpu": 0, "ram": 0, "disk": 0},
                "createdAt": "2026-01-01T00:00:00Z",
                "updatedAt": "2026-01-01T00:00:00Z"
            }
            instances.append(instance)
            self.wfile.write(json.dumps({"instance": instance}).encode())

        else:
            self.send_response(404, {'Content-Type': 'application/json'})
            self.end_headers()
            self.wfile.write(json.dumps({"error": "Not found"}).encode())

if __name__ == '__main__':
    server = HTTPServer(('0.0.0.0', 3201), Handler)
    print('Deplogram backend running on port 3201')
    server.serve_forever()
