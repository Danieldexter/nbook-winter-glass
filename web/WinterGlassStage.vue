<script setup lang="ts">
/**
 * 冬夜极光玻璃动态舞台（同名 .md）：仅在本皮肤激活或预览时由工作台挂载。
 * - 背景层（`z-index: -1`，位于 `.nb-workbench-page` 隔离层叠上下文内）：收敛扩散后的冬夜极光灯火散景 + 背景飘雪画布，
 *   落在毛玻璃卡片背后被真实模糊与折射。
 * - 前景层（`<Teleport to="body">`，层级取 `context.zIndex.foreground`，严格 `pointer-events: none` 与 `aria-hidden="true"`）：
 *   1D 高度场卡片顶沿积雪（冷蓝 AO 接触投影 + 圆角收薄 + `#CBD5E1` 立体底边）、边沿滑落雪团、被动 `pointermove` 鼠标扫雪雪粉，
 *   以及输入框打字时的极轻冰晶微闪。
 */

import {computed, onBeforeUnmount, onMounted, ref, shallowRef, watch} from "vue";

import type {ThemeStageContext, ThemeStageLedge, ThemeStageRect} from "@notnotype/nb-plugin-sdk/workbench";

import type {SnowMode, SnowRate} from "../shared/contracts";
import christmasFir from "./assets/christmas-fir.webp";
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
const highContrast = ref(false);
const activeLedgeCount = ref(0);
const activeOccluderCount = ref(0);
const brushedCount = ref(0);
const ICE_CORNER_WIDTH = 62;
const ICE_CORNER_HEIGHT = 35;
const iceCorners = shallowRef<ReadonlyArray<{readonly side: "left" | "right"; readonly x: number; readonly y: number}>>([]);
const christmas = shallowRef<ChristmasLayout>(EMPTY_CHRISTMAS_LAYOUT);
const garlandY = (progress: number): number => 6 + Math.sin(progress * Math.PI * 3) ** 2 * 9;
const garlandWire = computed(() => Array.from({length: 81}, (_, index) => `${index / 80 * 1000},${garlandY(index / 80)}`).join(" "));
const garlandLights = Array.from({length: 12}, (_, index) => {
    const progress = (index + 0.75) / 13;
    return {left: `${progress * 100}%`, top: `${(garlandY(progress) + 3) / 30 * 100}%`, color: index === 4 || index === 10 ? "red" : index === 2 || index === 8 ? "sage" : "warm"};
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
let lastGeometryKey = "";
let activeOccluders: ReadonlyArray<ThemeStageLedge> = [];
let readingZones: ReadonlyArray<ThemeStageRect> = [];
let domObserver: MutationObserver | null = null;
let christmasTrim: ChristmasTrim | null = null;
let mounted = false;

function shouldAnimate(): boolean {
    return mounted && !document.hidden && !reducedMotion.value && !highContrast.value && props.snowMode !== "off";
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
    const key = rects.map((r) => `${r.id}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}:${String(r.zOrder ?? 0)}:${String(r.visibleSpans?.length ?? -1)}`).join("|");
    const changed = key !== lastGeometryKey;
    lastGeometryKey = key;
    activeOccluders = rects.filter((rect) => rect.kind === "dialog" || rect.kind === "popover");
    activeOccluderCount.value = activeOccluders.length;
    syncChristmasTrim();
    if (changed) syncIceCorners(rects);
    if (props.snowMode === "snow-ledge") {
        world.syncLedges(rects, seedInitial, animateRailCollapse);
        activeLedgeCount.value = world.ledges.size;
    } else {
        if (world.ledges.size > 0) world.ledges.clear();
        activeLedgeCount.value = 0;
    }
    readingZones = props.context.readReadingZones?.() ?? [];
    return changed;
}

function syncChristmasTrim(): void {
    const layout = christmasTrim?.sync(!highContrast.value) ?? EMPTY_CHRISTMAS_LAYOUT;
    // 小帽传送到文档顶层，需和积雪一样避开覆盖标题栏的弹窗；原生猫上的帽子由宿主层叠自然遮挡。
    christmas.value = {...layout, brands: layout.brands.filter((cap) => !activeOccluders.some((rect) =>
        cap.left < rect.left + rect.width && cap.left + cap.width > rect.left
        && cap.top < rect.top + rect.height && cap.top + cap.height > rect.top))};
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
    const corners = [
        {side: "left" as const, x: Math.round(left.left + 3), y: Math.round(left.top + 2)},
        {side: "right" as const, x: Math.round(right.left + right.width - ICE_CORNER_WIDTH - 3), y: Math.round(right.top + 2)},
    ];
    iceCorners.value = corners.filter(({x, y}) => !activeOccluders.some((rect) =>
        x < rect.left + rect.width && x + ICE_CORNER_WIDTH > rect.left
        && y < rect.top + rect.height && y + ICE_CORNER_HEIGHT > rect.top));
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
    syncSceneGeometry(world.ledges.size === 0);
    dirtyFrames = Math.max(dirtyFrames, 12);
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
    ctx.beginPath();
    ctx.rect(0, 0, world.width, world.height);
    for (const occ of occluders) {
        traceRoundedRect(ctx, occ.left - 1, occ.top, occ.width + 2, occ.height + 1, occ.radius, occ.radiusRight ?? occ.radius);
    }
    ctx.clip("evenodd");
    return true;
}

function insideReadingZone(x: number, y: number): boolean {
    for (const zone of readingZones) {
        if (x >= zone.left && x <= zone.right && y >= zone.top && y <= zone.bottom) return true;
    }
    return false;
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
                const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, r * 1.9);
                grad.addColorStop(0, `rgba(255, 255, 255, ${Math.min(0.92, alpha * 1.18)})`);
                grad.addColorStop(0.55, `rgba(232, 244, 255, ${alpha * 0.56})`);
                grad.addColorStop(1, "rgba(154, 186, 218, 0)");
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(f.x, f.y, r * 1.9, 0, Math.PI * 2);
                ctx.fill();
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
            const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 2.1);
            grad.addColorStop(0, `rgba(242, 249, 255, ${alpha})`);
            grad.addColorStop(1, "rgba(242, 249, 255, 0)");
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * 2.1, 0, Math.PI * 2);
            ctx.fill();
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
function drawSnowSegment(ctx: CanvasRenderingContext2D, ledge: SnowLedgeState, s: number, e: number, isLight: boolean, t: number): void {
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
        bodyGrad.addColorStop(1, "rgba(176, 206, 234, 0.14)");
    } else {
        bodyGrad.addColorStop(0, `rgba(232, 244, 255, ${0.68 + depthT * 0.12})`);
        bodyGrad.addColorStop(0.55, `rgba(196, 222, 246, ${0.44 + depthT * 0.10})`);
        bodyGrad.addColorStop(1, "rgba(148, 190, 230, 0.08)");
    }

    // 薄雪轻投影（1px 偏移 / 2px 模糊），厚雪逐渐加深，自然贴合玻璃而不显脏重。
    ctx.shadowColor = isLight
        ? `rgba(34, 72, 118, ${0.10 + depthT * 0.08})`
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
        const sparkle = 0.16 + 0.34 * Math.max(0, Math.sin(t * 1.9 + i * 1.3 + ledge.shimmerSeed));
        ctx.fillStyle = `rgba(248, 252, 255, ${sparkle})`;
        ctx.beginPath();
        ctx.arc(p.x, p.edgeY - p.h * 0.62, 0.8, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.restore();
}

function drawLedgeSegments(ctx: CanvasRenderingContext2D, ledge: SnowLedgeState, isLight: boolean, t: number): void {
    if (ledge.visibleSpans.length === 0) return;
    const b = ledge.bins;
    const n = b.length;
    let segStart = -1;
    for (let i = 0; i <= n; i += 1) {
        const localX = (i + 0.5) * BIN_WIDTH;
        const hasSnow = i < n && (b[i] ?? 0) > 0.32 && isLocalXVisible(ledge, localX);
        if (hasSnow && segStart === -1) segStart = i;
        else if (!hasSnow && segStart !== -1) {
            drawSnowSegment(ctx, ledge, segStart, i - 1, isLight, t);
            segStart = -1;
        }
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
    if (!mounted || document.hidden || highContrast.value) return;
    const animate = shouldAnimate();

    // 仅在事件置脏或过渡动画/拖动期间同步几何；若本帧矩形仍在变化则自动续帧，稳定后归零（静止零布局测量）。
    if (dirtyFrames > 0) {
        dirtyFrames -= 1;
        const changed = syncSceneGeometry(world.ledges.size === 0, animate);
        if (changed) dirtyFrames = Math.max(dirtyFrames, 6);
    }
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
    if (rafId === null && mounted && !document.hidden && !highContrast.value) rafId = requestAnimationFrame(tick);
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

function onPointerMove(event: PointerEvent): void {
    // 拖动浮动窗或分栏手柄期间保持遮罩与积雪跟手同步。
    if (event.buttons !== 0) {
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
    pointer.active = false;
    pointer.vx = 0;
    pointer.vy = 0;
}

function onInputTyping(event: Event): void {
    if (!shouldAnimate()) return;
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const control = target.closest(".nb-ui-control, .acv-composer__frame");
    if (!(control instanceof HTMLElement)) return;
    const rect = control.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 10) return;
    const valueLen = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value.length : 0;
    const sparkX = Math.min(rect.right - 14, rect.left + 16 + valueLen * 6);
    world.spawnInputSparks(sparkX, rect.top + rect.height * 0.5);
}

function onVisibilityChange(): void {
    if (!document.hidden) markGeometryDirty();
    syncLoop();
}

watch(() => props.snowMode, (mode) => {
    if (mode !== "snow-ledge") {
        world.ledges.clear();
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

function updateMediaFlags(): void {
    reducedMotion.value = motionQuery?.matches === true;
    highContrast.value = contrastQuery?.matches === true || forcedColorsQuery?.matches === true;
    syncChristmasTrim();
    markGeometryDirty();
    syncLoop();
}

onMounted(() => {
    mounted = true;
    christmasTrim = new ChristmasTrim(santaCap, markGeometryDirty);
    if (typeof window.matchMedia === "function") {
        motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
        contrastQuery = window.matchMedia("(prefers-contrast: more)");
        forcedColorsQuery = window.matchMedia("(forced-colors: active)");
        motionQuery.addEventListener("change", updateMediaFlags);
        contrastQuery.addEventListener("change", updateMediaFlags);
        forcedColorsQuery.addEventListener("change", updateMediaFlags);
        updateMediaFlags();
    }
    if (typeof MutationObserver === "function" && document.body !== null) {
        domObserver = new MutationObserver(markGeometryDirty);
        domObserver.observe(document.body, {childList: true, subtree: true});
    }
    resizeCanvases();
    window.addEventListener("resize", resizeCanvases, {passive: true});
    window.addEventListener("scroll", markGeometryDirty, {passive: true, capture: true});
    window.addEventListener("transitionend", markGeometryDirty, {passive: true, capture: true});
    window.addEventListener("animationend", markGeometryDirty, {passive: true, capture: true});
    window.addEventListener("pointerdown", markGeometryDirty, {passive: true});
    window.addEventListener("keydown", markGeometryDirty, {passive: true});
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
    window.removeEventListener("scroll", markGeometryDirty, {capture: true});
    window.removeEventListener("transitionend", markGeometryDirty, {capture: true});
    window.removeEventListener("animationend", markGeometryDirty, {capture: true});
    window.removeEventListener("pointerdown", markGeometryDirty);
    window.removeEventListener("keydown", markGeometryDirty);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerleave", onPointerLeave);
    window.removeEventListener("input", onInputTyping);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    motionQuery?.removeEventListener("change", updateMediaFlags);
    contrastQuery?.removeEventListener("change", updateMediaFlags);
    forcedColorsQuery?.removeEventListener("change", updateMediaFlags);
    world.ledges.clear();
    world.looseParticles.length = 0;
    activeOccluders = [];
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
        <svg v-if="!highContrast" class="winter-stage__bokeh" viewBox="0 0 1200 620" preserveAspectRatio="xMidYMid slice">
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
            </defs>
            <!-- 冬夜极光丝带 + 收敛后的冷暖圣诞散景灯火 + 底部双层远山松林剪影，供毛玻璃面板实时采样折射 -->
            <g class="winter-stage__lights">
                <path d="M-60,120 C190,30 380,210 660,96 C880,10 1050,140 1280,68 L1280,240 C1030,295 850,175 630,255 C360,348 160,185 -60,260 Z" fill="url(#wg-aurora)" />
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
                    v-if="context.appearance.value === 'light'"
                    d="M0,620 L0,502 L86,448 L170,492 L274,432 L386,488 L492,456 L610,498 L724,440 L842,494 L956,436 L1076,486 L1200,454 L1200,620 Z"
                    fill="#6c96be"
                    opacity="0.22"
                />
                <path
                    d="M0,620 L0,528 L38,476 L74,528 L118,452 L164,522 L210,468 L260,540 L340,502 L415,552 L520,520 L640,556 L770,506 L845,546 L912,464 L968,530 L1026,448 L1082,522 L1138,478 L1200,534 L1200,620 Z"
                    :fill="context.appearance.value === 'light' ? '#4a759e' : '#051318'"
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
            <svg viewBox="0 0 1000 30" preserveAspectRatio="none" class="winter-stage__wire">
                <polyline :points="garlandWire" fill="none" stroke="currentColor" stroke-width="0.7" vector-effect="non-scaling-stroke" />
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
    <Teleport to="body">
        <img
            v-for="(cap, index) in christmas.brands"
            :key="index"
            :src="santaCap"
            class="winter-stage__brand-cap"
            :data-winter-glass-brand-cap="cap.kind"
            :style="{left: `${cap.left}px`, top: `${cap.top}px`, width: `${cap.width}px`, height: `${cap.height}px`, zIndex: context.zIndex.foreground}"
            aria-hidden="true"
            alt=""
            draggable="false"
        />
        <span
            v-for="corner in iceCorners"
            :key="corner.side"
            class="winter-stage__ice-corner"
            :data-winter-glass-corner="corner.side"
            :data-appearance="context.appearance.value"
            :style="{left: `${corner.x}px`, top: `${corner.y}px`, width: `${ICE_CORNER_WIDTH}px`, height: `${ICE_CORNER_HEIGHT}px`, zIndex: context.zIndex.foreground}"
            aria-hidden="true"
        ></span>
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

.winter-stage__lights {
    filter: blur(14px);
}

.winter-stage__mountains {
    filter: blur(2.5px);
}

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
}

.winter-stage__bg[data-appearance="light"] .winter-stage__tree--shelf {
    opacity: 0.66;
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

@media (max-width: 600px) {
    .winter-stage__tree--shelf {
        right: 7px;
        height: min(23vh, 180px);
        max-width: 34vw;
        opacity: 0.52;
    }

    .winter-stage__bg[data-appearance="light"] .winter-stage__tree--shelf {
        opacity: 0.38;
    }

    .winter-stage__bulb {
        width: 2px;
        height: 3px;
    }
}

@media (prefers-contrast: more), (forced-colors: active) {
    .winter-stage__tree,
    .winter-stage__garland,
    .winter-stage__brand-cap {
        display: none;
    }
}

.winter-stage__ice-corner {
    position: fixed;
    pointer-events: none;
    color: rgba(177, 220, 250, 0.72);
    background: radial-gradient(ellipse at 0 0, currentColor 19%, transparent 87%);
    clip-path: path("M 0 18 L 4 14 L 5 9 L 10 6 L 16 5 L 21 1 L 27 2 L 32 0 L 32 0.7 L 27 2.7 L 21.2 1.7 L 16.3 5.7 L 10.4 6.7 L 5.8 9.4 L 4.7 14.6 L 0 19 Z \
        M 4.7 14 L 7.4 17 L 7 23 L 9 27 L 7 33 L 8.3 27 L 6.4 23.4 L 6.7 17.3 L 4.2 14.6 Z \
        M 6.5 22.8 L 3.6 24.6 L 2.6 29 L 2.8 24.4 L 6.4 22 Z \
        M 10 6.5 L 13.8 9.4 L 20.7 8 L 29 10.4 L 34 9.6 L 38.2 12 L 33.9 10.2 L 29 11 L 20.7 8.6 L 13.7 10.1 L 9.7 7 Z \
        M 16 5.4 L 13.1 1.7 L 13.5 0 L 13.6 1.6 L 16.5 5 Z \
        M 20.1 8.2 L 24.1 5.2 L 30 6.1 L 35.4 4.1 L 42 5.2 L 46 2.8 L 46.5 3.1 L 42 5.7 L 35.4 4.7 L 30 6.7 L 24.3 5.8 L 20.6 8.7 Z \
        M 35.1 4.4 L 37.3 1 L 37.7 0 L 37.8 1.2 L 35.7 4.7 Z \
        M 41.8 5.4 L 46.2 7.5 L 52.7 6.4 L 59 8 L 52.6 7 L 46.1 8.1 L 41.6 5.9 Z \
        M 2 20 h 0.7 v 0.7 h -0.7 Z M 10 14 h 0.7 v 0.7 h -0.7 Z M 30 3.7 h 0.7 v 0.7 h -0.7 Z M 16 12 h 0.65 v 0.65 h -0.65 Z");
}

.winter-stage__ice-corner[data-winter-glass-corner="right"] {
    transform: scaleX(-1);
}

.winter-stage__ice-corner[data-appearance="light"] {
    color: rgba(62, 121, 175, 0.60);
}

@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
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
