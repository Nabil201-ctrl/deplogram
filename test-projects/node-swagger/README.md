# Test Project - Node Swagger

A simple Node.js/Express project with Swagger API documentation.

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | Welcome message |
| GET | `/health` | Health check |
| POST | `/echo` | Echo back the request body |

## Swagger UI

Interactive API documentation is available at:

```
http://localhost:3000/api-docs
```

## Getting Started

```bash
cd test-projects/node-swagger
npm install
npm start
```

Then visit:
- `http://localhost:3000/` - Welcome endpoint
- `http://localhost:3000/health` - Health check
- `http://localhost:3000/api-docs` - Swagger UI

## Configuration

Copy `.env.example` to `.env` and adjust as needed:

```bash
cp .env.example .env
```
