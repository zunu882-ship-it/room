import { computeTrimUploadWindow, DEFAULT_TRIM_BUFFER_SEC } from './exportHelpers.ts';

export interface TrimmedVideoResult {
  file: File;
  sourceOffsetSec: number;
  durationSec: number;
  width: number;
  height: number;
}

type CapturableVideo = HTMLVideoElement & {
  captureStream?: () => MediaStream;
  mozCaptureStream?: () => MediaStream;
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

function waitForFirstDecodedFrame(video: CapturableVideo, timeoutMs = 2000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let rvfcId = 0;
    let rafId = 0;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (rvfcId && video.cancelVideoFrameCallback) {
        try {
          video.cancelVideoFrameCallback(rvfcId);
        } catch {
          // ignore
        }
      }
      if (rafId) cancelAnimationFrame(rafId);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    if (typeof video.requestVideoFrameCallback === 'function') {
      rvfcId = video.requestVideoFrameCallback(finish);
    } else {
      rafId = requestAnimationFrame(() => {
        rafId = requestAnimationFrame(finish);
      });
    }
  });
}

function pickSupportedRecorderMime(): { mimeType: string; ext: string } {
  if (typeof MediaRecorder === 'undefined') {
    return { mimeType: 'video/webm', ext: '.webm' };
  }
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: '.mp4' },
    { mimeType: 'video/mp4', ext: '.mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', ext: '.webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: '.webm' },
    { mimeType: 'video/webm', ext: '.webm' },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) {
        return c;
      }
    } catch {
      // ignore unsupported query
    }
  }
  return { mimeType: '', ext: '.webm' };
}

function waitForEvent(target: EventTarget, eventName: string, timeoutMs = 10000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for video ${eventName}.`));
    }, timeoutMs);
    const onDone = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Could not decode the selected video segment in this browser.'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(eventName, onDone);
      target.removeEventListener('error', onError);
    };
    target.addEventListener(eventName, onDone, { once: true });
    target.addEventListener('error', onError, { once: true });
  });
}

/**
 * Cuts a compact video+audio segment around the selected clip window inside the browser
 * so huge 1080p live streams can be uploaded quickly without hitting proxy body limits.
 */
export async function trimVideoSegmentInBrowser(
  sourceFile: File,
  clipStartSec: number,
  clipEndSec: number,
  sourceDurationSec: number,
  bufferSec = DEFAULT_TRIM_BUFFER_SEC,
  onProgress?: (percent: number, label: string) => void
): Promise<TrimmedVideoResult> {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('In-browser trimming is not supported here. Upload the MP4 directly using chunked upload.');
  }

  const win = computeTrimUploadWindow(clipStartSec, clipEndSec, sourceDurationSec, bufferSec);
  const tempUrl = URL.createObjectURL(sourceFile);
  const video = document.createElement('video') as CapturableVideo;
  video.src = tempUrl;
  video.preload = 'auto';
  video.playsInline = true;
  video.muted = false;
  video.volume = 0.01; // keep audio track active reliably across Chromium builds without blasting speakers

  // Must stay in DOM briefly in some browsers so captureStream emits frames reliably
  video.style.position = 'fixed';
  video.style.left = '-9999px';
  video.style.top = '0';
  video.style.width = '2px';
  video.style.height = '2px';
  video.style.opacity = '0';
  document.body.appendChild(video);

  let stream: MediaStream | null = null;
  let rafId = 0;

  try {
    onProgress?.(5, 'Preparing clip window...');
    await waitForEvent(video, 'loadedmetadata', 12000);

    const actualDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : sourceDurationSec;
    const finalWin = computeTrimUploadWindow(clipStartSec, clipEndSec, actualDur, bufferSec);

    if (finalWin.startSec > 0.05) {
      video.currentTime = finalWin.startSec;
      await waitForEvent(video, 'seeked', 10000);
    }

    const captureFn = video.captureStream || video.mozCaptureStream;
    if (!captureFn) {
      throw new Error('Your browser does not support video stream capture for trimming. Use chunked upload instead.');
    }

    stream = captureFn.call(video);
    const { mimeType, ext } = pickSupportedRecorderMime();
    const recorderOptions: MediaRecorderOptions = {
      videoBitsPerSecond: 2_000_000, // ~2.0 Mbps keeps 45s clip compact (~12 MB) while preserving chart/text clarity
      audioBitsPerSecond: 128_000,
    };
    if (mimeType) recorderOptions.mimeType = mimeType;

    const recorder = new MediaRecorder(stream, recorderOptions);
    const chunks: Blob[] = [];

    const stoppedPromise = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onerror = () => reject(new Error('Browser recorder failed while trimming the segment.'));
      recorder.onstop = () => {
        const finalType = mimeType || (ext === '.mp4' ? 'video/mp4' : 'video/webm');
        resolve(new Blob(chunks, { type: finalType }));
      };
    });

    await video.play();
    await waitForFirstDecodedFrame(video);

    const actualStartSec = Number(Math.max(0, video.currentTime).toFixed(3));
    const targetEndSec = Math.min(actualDur, Math.max(actualStartSec + 0.5, finalWin.endSec));
    const plannedDurSec = Math.max(0.5, targetEndSec - actualStartSec);

    recorder.start(500);

    await new Promise<void>((resolve) => {
      const checkLoop = () => {
        const elapsed = Math.max(0, video.currentTime - actualStartSec);
        const pct = Math.min(98, Math.round((elapsed / plannedDurSec) * 90) + 6);
        onProgress?.(pct, `Trimming clip window (${Math.round(elapsed)}s / ${Math.round(plannedDurSec)}s)...`);
        if (video.currentTime >= targetEndSec - 0.08 || video.ended) {
          resolve();
          return;
        }
        rafId = requestAnimationFrame(checkLoop);
      };
      rafId = requestAnimationFrame(checkLoop);
    });

    const actualEndSec = Number(
      Math.min(actualDur, Math.max(actualStartSec + 0.5, video.currentTime || targetEndSec)).toFixed(3)
    );
    const actualDurationSec = Number(Math.max(0.5, actualEndSec - actualStartSec).toFixed(3));

    video.pause();
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }

    onProgress?.(99, 'Packaging trimmed segment...');
    const blob = await stoppedPromise;
    if (blob.size === 0) {
      throw new Error('Trimmed segment was empty. Try uploading the MP4 directly using chunked upload.');
    }

    const baseName = sourceFile.name.replace(/\.[^.]+$/, '') || 'clip';
    const trimmedName = `${baseName}_trim_${Math.round(actualStartSec)}s_${Math.round(actualEndSec)}s${ext}`;
    const trimmedFile = new File([blob], trimmedName, { type: blob.type });

    onProgress?.(100, 'Segment ready');
    return {
      file: trimmedFile,
      sourceOffsetSec: actualStartSec,
      durationSec: actualDurationSec,
      width: video.videoWidth || 0,
      height: video.videoHeight || 0,
    };
  } finally {
    cancelAnimationFrame(rafId);
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    video.pause();
    video.removeAttribute('src');
    video.load();
    if (video.parentNode) video.parentNode.removeChild(video);
    URL.revokeObjectURL(tempUrl);
  }
}
