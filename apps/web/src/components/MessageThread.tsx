import { useEffect, useRef, useState } from 'react';
import { api, ApiRequestError } from '../api.js';
import type { MessageDto } from '../api.js';

interface MessageThreadProps {
  candidateId: string;
  /** 双方姓名，用于标题 */
  title: string;
  onClose: () => void;
}

/**
 * 站内私信：针对一条候选，双方 owner 与系统三方对话。
 * 用于沟通「A 树说他父亲是某某，B 树说是他弟」这类不一致的数据。
 */
export default function MessageThread({ candidateId, title, onClose }: MessageThreadProps) {
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const load = async (): Promise<void> => {
    try {
      const list = await api.listMessages(candidateId);
      setMessages(list);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : '加载消息失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length]);

  const send = async (): Promise<void> => {
    const body = draft.trim();
    if (body.length === 0 || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.postMessage(candidateId, body);
      setDraft('');
      await load();
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-stretch justify-end bg-black/20">
      <div className="flex h-full w-full max-w-md flex-col bg-white shadow-xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-slate-800">私信沟通</div>
            <div className="truncate text-[11px] text-slate-500">{title}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
          >
            关闭
          </button>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
          {loading && <p className="text-center text-xs text-slate-400">加载中…</p>}
          {!loading && messages.length === 0 && (
            <p className="text-center text-xs text-slate-400">
              还没有消息。用这里跟对方核对：谁是父辈、谁是配偶、哪些数据可信。
            </p>
          )}
          {messages.map((m) => {
            if (m.isSystem) {
              return (
                <div
                  key={m.id}
                  className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2"
                >
                  <div className="mb-0.5 text-[10px] font-medium text-slate-400">系统</div>
                  <div className="whitespace-pre-wrap text-[11px] leading-relaxed text-slate-600">
                    {m.body}
                  </div>
                </div>
              );
            }
            return (
              <div
                key={m.id}
                className={`flex ${m.isMine ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-lg px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap ${
                    m.isMine
                      ? 'bg-blue-600 text-white'
                      : 'border border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  {m.body}
                  <div
                    className={`mt-1 text-[9px] ${m.isMine ? 'text-blue-100' : 'text-slate-400'}`}
                  >
                    {(m.createdAt ?? '').replace('T', ' ').slice(5, 16)}
                  </div>
                </div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </div>

        {error && <p className="px-4 pb-1 text-xs text-red-600">{error}</p>}

        <div className="border-t border-slate-200 px-3 py-2">
          <div className="flex items-end gap-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={2}
              maxLength={1000}
              placeholder="说明你这边的情况，或询问对方（Enter 发送）"
              className="min-h-[44px] flex-1 resize-none rounded border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-blue-400"
            />
            <button
              type="button"
              disabled={sending || draft.trim().length === 0}
              onClick={() => void send()}
              className="rounded bg-blue-600 px-3 py-1.5 text-xs text-white disabled:opacity-40"
            >
              发送
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
