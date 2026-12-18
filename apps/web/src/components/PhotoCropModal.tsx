import { useEffect, useRef, useState } from 'react';

interface PhotoCropModalProps {
  file: File;
  onCancel: () => void;
  /** 成功后由调用方关闭弹窗；抛错时弹窗内展示错误信息 */
  onConfirm: (dataUrl: string) => Promise<void>;
}

const OUTPUT_SIZE = 240;
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

/**
 * 头像取景框：正方形裁剪区，拖动照片选位置、滚轮/滑块/按钮放大缩小，
 * 确定后用 canvas 统一输出 240×240 JPEG（重绘后天然不带 EXIF/GPS）。
 */
export default function PhotoCropModal({ file, onCancel, onConfirm }: PhotoCropModalProps) {
  // 手机竖屏下也留出两侧边距；整个弹窗不滚动
  const [box] = useState(() => Math.min(320, Math.max(200, window.innerWidth - 88)));
  const [img, setImg] = useState<{ url: string; w: number; h: number } | null>(null);
  const imgElRef = useRef<HTMLImageElement | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  /** 取景框中心对应的原图像素坐标：缩放时保持这个点不变 */
  const [center, setCenter] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const dragRef = useRef<{ id: number; sx: number; sy: number; cx: number; cy: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoadErr(null);
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => {
      if (cancelled) return;
      if (im.naturalWidth < 1 || im.naturalHeight < 1) {
        setLoadErr('这张图片无法读取，请换一张 JPG / PNG / WebP');
        return;
      }
      imgElRef.current = im;
      setImg({ url, w: im.naturalWidth, h: im.naturalHeight });
      setCenter({ x: im.naturalWidth / 2, y: im.naturalHeight / 2 });
    };
    im.onerror = () => {
      if (!cancelled) setLoadErr('这张图片无法读取，请换一张 JPG / PNG / WebP');
    };
    im.src = url;
    return () => {
      // StrictMode 会立刻执行一次 cleanup 再重跑 effect：旧图的 onload/onerror 必须忽略
      cancelled = true;
      URL.revokeObjectURL(url);
    };
  }, [file]);

  const baseScale = img ? Math.max(box / img.w, box / img.h) : 1;
  const displayScale = baseScale * zoom;

  const clampCenter = (cx: number, cy: number, z: number): { x: number; y: number } => {
    if (!img) return { x: cx, y: cy };
    const scale = Math.max(box / img.w, box / img.h) * z;
    const half = box / (2 * scale);
    return {
      x: Math.min(img.w - half, Math.max(half, cx)),
      y: Math.min(img.h - half, Math.max(half, cy)),
    };
  };

  const zoomTo = (next: number): void => {
    if (!img) return;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    setZoom(z);
    setCenter((c) => clampCenter(c.x, c.y, z));
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!img) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cx: center.x, cy: center.y };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId || !img) return;
    const scale = Math.max(box / img.w, box / img.h) * zoom;
    setCenter(
      clampCenter(d.cx - (e.clientX - d.sx) / scale, d.cy - (e.clientY - d.sy) / scale, zoom),
    );
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.id === e.pointerId) dragRef.current = null;
  };

  const confirm = async (): Promise<void> => {
    const el = imgElRef.current;
    if (!img || !el) return;
    setBusy(true);
    setErr(null);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = OUTPUT_SIZE;
      canvas.height = OUTPUT_SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('当前浏览器不支持图片处理');
      // 透明 PNG 转 JPEG 会变黑，先铺白底
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
      const side = box / displayScale;
      const sx = Math.max(0, Math.min(img.w - side, center.x - side / 2));
      const sy = Math.max(0, Math.min(img.h - side, center.y - side / 2));
      ctx.drawImage(el, sx, sy, side, side, 0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      await onConfirm(dataUrl);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '上传失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const imgLeft = box / 2 - center.x * displayScale;
  const imgTop = box / 2 - center.y * displayScale;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-[380px] rounded-2xl bg-white p-4 shadow-2xl">
        <h3 className="text-sm font-semibold text-slate-800">调整照片取景</h3>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          拖动照片调整位置，滑块或滚轮放大缩小；确定后统一裁成 240×240 头像。
        </p>

        {loadErr ? (
          <p className="mt-6 py-10 text-center text-xs text-red-600">{loadErr}</p>
        ) : !img ? (
          <div className="flex items-center justify-center" style={{ height: box }}>
            <span className="text-xs text-slate-400">图片读取中…</span>
          </div>
        ) : (
          <>
            <div className="mt-3 flex justify-center">
              <div
                className="relative touch-none overflow-hidden rounded-xl bg-slate-900 shadow-inner ring-2 ring-white outline outline-1 outline-slate-300 select-none"
                style={{ width: box, height: box, cursor: 'grab' }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onWheel={(e) => {
                  e.preventDefault();
                  zoomTo(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08));
                }}
              >
                <img
                  src={img.url}
                  alt="取景预览"
                  draggable={false}
                  className="pointer-events-none absolute max-w-none select-none"
                  style={{
                    left: imgLeft,
                    top: imgTop,
                    width: img.w * displayScale,
                    height: img.h * displayScale,
                  }}
                />
                {/* 九宫格参考线 + 取景框边角 */}
                <div className="pointer-events-none absolute inset-0">
                  <div className="absolute top-0 bottom-0 left-1/3 w-px bg-white/35" />
                  <div className="absolute top-0 bottom-0 left-2/3 w-px bg-white/35" />
                  <div className="absolute top-1/3 right-0 left-0 h-px bg-white/35" />
                  <div className="absolute top-2/3 right-0 left-0 h-px bg-white/35" />
                  <div className="absolute inset-0 rounded-xl border-2 border-white/70" />
                </div>
              </div>
            </div>

            <div className="mt-3 flex items-center gap-2 text-xs text-slate-600">
              <button
                type="button"
                aria-label="缩小"
                disabled={zoom <= MIN_ZOOM}
                onClick={() => zoomTo(zoom - 0.2)}
                className="h-7 w-7 shrink-0 rounded-full border border-slate-300 text-sm text-slate-700 disabled:opacity-40"
              >
                －
              </button>
              <input
                type="range"
                aria-label="缩放"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={0.01}
                value={zoom}
                onChange={(e) => zoomTo(Number(e.target.value))}
                className="min-w-0 flex-1 accent-blue-600"
              />
              <button
                type="button"
                aria-label="放大"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => zoomTo(zoom + 0.2)}
                className="h-7 w-7 shrink-0 rounded-full border border-slate-300 text-sm text-slate-700 disabled:opacity-40"
              >
                ＋
              </button>
              <span className="w-9 text-right tabular-nums">{zoom.toFixed(1)}×</span>
            </div>
          </>
        )}

        {err && <p className="mt-2 text-xs text-red-600">{err}</p>}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-md border border-slate-300 px-4 py-1.5 text-sm text-slate-600 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!img || busy}
            onClick={() => void confirm()}
            className="flex-1 rounded-md bg-blue-600 py-1.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {busy ? '处理并上传中…' : '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}