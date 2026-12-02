# Test Projects

This directory contains two simple test Node.js projects:

## 1. `node-swagger/`

A simple Express API with Swagger (OpenAPI 3.0) documentation.

- **Port:** 3000
- **Swagger UI:** `http://localhost:3000/api-docs`
- **Endpoints:** `GET /`, `GET /health`, `POST /echo`

## 2. `node-env/`

A simple Express app demonstrating `.env` configuration with `dotenv`.

- **Port:** 3001
- **Endpoints:** `GET /`, `GET /health`, `GET /config`

## Getting Started

```bash
# Project 1: node-swagger
cd test-projects/node-swagger
npm install
npm start

# Project 2: node-env
cd test-projects/node-env
npm install
npm start
```
