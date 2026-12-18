import { useEffect, useRef, useState } from 'react';
import { layoutForest, NODE_H, NODE_W } from './layout.js';
import type { Positioned } from './layout.js';
import type { TreeNode } from './types.js';

interface TreeCanvasProps {
  roots: TreeNode[];
  selectedId: string | null;
  onSelect: (node: TreeNode | null) => void;
  /** personId → 已确认的跨树关联条数 */
  linkedCount?: Map<string, number>;
  /** 没有父辈的支头：上方画一小段断口虚线，提示这一支还能往上接 */
  unparentedIds?: Set<string>;
}

interface ViewTransform {
  scale: number;
  tx: number;
  ty: number;
}

const NODE_COLORS = {
  male: { fill: '#e8f1ff', stroke: '#5b8def', text: '#1f3d6b' },
  female: { fill: '#fdeef0', stroke: '#e07a85', text: '#7a2c38' },
  unknown: { fill: '#f1f2f4', stroke: '#9aa1ad', text: '#3d434d' },
} as const;

/**
 * 离世者：同色系淡化一档，男女仍分得清，靠白花和淡底与在世者区分
 * （早先离世一律画成灰白，男女就分不出来了）
 */
const DECEASED_COLORS = {
  male: { fill: '#f5f9ff', stroke: '#aac4ee', text: '#5d6f8a' },
  female: { fill: '#fff8f9', stroke: '#edc6cc', text: '#8b6470' },
  unknown: { fill: '#f6f7f9', stroke: '#cbd0d8', text: '#7b8290' },
} as const;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 离世标记：一朵五瓣小白花，白瓣浅灰描边，在浅灰节点上也看得清 */
function drawWhiteFlower(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  const petals = 6;
  for (let i = 0; i < petals; i += 1) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / petals;
    ctx.beginPath();
    ctx.ellipse(
      cx + Math.cos(a) * r * 0.46,
      cy + Math.sin(a) * r * 0.46,
      r * 0.58,
      r * 0.36,
      a,
      0,
      Math.PI * 2,
    );
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = '#8e97a4';
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.26, 0, Math.PI * 2);
  ctx.fillStyle = '#ddd2b4';
  ctx.fill();
}

function useForceUpdate(): () => void {
  const [, setN] = useState(0);
  return () => setN((n) => n + 1);
}

export default function TreeCanvas({
  roots,
  selectedId,
  onSelect,
  linkedCount,
  unparentedIds,
}: TreeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<ViewTransform>({ scale: 1, tx: 40, ty: 30 });
  const hoverRef = useRef<Positioned | null>(null);
  const dragRef = useRef<{
    x: number;
    y: number;
    tx: number;
    ty: number;
    moved: boolean;
  } | null>(null);
  const touchRef = useRef<{
    mode: 'idle' | 'pan' | 'pinch';
    drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | null;
    pinch: { dist: number; midX: number; midY: number; scale: number; tx: number; ty: number } | null;
  }>({ mode: 'idle', drag: null, pinch: null });
  const forceUpdate = useForceUpdate();
  const initializedRef = useRef(false);

  const layout = layoutForest(roots);

  const draw = (): void => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const view = viewRef.current;
    ctx.save();
    ctx.translate(view.tx, view.ty);
    ctx.scale(view.scale, view.scale);

    // 边
    for (const edge of layout.edges) {
      if (edge.kind === 'spouse') {
        ctx.strokeStyle = '#d98a98';
        ctx.lineWidth = 2 / view.scale;
        ctx.beginPath();
        ctx.moveTo(edge.from.x + NODE_W, edge.from.y + NODE_H / 2);
        ctx.lineTo(edge.to.x, edge.to.y + NODE_H / 2);
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#98a0ae';
        ctx.lineWidth = 1.5 / view.scale;
        const x1 = edge.from.x + NODE_W / 2;
        const y1 = edge.from.y + NODE_H;
        const x2 = edge.to.x + NODE_W / 2;
        const y2 = edge.to.y;
        const midY = (y1 + y2) / 2;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1, midY);
        ctx.lineTo(x2, midY);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }

    // 节点
    for (const p of layout.nodes) {
      const deceased = p.node.alive === false;
      const colors = deceased
        ? DECEASED_COLORS[p.node.gender]
        : NODE_COLORS[p.node.gender];
      const isHover = hoverRef.current?.node === p.node;
      const isSelected = selectedId === p.node.id;

      roundRect(ctx, p.x, p.y, NODE_W, NODE_H, 8);
      ctx.fillStyle = colors.fill;
      ctx.fill();
      ctx.lineWidth = (isSelected ? 2.5 : isHover ? 2 : 1.2) / view.scale;
      ctx.strokeStyle = isSelected
        ? '#2f6fe0'
        : p.node.hasConflict
          ? '#f59e0b'
          : colors.stroke;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = colors.text;

      // 名字 +（离世）名后一朵小白花，整体居中；太长就缩字号
      const nameY = p.y + NODE_H / 2 - 7;
      const flowerR = deceased ? 6.5 : 0;
      const gap = deceased ? 7 : 0;
      let nameSize = 14;
      ctx.font = `${nameSize}px "Microsoft YaHei", sans-serif`;
      const nameWidth = (): number =>
        ctx.measureText(p.node.name).width + (deceased ? gap + flowerR * 2 : 0);
      while (nameSize > 11 && nameWidth() > NODE_W - 12) {
        nameSize -= 1;
        ctx.font = `${nameSize}px "Microsoft YaHei", sans-serif`;
      }
      const nameStart = p.x + NODE_W / 2 - nameWidth() / 2;
      ctx.textAlign = 'left';
      ctx.fillText(p.node.name, nameStart, nameY);
      const nameEnd = nameStart + ctx.measureText(p.node.name).width;
      if (deceased) drawWhiteFlower(ctx, nameEnd + gap + flowerR, nameY, flowerR);
      ctx.textAlign = 'center';

      // 第二行：年份 · 城市，字太长就自动缩一号，避免压到边框
      const subText = p.node.birthYear
        ? `${p.node.birthYear} · ${p.node.nativePlace}`
        : p.node.nativePlace;
      let subSize = 11;
      ctx.font = `${subSize}px "Microsoft YaHei", sans-serif`;
      while (subSize > 9 && ctx.measureText(subText).width > NODE_W - 20) {
        subSize -= 1;
        ctx.font = `${subSize}px "Microsoft YaHei", sans-serif`;
      }
      ctx.fillStyle = deceased ? '#9aa1ad' : '#7c8492';
      ctx.fillText(subText, p.x + NODE_W / 2, p.y + NODE_H / 2 + 11);

      if (!p.isSpouse && p.node.collapsed && p.node.children.length > 0) {
        const cx = p.x + NODE_W - 12;
        const cy = p.y + 12;
        ctx.beginPath();
        ctx.arc(cx, cy, 9, 0, Math.PI * 2);
        ctx.fillStyle = '#2f6fe0';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 11px sans-serif';
        ctx.fillText(`+${p.node.children.length}`, cx, cy + 0.5);
      }

      // 跨树关联标记：左上角小圆点
      const links = linkedCount?.get(p.node.id) ?? 0;
      if (links > 0) {
        ctx.beginPath();
        ctx.arc(p.x + 10, p.y + 10, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#16a34a';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1 / view.scale;
        ctx.stroke();
      }

      // 共识树角标：由几棵树合成
      if (p.node.badge) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.font = '10px "Microsoft YaHei", sans-serif';
        ctx.fillStyle = p.node.hasConflict ? '#b45309' : '#6b7280';
        ctx.fillText(p.node.badge, p.x + NODE_W, p.y + NODE_H + 12);
      }

      // 支头断口：节点上方一小段虚线，表示这一支上面本该还连着人
      if (unparentedIds?.has(p.node.id)) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = '#d9a24a';
        ctx.lineWidth = 1.6 / view.scale;
        ctx.beginPath();
        ctx.moveTo(p.x + NODE_W / 2 - 10, p.y - 7);
        ctx.lineTo(p.x + NODE_W / 2 + 10, p.y - 7);
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
  };

  const toWorld = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const view = viewRef.current;
    return {
      x: (clientX - rect.left - view.tx) / view.scale,
      y: (clientY - rect.top - view.ty) / view.scale,
    };
  };

  const hitTest = (wx: number, wy: number): Positioned | null => {
    for (const p of layout.nodes) {
      if (wx >= p.x && wx <= p.x + NODE_W && wy >= p.y && wy <= p.y + NODE_H) {
        return p;
      }
    }
    return null;
  };

  const resizeCanvas = (): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    draw();
  };

  const fitToContent = (): void => {
    const canvas = canvasRef.current;
    if (!canvas || layout.width <= 0 || layout.height <= 0) return;
    const padX = 40;
    const topBar = 70;
    const padY = 24;
    // 宽和高都要装得下：宽窄的画布（左右面板同时打开）里，宽树会被挤出屏幕外
    const byWidth = (canvas.clientWidth - padX) / layout.width;
    const byHeight = (canvas.clientHeight - topBar - padY) / layout.height;
    // 下限：桌面放宽到 0.3（五世同堂一眼看全）；窄屏（手机）进一步放宽到 0.12，
    // 先保证整棵树装进屏幕，字小了用户再双指放大
    const minScale = canvas.clientWidth < 640 ? 0.12 : 0.3;
    const scale = clamp(Math.min(byWidth, byHeight), minScale, 1);
    viewRef.current = {
      scale,
      tx: Math.max(20, (canvas.clientWidth - layout.width * scale) / 2),
      // 顶部留出工具栏高度，避免第一层被浮层按钮盖住
      ty: topBar,
    };
  };

  // 数据变化：重新自适应视图
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    resizeCanvas();
    fitToContent();
    draw();
    initializedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roots]);

  // 尺寸变化：只重设画布，不动视角
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    resizeCanvas();
    draw();

    const ro = new ResizeObserver(() => resizeCanvas());
    ro.observe(canvas);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout.width, layout.height]);

  useEffect(() => {
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, roots, linkedCount, unparentedIds]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const view = viewRef.current;
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const newScale = clamp(view.scale * factor, 0.15, 3);
      const ratio = newScale / view.scale;
      view.tx = mx - (mx - view.tx) * ratio;
      view.ty = my - (my - view.ty) * ratio;
      view.scale = newScale;
      draw();
    };

    const onMouseDown = (e: MouseEvent): void => {
      const view = viewRef.current;
      dragRef.current = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
    };

    const onMouseMove = (e: MouseEvent): void => {
      const drag = dragRef.current;
      if (drag) {
        const dx = e.clientX - drag.x;
        const dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
        viewRef.current.tx = drag.tx + dx;
        viewRef.current.ty = drag.ty + dy;
        draw();
        return;
      }
      // 鼠标不在画布上就不做命中检测
      const rect = canvas.getBoundingClientRect();
      if (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      ) {
        if (hoverRef.current) {
          hoverRef.current = null;
          draw();
        }
        return;
      }
      const { x, y } = toWorld(e.clientX, e.clientY);
      const hit = hitTest(x, y);
      hoverRef.current = hit;
      canvas.style.cursor = hit ? 'pointer' : 'grab';
      draw();
    };

    const onMouseUp = (e: MouseEvent): void => {
      const drag = dragRef.current;
      // 不是从画布上按下的（比如点在侧边面板），不处理
      if (!drag) return;
      dragRef.current = null;
      if (drag.moved) return;
      const { x, y } = toWorld(e.clientX, e.clientY);
      const hit = hitTest(x, y);
      if (!hit) {
        onSelect(null);
        return;
      }
      onSelect(hit.node);
      if (!hit.isSpouse && hit.node.children.length > 0) {
        hit.node.collapsed = !hit.node.collapsed;
        forceUpdate();
      }
    };

    const onMouseLeave = (): void => {
      hoverRef.current = null;
      dragRef.current = null;
      draw();
    };

    const onDblClick = (): void => {
      fitToContent();
      draw();
    };

    // ---- 触摸屏：单指拖拽平移、双指捏合缩放、轻点选中/展开收起 ----
    const onTouchStart = (e: TouchEvent): void => {
      e.preventDefault();
      if (e.touches.length === 1) {
        const t = e.touches[0]!;
        const view = viewRef.current;
        touchRef.current.mode = 'pan';
        touchRef.current.drag = { x: t.clientX, y: t.clientY, tx: view.tx, ty: view.ty, moved: false };
        touchRef.current.pinch = null;
      } else if (e.touches.length >= 2) {
        const a = e.touches[0]!;
        const b = e.touches[1]!;
        const view = viewRef.current;
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        touchRef.current.mode = 'pinch';
        touchRef.current.drag = null;
        touchRef.current.pinch = {
          dist,
          midX: (a.clientX + b.clientX) / 2,
          midY: (a.clientY + b.clientY) / 2,
          scale: view.scale,
          tx: view.tx,
          ty: view.ty,
        };
      }
    };

    const onTouchMove = (e: TouchEvent): void => {
      e.preventDefault();
      const view = viewRef.current;
      if (e.touches.length >= 2) {
        const a = e.touches[0]!;
        const b = e.touches[1]!;
        const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        const midX = (a.clientX + b.clientX) / 2;
        const midY = (a.clientY + b.clientY) / 2;
        if (!touchRef.current.pinch) {
          touchRef.current.mode = 'pinch';
          touchRef.current.drag = null;
          touchRef.current.pinch = { dist, midX, midY, scale: view.scale, tx: view.tx, ty: view.ty };
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const start = touchRef.current.pinch;
        const newScale = clamp((start.scale * dist) / start.dist, 0.15, 3);
        const ratio = newScale / start.scale;
        // 以双指起点中点为中心缩放，并跟随中点平移
        const cx0 = start.midX - rect.left;
        const cy0 = start.midY - rect.top;
        const cx1 = midX - rect.left;
        const cy1 = midY - rect.top;
        view.scale = newScale;
        view.tx = cx1 - (cx0 - start.tx) * ratio;
        view.ty = cy1 - (cy0 - start.ty) * ratio;
        draw();
        return;
      }
      const drag = touchRef.current.drag;
      if (drag && e.touches.length === 1) {
        const t = e.touches[0]!;
        const dx = t.clientX - drag.x;
        const dy = t.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
        view.tx = drag.tx + dx;
        view.ty = drag.ty + dy;
        draw();
      }
    };

    const onTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length >= 1) {
        // 双指松开一根：剩下的手指继续平移，但不触发点击
        const t = e.touches[0]!;
        const view = viewRef.current;
        touchRef.current.mode = 'pan';
        touchRef.current.pinch = null;
        touchRef.current.drag = { x: t.clientX, y: t.clientY, tx: view.tx, ty: view.ty, moved: true };
        return;
      }
      const drag = touchRef.current.drag;
      const wasPinch = touchRef.current.mode === 'pinch';
      touchRef.current.mode = 'idle';
      touchRef.current.drag = null;
      touchRef.current.pinch = null;
      if (wasPinch || !drag || drag.moved) return;
      const t = e.changedTouches[0];
      if (!t) return;
      const { x, y } = toWorld(t.clientX, t.clientY);
      const hit = hitTest(x, y);
      if (!hit) {
        onSelect(null);
        return;
      }
      onSelect(hit.node);
      if (!hit.isSpouse && hit.node.children.length > 0) {
        hit.node.collapsed = !hit.node.collapsed;
        forceUpdate();
      }
    };

    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd);
    canvas.addEventListener('touchcancel', onTouchEnd);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('mousedown', onMouseDown);
    canvas.addEventListener('dblclick', onDblClick);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('mouseleave', onMouseLeave);
    return () => {
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('dblclick', onDblClick);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('mouseleave', onMouseLeave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, selectedId]);

  return <canvas ref={canvasRef} className="h-full w-full touch-none select-none" />;
}
