import type { ServerUploadLimits, UploadedSourceKind } from '../types.ts';
import {
  computeChunkPlan,
  DEFAULT_CHUNK_SIZE_BYTES,
  formatUploadLimitError,
  formatUploadProgressBytes,
  MAX_UPLOAD_BYTES,
  MIN_CHUNK_SIZE_BYTES,
  PROXY_SINGLE_REQUEST_LIMIT_BYTES,
} from './exportHelpers.ts';

export interface UploadScopeMetadata {
  sourceKind?: UploadedSourceKind;
  scopedClipIds?: string[];
  sourceOffsetSec?: number;
  sourceId?: string;
  expectedClipIds?: string[];
}

export interface UploadedServerVideoInfo {
  token: string;
  durationSec: number;
  width: number;
  height: number;
  hasAudio: boolean;
  sourceKind?: UploadedSourceKind;
  scopedClipIds?: string[];
  sourceOffsetSec?: number;
  sourceId?: string;
  cachedOnServer?: boolean;
  exportedClipIds?: string[];
}

export class HttpExportError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpExportError';
    this.status = status;
  }
}

export const DEFAULT_SERVER_LIMITS: ServerUploadLimits = {
  ffmpegAvailable: true,
  maxUploadBytes: MAX_UPLOAD_BYTES,
  proxySingleRequestLimitBytes: PROXY_SINGLE_REQUEST_LIMIT_BYTES,
  chunkSizeBytes: DEFAULT_CHUNK_SIZE_BYTES,
  chunkedUploadSupported: true,
  sourceCacheTtlMs: 2 * 60 * 60 * 1000,
};

export async function computeFileFingerprintSourceId(file: File): Promise<string> {
  const sampleBytes = 64 * 1024;
  const size = Math.max(0, file.size);
  const slices: ArrayBuffer[] = [];

  try {
    const headEnd = Math.min(size, sampleBytes);
    if (headEnd > 0) {
      slices.push(await file.slice(0, headEnd).arrayBuffer());
    }
    if (size > sampleBytes * 2) {
      const midStart = Math.max(0, Math.floor(size / 2 - sampleBytes / 2));
      slices.push(await file.slice(midStart, Math.min(size, midStart + sampleBytes)).arrayBuffer());
    }
    if (size > sampleBytes) {
      const tailStart = Math.max(0, size - sampleBytes);
      slices.push(await file.slice(tailStart, size).arrayBuffer());
    }
  } catch {
    // Fall back to metadata-only hash if slice read fails
  }

  const metaEncoder = new TextEncoder().encode(`${file.name}|${size}|${file.lastModified}`);
  const totalLen = metaEncoder.byteLength + slices.reduce((acc, s) => acc + s.byteLength, 0);
  const combined = new Uint8Array(totalLen);
  combined.set(metaEncoder, 0);
  let offset = metaEncoder.byteLength;
  for (const s of slices) {
    combined.set(new Uint8Array(s), offset);
    offset += s.byteLength;
  }

  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', combined);
      const hex = Array.from(new Uint8Array(digest))
        .slice(0, 16)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      return `src_${hex}`;
    } catch {
      // fall through to deterministic FNV-1a fallback
    }
  }

  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < combined.length; i++) {
    h1 ^= combined[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= combined[combined.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return `src_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}_${size.toString(16)}`;
}

export async function checkServerSourceCache(params: {
  sourceId: string;
  fileSize?: number;
  expectedClipIds?: string[];
}): Promise<{ cached: boolean; info?: UploadedServerVideoInfo }> {
  try {
    const resp = await fetch('/api/source-cache/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      cache: 'no-store',
    });
    if (!resp.ok) return { cached: false };
    const data = (await resp.json().catch(() => ({}))) as {
      cached?: boolean;
      sourceId?: string;
      token?: string;
      durationSec?: number;
      width?: number;
      height?: number;
      hasAudio?: boolean;
      exportedClipIds?: string[];
    };
    if (!data.cached || !data.token) {
      return { cached: false };
    }
    return {
      cached: true,
      info: {
        token: data.token,
        durationSec: Number(data.durationSec) || 0,
        width: Number(data.width) || 0,
        height: Number(data.height) || 0,
        hasAudio: Boolean(data.hasAudio),
        sourceId: data.sourceId || params.sourceId,
        cachedOnServer: true,
        exportedClipIds: Array.isArray(data.exportedClipIds) ? data.exportedClipIds : [],
      },
    };
  } catch {
    return { cached: false };
  }
}

export async function deleteServerSourceCache(sourceId: string): Promise<boolean> {
  try {
    const resp = await fetch(`/api/source-cache/${encodeURIComponent(sourceId)}`, {
      method: 'DELETE',
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function fetchServerUploadLimits(): Promise<ServerUploadLimits> {
  try {
    const resp = await fetch('/api/export-status', { cache: 'no-store' });
    if (!resp.ok) return DEFAULT_SERVER_LIMITS;
    const data = (await resp.json()) as Partial<ServerUploadLimits>;
    return {
      ffmpegAvailable: Boolean(data.ffmpegAvailable ?? true),
      geminiConfigured: Boolean(data.geminiConfigured),
      sourceCacheCount: typeof data.sourceCacheCount === 'number' ? data.sourceCacheCount : 0,
      sourceCacheBytes: typeof data.sourceCacheBytes === 'number' ? data.sourceCacheBytes : 0,
      maxUploadBytes:
        typeof data.maxUploadBytes === 'number' && data.maxUploadBytes > 0
          ? data.maxUploadBytes
          : MAX_UPLOAD_BYTES,
      proxySingleRequestLimitBytes:
        typeof data.proxySingleRequestLimitBytes === 'number' && data.proxySingleRequestLimitBytes > 0
          ? data.proxySingleRequestLimitBytes
          : PROXY_SINGLE_REQUEST_LIMIT_BYTES,
      chunkSizeBytes:
        typeof data.chunkSizeBytes === 'number' && data.chunkSizeBytes >= MIN_CHUNK_SIZE_BYTES
          ? data.chunkSizeBytes
          : DEFAULT_CHUNK_SIZE_BYTES,
      chunkedUploadSupported: data.chunkedUploadSupported !== false,
      sourceCacheTtlMs:
        typeof data.sourceCacheTtlMs === 'number' && data.sourceCacheTtlMs > 0
          ? data.sourceCacheTtlMs
          : 2 * 60 * 60 * 1000,
    };
  } catch {
    return DEFAULT_SERVER_LIMITS;
  }
}

function sendSingleRequestUpload(
  file: File,
  limits: ServerUploadLimits,
  onProgress?: (percent: number, label?: string) => void,
  scopeMeta?: UploadScopeMetadata,
  signal?: AbortSignal
): Promise<UploadedServerVideoInfo> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload cancelled', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload-video', true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    if (scopeMeta?.sourceKind) {
      xhr.setRequestHeader('X-Source-Kind', scopeMeta.sourceKind);
    }
    if (scopeMeta?.scopedClipIds && scopeMeta.scopedClipIds.length > 0) {
      xhr.setRequestHeader('X-Scoped-Clip-Ids', scopeMeta.scopedClipIds.join(','));
    }
    if (typeof scopeMeta?.sourceOffsetSec === 'number' && Number.isFinite(scopeMeta.sourceOffsetSec)) {
      xhr.setRequestHeader('X-Source-Offset-Sec', String(scopeMeta.sourceOffsetSec));
    }
    if (scopeMeta?.sourceId) {
      xhr.setRequestHeader('X-Source-Id', scopeMeta.sourceId);
    }
    if (scopeMeta?.expectedClipIds && scopeMeta.expectedClipIds.length > 0) {
      xhr.setRequestHeader('X-Expected-Clip-Ids', scopeMeta.expectedClipIds.join(','));
    }
    xhr.timeout = 180000;

    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        // ignore
      }
      reject(new DOMException('Upload cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0 && onProgress) {
        const pct = Math.min(99, Math.round((event.loaded / event.total) * 100));
        onProgress(pct, `Uploading ${formatUploadProgressBytes(event.loaded, event.total)} (${pct}%)`);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      let data: Partial<UploadedServerVideoInfo> & { error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        // Proxy HTML 413 responses are handled via formatUploadLimitError below.
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.token) {
        onProgress?.(100, 'Upload complete');
        resolve({
          token: data.token,
          durationSec: Number(data.durationSec) || 0,
          width: Number(data.width) || 0,
          height: Number(data.height) || 0,
          hasAudio: Boolean(data.hasAudio),
          sourceId: data.sourceId || scopeMeta?.sourceId,
          cachedOnServer: Boolean(data.cachedOnServer),
          exportedClipIds: Array.isArray(data.exportedClipIds) ? data.exportedClipIds : [],
        });
        return;
      }
      reject(
        new HttpExportError(
          xhr.status || 500,
          formatUploadLimitError({
            status: xhr.status || 500,
            fileSizeBytes: file.size,
            maxUploadBytes: limits.maxUploadBytes,
            proxyLimitBytes: limits.proxySingleRequestLimitBytes,
            serverMessage: data.error,
          })
        )
      );
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new HttpExportError(0, 'Network error while uploading video. Check your connection and retry.'));
    };
    xhr.ontimeout = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new HttpExportError(408, 'Video upload timed out. Try trimming to a shorter clip segment.'));
    };

    xhr.send(file);
  });
}

function sendBinaryChunk(
  blob: Blob,
  uploadId: string,
  chunkIndex: number,
  onChunkProgress: (loadedBytes: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload cancelled', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload-video/chunk', true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Upload-Id', uploadId);
    xhr.setRequestHeader('X-Chunk-Index', String(chunkIndex));
    xhr.timeout = 120000;

    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        // ignore
      }
      reject(new DOMException('Upload cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onChunkProgress(event.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        onChunkProgress(blob.size);
        resolve();
        return;
      }
      let data: { error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        // leave empty for HTML 413 responses
      }
      reject(
        new HttpExportError(
          xhr.status || 500,
          data.error || `Chunk ${chunkIndex + 1} failed (HTTP ${xhr.status || 500}).`
        )
      );
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new HttpExportError(0, 'Network error while uploading video chunk.'));
    };
    xhr.ontimeout = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new HttpExportError(408, 'Video chunk upload timed out.'));
    };
    xhr.send(blob);
  });
}

async function uploadVideoChunked(
  file: File,
  limits: ServerUploadLimits,
  preferredChunkSize: number,
  onProgress?: (percent: number, label?: string) => void,
  scopeMeta?: UploadScopeMetadata,
  signal?: AbortSignal
): Promise<UploadedServerVideoInfo> {
  const plan = computeChunkPlan(file.size, preferredChunkSize);
  let uploadId = '';

  const abortSession = () => {
    if (!uploadId) return;
    fetch(`/api/upload-video/session/${uploadId}`, { method: 'DELETE' }).catch(() => {});
    uploadId = '';
  };

  try {
    const initResp = await fetch('/api/upload-video/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        fileSize: file.size,
        chunkSize: plan.chunkSize,
        totalChunks: plan.totalChunks,
        sourceKind: scopeMeta?.sourceKind || 'full',
        scopedClipIds: scopeMeta?.scopedClipIds || [],
        sourceOffsetSec: scopeMeta?.sourceOffsetSec || 0,
        sourceId: scopeMeta?.sourceId,
        expectedClipIds: scopeMeta?.expectedClipIds || [],
      }),
      signal,
    });
    const initData = (await initResp.json().catch(() => ({}))) as {
      uploadId?: string;
      chunkSize?: number;
      error?: string;
    };
    if (!initResp.ok || !initData.uploadId) {
      throw new HttpExportError(
        initResp.status || 500,
        formatUploadLimitError({
          status: initResp.status || 500,
          fileSizeBytes: file.size,
          maxUploadBytes: limits.maxUploadBytes,
          proxyLimitBytes: limits.proxySingleRequestLimitBytes,
          serverMessage: initData.error,
        })
      );
    }

    uploadId = initData.uploadId;
    const activeChunkSize = initData.chunkSize || plan.chunkSize;
    let uploadedBefore = 0;

    for (let i = 0; i < plan.totalChunks; i++) {
      const start = i * activeChunkSize;
      const end = Math.min(file.size, start + activeChunkSize);
      const chunkBlob = file.slice(start, end);

      await sendBinaryChunk(
        chunkBlob,
        uploadId,
        i,
        (loadedInChunk) => {
          if (!onProgress) return;
          const totalSent = Math.min(file.size, uploadedBefore + loadedInChunk);
          const pct = Math.min(99, Math.round((totalSent / file.size) * 100));
          onProgress(
            pct,
            `Chunk ${i + 1}/${plan.totalChunks} · ${formatUploadProgressBytes(totalSent, file.size)} (${pct}%)`
          );
        },
        signal
      );

      uploadedBefore = end;
    }

    onProgress?.(99, 'Verifying video track...');
    const completeResp = await fetch('/api/upload-video/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
      signal,
    });
    const completeData = (await completeResp.json().catch(() => ({}))) as Partial<UploadedServerVideoInfo> & {
      error?: string;
    };
    if (!completeResp.ok || !completeData.token) {
      throw new HttpExportError(
        completeResp.status || 500,
        completeData.error || `Could not finalize uploaded video (HTTP ${completeResp.status || 500}).`
      );
    }

    uploadId = '';
    onProgress?.(100, 'Upload complete');
    return {
      token: completeData.token,
      durationSec: Number(completeData.durationSec) || 0,
      width: Number(completeData.width) || 0,
      height: Number(completeData.height) || 0,
      hasAudio: Boolean(completeData.hasAudio),
      sourceId: completeData.sourceId || scopeMeta?.sourceId,
      cachedOnServer: Boolean(completeData.cachedOnServer),
      exportedClipIds: Array.isArray(completeData.exportedClipIds) ? completeData.exportedClipIds : [],
    };
  } catch (err) {
    abortSession();
    throw err;
  }
}

export async function uploadVideoWithProgress(
  file: File,
  onProgress?: (percent: number, label?: string) => void,
  limits: ServerUploadLimits = DEFAULT_SERVER_LIMITS,
  scopeMeta?: UploadScopeMetadata,
  signal?: AbortSignal
): Promise<UploadedServerVideoInfo> {
  if (file.size <= 0) {
    throw new HttpExportError(400, 'Selected video file is empty.');
  }
  if (file.size > limits.maxUploadBytes) {
    throw new HttpExportError(
      413,
      formatUploadLimitError({
        status: 413,
        fileSizeBytes: file.size,
        maxUploadBytes: limits.maxUploadBytes,
        proxyLimitBytes: limits.proxySingleRequestLimitBytes,
      })
    );
  }

  const useChunkedFirst =
    limits.chunkedUploadSupported && file.size > limits.proxySingleRequestLimitBytes;

  if (!useChunkedFirst) {
    try {
      return await sendSingleRequestUpload(file, limits, onProgress, scopeMeta, signal);
    } catch (err) {
      if (err instanceof HttpExportError && err.status === 413 && limits.chunkedUploadSupported) {
        onProgress?.(0, 'Switching to chunked upload...');
        return await tryChunkedWithAdaptiveShrink(file, limits, onProgress, scopeMeta, signal);
      }
      throw err;
    }
  }

  return await tryChunkedWithAdaptiveShrink(file, limits, onProgress, scopeMeta, signal);
}

async function tryChunkedWithAdaptiveShrink(
  file: File,
  limits: ServerUploadLimits,
  onProgress?: (percent: number, label?: string) => void,
  scopeMeta?: UploadScopeMetadata,
  signal?: AbortSignal
): Promise<UploadedServerVideoInfo> {
  const INTERMEDIATE_CHUNK_BYTES = 8 * 1024 * 1024;
  const ladder = [limits.chunkSizeBytes, INTERMEDIATE_CHUNK_BYTES, MIN_CHUNK_SIZE_BYTES].filter(
    (size, idx, arr) => size >= MIN_CHUNK_SIZE_BYTES && (idx === 0 || size < arr[idx - 1])
  );

  let lastErr: unknown = null;
  for (let i = 0; i < ladder.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('Upload cancelled', 'AbortError');
    }
    const chunkBytes = ladder[i];
    try {
      return await uploadVideoChunked(file, limits, chunkBytes, onProgress, scopeMeta, signal);
    } catch (err) {
      lastErr = err;
      const canShrinkMore =
        err instanceof HttpExportError && err.status === 413 && i < ladder.length - 1;
      if (canShrinkMore) {
        const nextMb = Math.round(ladder[i + 1] / (1024 * 1024));
        onProgress?.(0, `Retrying with smaller ${nextMb} MB chunks...`);
        continue;
      }
      if (err instanceof HttpExportError && err.status === 413) {
        throw new HttpExportError(
          413,
          formatUploadLimitError({
            status: 413,
            fileSizeBytes: file.size,
            maxUploadBytes: limits.maxUploadBytes,
            proxyLimitBytes: chunkBytes,
          })
        );
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new HttpExportError(500, 'Chunked upload failed.');
}

export function extractFilenameFromContentDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utfMatch = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1].trim());
    } catch {
      // fall through
    }
  }
  const simpleMatch = header.match(/filename="([^"]+)"/i) || header.match(/filename=([^;]+)/i);
  if (simpleMatch?.[1]) {
    return simpleMatch[1].trim();
  }
  return fallback;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  // Delay removal and revoke so Chrome/Safari/iOS finish saving the stream reliably
  window.setTimeout(() => {
    if (link.parentNode) {
      link.parentNode.removeChild(link);
    }
    URL.revokeObjectURL(url);
  }, 15000);
}
