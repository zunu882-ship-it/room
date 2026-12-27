import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { formatTimecode } from '../utils/subtitles.ts';

export interface YouTubeSyncedPlayerHandle {
  play: () => void;
  pause: () => void;
  seekToOffset: (offsetSec: number) => void;
}

interface YouTubeSyncedPlayerProps {
  videoId: string;
  title: string;
  startSec: number;
  endSec: number;
  onTimeUpdate: (offsetSec: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onReadyStateChange?: (ready: boolean) => void;
  autoPlay?: boolean;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

interface YTNamespace {
  Player: new (
    el: HTMLElement,
    options: {
      videoId: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (event: { data: number }) => void;
        onError?: () => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState: {
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('No window'));
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('YouTube API timed out'));
    }, 8000);

    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeout);
      if (typeof prevCallback === 'function') prevCallback();
      if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        reject(new Error('YouTube Player API unavailable'));
      }
    };

    const existingScript = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('Failed to load YouTube IFrame API'));
      };
      document.head.appendChild(tag);
    }
  });

  ytApiPromise.catch(() => {
    ytApiPromise = null;
  });

  return ytApiPromise;
}

export const YouTubeSyncedPlayer = forwardRef<YouTubeSyncedPlayerHandle, YouTubeSyncedPlayerProps>(
  function YouTubeSyncedPlayer(
    { videoId, title, startSec, endSec, onTimeUpdate, onPlayingChange, onReadyStateChange, autoPlay },
    ref
  ) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const readyRef = useRef(false);
    const [apiFailed, setApiFailed] = useState(false);

    const boundsRef = useRef({ startSec, endSec });
    boundsRef.current = { startSec, endSec };

    const autoPlayRef = useRef(Boolean(autoPlay));
    autoPlayRef.current = Boolean(autoPlay);

    const callbacksRef = useRef({ onTimeUpdate, onPlayingChange, onReadyStateChange });
    callbacksRef.current = { onTimeUpdate, onPlayingChange, onReadyStateChange };

    useImperativeHandle(ref, () => ({
      play: () => {
        if (!readyRef.current || !playerRef.current) return;
        try {
          const cur = playerRef.current.getCurrentTime();
          if (cur >= boundsRef.current.endSec - 0.3 || cur < boundsRef.current.startSec - 0.5) {
            playerRef.current.seekTo(boundsRef.current.startSec, true);
          }
          playerRef.current.playVideo();
        } catch {
          // ignore player error
        }
      },
      pause: () => {
        if (!readyRef.current || !playerRef.current) return;
        try {
          playerRef.current.pauseVideo();
        } catch {
          // ignore
        }
      },
      seekToOffset: (offsetSec: number) => {
        if (!readyRef.current || !playerRef.current) return;
        try {
          const { startSec: s, endSec: e } = boundsRef.current;
          const target = Math.min(e, Math.max(s, s + offsetSec));
          playerRef.current.seekTo(target, true);
        } catch {
          // ignore
        }
      },
    }));

    useEffect(() => {
      let cancelled = false;
      let pollId: number | null = null;
      readyRef.current = false;
      setApiFailed(false);
      callbacksRef.current.onReadyStateChange?.(false);

      const container = hostRef.current;
      if (!container) return;
      container.innerHTML = '';
      const mountNode = document.createElement('div');
      mountNode.style.width = '100%';
      mountNode.style.height = '100%';
      container.appendChild(mountNode);

      loadYouTubeIframeApi()
        .then((YT) => {
          if (cancelled || !hostRef.current) return;

          const player = new YT.Player(mountNode, {
            videoId,
            playerVars: {
              start: Math.floor(startSec),
              end: Math.ceil(endSec),
              rel: 0,
              modestbranding: 1,
              playsinline: 1,
              controls: 1,
              fs: 0,
              origin: window.location.origin,
            },
            events: {
              onReady: () => {
                if (cancelled) return;
                readyRef.current = true;
                callbacksRef.current.onReadyStateChange?.(true);
                if (autoPlayRef.current) {
                  try {
                    player.playVideo();
                  } catch {
                    // ignore autoplay block
                  }
                }
              },
              onStateChange: (ev) => {
                if (cancelled) return;
                const playing = ev.data === YT.PlayerState.PLAYING;
                callbacksRef.current.onPlayingChange(playing);
                if (ev.data === YT.PlayerState.ENDED) {
                  callbacksRef.current.onPlayingChange(false);
                }
              },
              onError: () => {
                if (cancelled) return;
                setApiFailed(true);
                callbacksRef.current.onReadyStateChange?.(false);
              },
            },
          });

          playerRef.current = player;

          pollId = window.setInterval(() => {
            if (cancelled || !readyRef.current || !playerRef.current) return;
            try {
              const state = playerRef.current.getPlayerState();
              if (state === YT.PlayerState.PLAYING) {
                const absTime = playerRef.current.getCurrentTime();
                const { startSec: s, endSec: e } = boundsRef.current;
                const offset = Math.max(0, Math.min(e - s, absTime - s));
                callbacksRef.current.onTimeUpdate(offset);
                if (absTime >= e) {
                  playerRef.current.pauseVideo();
                  callbacksRef.current.onPlayingChange(false);
                  callbacksRef.current.onTimeUpdate(0);
                }
              }
            } catch {
              // ignore transient read errors
            }
          }, 80);
        })
        .catch(() => {
          if (!cancelled) {
            setApiFailed(true);
            callbacksRef.current.onReadyStateChange?.(false);
          }
        });

      return () => {
        cancelled = true;
        if (pollId !== null) clearInterval(pollId);
        readyRef.current = false;
        callbacksRef.current.onReadyStateChange?.(false);
        try {
          playerRef.current?.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
      };
    }, [videoId, startSec, endSec]);

    if (apiFailed) {
      return (
        <div className="relative h-full w-full bg-black">
          <iframe
            title={title}
            src={`https://www.youtube.com/embed/${videoId}?start=${Math.floor(startSec)}&end=${Math.ceil(endSec)}&rel=0&modestbranding=1&playsinline=1`}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
          <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/75 px-2 py-0.5 font-mono text-[9px] text-white/80">
            {formatTimecode(startSec)}–{formatTimecode(endSec)}
          </div>
        </div>
      );
    }

    return <div ref={hostRef} className="h-full w-full bg-black" />;
  }
);
