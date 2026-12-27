import { Bell, BellOff, CheckCircle2, ChevronDown, ChevronUp, Loader2, Trash2, Volume2, X, XCircle } from 'lucide-react';
import { useState } from 'react';
import type { RenderQueueItem } from '../types.ts';

interface RenderQueueDrawerProps {
  items: RenderQueueItem[];
  isRunning: boolean;
  notificationPermission: NotificationPermission | 'unsupported';
  onRequestNotifications: () => void;
  onTestChime: () => void;
  onCancelQueue: () => void;
  onClearDone: () => void;
  onRemoveItem: (id: string) => void;
}

export function RenderQueueDrawer({
  items,
  isRunning,
  notificationPermission,
  onRequestNotifications,
  onTestChime,
  onCancelQueue,
  onClearDone,
  onRemoveItem,
}: RenderQueueDrawerProps) {
  const [expanded, setExpanded] = useState(true);

  if (items.length === 0) return null;

  const doneCount = items.filter((i) => i.status === 'done').length;
  const queuedCount = items.filter((i) => i.status === 'queued').length;
  const failedCount = items.filter((i) => i.status === 'failed').length;
  const activeItem = items.find((i) => i.status === 'rendering');

  return (
    <div
      data-testid="render-queue-drawer"
      className="mb-4 shrink-0 rounded-xl border border-[#222730] bg-[#13161C] text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="inline-flex min-w-0 items-center gap-2 text-left font-medium text-[#F1F3F5] cursor-pointer"
        >
          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#FACC15]" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
          )}
          <span className="truncate">
            Render Queue ·{' '}
            <span className="font-mono tabular-nums text-[#FACC15]">
              {activeItem
                ? `Rendering #0${activeItem.clipIndex + 1} (${activeItem.phase || '...'})`
                : `${doneCount}/${items.length} done`}
            </span>
            {queuedCount > 0 && (
              <span className="ml-1.5 font-mono text-[10.5px] text-[#8B94A5] tabular-nums">
                · {queuedCount} queued
              </span>
            )}
            {failedCount > 0 && (
              <span className="ml-1.5 font-mono text-[10.5px] text-[#FCA5A5] tabular-nums">
                · {failedCount} failed
              </span>
            )}
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 text-[#8B94A5]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-[#8B94A5]" />
          )}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          {notificationPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={onRequestNotifications}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] font-medium transition-colors cursor-pointer ${
                notificationPermission === 'granted'
                  ? 'border-[#22C55E]/40 bg-[#22C55E]/10 text-[#86EFAC]'
                  : 'border-[#222730] bg-[#0B0D10] text-[#CBD5E1] hover:border-[#FACC15]/50 hover:text-[#FACC15]'
              }`}
            >
              {notificationPermission === 'granted' ? (
                <Bell className="h-3 w-3" />
              ) : (
                <BellOff className="h-3 w-3" />
              )}
              {notificationPermission === 'granted' ? 'Alerts ON' : 'Enable Alerts'}
            </button>
          )}
          <button
            type="button"
            onClick={onTestChime}
            title="Test completion chime"
            className="inline-flex items-center gap-1 rounded border border-[#222730] bg-[#0B0D10] px-2 py-1 text-[10.5px] text-[#8B94A5] hover:text-[#F1F3F5] cursor-pointer"
          >
            <Volume2 className="h-3 w-3" />
            Chime
          </button>
          {isRunning && (
            <button
              type="button"
              onClick={onCancelQueue}
              className="inline-flex items-center gap-1 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-2 py-1 text-[10.5px] font-medium text-[#FCA5A5] hover:bg-[#EF4444]/20 cursor-pointer"
            >
              <X className="h-3 w-3" />
              Cancel
            </button>
          )}
          {!isRunning && items.some((i) => i.status === 'done' || i.status === 'cancelled' || i.status === 'failed') && (
            <button
              type="button"
              onClick={onClearDone}
              className="inline-flex items-center gap-1 rounded border border-[#222730] bg-[#0B0D10] px-2 py-1 text-[10.5px] text-[#8B94A5] hover:text-[#F1F3F5] cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="max-h-[168px] space-y-1 overflow-y-auto border-t border-[#222730] px-3.5 py-2">
          {items.map((item) => (
            <div
              key={item.id}
              data-testid={`queue-item-${item.clipIndex + 1}`}
              className="rounded-md border border-[#222730] bg-[#0B0D10] px-2.5 py-1.5 text-[11px]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  {item.status === 'rendering' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#FACC15]" />
                  ) : item.status === 'done' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
                  ) : item.status === 'failed' || item.status === 'cancelled' ? (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-[#FCA5A5]" />
                  ) : (
                    <span className="h-2 w-2 shrink-0 rounded-full bg-[#6B7280]" />
                  )}
                  <span className="font-mono text-[10px] text-[#FACC15] tabular-nums shrink-0">
                    #0{item.clipIndex + 1}
                  </span>
                  <span className="truncate font-medium text-[#F1F3F5]">{item.clipTitle}</span>
                  <span className="rounded border border-[#222730] bg-[#13161C] px-1.5 py-[1px] font-mono text-[9.5px] text-[#8B94A5] shrink-0">
                    {item.profile === 'draft' ? '720p' : '1080p'}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className={`max-w-[190px] truncate font-mono text-[10px] tabular-nums ${
                      item.status === 'done'
                        ? 'text-[#86EFAC]'
                        : item.status === 'failed'
                          ? 'text-[#FCA5A5]'
                          : 'text-[#8B94A5]'
                    }`}
                  >
                    {item.status === 'failed' ? item.phase || 'Failed' : item.filename || item.phase}
                  </span>
                  {item.status !== 'rendering' && (
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.id)}
                      aria-label={`Remove queue item ${item.clipTitle}`}
                      className="text-[#6B7280] hover:text-[#FCA5A5] cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
              {item.error && (
                <div className="mt-1 pl-5 font-mono text-[10px] leading-snug text-[#FCA5A5] break-all">
                  {item.error}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
