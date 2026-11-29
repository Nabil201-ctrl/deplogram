import * as crypto from 'crypto';
import * as https from 'https';
import * as http from 'http';

export type S3Config = {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string; // e.g. https://s3.us-east-1.amazonaws.com or custom S3-compatible endpoint
  bucket: string;
};

const now = () => new Date().toISOString().replace(/\.3Z$/, 'Z');

function sha256hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hex(data: string | Buffer): string {
  return Buffer.from(data).toString('hex');
}

function canonicalHeaders(headers: Record<string, string>): string {
  return Object.keys(headers)
    .sort()
    .map((k) => `${k.toLowerCase()}:${headers[k]}\n`)
    .join('');
}

function signedHeaders(headers: Record<string, string>): string {
  return Object.keys(headers).sort().join(';');
}

function canonicalRequest(
  method: string,
  path: string,
  headers: Record<string, string>,
  payloadHash: string,
): string {
  const canonicalQuery = '';
  return [
    method,
    path,
    canonicalQuery,
    canonicalHeaders(headers),
    signedHeaders(headers),
    payloadHash,
  ].join('\n');
}

function credentialScope(date: string, region: string, service: string): string {
  return `${date}/${region}/${service}/aws4_request`;
}

function stringToSign(canonicalRequest: string, datetime: string, scope: string): string {
  return `AWS4-HMAC-SHA256\n${datetime}\n${scope}\n${sha256hex(canonicalRequest)}`;
}

function signingKey(date: string, region: string, service: string, secret: string): Buffer {
  const kDate = crypto.createHmac('sha256', `AWS4${secret}`).update(date).digest();
  const kRegion = crypto.createHmac('sha256', kDate).update(region).digest();
  const kService = crypto.createHmac('sha256', kRegion).update(service).digest();
  return crypto.createHmac('sha256', kService).update('aws4_request').digest();
}

/**
 * Upload a Buffer to S3 using a direct PUT with SigV4 signed headers.
 * Works with the standard S3 endpoint and S3-compatible endpoints (e.g. MinIO, DigitalOcean Spaces).
 */
export async function s3PutObject(
  config: S3Config,
  key: string,
  body: Buffer | string,
): Promise<string> {
  const endpoint = new URL(config.endpoint ?? `https://s3.${config.region}.amazonaws.com`);
  const path = `/${config.bucket}/${encodeURIComponent(key)}`;
  const date = now();
  const dateStamp = date.slice(0, 8);
  const datetime = date.slice(0, 15).replace(/[:.]/g, '');
  const service = 's3';

  const payloadHash = sha256hex(typeof body === 'string' ? body : hex(body));

  const headers: Record<string, string> = {
    host: endpoint.host,
    'x-amz-date': datetime,
    'x-amz-content-sha256': payloadHash,
    'content-type': 'application/zip',
    'content-length': String(typeof body === 'string' ? Buffer.byteLength(body) : body.length),
  };

  const cr = canonicalRequest('PUT', path, headers, payloadHash);
  const scope = credentialScope(dateStamp, config.region, service);
  const sts = stringToSign(cr, datetime, scope);
  const sig = hex(signingKey(dateStamp, config.region, service, config.secretAccessKey));
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders(headers)}, Signature=${sig}`;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: endpoint.hostname,
        port: endpoint.port ? Number(endpoint.port) : 443,
        path,
        method: 'PUT',
        headers,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (res.statusCode! >= 200 && res.statusCode! < 300) {
            resolve(`https://${config.bucket}.${endpoint.hostname}/${key}`);
          } else {
            reject(new Error(`S3 upload failed (${res.statusCode}): ${data}`));
          }
        });
      },
    );
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : body);
  });
}
