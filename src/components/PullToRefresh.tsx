/**
 * PullToRefresh.tsx — 仿 QQ / 微信原生手感的整页下拉刷新容器
 *
 * 教学说明：
 * 1. **防误触死区（18px）+ 严格纵横比校验（dy > dx * 1.4）**：轻微触碰或斜滑绝不触发，告别「太灵敏」；
 * 2. **整页真实下移（translateY）+ 阻尼弹性曲线**：下拉时整个页面跟着手指平滑下沉，顶部露出刷新区，
 *    图标随下拉距离实时旋转；拉过 72px 阈值后切换为「释放立即刷新」；
 * 3. **松手定格转圈 + 刷新成功反馈**：松手后页面稳稳停在 56px 处转圈同步全部云端数据，
 *    完成后展示 350ms「✓ 刷新成功」再丝滑回弹到顶部。
 */
import React, { useRef, useState } from 'react';
import { Check, Loader2, RefreshCw } from 'lucide-react';

interface PullToRefreshProps {
  onRefresh: () => Promise<void>;
  disabled?: boolean;
  children: React.ReactNode;
}

const DEAD_ZONE_PX = 18; // 前 18px 忽略，彻底防止轻微滑动误触发
const TRIGGER_THRESHOLD = 72; // 需明确下拉达到 72px 才进入「松开刷新」状态
const MAX_PULL_PX = 104; // 最大下拉物理行程
const REFRESHING_HOLD_PX = 56; // 刷新中页面定格高度

/** 判断从触摸起点到外层容器之间，是否所有可滚动容器都处于最顶部 */
function isAtScrollTop(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== boundary) {
    if (el.scrollTop > 1) {
      return false;
    }
    el = el.parentElement;
  }
  return true;
}

export const PullToRefresh: React.FC<PullToRefreshProps> = ({
  onRefresh,
  disabled = false,
  children,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const startYRef = useRef<number | null>(null);
  const startXRef = useRef<number | null>(null);
  const armedRef = useRef(false);
  const pullingRef = useRef(false);

  const [pullPx, setPullPx] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'pulling' | 'ready' | 'refreshing' | 'done'>('idle');

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (disabled || phase === 'refreshing' || phase === 'done' || e.touches.length !== 1) {
      armedRef.current = false;
      return;
    }
    if (!isAtScrollTop(e.target, containerRef.current)) {
      armedRef.current = false;
      return;
    }
    startYRef.current = e.touches[0].clientY;
    startXRef.current = e.touches[0].clientX;
    armedRef.current = true;
    pullingRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (
      !armedRef.current ||
      phase === 'refreshing' ||
      phase === 'done' ||
      startYRef.current === null ||
      startXRef.current === null
    ) {
      return;
    }

    const dy = e.touches[0].clientY - startYRef.current;
    const dx = Math.abs(e.touches[0].clientX - startXRef.current);

    // 向上滑或横向滑动：立即解除本次下拉手势
    if (dy <= 0 || (!pullingRef.current && dx > dy * 0.7)) {
      if (pullingRef.current) {
        setPullPx(0);
        setPhase('idle');
        pullingRef.current = false;
      }
      if (dy < -6 || dx > 14) {
        armedRef.current = false;
      }
      return;
    }

    // 死区内不产生位移，避免页面轻微抖动
    if (dy < DEAD_ZONE_PX) {
      return;
    }

    // 再次确认内容仍在顶部（防止中途滚动后再下拉误触发）
    if (!pullingRef.current && !isAtScrollTop(e.target, containerRef.current)) {
      armedRef.current = false;
      return;
    }

    pullingRef.current = true;
    // 仿 QQ / iOS 阻尼手感曲线：越往下拉阻力越自然
    const effective = dy - DEAD_ZONE_PX;
    const damped = Math.min(MAX_PULL_PX, Math.round(Math.pow(effective, 0.84) * 1.12));
    setPullPx(damped);
    setPhase(damped >= TRIGGER_THRESHOLD ? 'ready' : 'pulling');
  };

  const handleTouchEnd = async () => {
    if (!armedRef.current) return;
    armedRef.current = false;
    startYRef.current = null;
    startXRef.current = null;

    if (!pullingRef.current) return;
    pullingRef.current = false;

    if (pullPx >= TRIGGER_THRESHOLD && phase === 'ready') {
      setPhase('refreshing');
      setPullPx(REFRESHING_HOLD_PX);
      try {
        await onRefresh();
        setPhase('done');
        await new Promise((r) => window.setTimeout(r, 380));
      } finally {
        setPullPx(0);
        setPhase('idle');
      }
    } else {
      setPullPx(0);
      setPhase('idle');
    }
  };

  const isAnimatingBack = phase === 'idle' || phase === 'refreshing' || phase === 'done';
  const progress = Math.min(1, pullPx / TRIGGER_THRESHOLD);
  const rotationDeg = Math.round(pullPx * 3.8);

  return (
    <div
      ref={containerRef}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      className="flex-1 min-w-0 min-h-0 flex relative overflow-hidden app-canvas"
    >
      {/* 顶部隐藏刷新区：随整页下沉自然显露（仿 QQ 下拉转圈区） */}
      <div
        style={{
          height: `${Math.max(0, pullPx)}px`,
          opacity: phase === 'idle' ? 0 : Math.min(1, progress * 1.35),
        }}
        className={`absolute inset-x-0 top-0 z-10 flex items-center justify-center overflow-hidden pointer-events-none select-none ${
          isAnimatingBack ? 'transition-all duration-300 ease-out' : ''
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-medium text-zinc-500 dark:text-zinc-400">
          {phase === 'refreshing' ? (
            <>
              <Loader2 className="w-4 h-4 text-blue-600 dark:text-blue-400 animate-spin" />
              <span className="text-zinc-700 dark:text-zinc-200">正在刷新...</span>
            </>
          ) : phase === 'done' ? (
            <>
              <span className="w-4 h-4 rounded-full bg-emerald-500 text-white flex items-center justify-center">
                <Check className="w-3 h-3 stroke-[3]" />
              </span>
              <span className="text-emerald-600 dark:text-emerald-400 font-semibold">刷新成功</span>
            </>
          ) : (
            <>
              <RefreshCw
                style={{ transform: `rotate(${rotationDeg}deg)` }}
                className={`w-4 h-4 transition-colors ${
                  phase === 'ready'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-zinc-400 dark:text-zinc-500'
                }`}
              />
              <span
                className={
                  phase === 'ready'
                    ? 'text-blue-600 dark:text-blue-400 font-semibold'
                    : 'text-zinc-500 dark:text-zinc-400'
                }
              >
                {phase === 'ready' ? '松开立即刷新' : '下拉刷新'}
              </span>
            </>
          )}
        </div>
      </div>

      {/* 整页内容随手势真实下移，松手后弹性回弹 */}
      <div
        style={{
          transform: pullPx > 0 ? `translate3d(0, ${pullPx}px, 0)` : 'none',
        }}
        className={`flex-1 min-w-0 min-h-0 flex ${
          isAnimatingBack ? 'transition-transform duration-300 ease-out' : ''
        }`}
      >
        {children}
      </div>
    </div>
  );
};
