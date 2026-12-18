import { useRef, useState } from 'react';
import { api } from '../api.js';
import type { PersonDto } from '../api.js';
import PhotoCropModal from './PhotoCropModal.js';

interface PersonPhotoSlotProps {
  /** null 表示人物尚未保存（新增表单里只占位，不能上传） */
  person: PersonDto | null;
  /** 只有人物详情页允许上传/移除；表单里只展示当前照片位 */
  editable?: boolean;
  onChanged?: () => Promise<void> | void;
  size?: number;
}

const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** 个人信息里的照片位：未设置时显示占位，点击上传后进取景框裁剪 */
export default function PersonPhotoSlot({
  person,
  editable = false,
  onChanged,
  size = 72,
}: PersonPhotoSlotProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const onPick = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(f.type)) {
      setErr('仅支持 JPG / PNG / WebP 图片');
      return;
    }
    if (f.size > MAX_FILE_BYTES) {
      setErr('图片不能超过 10MB');
      return;
    }
    setErr(null);
    setConfirmRemove(false);
    setCropFile(f);
  };

  const remove = async (): Promise<void> => {
    if (!person) return;
    setBusy(true);
    setErr(null);
    try {
      await api.deletePersonPhoto(person.id);
      setConfirmRemove(false);
      await onChanged?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '移除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      <div
        className="relative flex items-center justify-center overflow-hidden rounded-full bg-slate-100 ring-1 ring-slate-200"
        style={{ width: size, height: size }}
      >
        {person?.photoUrl ? (
          <img
            key={person.photoUrl}
            src={person.photoUrl}
            alt={person.name}
            className="h-full w-full object-cover"
          />
        ) : (
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            className="h-1/2 w-1/2 text-slate-400"
            aria-hidden="true"
          >
            <circle cx="12" cy="8.5" r="3.6" />
            <path d="M4.8 20c.8-3.6 3.7-5.6 7.2-5.6s6.4 2 7.2 5.6" strokeLinecap="round" />
          </svg>
        )}
      </div>

      {editable && person ? (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={onPick}
          />
          <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-[11px]">
            <button
              type="button"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
              className="text-blue-600 hover:text-blue-700 disabled:opacity-50"
            >
              {person.photoUrl ? '更换照片' : '上传照片'}
            </button>
            {person.photoUrl && !confirmRemove && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
                className="text-slate-400 hover:text-red-600 disabled:opacity-50"
              >
                移除
              </button>
            )}
            {person.photoUrl && confirmRemove && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove()}
                  className="font-medium text-red-600 disabled:opacity-50"
                >
                  {busy ? '移除中…' : '确认移除'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmRemove(false)}
                  className="text-slate-400"
                >
                  取消
                </button>
              </>
            )}
          </div>
        </>
      ) : (
        <span className="text-[10px] text-slate-400">
          {person ? '在详情里更换' : '保存后可上传'}
        </span>
      )}

      {err && <p className="max-w-[130px] text-center text-[10px] text-red-600">{err}</p>}

      {cropFile && person && (
        <PhotoCropModal
          file={cropFile}
          onCancel={() => setCropFile(null)}
          onConfirm={async (dataUrl) => {
            await api.uploadPersonPhoto(person.id, dataUrl);
            setCropFile(null);
            await onChanged?.();
          }}
        />
      )}
    </div>
  );
}