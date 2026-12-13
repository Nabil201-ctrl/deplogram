import { createHash, createHmac } from 'node:crypto';

type BucketVariable = 'CLUSTER_UPLOAD_BUCKET' | 'CLUSTER_ARTIFACT_BUCKET';

export class ObjectStoreError extends Error {
  constructor(readonly status: number, method: string) {
    super(`Cluster object storage ${method} failed (${status}).`);
  }
}

function sha256(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

function encodePathPart(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Private, path-style S3 storage served by the cluster. */
export class ClusterObjectStore {
  constructor(private readonly bucketVariable: BucketVariable) {}

  async put(key: string, bytes: Buffer, checksum?: string): Promise<void> {
    await this.request('PUT', key, bytes, {
      'content-type': 'application/octet-stream',
      'if-none-match': '*',
      ...(checksum ? { 'x-amz-meta-sha256': checksum } : {}),
    });
  }

  async get(key: string): Promise<Buffer> {
    return Buffer.from(await (await this.request('GET', key)).arrayBuffer());
  }

  async verify(key: string, checksum: string, size: number): Promise<void> {
    const response = await this.request('GET', key);
    const reader = response.body?.getReader();
    const hash = createHash('sha256');
    let bytes = 0;
    if (reader) {
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          hash.update(part.value);
          bytes += part.value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
    }
    if (bytes !== size || hash.digest('hex') !== checksum) throw new Error('Stored cluster object failed verification.');
  }

  async head(key: string): Promise<{ size: number; checksum: string | null } | undefined> {
    const response = await this.request('HEAD', key).catch((error: unknown) => {
      if (error instanceof ObjectStoreError && error.status === 404) return undefined;
      throw error;
    });
    if (!response) return undefined;
    const length = response.headers.get('content-length');
    const size = length === null ? NaN : Number(length);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Cluster object size was unavailable.');
    return { size, checksum: response.headers.get('x-amz-meta-sha256') };
  }

  async delete(key: string): Promise<void> {
    await this.request('DELETE', key).catch((error: unknown) => {
      if (!(error instanceof ObjectStoreError && error.status === 404)) throw error;
    });
  }

  private async request(
    method: 'PUT' | 'GET' | 'HEAD' | 'DELETE',
    key: string,
    body?: Buffer,
    objectHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const { CLUSTER_S3_ENDPOINT, CLUSTER_S3_ACCESS_KEY_ID, CLUSTER_S3_SECRET_ACCESS_KEY } = process.env;
    const bucket = process.env[this.bucketVariable];
    const region = process.env.CLUSTER_S3_REGION || 'us-east-1';
    if (!CLUSTER_S3_ENDPOINT || !CLUSTER_S3_ACCESS_KEY_ID || !CLUSTER_S3_SECRET_ACCESS_KEY || !bucket) {
      throw new Error(`Cluster object storage is not configured for ${this.bucketVariable}.`);
    }
    const url = new URL(CLUSTER_S3_ENDPOINT);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid cluster object storage endpoint.');
    }
    const parts = key.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Invalid cluster object key.');
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${[bucket, ...parts].map(encodePathPart).join('/')}`;

    const timestamp = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
    const date = timestamp.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = {
      ...objectHeaders,
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': timestamp,
    };
    const names = Object.keys(headers).sort();
    const canonical = [
      method, url.pathname, '', names.map((name) => `${name}:${headers[name]}\n`).join(''),
      names.join(';'), payloadHash,
    ].join('\n');
    const scope = `${date}/${region}/s3/aws4_request`;
    const signingKey = [date, region, 's3', 'aws4_request'].reduce(
      (previous, part) => createHmac('sha256', previous).update(part).digest(),
      Buffer.from('AWS4' + CLUSTER_S3_SECRET_ACCESS_KEY),
    );
    const signature = createHmac('sha256', signingKey)
      .update(`AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n${sha256(canonical)}`).digest('hex');
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${CLUSTER_S3_ACCESS_KEY_ID}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;

    const response = await fetch(url, {
      method,
      headers,
      body: body as BodyInit | undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(180_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ObjectStoreError(response.status, method);
    }
    return response;
  }
}
