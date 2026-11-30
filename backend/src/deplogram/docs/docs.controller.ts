import { Controller, Get, Res } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';

@ApiTags('docs')
@Controller('api')
export class DocsController {
  @Get('docs-json')
  @ApiOperation({ summary: 'OpenAPI spec' })
  docsJson(@Res() res: any) {
    const document = {
      openapi: '3.0.1',
      info: { title: 'Deplogram API', version: '1.0.0' },
      servers: [{ url: 'https://api.deplogram.app' }],
      paths: {
        '/v1/auth/sign-up': {
          post: {
            summary: 'Create account',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      name: { type: 'string' },
                      email: { type: 'string', format: 'email' },
                      password: { type: 'string' },
                    },
                    required: ['name', 'email', 'password'],
                  },
                },
              },
            },
            responses: {
              '201': { description: 'Account created' },
              '400': { description: 'Validation error' },
              '409': { description: 'Email already registered' },
            },
          },
        },
        '/v1/auth/sign-in': {
          post: {
            summary: 'Sign in',
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      email: { type: 'string', format: 'email' },
                      password: { type: 'string' },
                    },
                    required: ['email', 'password'],
                  },
                },
              },
            },
            responses: {
              '200': { description: 'Viewer returned + session cookie set' },
              '401': { description: 'Invalid email or password' },
            },
          },
        },
        '/v1/auth/sign-out': {
          post: {
            summary: 'Sign out',
            responses: {
              '204': { description: 'Session cleared' },
            },
          },
        },
        '/v1/me': {
          get: {
            summary: 'Current viewer',
            responses: {
              '200': { description: 'Viewer profile' },
              '401': { description: 'Not authenticated' },
            },
          },
        },
        '/v1/projects': {
          get: {
            summary: 'List projects',
            responses: {
              '200': { description: 'Project list' },
              '401': { description: 'Not authenticated' },
            },
          },
          post: {
            summary: 'Create project',
            responses: {
              '201': { description: 'Project created' },
              '401': { description: 'Not authenticated' },
            },
          },
        },
        '/v1/projects/{id}': {
          get: {
            summary: 'Get project',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
            responses: {
              '200': { description: 'Project details' },
              '401': { description: 'Not authenticated' },
              '404': { description: 'Not found' },
            },
          },
        },
        '/v1/health': {
          get: {
            summary: 'Health check',
            responses: {
              '200': { description: 'OK' },
            },
          },
        },
      },
      components: {
        securitySchemes: {
          de: {
            type: 'apiKey',
            in: 'cookie',
            name: 'nairacloud_session',
            description: 'Signed session cookie',
          },
        },
      },
      security: [{ de: [] }],
    };
    res.setHeader('Content-Type', 'application/json');
    res.send(document);
  }

  @Get('docs')
  @ApiOperation({ summary: 'Swagger UI' })
  docsUi(@Res() res: any) {
    res.setHeader('Content-Type', 'text/html');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Deplogram API — Swagger UI</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.9.1/swagger-ui.css" />
  <style>html { box-sizing: border-box; overflow-y: scroll; } *, *:before, *:after { box-sizing: inherit; } body { margin: 0; background: #fafafa; }</style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.9.1/swagger-ui-bundle.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.9.1/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function() {
      SwaggerUIBundle({
        url: '/api/docs-json',
        dom_id: '#swagger-ui',
        domNode: document.getElementById('swagger-ui'),
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: 'StandaloneLayout',
      });
    };
  </script>
</body>
</html>`);
  }
}
