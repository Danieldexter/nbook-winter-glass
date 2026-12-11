<script setup lang="ts">
/**
 * 冬夜极光玻璃动态舞台（同名 .md）：仅在本皮肤激活或预览时由工作台挂载。
 * - 背景层（`z-index: -1`，位于 `.nb-workbench-page` 隔离层叠上下文内）：收敛扩散后的冬夜极光灯火散景 + 背景飘雪画布，
 *   落在毛玻璃卡片背后被真实模糊与折射。
 * - 前景层（`<Teleport to="body">`，层级取 `context.zIndex.foreground`，严格 `pointer-events: none` 与 `aria-hidden="true"`）：
 *   1D 高度场卡片顶沿积雪（冷蓝 AO 接触投影 + 圆角收薄 + `#CBD5E1` 立体底边）、边沿滑落雪团、被动 `pointermove` 鼠标扫雪雪粉，
 *   以及输入框打字时的极轻冰晶微闪。
 */

import {onBeforeUnmount, onMounted, ref, shallowRef, watch} from "vue";
import type {CSSProperties} from "vue";

import type {ThemeStageContext, ThemeStageLedge, ThemeStageRect} from "@notnotype/nb-plugin-sdk/workbench";

import type {SnowMode, SnowRate} from "../shared/contracts";
import christmasFir from "./assets/christmas-fir.webp";
import frostLeft from "./assets/frost-corner-left.webp";
import frostLeftLight from "./assets/frost-corner-left-light.webp";
import frostRight from "./assets/frost-corner-right.webp";
import frostRightLight from "./assets/frost-corner-right-light.webp";
import garlandSprig from "./assets/garland-sprig.webp";
import santaCap from "./assets/santa-cap.webp";
import {ChristmasTrim, EMPTY_CHRISTMAS_LAYOUT} from "./christmas-trim";
import type {ChristmasLayout} from "./christmas-trim";
import {BIN_WIDTH, cornerFactor, glassEdgeOffsetY, isLocalXVisible, SnowWorld} from "./snow-physics";
import type {SnowFlake, SnowLedgeState, SnowSurface} from "./snow-physics";

defineOptions({name: "WinterGlassStage"});

const props = defineProps<{
    readonly context: ThemeStageContext;
    readonly snowMode: SnowMode;
    readonly snowRate: SnowRate;
    /** 每次递增触发一键抖落全部卡片积雪。 */
    readonly shakeSeq: number;
}>();

const bgCanvas = ref<HTMLCanvasElement | null>(null);
const fgCanvas = ref<HTMLCanvasElement | null>(null);
const reducedMotion = ref(false);
const hideDecorations = ref(false);
const activeLedgeCount = ref(0);
const activeOccluderCount = ref(0);
const brushedCount = ref(0);
const frostImages = {dark: {left: frostLeft, right: frostRight}, light: {left: frostLeftLight, right: frostRightLight}};
type IceCorner = {side: "left" | "right"; target: HTMLElement | null; fallbackStyle?: CSSProperties};
const iceCorners = shallowRef<IceCorner[]>([]);
let cornerTargetsDirty = true;
const christmas = shallowRef<ChristmasLayout>(EMPTY_CHRISTMAS_LAYOUT);
// 300 × 30 的 SVG 中三跨等宽；每跨控制点高 24，两端高 6。
const garlandWire = "M0 6 Q50 24 100 6 Q150 24 200 6 Q250 24 300 6";
const garlandLights = Array.from({length: 12}, (_, index) => {
    const progress = (index + 0.75) / 13;
    const u = (progress * 3) % 1;
    return {left: `${progress * 100}%`, top: `${(6 + 36 * u * (1 - u)) / 30 * 100}%`, color: index === 4 || index === 10 ? "red" : index === 2 || index === 8 ? "sage" : "warm"};
});

const world = new SnowWorld();
const pointer = {x: -999, y: -999, vx: 0, vy: 0, active: false};

let rafId: number | null = null;
let lastTime = 0;
/**
 * 剩余需同步几何的帧数：事件触发时置为跟踪窗口，若弹窗/卡片几何仍在过渡或拖动则自动续帧；
 * 连续稳定后归零，静止状态下每秒 0 次布局测量。
 */
let dirtyFrames = 12;
let trimDirty = true;
let lastGeometryKey = "";
let lastTrimLayout: ChristmasLayout | null = null;
let lastTrimGeometryKey = "";
let activeOccluders: ReadonlyArray<ThemeStageLedge> = [];
let readingZones: ReadonlyArray<ThemeStageRect> = [];
let domObserver: MutationObserver | null = null;
let christmasTrim: ChristmasTrim | null = null;
let mounted = false;

// 与宿主 theme-stage-host 的承接面标记保持一致，普通消息、正文和 tooltip 不属于几何变化。
const LEDGE_SELECTOR = "[data-nb-snow-ledge], .acv-notice-card, .nb-ui-dialog-surface, .nb-ui-popover-surface:not(.nb-ui-tooltip-surface)";
const LAYOUT_SELECTOR = "[data-panel-name], [data-leaf], [data-content-leaf], [data-grid-scope], [data-workbench-shell], [data-shell-titlebar], [data-workbench-titlebar]";
const TRIM_SELECTOR = "[data-bookshelf-page], [data-shelf-desk], .bookshelf-page__shelf-head, .bookshelf-page__lockup, [data-titlebar-brand], [data-titlebar-brand] .nb-brand-lockup, [data-titlebar-brand] .nb-brand-mark, .desktop-frame__mark, neurobook-mood";
const HOST_SELECTOR = `${LEDGE_SELECTOR}, ${LAYOUT_SELECTOR}, ${TRIM_SELECTOR}`;
const FLOW_SELECTOR = '[data-editor-prose], .markdown-control, .markdown-control__scroller, [data-editor-control="markdown"], [data-agent-stream], .acv-stream, .acv-stream__content';
const OWN_SELECTOR = "[data-winter-glass-bg], [data-winter-glass-stage], [data-winter-glass-brand-cap], [data-winter-glass-corner], .winter-stage__sidebar-scene";

function shouldAnimate(): boolean {
    return mounted && !document.hidden && !reducedMotion.value && !hideDecorations.value && props.snowMode !== "off";
}

function clearCanvas(canvas: HTMLCanvasElement | null): void {
    if (canvas === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx !== null) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/** 左栏的内容卡保持原宽滑进网格外框，卡片矩形与外框的交集才是还能托住雪的顶沿。 */
function readVisibleLedges(): ReadonlyArray<SnowSurface> {
    const rects = props.context.readLedges();
    const frames = new Map<string, Element>();
    document.querySelectorAll<HTMLElement>('[data-panel-name="sidebar"][data-nb-snow-ledge="shell-card"]').forEach((card) => {
        const frame = card.closest("[data-leaf]");
        if (frame && card.dataset.shellCard) frames.set(card.dataset.shellCard, frame);
    });
    const surfaces: SnowSurface[] = [];
    for (const rect of rects) {
        const frame = frames.get(rect.id);
        if (!frame || rect.kind !== "shell-card") {
            surfaces.push(rect.kind === "shell-card" && rect.id === "rail:auxiliarybar" ? {...rect, collapseSide: "right"} : rect);
            continue;
        }
        const clip = frame.getBoundingClientRect();
        const left = Math.max(clip.left, rect.left);
        const width = Math.min(clip.right, rect.left + rect.width) - left;
        if (width <= 0) continue;
        // 宿主的弹窗遮挡区间相对于原卡片，裁切后须换算到新左沿。
        const offset = left - rect.left;
        const visibleSpans = rect.visibleSpans?.map(({start, end}) => ({
            start: Math.max(0, start - offset), end: Math.min(width, end - offset),
        })).filter(({start, end}) => end > start) ?? [{start: 0, end: width}];
        surfaces.push({...rect, left, width, visibleSpans, collapseSide: "left"});
    }
    return surfaces;
}

/** 同步当前视口内的可见承接卡片、弹窗遮挡轮廓与阅读区；DOM 变化、滚动与弹窗入场过渡期间跟手刷新，稳定后即停测。 */
function syncSceneGeometry(seedInitial = false, animateRailCollapse = false): boolean {
    const rects = readVisibleLedges();
    const key = rects.map((r) => `${r.id}:${r.kind}:${r.left},${r.top},${r.width},${r.height},${r.radius},${r.radiusRight ?? r.radius}:${r.zOrder ?? 0}:${r.collapseSide ?? ""}:${r.visibleSpans?.map((span) => `${span.start},${span.end}`).join(";") ?? "all"}`).join("|");
    const changed = key !== lastGeometryKey;
    lastGeometryKey = key;
    if (changed) {
        activeOccluders = rects.filter((rect) => rect.kind === "dialog" || rect.kind === "popover");
        activeOccluderCount.value = activeOccluders.length;
    }
    if (changed || cornerTargetsDirty) {
        syncIceCorners(rects);
        cornerTargetsDirty = false;
    }
    if (changed || trimDirty) syncChristmasTrim();
    if (props.snowMode === "snow-ledge" && (changed || seedInitial)) {
        world.syncLedges(rects, seedInitial, animateRailCollapse);
        activeLedgeCount.value = world.ledges.size;
        for (const [id, bitmap] of ledgeBitmaps) {
            if (world.ledges.has(id)) continue;
            releaseBitmap(bitmap.canvas);
            ledgeBitmaps.delete(id);
        }
    } else if (props.snowMode !== "snow-ledge") {
        if (world.ledges.size > 0) world.ledges.clear();
        activeLedgeCount.value = 0;
    }
    readingZones = props.context.readReadingZones?.() ?? [];
    return changed;
}

function syncChristmasTrim(): void {
    trimDirty = false;
    const layout = christmasTrim?.sync(!hideDecorations.value) ?? EMPTY_CHRISTMAS_LAYOUT;
    if (layout === lastTrimLayout && lastTrimGeometryKey === lastGeometryKey) return;
    lastTrimLayout = layout;
    lastTrimGeometryKey = lastGeometryKey;
    // 小帽传送到文档顶层，需和积雪一样避开覆盖标题栏的弹窗；原生猫上的帽子由宿主层叠自然遮挡。
    const visible = (cap: ChristmasLayout["brands"][number]): boolean => !activeOccluders.some((rect) =>
        cap.left < rect.left + rect.width && cap.left + cap.width > rect.left
        && cap.top < rect.top + rect.height && cap.top + cap.height > rect.top);
    christmas.value = layout.brands.every(visible) ? layout : {...layout, brands: layout.brands.filter(visible)};
}

function syncIceCorners(rects: ReadonlyArray<ThemeStageLedge>): void {
    const cards = rects.filter((rect) => rect.kind === "shell-card");
    const top = Math.min(...cards.map((card) => card.top));
    const topRow = cards.filter((card) => card.top <= top + 6);
    const left = topRow.reduce<ThemeStageLedge | null>((edge, card) => edge === null || card.left < edge.left ? card : edge, null);
    const right = topRow.reduce<ThemeStageLedge | null>((edge, card) => edge === null || card.left + card.width > edge.left + edge.width ? card : edge, null);
    if (left === null || right === null || left.id === right.id) {
        iceCorners.value = [];
        return;
    }
    const hosts = Array.from(document.querySelectorAll<HTMLElement>('[data-nb-snow-ledge="shell-card"][data-shell-card]'));
    const corners: IceCorner[] = [];
    for (const side of ["left", "right"] as const) {
        const card = side === "left" ? left : right;
        const target = hosts.find((host) => host.dataset.shellCard === card.id);
        if (target) {
            corners.push({side, target});
            continue;
        }
        const width = Math.min(108, card.width * 0.45);
        const height = width * 250 / 360;
        const x = side === "left" ? card.left : card.left + card.width - width;
        if (activeOccluders.some((rect) => x < rect.left + rect.width && x + width > rect.left
            && card.top < rect.top + rect.height && card.top + height > rect.top)) continue;
        const radius = side === "left" ? card.radius : card.radiusRight ?? card.radius;
        corners.push({side, target: null, fallbackStyle: {
            left: `${x}px`, top: `${card.top}px`, width: `${width}px`, height: `${height}px`,
            [side === "left" ? "borderTopLeftRadius" : "borderTopRightRadius"]: `${radius}px`,
            zIndex: props.context.zIndex.foreground,
        }});
    }
    iceCorners.value = corners;
}

function resizeCanvases(): void {
    const viewW = Math.max(320, window.innerWidth);
    const viewH = Math.max(240, window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    world.resize(viewW, viewH);
    for (const canvas of [bgCanvas.value, fgCanvas.value]) {
        if (canvas === null) continue;
        canvas.width = Math.round(viewW * dpr);
        canvas.height = Math.round(viewH * dpr);
        const ctx = canvas.getContext("2d");
        ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    trimDirty = true;
    syncSceneGeometry(world.ledges.size === 0);
    markGeometryDirty();
}

function traceRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rL: number, rR: number): void {
    const tl = Math.max(0, Math.min(rL, w * 0.45, h * 0.45));
    const tr = Math.max(0, Math.min(rR, w * 0.45, h * 0.45));
    const br = tr;
    const bl = tl;
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y);
    ctx.arcTo(x + w, y, x + w, y + tr, tr);
    ctx.lineTo(x + w, y + h - br);
    ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
    ctx.lineTo(x + bl, y + h);
    ctx.arcTo(x, y + h, x, y + h - bl, bl);
    ctx.lineTo(x, y + tl);
    ctx.arcTo(x, y, x + tl, y, tl);
    ctx.closePath();
}

/** 按打开的弹窗/浮层实际圆角轮廓建立反选遮罩：弹窗外照常飘雪与扬粉，弹窗内部控件区彻底洁净。 */
function clipOutsideOccluders(ctx: CanvasRenderingContext2D, occluders: ReadonlyArray<ThemeStageLedge>): boolean {
    if (occluders.length === 0) return false;
    ctx.save();
    for (const occ of occluders) {
        // 每次反选与前次相交；重叠的弹窗不会因 evenodd 奇偶抵消而露出雪花。
        ctx.beginPath();
        ctx.rect(0, 0, world.width, world.height);
        traceRoundedRect(ctx, occ.left - 1, occ.top, occ.width + 2, occ.height + 1, occ.radius, occ.radiusRight ?? occ.radius);
        ctx.clip("evenodd");
    }
    return true;
}

function insideReadingZone(x: number, y: number): boolean {
    for (const zone of readingZones) {
        if (x >= zone.left && x <= zone.right && y >= zone.top && y <= zone.bottom) return true;
    }
    return false;
}

const flakeSprites = new Map<boolean, HTMLCanvasElement>();

function releaseBitmap(canvas: HTMLCanvasElement): void {
    canvas.width = 0;
    canvas.height = 0;
}

function flakeSprite(isLight: boolean): HTMLCanvasElement | null {
    const cached = flakeSprites.get(isLight);
    if (cached !== undefined) return cached;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
        releaseBitmap(canvas);
        return null;
    }
    const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, isLight ? "rgba(255, 255, 255, 1)" : "rgba(242, 249, 255, 1)");
    if (isLight) gradient.addColorStop(0.55, `rgba(232, 244, 255, ${0.56 / 1.18})`);
    gradient.addColorStop(1, isLight ? "rgba(154, 186, 218, 0)" : "rgba(242, 249, 255, 0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    flakeSprites.set(isLight, canvas);
    return canvas;
}

function drawFlakes(ctx: CanvasRenderingContext2D, flakes: ReadonlyArray<SnowFlake>, isLight: boolean): void {
    for (let idx = 0; idx < flakes.length; idx += 1) {
        const f = flakes[idx]!;
        const inReading = insideReadingZone(f.x, f.y);
        if (isLight) {
            // 亮色大面积浅白底里减少约 1/3 大号虚焦点，主体改为 1–2px 半透白雪配极淡蓝灰底缘，消除“灰尘感”。
            if (f.soft && idx % 3 === 0) continue;
            const lightFactor = inReading ? (f.soft ? 0.25 : 0.42) : 1;
            const alpha = f.alpha * lightFactor;
            if (f.soft) {
                const r = Math.min(2.1, f.r * 0.62);
                const sprite = flakeSprite(true);
                if (sprite !== null) {
                    ctx.save();
                    ctx.globalAlpha *= Math.min(0.92, alpha * 1.18);
                    ctx.drawImage(sprite, f.x - r * 1.9, f.y - r * 1.9, r * 3.8, r * 3.8);
                    ctx.restore();
                }
            } else {
                const r = Math.min(1.85, f.r);
                ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.92, alpha * 1.15)})`;
                ctx.strokeStyle = `rgba(118, 154, 188, ${Math.min(0.24, alpha * 0.34)})`;
                ctx.lineWidth = 0.55;
                ctx.beginPath();
                ctx.arc(f.x, f.y, r, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            }
            continue;
        }
        // 暗色正文阅读区内大幅压低大颗虚焦雪不透明度（至 0.20），保留栏缝与侧栏的冬夜景深。
        const alpha = inReading ? f.alpha * (f.soft ? 0.20 : 0.34) : f.alpha;
        if (f.soft) {
            const sprite = flakeSprite(false);
            if (sprite !== null) {
                ctx.save();
                ctx.globalAlpha *= alpha;
                ctx.drawImage(sprite, f.x - f.r * 2.1, f.y - f.r * 2.1, f.r * 4.2, f.r * 4.2);
                ctx.restore();
            }
        } else {
            ctx.fillStyle = `rgba(242, 249, 255, ${alpha})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.fill();
        }
    }
}

/**
 * 绘制一段紧贴玻璃圆弧的半透霜雪：
 * 1. 基线沿 `glassEdgeOffsetY` 精确贴合卡片的左上/右上真实圆弧，首尾平滑收尖融入圆角（无台阶硬切）；
 * 2. 薄雪采用轻贴合 AO 投影（偏移 1px / 模糊 2px），随雪厚渐进加深，避免与玻璃高光、香槟金框叠成平行亮线；
 * 3. 弹窗顶沿薄雪严控向下融边（≤ 0.45px），绝不渗入弹窗内框与顶部控件。
 */
interface SnowSparkle {
    readonly x: number;
    readonly y: number;
    readonly phase: number;
}

interface LedgeBitmap {
    readonly canvas: HTMLCanvasElement;
    readonly kind: SnowLedgeState["kind"];
    readonly width: number;
    readonly radiusLeft: number;
    readonly radiusRight: number;
    readonly isLight: boolean;
    spans: SnowLedgeState["visibleSpans"];
    readonly heights: Float32Array;
    readonly factors: Float32Array;
    readonly top: number;
    readonly dpr: number;
    readonly sparkles: ReadonlyArray<SnowSparkle>;
}

const ledgeBitmaps = new Map<string, LedgeBitmap>();

function clearLedgeBitmaps(): void {
    for (const bitmap of ledgeBitmaps.values()) releaseBitmap(bitmap.canvas);
    ledgeBitmaps.clear();
}

function drawSnowSegment(ctx: CanvasRenderingContext2D, ledge: SnowLedgeState, s: number, e: number, isLight: boolean, sparkles: SnowSparkle[]): void {
    const b = ledge.bins;
    if (e - s < 1) return;
    const n = b.length;
    const rL = ledge.radiusLeft;
    const rR = ledge.radiusRight;
    const isOverlay = ledge.kind === "dialog" || ledge.kind === "popover";
    const minLocalX = rL * 0.32;
    const maxLocalX = Math.max(minLocalX + BIN_WIDTH, ledge.w - rR * 0.32);

    const points: Array<{x: number; edgeY: number; topY: number; h: number; cf: number}> = [];
    let peak = 0;
    for (let i = s; i <= e; i += 1) {
        const localX = Math.min(maxLocalX, Math.max(minLocalX, (i + 0.5) * BIN_WIDTH));
        const cf = cornerFactor(i, n, rL, rR);
        const h = (b[i] ?? 0) * cf;
        if (h > peak) peak = h;
        const baseInset = isOverlay ? 0.4 : 0.9;
        const edgeY = ledge.y + glassEdgeOffsetY(localX, ledge.w, rL, rR) + baseInset;
        points.push({x: ledge.x + localX, edgeY, topY: edgeY - h, h, cf});
    }
    if (points.length < 2 || peak < 0.32) return;

    const first = points[0]!;
    const last = points[points.length - 1]!;
    const minTopY = Math.min(...points.map((p) => p.topY));
    const maxEdgeY = Math.max(...points.map((p) => p.edgeY));
    const depthT = Math.min(1, Math.max(0, (peak - 1.2) / 4.0));

    ctx.save();

    // ① 极轻玻璃顶缘薄霜（收敛不透明度，避免与玻璃顶部内高光叠成双亮线）
    ctx.beginPath();
    ctx.moveTo(first.x, first.edgeY);
    for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1]!;
        const curr = points[i]!;
        ctx.quadraticCurveTo(prev.x, prev.edgeY, (prev.x + curr.x) * 0.5, (prev.edgeY + curr.edgeY) * 0.5);
    }
    ctx.lineTo(last.x, last.edgeY);
    const frostGrad = ctx.createLinearGradient(first.x, 0, last.x, 0);
    const frostColor = isLight ? "rgba(255, 255, 255, 0.34)" : `rgba(196, 230, 255, ${0.13 + depthT * 0.06})`;
    frostGrad.addColorStop(0, "rgba(196, 230, 255, 0)");
    frostGrad.addColorStop(0.10, frostColor);
    frostGrad.addColorStop(0.90, frostColor);
    frostGrad.addColorStop(1, "rgba(196, 230, 255, 0)");
    ctx.strokeStyle = frostGrad;
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    ctx.stroke();

    // ② 半透霜雪主体轮廓（首尾从 edgeY 零高度平滑抬起并落回，末端 6–10px 顺圆弧自然收薄）
    ctx.beginPath();
    ctx.moveTo(first.x, first.edgeY);
    for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1]!;
        const curr = points[i]!;
        ctx.quadraticCurveTo(prev.x, prev.topY, (prev.x + curr.x) * 0.5, (prev.topY + curr.topY) * 0.5);
    }
    ctx.lineTo(last.x, last.edgeY);
    const maxMelt = isOverlay ? 0.45 : 0.9;
    for (let i = points.length - 1; i >= 0; i -= 1) {
        const p = points[i]!;
        const melt = Math.min(maxMelt, p.h * 0.14) * p.cf * (0.7 + 0.3 * Math.sin(i * 0.9 + ledge.shimmerSeed));
        ctx.lineTo(p.x, p.edgeY + melt);
    }
    ctx.closePath();

    const bodyGrad = ctx.createLinearGradient(0, minTopY - 0.5, 0, maxEdgeY + 1.5);
    if (isLight) {
        bodyGrad.addColorStop(0, "rgba(255, 255, 255, 0.92)");
        bodyGrad.addColorStop(0.58, "rgba(236, 246, 255, 0.72)");
        bodyGrad.addColorStop(1, "rgba(136, 174, 212, 0.24)");
    } else {
        bodyGrad.addColorStop(0, `rgba(232, 244, 255, ${0.68 + depthT * 0.12})`);
        bodyGrad.addColorStop(0.55, `rgba(196, 222, 246, ${0.44 + depthT * 0.10})`);
        bodyGrad.addColorStop(1, "rgba(148, 190, 230, 0.08)");
    }

    // 薄雪轻投影（1px 偏移 / 2px 模糊），厚雪逐渐加深，自然贴合玻璃而不显脏重。
    ctx.shadowColor = isLight
        ? `rgba(28, 66, 114, ${0.14 + depthT * 0.10})`
        : `rgba(5, 16, 34, ${0.28 + depthT * 0.16})`;
    ctx.shadowBlur = 2 + depthT * 2;
    ctx.shadowOffsetY = 1 + depthT * 1.4;
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // ③ 极淡顶脊月光丝（两端渐隐到透明）
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.beginPath();
    ctx.moveTo(first.x, first.edgeY);
    for (let i = 1; i < points.length; i += 1) {
        const prev = points[i - 1]!;
        const curr = points[i]!;
        ctx.quadraticCurveTo(prev.x, prev.topY, (prev.x + curr.x) * 0.5, (prev.topY + curr.topY) * 0.5);
    }
    ctx.lineTo(last.x, last.edgeY);
    const crestGrad = ctx.createLinearGradient(first.x, 0, last.x, 0);
    const crestPeak = isLight ? "rgba(255, 255, 255, 0.80)" : `rgba(244, 250, 255, ${0.30 + depthT * 0.14})`;
    crestGrad.addColorStop(0, "rgba(244, 250, 255, 0)");
    crestGrad.addColorStop(0.14, crestPeak);
    crestGrad.addColorStop(0.86, crestPeak);
    crestGrad.addColorStop(1, "rgba(244, 250, 255, 0)");
    ctx.strokeStyle = crestGrad;
    ctx.lineWidth = 0.65;
    ctx.stroke();

    // 稀疏微闪冰晶（仅较厚雪脊出现）
    for (let i = 2; i < points.length - 2; i += 8) {
        const p = points[i]!;
        if (p.h < 2.2) continue;
        sparkles.push({x: p.x, y: p.edgeY - p.h * 0.62, phase: i * 1.3 + ledge.shimmerSeed});
    }
    ctx.restore();
}

function rasterizeLedge(ctx: CanvasRenderingContext2D, ledge: SnowLedgeState, isLight: boolean, sparkles: SnowSparkle[]): void {
    if (ledge.visibleSpans.length === 0) return;
    const b = ledge.bins;
    const n = b.length;
    let segStart = -1;
    for (let i = 0; i <= n; i += 1) {
        const localX = (i + 0.5) * BIN_WIDTH;
        const hasSnow = i < n && (b[i] ?? 0) > 0.32 && isLocalXVisible(ledge, localX);
        if (hasSnow && segStart === -1) segStart = i;
        else if (!hasSnow && segStart !== -1) {
            drawSnowSegment(ctx, ledge, segStart, i - 1, isLight, sparkles);
            segStart = -1;
        }
    }
}

function readLedgeBitmap(ledge: SnowLedgeState, isLight: boolean): LedgeBitmap | null {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cached = ledgeBitmaps.get(ledge.id);
    if (cached !== undefined && cached.kind === ledge.kind && cached.width === ledge.w
        && cached.radiusLeft === ledge.radiusLeft && cached.radiusRight === ledge.radiusRight
        && cached.heights.length === ledge.bins.length && cached.isLight === isLight && cached.dpr === dpr) {
        let same = true;
        if (cached.spans !== ledge.visibleSpans) {
            same = cached.spans.length === ledge.visibleSpans.length && cached.spans.every((span, index) =>
                span.start === ledge.visibleSpans[index]!.start && span.end === ledge.visibleSpans[index]!.end);
            if (same) cached.spans = ledge.visibleSpans;
        }
        for (let index = 0; same && index < ledge.bins.length; index += 1) {
            if (Math.abs(ledge.bins[index]! - cached.heights[index]!) * cached.factors[index]! >= 0.15) same = false;
        }
        if (same) return cached;
    }

    // 只缓存顶沿附近的紧凑条带。被动堆雪累计到可见的 0.15px 才重绘；扫雪、抖落与落雪冲击当帧更新。
    const factors = Float32Array.from(ledge.bins, (_, index) => cornerFactor(index, ledge.bins.length, ledge.radiusLeft, ledge.radiusRight));
    let peak = 0;
    for (let index = 0; index < ledge.bins.length; index += 1) peak = Math.max(peak, ledge.bins[index]! * factors[index]!);
    const top = -Math.ceil(peak + 8);
    const minX = ledge.radiusLeft * 0.32;
    const maxX = Math.max(minX + BIN_WIDTH, ledge.w - ledge.radiusRight * 0.32);
    const bottom = Math.ceil(Math.max(
        glassEdgeOffsetY(minX, ledge.w, ledge.radiusLeft, ledge.radiusRight),
        glassEdgeOffsetY(maxX, ledge.w, ledge.radiusLeft, ledge.radiusRight),
    ) + 12);
    const canvas = cached?.canvas ?? document.createElement("canvas");
    const targetWidth = Math.ceil((ledge.w + 16) * dpr);
    const targetHeight = Math.ceil((bottom - top) * dpr);
    const sameSize = canvas.width === targetWidth && canvas.height === targetHeight;
    if (canvas.width !== targetWidth) canvas.width = targetWidth;
    if (canvas.height !== targetHeight) canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
        releaseBitmap(canvas);
        ledgeBitmaps.delete(ledge.id);
        return null;
    }
    if (sameSize) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 8 * dpr, -top * dpr);
    const sparkles: SnowSparkle[] = [];
    rasterizeLedge(ctx, {...ledge, x: 0, y: 0}, isLight, sparkles);
    const bitmap: LedgeBitmap = {
        canvas, kind: ledge.kind, width: ledge.w, radiusLeft: ledge.radiusLeft, radiusRight: ledge.radiusRight,
        isLight, spans: ledge.visibleSpans, heights: ledge.bins.slice(), factors, top, dpr, sparkles,
    };
    ledgeBitmaps.set(ledge.id, bitmap);
    return bitmap;
}

function drawLedgeSegments(ctx: CanvasRenderingContext2D, ledge: SnowLedgeState, isLight: boolean, t: number): void {
    if (ledge.visibleSpans.length === 0) return;
    const bitmap = readLedgeBitmap(ledge, isLight);
    if (bitmap === null) return;
    ctx.drawImage(bitmap.canvas, ledge.x - 8, ledge.y + bitmap.top, bitmap.canvas.width / bitmap.dpr, bitmap.canvas.height / bitmap.dpr);
    for (const sparkle of bitmap.sparkles) {
        const alpha = 0.16 + 0.34 * Math.max(0, Math.sin(t * 1.9 + sparkle.phase));
        ctx.fillStyle = `rgba(248, 252, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(ledge.x + sparkle.x, ledge.y + sparkle.y, 0.8, 0, Math.PI * 2);
        ctx.fill();
    }
}

function drawBaseLedges(ctx: CanvasRenderingContext2D, isLight: boolean, t: number): void {
    for (const ledge of world.ledges.values()) {
        if (ledge.kind === "dialog" || ledge.kind === "popover") continue;
        drawLedgeSegments(ctx, ledge, isLight, t);
    }
}

/** 按叠放顺序自底向上绘制每个弹窗/浮层顶沿薄雪；受更高弹窗/菜单反选裁切，并把自身薄雪及投影限制在顶沿 5px 安全带内，绝不渗入弹窗内部控件区。 */
function drawOverlayLedges(ctx: CanvasRenderingContext2D, isLight: boolean, t: number): void {
    const overlays: SnowLedgeState[] = [];
    for (const ledge of world.ledges.values()) {
        if (ledge.kind === "dialog" || ledge.kind === "popover") overlays.push(ledge);
    }
    if (overlays.length === 0) return;
    overlays.sort((a, b) => a.zOrder - b.zOrder);
    for (const ledge of overlays) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, world.width, Math.max(0, ledge.y + 5));
        ctx.clip();
        const higher = activeOccluders.filter((occ) => occ.id !== ledge.id && (occ.zOrder ?? 0) > ledge.zOrder);
        const clipped = clipOutsideOccluders(ctx, higher);
        drawLedgeSegments(ctx, ledge, isLight, t);
        if (clipped) ctx.restore();
        ctx.restore();
    }
}

function drawLoose(ctx: CanvasRenderingContext2D, isLight: boolean): void {
    const rgb = isLight ? "255, 255, 255" : "242, 249, 255";
    for (const p of world.looseParticles) {
        const fade = Math.max(0, 1 - p.life / p.maxLife);
        const a = p.alpha * fade;
        ctx.fillStyle = p.kind === "clump"
            ? (isLight ? `rgba(255, 255, 255, ${a})` : `rgba(242, 249, 255, ${a})`)
            : p.kind === "spark"
                ? (isLight ? `rgba(92, 152, 214, ${a})` : `rgba(218, 244, 255, ${a})`)
                : `rgba(${rgb}, ${a})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
    }
}

function stopLoop(): void {
    if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
    }
}

function tick(now: number): void {
    rafId = null;
    if (!mounted || document.hidden || hideDecorations.value) return;
    const animate = shouldAnimate();

    // 仅在事件置脏或过渡动画/拖动期间同步几何；若本帧矩形仍在变化则自动续帧，稳定后归零（静止零布局测量）。
    if (dirtyFrames > 0) {
        dirtyFrames -= 1;
        const changed = syncSceneGeometry(world.ledges.size === 0, animate);
        if (changed) dirtyFrames = Math.max(dirtyFrames, 6);
    }
    if (trimDirty) syncChristmasTrim();
    if (!animate) {
        if (dirtyFrames > 0) scheduleFrame();
        return;
    }
    const dt = lastTime === 0 ? 0.016 : Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    const t = now / 1000;

    world.step(dt, t, props.snowMode, props.snowRate, pointer);
    if (props.snowMode === "snow-ledge" && pointer.active) {
        if (world.brushAt(pointer.x, pointer.y, pointer.vx, pointer.vy)) {
            brushedCount.value = world.brushedCount;
        }
        pointer.vx *= 0.6;
        pointer.vy *= 0.6;
    }

    const isLight = props.context.appearance.value === "light";
    const bgCtx = bgCanvas.value?.getContext("2d") ?? null;
    const fgCtx = fgCanvas.value?.getContext("2d") ?? null;

    if (bgCtx !== null) {
        bgCtx.clearRect(0, 0, world.width, world.height);
        const clippedBg = clipOutsideOccluders(bgCtx, activeOccluders);
        drawFlakes(bgCtx, world.bgFlakes, isLight);
        if (clippedBg) bgCtx.restore();
    }
    if (fgCtx !== null) {
        fgCtx.clearRect(0, 0, world.width, world.height);
        // 底层卡片积雪、前景飘雪与扫起碎雪统一按打开弹窗的圆角轮廓反选裁切，绝不压在弹窗控件上。
        const clippedFg = clipOutsideOccluders(fgCtx, activeOccluders);
        if (props.snowMode === "snow-ledge") drawBaseLedges(fgCtx, isLight, t);
        drawFlakes(fgCtx, world.fgFlakes, isLight);
        drawLoose(fgCtx, isLight);
        if (clippedFg) fgCtx.restore();
        // 弹窗/浮层自己的顶沿薄雪按叠放顺序逐层绘制，并受更高弹窗/菜单反选裁切。
        if (props.snowMode === "snow-ledge") drawOverlayLedges(fgCtx, isLight, t);
    }

    scheduleFrame();
}

function scheduleFrame(): void {
    if (rafId === null && mounted && !document.hidden && !hideDecorations.value) rafId = requestAnimationFrame(tick);
}

function syncLoop(): void {
    if (!shouldAnimate()) {
        stopLoop();
        clearCanvas(bgCanvas.value);
        clearCanvas(fgCanvas.value);
        lastTime = 0;
    }
    if (shouldAnimate() || dirtyFrames > 0) scheduleFrame();
}

function markGeometryDirty(): void {
    dirtyFrames = Math.max(dirtyFrames, 12);
    scheduleFrame();
}

function markTrimDirty(): void {
    trimDirty = true;
    scheduleFrame();
}

function onDomMutation(records: ReadonlyArray<MutationRecord>): void {
    let geometry = false;
    let trim = false;
    for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (target === null || target.closest(OWN_SELECTOR)) continue;
        const nodes = [...record.addedNodes, ...record.removedNodes];
        // 包裹树中仍可能插入真正的通知承接面，即使通知来自 Agent 消息流也须同步。
        for (const node of nodes) {
            if (!(node instanceof Element) || node.matches(OWN_SELECTOR)) continue;
            if (node.matches(HOST_SELECTOR) || node.querySelector(HOST_SELECTOR)) geometry = true;
            if (node.matches(TRIM_SELECTOR) || node.querySelector(TRIM_SELECTOR)) trim = true;
        }
        const directHost = target.matches(HOST_SELECTOR);
        if (!directHost || (target.closest(FLOW_SELECTOR) && !target.matches(LEDGE_SELECTOR))) continue;
        const meaningful = record.type === "attributes" || nodes.some((node) => node instanceof Element
            ? !node.matches(OWN_SELECTOR) : node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (meaningful) {
            geometry = true;
            if (target.matches(TRIM_SELECTOR) || target.matches(LAYOUT_SELECTOR)) trim = true;
        }
    }
    if (trim) markTrimDirty();
    if (geometry) {
        // 宿主可以用同一 id 和矩形重建卡片，传送目标仍须换成新节点。
        cornerTargetsDirty = true;
        markGeometryDirty();
    }
}

function onGeometryEvent(event: Event): void {
    const target = event.target;
    if (target instanceof Element) {
        if (target.closest(OWN_SELECTOR)) return;
        if (target.closest(FLOW_SELECTOR) && !target.matches(LEDGE_SELECTOR)) {
            // 消息流自身会自动滚动；只有它确实托着通知卡时才影响承接面的位置。
            if (event.type !== "scroll" || target.querySelector(LEDGE_SELECTOR) === null) return;
        } else if (event.type !== "scroll" && !target.matches(HOST_SELECTOR)) return;
    }
    markTrimDirty();
    markGeometryDirty();
}

let geometryDrag = false;

function onPointerDown(event: PointerEvent): void {
    const target = event.target;
    geometryDrag = target instanceof Element && !target.closest(`${FLOW_SELECTOR}, input, textarea, [contenteditable], .nb-ui-control`)
        && target.closest(`${HOST_SELECTOR}, [data-sash], [data-float-chrome]`) !== null;
    if (geometryDrag) {
        markTrimDirty();
        markGeometryDirty();
    }
}

function onPointerMove(event: PointerEvent): void {
    // 拖动浮动窗或分栏手柄期间保持遮罩与积雪跟手同步。
    if (event.buttons !== 0 && geometryDrag) {
        dirtyFrames = Math.max(dirtyFrames, 4);
        scheduleFrame();
    }
    if (props.snowMode !== "snow-ledge" || !shouldAnimate()) return;
    if (pointer.active) {
        pointer.vx = event.clientX - pointer.x;
        pointer.vy = event.clientY - pointer.y;
    }
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
}

function onPointerLeave(): void {
    geometryDrag = false;
    pointer.active = false;
    pointer.vx = 0;
    pointer.vy = 0;
}

function onInputTyping(event: Event): void {
    if (!shouldAnimate()) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const control = target.closest('.nb-ui-control, .acv-composer__frame')
        ?? target.closest('[contenteditable]:not([contenteditable="false"]), .ProseMirror');
    if (!(control instanceof HTMLElement)) return;
    const rect = control.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 10) return;
    const selection = target.ownerDocument.getSelection();
    if (selection !== null && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        if (range.collapsed && control.contains(range.startContainer) && typeof range.getBoundingClientRect === "function") {
            const caret = range.getBoundingClientRect();
            if (Number.isFinite(caret.left) && Number.isFinite(caret.top) && caret.height > 0
                && caret.left >= rect.left && caret.left <= rect.right && caret.bottom >= rect.top && caret.top <= rect.bottom) {
                world.spawnInputSparks(caret.left, caret.top + caret.height * 0.5);
                return;
            }
        }
    }
    if (target instanceof HTMLInputElement) {
        const field = target.getBoundingClientRect();
        const style = getComputedStyle(target);
        const fontSize = Number.parseFloat(style.fontSize) || 14;
        const paddingLeft = Number.parseFloat(style.paddingLeft) || 8;
        const beforeCaret = target.value.slice(0, target.selectionStart ?? target.value.length);
        const ctx = fgCanvas.value?.getContext("2d");
        let textWidth = beforeCaret.length * fontSize * 0.55;
        if (ctx) {
            ctx.save();
            ctx.font = style.font || `${fontSize}px ${style.fontFamily || "sans-serif"}`;
            textWidth = ctx.measureText(beforeCaret).width;
            ctx.restore();
        }
        const x = field.left + paddingLeft + textWidth - target.scrollLeft;
        const y = field.top + field.height * 0.5;
        world.spawnInputSparks(Math.max(rect.left + 4, Math.min(rect.right - 4, x)), Math.max(rect.top + 4, Math.min(rect.bottom - 4, y)));
        return;
    }
    const left = Math.max(0, rect.left);
    const right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(window.innerHeight, rect.bottom);
    if (right > left && bottom > top) world.spawnInputSparks((left + right) * 0.5, (top + bottom) * 0.5);
}

function onVisibilityChange(): void {
    if (!document.hidden) markGeometryDirty();
    syncLoop();
}

watch(() => props.snowMode, (mode) => {
    if (mode !== "snow-ledge") {
        world.ledges.clear();
        clearLedgeBitmaps();
        activeLedgeCount.value = 0;
    } else if (mounted) {
        syncSceneGeometry(true);
    }
    syncLoop();
});

watch(() => props.shakeSeq, () => {
    world.shakeAll();
});

let motionQuery: MediaQueryList | null = null;
let contrastQuery: MediaQueryList | null = null;
let forcedColorsQuery: MediaQueryList | null = null;
let transparencyQuery: MediaQueryList | null = null;

function updateMediaFlags(): void {
    reducedMotion.value = motionQuery?.matches === true;
    hideDecorations.value = transparencyQuery?.matches === true || contrastQuery?.matches === true || forcedColorsQuery?.matches === true;
    syncChristmasTrim();
    markGeometryDirty();
    syncLoop();
}

onMounted(() => {
    mounted = true;
    christmasTrim = new ChristmasTrim(santaCap, markTrimDirty);
    if (typeof window.matchMedia === "function") {
        motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        contrastQuery = window.matchMedia("(prefers-contrast: more)");
        forcedColorsQuery = window.matchMedia("(forced-colors: active)");
        transparencyQuery = window.matchMedia("(prefers-reduced-transparency: reduce)");
        motionQuery.addEventListener("change", updateMediaFlags);
        contrastQuery.addEventListener("change", updateMediaFlags);
        forcedColorsQuery.addEventListener("change", updateMediaFlags);
        transparencyQuery.addEventListener("change", updateMediaFlags);
        updateMediaFlags();
    }
    if (typeof MutationObserver === "function" && document.body !== null) {
        domObserver = new MutationObserver(onDomMutation);
        domObserver.observe(document.body, {
            childList: true, subtree: true, attributes: true,
            attributeFilter: ["class", "style", "hidden", "inert", "data-nb-snow-ledge", "data-panel-name", "data-shell-card", "data-leaf", "data-content-leaf", "data-titlebar-brand"],
        });
    }
    resizeCanvases();
    window.addEventListener("resize", resizeCanvases, {passive: true});
    window.addEventListener("scroll", onGeometryEvent, {passive: true, capture: true});
    window.addEventListener("transitionend", onGeometryEvent, {passive: true, capture: true});
    window.addEventListener("animationend", onGeometryEvent, {passive: true, capture: true});
    window.addEventListener("pointerdown", onPointerDown, {passive: true});
    window.addEventListener("pointermove", onPointerMove, {passive: true});
    window.addEventListener("pointerleave", onPointerLeave, {passive: true});
    window.addEventListener("input", onInputTyping, {passive: true});
    document.addEventListener("visibilitychange", onVisibilityChange);
    syncLoop();
});

onBeforeUnmount(() => {
    mounted = false;
    stopLoop();
    domObserver?.disconnect();
    domObserver = null;
    christmasTrim?.dispose();
    christmasTrim = null;
    window.removeEventListener("resize", resizeCanvases);
    window.removeEventListener("scroll", onGeometryEvent, {capture: true});
    window.removeEventListener("transitionend", onGeometryEvent, {capture: true});
    window.removeEventListener("animationend", onGeometryEvent, {capture: true});
    window.removeEventListener("pointerdown", onPointerDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerleave", onPointerLeave);
    window.removeEventListener("input", onInputTyping);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    motionQuery?.removeEventListener("change", updateMediaFlags);
    contrastQuery?.removeEventListener("change", updateMediaFlags);
    forcedColorsQuery?.removeEventListener("change", updateMediaFlags);
    transparencyQuery?.removeEventListener("change", updateMediaFlags);
    world.ledges.clear();
    world.looseParticles.length = 0;
    activeOccluders = [];
    readingZones = [];
    clearLedgeBitmaps();
    for (const canvas of flakeSprites.values()) releaseBitmap(canvas);
    flakeSprites.clear();
    // 置零释放位图显存，满足热卸载与 L2 内存回收。
    for (const canvas of [bgCanvas.value, fgCanvas.value]) {
        if (canvas !== null) {
            canvas.width = 0;
            canvas.height = 0;
        }
    }
});
</script>

<template>
    <div class="winter-stage__bg" aria-hidden="true" data-winter-glass-bg :data-appearance="context.appearance.value" :data-christmas-scene="christmas.scene">
        <svg v-if="!hideDecorations" class="winter-stage__bokeh" viewBox="0 0 1200 620" preserveAspectRatio="xMidYMid slice">
            <defs>
                <radialGradient id="wg-gold" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stop-color="#f5d061" stop-opacity="0.44" />
                    <stop offset="52%" stop-color="#d4a23a" stop-opacity="0.15" />
                    <stop offset="100%" stop-color="#d4a23a" stop-opacity="0" />
                </radialGradient>
                <radialGradient id="wg-gold-tr" cx="50%" cy="50%" r="50%">
                    <!-- 右上暖金克制收柔并偏外缘，避免叠在右栏深蓝玻璃上发灰橄榄 -->
                    <stop offset="0%" stop-color="#f5d061" stop-opacity="0.30" />
                    <stop offset="52%" stop-color="#d4a23a" stop-opacity="0.10" />
                    <stop offset="100%" stop-color="#d4a23a" stop-opacity="0" />
                </radialGradient>
                <radialGradient id="wg-red" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stop-color="#c93b47" stop-opacity="0.36" />
                    <stop offset="55%" stop-color="#8c202a" stop-opacity="0.12" />
                    <stop offset="100%" stop-color="#8c202a" stop-opacity="0" />
                </radialGradient>
                <radialGradient id="wg-ice" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stop-color="#7cd4f6" stop-opacity="0.38" />
                    <stop offset="55%" stop-color="#2574a9" stop-opacity="0.12" />
                    <stop offset="100%" stop-color="#2574a9" stop-opacity="0" />
                </radialGradient>
                <linearGradient id="wg-aurora" x1="0%" y1="0%" x2="100%" y2="30%">
                    <stop offset="0%" stop-color="#1cb597" stop-opacity="0" />
                    <stop offset="28%" stop-color="#1cb597" stop-opacity="0.22" />
                    <stop offset="58%" stop-color="#3c8ce0" stop-opacity="0.20" />
                    <stop offset="82%" stop-color="#d4b252" stop-opacity="0.10" />
                    <stop offset="100%" stop-color="#1cb597" stop-opacity="0" />
                </linearGradient>
                <radialGradient id="wg-aurora-fade">
                    <stop offset="0%" stop-color="white" stop-opacity="0.95" />
                    <stop offset="42%" stop-color="white" stop-opacity="0.70" />
                    <stop offset="75%" stop-color="white" stop-opacity="0.22" />
                    <stop offset="100%" stop-color="white" stop-opacity="0" />
                </radialGradient>
                <mask id="wg-aurora-shape" maskUnits="userSpaceOnUse" x="-100" y="0" width="1500" height="420">
                    <g fill="url(#wg-aurora-fade)">
                        <ellipse cx="95" cy="172" rx="270" ry="90" transform="rotate(-8 95 172)" />
                        <ellipse cx="370" cy="205" rx="260" ry="88" transform="rotate(7 370 205)" />
                        <ellipse cx="655" cy="177" rx="250" ry="84" transform="rotate(-14 655 177)" />
                        <ellipse cx="940" cy="163" rx="255" ry="80" transform="rotate(8 940 163)" />
                        <ellipse cx="1210" cy="155" rx="260" ry="78" transform="rotate(-8 1210 155)" />
                    </g>
                </mask>
                <linearGradient id="wg-mountain-mist" x2="0%" y2="100%">
                    <stop offset="0%" stop-color="currentColor" stop-opacity="0.92" />
                    <stop offset="65%" stop-color="currentColor" stop-opacity="0.46" />
                    <stop offset="100%" stop-color="currentColor" stop-opacity="0" />
                </linearGradient>
            </defs>
            <!-- 冬夜极光丝带 + 收敛后的冷暖圣诞散景灯火 + 底部双层远山松林剪影，供毛玻璃面板实时采样折射 -->
            <g class="winter-stage__lights">
                <rect x="-80" y="0" width="1360" height="420" fill="url(#wg-aurora)" mask="url(#wg-aurora-shape)" />
                <circle cx="95" cy="130" r="145" fill="url(#wg-gold)" />
                <circle cx="240" cy="390" r="160" fill="url(#wg-ice)" />
                <circle cx="135" cy="525" r="125" fill="url(#wg-red)" />
                <circle cx="1105" cy="100" r="155" fill="url(#wg-gold-tr)" />
                <circle cx="1125" cy="340" r="140" fill="url(#wg-red)" />
                <circle cx="940" cy="495" r="160" fill="url(#wg-ice)" />
                <circle cx="610" cy="65" r="120" fill="url(#wg-gold-tr)" />
            </g>
            <g class="winter-stage__mountains">
                <path
                    d="M-10 510 Q62 437 112 458 T221 463 Q271 416 333 451 T449 468 Q511 439 563 471 T687 463 Q733 421 799 461 T922 462 Q958 426 1019 454 T1135 467 Q1174 445 1210 453 V620 H-10 Z"
                    fill="url(#wg-mountain-mist)" opacity="0.22"
                />
                <path
                    d="M-10 540 C41 527 72 459 120 478 S213 552 271 526 Q326 495 378 523 T499 531 Q545 512 600 533 T719 530 Q772 493 819 517 T908 504 C964 442 996 456 1049 493 S1141 481 1210 526 V620 H-10 Z"
                    fill="url(#wg-mountain-mist)"
                    :opacity="context.appearance.value === 'light' ? 0.30 : 0.56"
                />
            </g>
        </svg>
        <img v-if="christmas.scene === 'shelf'" :src="christmasFir" class="winter-stage__tree winter-stage__tree--shelf" data-winter-glass-tree="shelf" alt="" draggable="false" />
        <div
            v-if="christmas.garland"
            class="winter-stage__garland"
            data-winter-glass-garland
            :style="{left: `${christmas.garland.left}px`, top: `${christmas.garland.top}px`, width: `${christmas.garland.width}px`, height: `${christmas.garland.height}px`}"
        >
            <svg viewBox="0 0 300 30" preserveAspectRatio="none" class="winter-stage__wire">
                <path :d="garlandWire" fill="none" stroke="currentColor" stroke-width="0.7" vector-effect="non-scaling-stroke" />
            </svg>
            <span v-for="(light, index) in garlandLights" :key="index" class="winter-stage__bulb" :data-color="light.color" :style="{left: light.left, top: light.top}"></span>
            <img :src="garlandSprig" class="winter-stage__sprig" alt="" draggable="false" />
        </div>
        <canvas ref="bgCanvas" class="winter-stage__canvas" />
    </div>
    <Teleport v-if="christmas.sidebar" :to="christmas.sidebar.target">
        <span class="winter-stage__sidebar-scene" :data-appearance="context.appearance.value" aria-hidden="true">
            <img :src="christmasFir" class="winter-stage__tree winter-stage__tree--sidebar" data-winter-glass-tree="sidebar" alt="" draggable="false" />
        </span>
    </Teleport>
    <Teleport v-for="corner in iceCorners" :key="corner.side" :to="corner.target ?? 'body'">
        <span class="winter-stage__ice-corner" :class="{'winter-stage__ice-corner--fallback': !corner.target}"
            :data-winter-glass-corner="corner.side" :data-appearance="context.appearance.value" :style="corner.fallbackStyle" aria-hidden="true">
            <img :src="frostImages[context.appearance.value][corner.side]" class="winter-stage__ice-corner-img" alt="" draggable="false" />
        </span>
    </Teleport>
    <Teleport to="body">
        <img
            v-for="(cap, index) in christmas.brands"
            :key="index"
            :src="santaCap"
            class="winter-stage__brand-cap"
            :data-winter-glass-brand-cap="cap.kind"
            :data-appearance="context.appearance.value"
            :style="{left: `${cap.left}px`, top: `${cap.top}px`, width: `${cap.width}px`, height: `${cap.height}px`, zIndex: context.zIndex.foreground}"
            aria-hidden="true"
            alt=""
            draggable="false"
        />
        <canvas
            ref="fgCanvas"
            class="winter-stage__fg"
            :style="{zIndex: context.zIndex.foreground}"
            aria-hidden="true"
            data-winter-glass-stage="active"
            :data-snow-mode="snowMode"
            :data-active-ledges="activeLedgeCount"
            :data-active-occluders="activeOccluderCount"
            :data-brushed-count="brushedCount"
        />
    </Teleport>
</template>

<style scoped>
.winter-stage__bg {
    position: fixed;
    inset: 0;
    z-index: 0;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
}

.winter-stage__bokeh {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 1;
}

.winter-stage__bokeh { color: #051318; }
.winter-stage__bg[data-appearance="light"] .winter-stage__bokeh { color: #4a759e; }

.winter-stage__bg[data-appearance="light"] .winter-stage__bokeh {
    opacity: 0.68;
}

.winter-stage__tree {
    position: absolute;
    display: block;
    object-fit: contain;
    object-position: center bottom;
    pointer-events: none;
    user-select: none;
}

.winter-stage__tree--shelf {
    right: clamp(16px, 3vw, 64px);
    bottom: -2px;
    width: auto;
    height: min(39vh, 350px);
    max-width: 27vw;
    opacity: 0.9;
}

.winter-stage__sidebar-scene {
    /* 面板本身有隔离上下文：负层级落在玻璃面之上、资源树内容之下，不再被 backdrop-filter 吞掉。 */
    position: absolute;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    border-radius: inherit;
    pointer-events: none;
}

.winter-stage__tree--sidebar {
    left: 6px;
    bottom: 5px;
    width: 140px;
    max-width: 85%;
    height: min(27vh, 200px);
    max-height: 35%;
    opacity: 0.28;
    mask-image: linear-gradient(to bottom, transparent, black 22%);
}

.winter-stage__bg[data-appearance="light"] .winter-stage__tree--shelf {
    opacity: 0.86;
    filter: brightness(1.06) saturate(0.92) contrast(0.95);
    mask-image: linear-gradient(to top, transparent, black 10%);
}

.winter-stage__sidebar-scene[data-appearance="light"] .winter-stage__tree--sidebar {
    opacity: 0.2;
}

.winter-stage__garland {
    position: fixed;
    color: rgba(206, 177, 102, 0.55);
    pointer-events: none;
}

.winter-stage__wire {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: visible;
}

.winter-stage__bulb {
    position: absolute;
    transform: translateX(-50%);
    width: 3px;
    height: 4px;
    border-radius: 50%;
    background: #fff2bf;
    box-shadow: 0 0 4px 1px rgba(255, 212, 130, 0.75), 0 0 10px 2px rgba(250, 196, 93, 0.22);
}

.winter-stage__bulb[data-color="red"] {
    background: #ffd5c6;
    box-shadow: 0 0 4px 1px rgba(221, 83, 69, 0.85), 0 0 10px 2px rgba(220, 71, 56, 0.25);
}

.winter-stage__bulb[data-color="sage"] {
    background: #e1f3cc;
    box-shadow: 0 0 4px 1px rgba(157, 196, 123, 0.7), 0 0 10px 2px rgba(117, 164, 101, 0.2);
}

.winter-stage__bg[data-appearance="light"] .winter-stage__garland {
    color: rgba(156, 118, 44, 0.56);
}

.winter-stage__bg[data-appearance="light"] .winter-stage__bulb {
    background: #e6b759;
    box-shadow: 0 0 4px 1px rgb(207 153 61 / 0.58);
}

.winter-stage__bg[data-appearance="light"] .winter-stage__bulb[data-color="red"] {
    background: #d78376;
    box-shadow: 0 0 4px 1px rgb(191 91 76 / 0.46);
}

.winter-stage__bg[data-appearance="light"] .winter-stage__bulb[data-color="sage"] {
    background: #98ac75;
    box-shadow: 0 0 4px 1px rgb(110 139 76 / 0.46);
}

.winter-stage__sprig {
    position: absolute;
    right: -3px;
    top: 0;
    width: 34px;
    height: 12px;
    object-fit: contain;
}

.winter-stage__brand-cap {
    position: fixed;
    display: block;
    pointer-events: none;
    user-select: none;
}

.winter-stage__brand-cap[data-appearance="light"] {
    filter: drop-shadow(0 1px 1.5px rgba(16, 44, 78, 0.24));
}

@media (max-width: 600px) {
    .winter-stage__tree--shelf {
        right: 7px;
        height: min(23vh, 180px);
        max-width: 34vw;
        opacity: 0.52;
    }

    .winter-stage__bg[data-appearance="light"] .winter-stage__tree--shelf {
        opacity: 0.76;
    }

    .winter-stage__bulb {
        width: 2px;
        height: 3px;
    }
}

.winter-stage__ice-corner {
    position: absolute;
    inset: 0;
    z-index: -1;
    overflow: hidden;
    border-radius: inherit;
    pointer-events: none;
    user-select: none;
}

.winter-stage__ice-corner--fallback {
    position: fixed;
    inset: auto;
    border-radius: 0;
}

.winter-stage__ice-corner-img {
    position: absolute;
    top: 0;
    left: 0;
    width: min(108px, 45%);
    height: auto;
    pointer-events: none;
    opacity: 0.56;
}

[data-winter-glass-corner="right"] .winter-stage__ice-corner-img {
    left: auto;
    right: 0;
    opacity: 0.78;
}

.winter-stage__ice-corner--fallback .winter-stage__ice-corner-img {
    width: 100%;
}

[data-winter-glass-corner="left"][data-appearance="light"] .winter-stage__ice-corner-img { opacity: 0.62; }
[data-winter-glass-corner="right"][data-appearance="light"] .winter-stage__ice-corner-img { opacity: 0.74; }

@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
    .winter-stage__tree,
    .winter-stage__garland,
    .winter-stage__brand-cap,
    .winter-stage__ice-corner {
        display: none;
    }
}

.winter-stage__canvas,
.winter-stage__fg {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    user-select: none;
}
</style>

<style>
/* 宿主的 inputFrost 折线是未分层样式，SDK 把插件 CSS 放在 components 层。只提高装饰图层的优先级。 */
:root[data-nb-skin="danieldexter.winter-glass.winter"][data-nb-skin-input-frost] {
    --wg-frost-mist: rgb(158 211 245 / 0.13);
    --wg-frost-glow: rgb(224 244 255 / 0.14);
    --wg-frost-edge: rgb(220 241 255 / 0.21);
}

:root[data-nb-skin="danieldexter.winter-glass.winter"][data-nb-appearance="light"] {
    --wg-frost-mist: rgb(113 190 237 / 0.12);
    --wg-frost-glow: rgb(147 214 252 / 0.16);
    --wg-frost-edge: rgb(123 191 235 / 0.23);
}

:root[data-nb-skin="danieldexter.winter-glass.winter"] .acv-composer__frame {
    --wg-corner-radius: var(--radius-panel);
}

:root[data-nb-skin="danieldexter.winter-glass.winter"][data-nb-skin-input-frost]
    :is(.acv-composer__frame, .nb-ui-control:not([role="combobox"]):not([aria-haspopup]):not(button)) {
    --wg-inner-radius: max(1px, calc(var(--wg-corner-radius, var(--radius-control)) - 1px));
    background-image:
        radial-gradient(circle var(--wg-inner-radius) at 0 0, transparent calc(100% - 1.2px), var(--wg-frost-edge) calc(100% - 0.5px), transparent 100%),
        radial-gradient(ellipse 16px 8px at right bottom, var(--wg-frost-glow), transparent),
        radial-gradient(ellipse 34px 16px at right bottom, var(--wg-frost-mist), transparent) !important;
    background-size: var(--wg-inner-radius) var(--wg-inner-radius), 16px 8px, 34px 16px;
    background-position: right bottom !important;
    background-repeat: no-repeat;
}

@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
    :root[data-nb-skin="danieldexter.winter-glass.winter"][data-nb-skin-input-frost]
        :is(.acv-composer__frame, .nb-ui-control:not([role="combobox"]):not([aria-haspopup]):not(button)) {
        background-image: none !important;
    }
}
</style>
