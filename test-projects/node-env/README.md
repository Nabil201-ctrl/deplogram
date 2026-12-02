# Test Project - Node Env

A simple Node.js/Express project demonstrating `.env` configuration.

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | App info with env-based values |
| GET | `/health` | Health check with environment |
| GET | `/config` | Full configuration summary |

## Getting Started

```bash
cd test-projects/node-env
npm install
npm start
```

Then visit:
- `http://localhost:3001/` - App info
- `http://localhost:3001/health` - Health check
- `http://localhost:3001/config` - Configuration summary

## Configuration

The project uses `dotenv` to load environment variables from `.env`.

Copy `.env.example` to `.env` and adjust:

```bash
cp .env.example .env
```

Edit `.env` to customize `APP_NAME`, `ENVIRONMENT`, `MESSAGE_PREFIX`, etc.
