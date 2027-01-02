import crypto from 'node:crypto';
import { CheckinNotConfiguredError } from './checkin-crypto';

export const R2_MIN_UPLOAD_BYTES = 1024; // 1 KB
export const R2_MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB
export const R2_PRESIGN_EXPIRES_SEC = 300; // 5 minutes
const R2_TIMEOUT_MS = 20_000;

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
}

export interface PresignPutInput {
  key: string;
  contentType: string;
  contentLength: number;
  expiresSeconds?: number;
  now?: Date;
}

export interface PresignPutResult {
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
}

export interface HeadObjectResult {
  exists: boolean;
  contentLength: number | null;
  contentType: string | null;
}

export interface CheckinR2Client {
  presignPut(input: PresignPutInput): PresignPutResult;
  headObject(key: string): Promise<HeadObjectResult>;
  getObjectRange(key: string, start: number, end: number): Promise<Buffer>;
  getObjectStream(key: string): Promise<Response>;
  deleteObject(key: string): Promise<boolean>;
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeS3Path(bucket: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, '');
  const segments = [bucket, ...cleanKey.split('/')].map(encodeRfc3986);
  return `/${segments.join('/')}`;
}

function formatAmzTimestamps(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveSigningKey(secretAccessKey: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

export function readR2ConfigFromEnv(): R2Config {
  const accountId = (process.env.R2_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || '').trim();
  const bucket = (process.env.R2_BUCKET_NAME || process.env.R2_BUCKET || '').trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || '').trim();
  const endpoint = (process.env.R2_ENDPOINT || '').trim() || undefined;

  if (!accountId || !bucket || !accessKeyId || !secretAccessKey) {
    throw new CheckinNotConfiguredError('Cloudflare R2 credentials are not configured.');
  }

  return { accountId, bucket, accessKeyId, secretAccessKey, endpoint };
}

export function isR2Configured(): boolean {
  try {
    readR2ConfigFromEnv();
    return true;
  } catch {
    return false;
  }
}

/**
 * Zero-dependency Cloudflare R2 client using native Node.js crypto (AWS SigV4, region='auto', service='s3').
 */
export function createR2Client(configOverride?: R2Config): CheckinR2Client {
  const cfg = configOverride ?? readR2ConfigFromEnv();
  const baseEndpoint = (cfg.endpoint || `https://${cfg.accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, '');
  const parsedEndpoint = new URL(baseEndpoint);
  const host = parsedEndpoint.host;
  const region = 'auto';
  const service = 's3';

  function signRequestHeaders(
    method: string,
    key: string,
    extraHeaders: Record<string, string> = {},
    now = new Date()
  ): { url: string; headers: Record<string, string> } {
    const { amzDate, dateStamp } = formatAmzTimestamps(now);
    const canonicalUri = encodeS3Path(cfg.bucket, key);
    const payloadHash = 'UNSIGNED-PAYLOAD';

    const headersToSign: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      headersToSign[k.toLowerCase()] = v.trim();
    }

    const sortedKeys = Object.keys(headersToSign).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      '', // query string
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, region, service);
    const signature = hmacSha256(signingKey, stringToSign).toString('hex');
    const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const outHeaders: Record<string, string> = {
      ...extraHeaders,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    };

    return {
      url: `${baseEndpoint}${canonicalUri}`,
      headers: outHeaders,
    };
  }

  return {
    presignPut(input: PresignPutInput): PresignPutResult {
      const contentLength = input.contentLength;
      if (!Number.isInteger(contentLength) || contentLength < R2_MIN_UPLOAD_BYTES || contentLength > R2_MAX_UPLOAD_BYTES) {
        throw new Error(`Upload size must be between ${R2_MIN_UPLOAD_BYTES} and ${R2_MAX_UPLOAD_BYTES} bytes.`);
      }
      const contentType = input.contentType.trim();
      if (!contentType) {
        throw new Error('Content-Type is required for presigned PUT.');
      }

      const now = input.now ?? new Date();
      const expires = Math.max(60, Math.min(900, input.expiresSeconds ?? R2_PRESIGN_EXPIRES_SEC));
      const { amzDate, dateStamp } = formatAmzTimestamps(now);
      const canonicalUri = encodeS3Path(cfg.bucket, input.key);
      const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

      // Sign exact content-length, content-type, and host so a client cannot tamper with size/type
      const signedHeaders = 'content-length;content-type;host';
      const canonicalHeaders = [
        `content-length:${contentLength}`,
        `content-type:${contentType}`,
        `host:${host}`,
      ].join('\n') + '\n';

      const queryEntries: Array<[string, string]> = [
        ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
        ['X-Amz-Credential', `${cfg.accessKeyId}/${credentialScope}`],
        ['X-Amz-Date', amzDate],
        ['X-Amz-Expires', String(expires)],
        ['X-Amz-SignedHeaders', signedHeaders],
      ];
      queryEntries.sort((a, b) => a[0].localeCompare(b[0]));
      const canonicalQuery = queryEntries
        .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
        .join('&');

      const canonicalRequest = [
        'PUT',
        canonicalUri,
        canonicalQuery,
        canonicalHeaders,
        signedHeaders,
        'UNSIGNED-PAYLOAD',
      ].join('\n');

      const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        credentialScope,
        sha256Hex(canonicalRequest),
      ].join('\n');

      const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, region, service);
      const signature = hmacSha256(signingKey, stringToSign).toString('hex');

      const url = `${baseEndpoint}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
      return {
        url,
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(contentLength),
        },
        expiresAt: new Date(now.getTime() + expires * 1000).toISOString(),
      };
    },

    async headObject(key: string): Promise<HeadObjectResult> {
      const { url, headers } = signRequestHeaders('HEAD', key);
      const res = await fetch(url, {
        method: 'HEAD',
        headers,
        signal: AbortSignal.timeout(R2_TIMEOUT_MS),
      });
      if (res.status === 404) {
        return { exists: false, contentLength: null, contentType: null };
      }
      if (!res.ok) {
        throw new Error(`R2 HEAD failed (${res.status}) for key ${key}`);
      }
      const lenRaw = res.headers.get('content-length');
      const len = lenRaw !== null ? Number(lenRaw) : null;
      return {
        exists: true,
        contentLength: Number.isFinite(len) ? len : null,
        contentType: res.headers.get('content-type'),
      };
    },

    async getObjectRange(key: string, start: number, end: number): Promise<Buffer> {
      const { url, headers } = signRequestHeaders('GET', key, {
        Range: `bytes=${start}-${end}`,
      });
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(R2_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`R2 ranged GET failed (${res.status}) for key ${key}`);
      }
      return Buffer.from(await res.arrayBuffer());
    },

    async getObjectStream(key: string): Promise<Response> {
      const { url, headers } = signRequestHeaders('GET', key);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(new Error('R2 header timeout')), R2_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'GET',
          headers,
          signal: ac.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok) {
        throw new Error(`R2 GET failed (${res.status}) for key ${key}`);
      }
      return res;
    },

    async deleteObject(key: string): Promise<boolean> {
      const { url, headers } = signRequestHeaders('DELETE', key);
      const res = await fetch(url, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(R2_TIMEOUT_MS),
      });
      if (res.status === 404) return false;
      if (!res.ok) {
        throw new Error(`R2 DELETE failed (${res.status}) for key ${key}`);
      }
      return true;
    },
  };
}
