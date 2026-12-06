import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getConfig } from './config.js';

let s3ClientInstance: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    const cfg = getConfig();
    s3ClientInstance = new S3Client({
      endpoint: cfg.S3_ENDPOINT,
      region: cfg.YDB_REGION,
      credentials: {
        accessKeyId: cfg.YC_ACCESS_KEY_ID,
        secretAccessKey: cfg.YC_SECRET_ACCESS_KEY,
      },
      forcePathStyle: true,
    });
  }
  return s3ClientInstance;
}

export async function createPresignedUploadUrl(options: {
  bucket: string;
  key: string;
  contentType: string;
  contentLength?: number;
  expiresInSeconds?: number;
  cacheControl?: string;
}): Promise<string> {
  const client = getS3Client();
  const hasContentLength =
    typeof options.contentLength === 'number' &&
    Number.isFinite(options.contentLength) &&
    options.contentLength > 0;
  const command = new PutObjectCommand({
    Bucket: options.bucket,
    Key: options.key,
    ContentType: options.contentType,
    ...(hasContentLength ? { ContentLength: options.contentLength } : {}),
    ...(options.cacheControl ? { CacheControl: options.cacheControl } : {}),
  });

  const signableHeaders = new Set<string>(['content-type']);
  if (hasContentLength) {
    signableHeaders.add('content-length');
  }
  if (options.cacheControl) {
    signableHeaders.add('cache-control');
  }

  return await getSignedUrl(client, command, {
    expiresIn: options.expiresInSeconds || 300,
    signableHeaders,
  });
}

function inferContentTypeFromName(name?: string): string | undefined {
  const lower = String(name || '').split('?')[0].trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return undefined;
}

export async function createPresignedDownloadUrl(options: {
  bucket: string;
  key: string;
  originalFilename?: string;
  disposition?: 'inline' | 'attachment';
  contentType?: string;
  expiresInSeconds?: number;
}): Promise<string> {
  const client = getS3Client();
  const mode = options.disposition === 'inline' ? 'inline' : 'attachment';
  const resolvedName = (options.originalFilename || options.key.split('/').pop() || 'document.pdf')
    .replace(/[\r\n"]/g, '_')
    .trim();
  const asciiFallback = resolvedName.replace(/[^\x20-\x7E]/g, '_') || 'document';
  const encodedName = encodeURIComponent(resolvedName);
  const responseContentType =
    options.contentType ||
    inferContentTypeFromName(options.originalFilename) ||
    inferContentTypeFromName(options.key);

  const command = new GetObjectCommand({
    Bucket: options.bucket,
    Key: options.key,
    ResponseContentDisposition: `${mode}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
    ...(responseContentType ? { ResponseContentType: responseContentType } : {}),
  });

  return await getSignedUrl(client, command, {
    expiresIn: options.expiresInSeconds || 900,
  });
}

export async function headS3Object(bucket: string, key: string): Promise<boolean> {
  const client = getS3Client();
  try {
    await client.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: key,
      })
    );
    return true;
  } catch {
    return false;
  }
}

export async function checkS3ObjectExists(
  bucket: string,
  key: string
): Promise<'exists' | 'not_found' | 'error'> {
  const client = getS3Client();
  try {
    await client.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: key,
      })
    );
    return 'exists';
  } catch (err: any) {
    const statusCode = err?.$metadata?.httpStatusCode;
    const code = err?.name || err?.Code || '';
    if (statusCode === 404 || code === 'NotFound' || code === 'NoSuchKey') {
      return 'not_found';
    }
    return 'error';
  }
}

export async function putS3JsonObject(bucket: string, key: string, payload: unknown): Promise<void> {
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: JSON.stringify(payload),
      ContentType: 'application/json; charset=utf-8',
    })
  );
}

export async function deleteS3Object(bucket: string, key: string): Promise<void> {
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );
}

export async function deleteS3ObjectsByPrefix(bucket: string, prefix: string): Promise<number> {
  const client = getS3Client();
  let deletedCount = 0;
  let continuationToken: string | undefined = undefined;

  do {
    const listRes: any = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );

    if (listRes.Contents && listRes.Contents.length > 0) {
      const objectsToDelete = listRes.Contents.map((obj: any) => ({ Key: obj.Key! }));
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: objectsToDelete,
            Quiet: true,
          },
        })
      );
      deletedCount += objectsToDelete.length;
    }

    continuationToken = listRes.NextContinuationToken;
  } while (continuationToken);

  return deletedCount;
}
