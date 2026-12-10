/**
 * 冬夜极光玻璃的纯 TS 飘雪与卡片顶沿积雪物理核（无 DOM 依赖，可独立单测）。
 *
 * - 1D 高度场（每 `BIN_WIDTH = 4px` 一格）：落雪按高斯核平缓堆叠；相邻格超休止角时向两侧松弛；
 * - 圆角收薄（`cornerFactor`）：贴近卡片左右圆角自然收薄并降临界承载，雪被推到圆角外即沿边沿滑落；
 * - 鼠标扫雪（`brushAt`）：按指针速度向量剥离并侧推积雪、扬起雪粉；
 * - 一键抖落（`shakeAll`）与输入框打字冰晶微闪（`spawnInputSparks`）。
 */

import type {ThemeStageLedge, ThemeStageSpan} from "@notnotype/nb-plugin-sdk/workbench";

import type {SnowMode, SnowRate} from "../shared/contracts";

export const BIN_WIDTH = 4;
/** 严格限制在 7px 卡片呼吸间距内的积雪临界高度，绝不向上溢出遮挡标题栏或文字。 */
export const MAX_SNOW_HEIGHT = 5.6;
const MAX_LOOSE_PARTICLES = 220;

export interface SnowSurface extends ThemeStageLedge {
    readonly collapseSide?: "left" | "right";
}

export const RATE_MULTIPLIER: Readonly<Record<SnowRate, number>> = {
    slow: 0.75,
    normal: 1.75,
    brisk: 4.0,
};

export interface SnowFlake {
    x: number;
    y: number;
    r: number;
    vy: number;
    vx: number;
    alpha: number;
    swayAmp: number;
    swayFreq: number;
    phase: number;
    soft: boolean;
}

export interface LooseSnowParticle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    r: number;
    alpha: number;
    life: number;
    maxLife: number;
    gravity: number;
    drag: number;
    kind: "clump" | "powder" | "spark";
}

export interface SnowLedgeState {
    readonly id: string;
    readonly kind: ThemeStageLedge["kind"];
    collapseSide: SnowSurface["collapseSide"];
    x: number;
    y: number;
    w: number;
    radiusLeft: number;
    radiusRight: number;
    zOrder: number;
    visibleSpans: ReadonlyArray<ThemeStageSpan>;
    readonly bins: Float32Array;
    readonly shimmerSeed: number;
}

/** 判断某局部横向位置是否落在承接面的可见区间内（未被上方弹窗/浮层遮挡）。 */
export function isLocalXVisible(ledge: Pick<SnowLedgeState, "visibleSpans">, localX: number): boolean {
    for (const span of ledge.visibleSpans) {
        if (localX >= span.start && localX <= span.end) return true;
    }
    return false;
}

/** 计算贴合玻璃卡片真实顶边圆弧的竖向偏移（0 = 平直顶边；在圆角肩部沿真实圆弧向下弯曲）。 */
export function glassEdgeOffsetY(localX: number, width: number, radiusLeft: number, radiusRight: number): number {
    const rL = Math.max(0, Math.min(radiusLeft, width * 0.45));
    const rR = Math.max(0, Math.min(radiusRight, width * 0.45));
    if (rL > 0 && localX < rL) {
        const dx = rL - Math.max(0, localX);
        return rL - Math.sqrt(Math.max(0, rL * rL - dx * dx));
    }
    const fromRight = width - localX;
    if (rR > 0 && fromRight < rR) {
        const dx = rR - Math.max(0, fromRight);
        return rR - Math.sqrt(Math.max(0, rR * rR - dx * dx));
    }
    return 0;
}

/** 圆角边缘 smoothstep 收薄系数（0..1）：末端 6–10px 顺左右独立圆角自然收薄到零；拼接直边（radius = 0）保持饱满。 */
export function cornerFactor(index: number, count: number, radiusLeft: number, radiusRight = radiusLeft): number {
    const leftRatio = radiusLeft <= 0 ? 1 : Math.min(1, (index + 0.5) / Math.max(2.6, (radiusLeft * 1.65) / BIN_WIDTH));
    const rightRatio = radiusRight <= 0 ? 1 : Math.min(1, (count - 0.5 - index) / Math.max(2.6, (radiusRight * 1.65) / BIN_WIDTH));
    const t = Math.max(0, Math.min(leftRatio, rightRatio));
    return t * t * (3 - 2 * t);
}

export class SnowWorld {
    width = 1280;
    height = 720;
    bgFlakes: SnowFlake[] = [];
    fgFlakes: SnowFlake[] = [];
    readonly looseParticles: LooseSnowParticle[] = [];
    readonly ledges = new Map<string, SnowLedgeState>();
    brushedCount = 0;
    edgeDropCount = 0;
    readonly #rand: () => number;

    constructor(rand: () => number = Math.random) {
        this.#rand = rand;
        this.resize(this.width, this.height);
    }

    resize(width: number, height: number): void {
        this.width = Math.max(320, Math.round(width));
        this.height = Math.max(240, Math.round(height));
        const narrow = this.width < 768;
        // 稀疏克制的三层景深飘雪：避免全屏密集噪点感，营造安静冬夜。
        const targetBg = narrow ? 12 : 28;
        const targetFg = narrow ? 6 : 14;
        if (this.bgFlakes.length !== targetBg) {
            this.bgFlakes = Array.from({length: targetBg}, () => this.#createFlake(false));
        }
        if (this.fgFlakes.length !== targetFg) {
            this.fgFlakes = Array.from({length: targetFg}, () => this.#createFlake(true));
        }
    }

    syncLedges(rects: ReadonlyArray<SnowSurface>, seedInitial = false, animateRailCollapse = false): void {
        const seen = new Set<string>();
        for (const rect of rects) {
            if (rect.width < 24 || rect.height < 24) continue;
            seen.add(rect.id);
            const count = Math.max(8, Math.floor(rect.width / BIN_WIDTH));
            const rL = rect.radius;
            const rR = rect.radiusRight ?? rect.radius;
            const existing = this.ledges.get(rect.id);
            if (animateRailCollapse && existing !== undefined && rect.collapseSide !== undefined && rect.collapseSide === existing.collapseSide) {
                const travel = rect.collapseSide === "left"
                    ? (existing.x + existing.w) - (rect.left + rect.width)
                    : rect.left - existing.x;
                if (travel >= BIN_WIDTH && rect.width < existing.w) this.#spillRailSnow(existing, travel);
            }
            const zOrder = rect.zOrder ?? 0;
            const visibleSpans: ReadonlyArray<ThemeStageSpan> = rect.visibleSpans ?? [{start: 0, end: rect.width}];
            if (existing !== undefined && existing.bins.length === count) {
                existing.collapseSide = rect.collapseSide;
                existing.x = rect.left;
                existing.y = rect.top;
                existing.w = rect.width;
                existing.radiusLeft = rL;
                existing.radiusRight = rR;
                existing.zOrder = zOrder;
                existing.visibleSpans = visibleSpans;
                continue;
            }
            const bins = new Float32Array(count);
            if (existing !== undefined) {
                // 宽度改变时按比例插值保留已有积雪，不闪空。
                for (let i = 0; i < count; i += 1) {
                    const oldIndex = Math.min(existing.bins.length - 1, Math.floor((i / count) * existing.bins.length));
                    bins[i] = existing.bins[oldIndex] ?? 0;
                }
            } else if (seedInitial) {
                const phaseA = this.#rand() * Math.PI * 2;
                const phaseB = this.#rand() * Math.PI * 2;
                const thinScale = rect.kind === "notice-card" ? 0.55 : rect.kind === "dialog" || rect.kind === "popover" ? 0.65 : 1;
                for (let i = 0; i < count; i += 1) {
                    const u = i / Math.max(1, count - 1);
                    const cf = cornerFactor(i, count, rL, rR);
                    const wave = (1.55 + Math.sin(u * Math.PI * 2.4 + phaseA) * 0.52 + Math.cos(u * Math.PI * 5 + phaseB) * 0.25) * thinScale;
                    bins[i] = Math.max(0.12, wave * cf);
                }
            }
            this.ledges.set(rect.id, {
                id: rect.id,
                kind: rect.kind,
                collapseSide: rect.collapseSide,
                x: rect.left,
                y: rect.top,
                w: rect.width,
                radiusLeft: rL,
                radiusRight: rR,
                zOrder,
                visibleSpans,
                bins,
                shimmerSeed: existing?.shimmerSeed ?? this.#rand() * 10,
            });
        }
        for (const [id, ledge] of this.ledges) {
            if (seen.has(id)) continue;
            if (animateRailCollapse && ledge.collapseSide !== undefined) this.#spillRailSnow(ledge, ledge.w);
            this.ledges.delete(id);
        }
    }

    /** 轨道缩窄时，高度场随边沿压缩。只把被回收一侧的可见薄雪扬成碎雪。 */
    #spillRailSnow(ledge: SnowLedgeState, travel: number): void {
        const toLeft = ledge.collapseSide === "left";
        const bins = Math.min(ledge.bins.length, Math.ceil(travel / BIN_WIDTH));
        let snow = 0;
        for (let offset = 0; offset < bins; offset += 1) {
            const i = toLeft ? ledge.bins.length - 1 - offset : offset;
            if (isLocalXVisible(ledge, (i + 0.5) * BIN_WIDTH)) snow += ledge.bins[i] ?? 0;
        }
        if (snow < 0.65) return;
        const distance = Math.min(travel, ledge.w * 0.65);
        const x = toLeft ? Math.max(20, ledge.x + ledge.w - distance) : Math.min(ledge.x + distance, this.width - 20);
        const vx = (toLeft ? -1 : 1) * Math.min(105, 48 + travel * 2);
        this.#spawnLoose(x, ledge.y + 1, vx, 14, 1.2, Math.min(3, Math.ceil(snow / 6)), "powder");
    }

    /** 往某张卡片局部 x 处高斯堆雪，保证雪丘蓬松圆润。 */
    depositSnow(ledge: SnowLedgeState, localX: number, amount: number): void {
        const idx = Math.floor(localX / BIN_WIDTH);
        if (idx < 0 || idx >= ledge.bins.length) return;
        const spread = [0.22, 0.58, 1.0, 0.58, 0.22];
        for (let k = -2; k <= 2; k += 1) {
            const j = idx + k;
            if (j >= 0 && j < ledge.bins.length) {
                const cf = 0.2 + 0.8 * cornerFactor(j, ledge.bins.length, ledge.radiusLeft, ledge.radiusRight);
                ledge.bins[j] = (ledge.bins[j] ?? 0) + amount * (spread[k + 2] ?? 0) * cf;
            }
        }
    }

    /** 鼠标划过卡片顶部雪檐时按速度向量扫雪、侧推并扬起雪粉。 */
    brushAt(x: number, y: number, vx: number, vy: number): boolean {
        const speed = Math.hypot(vx, vy);
        if (speed < 1.2) return false;
        const brushRadius = 26;
        let brushedAny = false;
        for (const ledge of this.ledges.values()) {
            if (ledge.visibleSpans.length === 0) continue;
            if (x < ledge.x - brushRadius || x > ledge.x + ledge.w + brushRadius) continue;
            if (y < ledge.y - 24 || y > ledge.y + 20) continue;
            const startIdx = Math.max(0, Math.floor((x - ledge.x - brushRadius) / BIN_WIDTH));
            const endIdx = Math.min(ledge.bins.length - 1, Math.ceil((x - ledge.x + brushRadius) / BIN_WIDTH));
            const dir = vx >= 0 ? 1 : -1;
            let removedTotal = 0;
            for (let i = startIdx; i <= endIdx; i += 1) {
                const localX = (i + 0.5) * BIN_WIDTH;
                if (!isLocalXVisible(ledge, localX)) continue;
                const cellX = ledge.x + localX;
                const dist = Math.abs(cellX - x);
                const current = ledge.bins[i] ?? 0;
                if (dist > brushRadius || current <= 0.22) continue;
                const falloff = 1 - dist / brushRadius;
                const sweep = Math.min(current, current * (0.46 + Math.min(0.44, speed * 0.015)) * falloff);
                if (sweep <= 0.1) continue;
                ledge.bins[i] = Math.max(0, current - sweep);
                removedTotal += sweep;
                const pushIdx = i + dir * 3;
                if (pushIdx >= 0 && pushIdx < ledge.bins.length) {
                    ledge.bins[pushIdx] = Math.min(MAX_SNOW_HEIGHT + 1.2, (ledge.bins[pushIdx] ?? 0) + sweep * 0.22);
                } else {
                    this.#spawnLoose(cellX, ledge.y, vx * 5.0, Math.min(10, vy * 2.4 - 22), 2.0, 1, "clump");
                }
            }
            if (removedTotal > 0.55) {
                this.brushedCount += 1;
                brushedAny = true;
                const burst = Math.min(7, Math.ceil(removedTotal * 0.8));
                this.#spawnLoose(
                    x,
                    ledge.y - 1,
                    Math.max(-175, Math.min(175, vx * 4.6)),
                    Math.max(-105, Math.min(55, vy * 2.5 - 32)),
                    1.5,
                    burst,
                    "powder",
                );
                if (removedTotal > 2.2) {
                    this.#spawnLoose(x, ledge.y + 1, vx * 3.2, -16, 2.2, 1, "clump");
                }
            }
        }
        return brushedAny;
    }

    /** 抖落所有卡片上的积雪，化作柔和雪团向下飘落。 */
    shakeAll(): void {
        for (const ledge of this.ledges.values()) {
            for (let i = 0; i < ledge.bins.length; i += 4) {
                if ((ledge.bins[i] ?? 0) > 0.8) {
                    this.#spawnLoose(ledge.x + i * BIN_WIDTH, ledge.y + 1, (this.#rand() - 0.5) * 36, 12 + this.#rand() * 22, 2.1, 1, "clump");
                }
            }
            ledge.bins.fill(0);
        }
    }

    /** 输入框打字时在其周边扬起极轻 3~4 粒冰晶微闪（绝不遮挡正文）。 */
    spawnInputSparks(x: number, y: number): void {
        this.#spawnLoose(x, y, 0, -24, 1.2, 4, "spark");
    }

    /** 推进一帧物理；`mode === "off"` 或 `dt <= 0` 不做任何推进。 */
    step(rawDt: number, t: number, mode: SnowMode, rate: SnowRate, pointer?: {readonly x: number; readonly y: number; readonly vx: number; readonly vy: number; readonly active: boolean}): void {
        if (mode === "off" || rawDt <= 0) return;
        const dt = Math.min(rawDt, 0.05);
        const speedFactor = RATE_MULTIPLIER[rate];

        this.#stepFlakes(this.bgFlakes, dt, t, speedFactor, false);
        this.#stepFlakes(this.fgFlakes, dt, t, speedFactor, mode === "snow-ledge", pointer);

        if (mode === "snow-ledge") {
            this.#stepLedges(dt, speedFactor);
        }
        this.#stepLoose(dt);
    }

    #createFlake(isForeground: boolean): SnowFlake {
        // 三层景深：远景 1~1.5px 极慢、中景 2~3px 柔和微光摇摆、少量近景 3.5~4.5px 径向散景模糊。
        const depth = isForeground ? (this.#rand() < 0.68 ? 1 : 2) : (this.#rand() < 0.62 ? 0 : 1);
        const r = depth === 0 ? 1.0 + this.#rand() * 0.5 : depth === 1 ? 2.0 + this.#rand() * 1.0 : 3.5 + this.#rand() * 1.0;
        const vy = depth === 0 ? 10 + this.#rand() * 8 : depth === 1 ? 20 + this.#rand() * 12 : 30 + this.#rand() * 12;
        const alpha = depth === 0 ? 0.18 + this.#rand() * 0.12 : depth === 1 ? 0.30 + this.#rand() * 0.16 : 0.22 + this.#rand() * 0.14;
        return {
            x: this.#rand() * this.width,
            y: this.#rand() * this.height,
            r,
            vy,
            vx: 0,
            alpha,
            swayAmp: depth === 0 ? 4 + this.#rand() * 6 : 8 + this.#rand() * 12,
            swayFreq: 0.40 + this.#rand() * 0.62,
            phase: this.#rand() * Math.PI * 2,
            soft: depth >= 1,
        };
    }

    #stepFlakes(flakes: SnowFlake[], dt: number, t: number, speedFactor: number, checkLanding: boolean, pointer?: {readonly x: number; readonly y: number; readonly vx: number; readonly vy: number; readonly active: boolean}): void {
        for (const f of flakes) {
            const sway = Math.sin(t * f.swayFreq + f.phase) * f.swayAmp;
            if (checkLanding && pointer?.active) {
                const dx = f.x - pointer.x;
                const dy = f.y - pointer.y;
                const d2 = dx * dx + dy * dy;
                if (d2 < 2400) f.vx += pointer.vx * 0.85 * (1 - Math.sqrt(d2) / 49);
            }
            f.vx *= 0.94;
            const nextY = f.y + f.vy * dt * (0.78 + speedFactor * 0.14);
            const nextX = f.x + (sway + f.vx) * dt;

            let landed = false;
            if (checkLanding) {
                for (const ledge of this.ledges.values()) {
                    const localX = nextX - ledge.x;
                    if (localX >= 2 && localX <= ledge.w - 2 && isLocalXVisible(ledge, localX)) {
                        const idx = Math.floor(localX / BIN_WIDTH);
                        const topY = ledge.y - (ledge.bins[idx] ?? 0);
                        if (f.y <= topY + 2 && nextY >= topY - 1) {
                            this.depositSnow(ledge, localX, (0.38 + f.r * 0.24) * Math.min(2.2, 0.7 + speedFactor * 0.38));
                            f.y = -f.r * 2 - this.#rand() * 24;
                            f.x = this.#rand() * this.width;
                            f.vx = 0;
                            landed = true;
                            break;
                        }
                    }
                }
            }
            if (!landed) {
                f.y = nextY;
                f.x = nextX;
                if (f.y - f.r > this.height) {
                    f.y = -f.r * 2;
                    f.x = this.#rand() * this.width;
                    f.vx = 0;
                }
                if (f.x < -12) f.x = this.width + 10;
                if (f.x > this.width + 12) f.x = -10;
            }
        }
    }

    #stepLedges(dt: number, speedFactor: number): void {
        const passiveAdd = 0.18 * speedFactor * dt;
        const maxSlope = 0.62;
        for (const ledge of this.ledges.values()) {
            if (ledge.visibleSpans.length === 0) continue;
            const b = ledge.bins;
            const n = b.length;
            if (this.#rand() < Math.min(0.8, 0.22 * speedFactor)) {
                const localX = this.#rand() * ledge.w;
                if (isLocalXVisible(ledge, localX)) this.depositSnow(ledge, localX, passiveAdd * 2.0);
            }
            for (let pass = 0; pass < 2; pass += 1) {
                for (let i = 0; i < n - 1; i += 1) {
                    const diff = (b[i] ?? 0) - (b[i + 1] ?? 0);
                    if (Math.abs(diff) > maxSlope) {
                        const transfer = (diff - Math.sign(diff) * maxSlope) * 0.28;
                        b[i] = (b[i] ?? 0) - transfer;
                        b[i + 1] = (b[i + 1] ?? 0) + transfer;
                    }
                }
            }
            const edgeCap = 2.6;
            if ((b[0] ?? 0) > edgeCap) {
                const spill = (b[0] ?? 0) - edgeCap * 0.5;
                b[0] = (b[0] ?? 0) - spill;
                if (b[1] !== undefined) b[1] *= 0.86;
                this.#spawnLoose(ledge.x + 3, ledge.y + 4, -16 - this.#rand() * 22, 18, 2.2, 2, "clump");
                this.#spawnLoose(ledge.x + 4, ledge.y + 2, -10, 8, 1.3, 3, "powder");
                this.edgeDropCount += 1;
            }
            if ((b[n - 1] ?? 0) > edgeCap) {
                const spill = (b[n - 1] ?? 0) - edgeCap * 0.5;
                b[n - 1] = (b[n - 1] ?? 0) - spill;
                if (b[n - 2] !== undefined) b[n - 2] *= 0.86;
                this.#spawnLoose(ledge.x + ledge.w - 3, ledge.y + 4, 16 + this.#rand() * 22, 18, 2.2, 2, "clump");
                this.#spawnLoose(ledge.x + ledge.w - 4, ledge.y + 2, 10, 8, 1.3, 3, "powder");
                this.edgeDropCount += 1;
            }
            for (let i = 2; i < n - 2; i += 1) {
                const limitScale = ledge.kind === "notice-card" ? 0.55 : 1;
                const cap = MAX_SNOW_HEIGHT * limitScale * (0.42 + 0.58 * cornerFactor(i, n, ledge.radiusLeft, ledge.radiusRight));
                if ((b[i] ?? 0) > cap) {
                    const dropAmount = 2.8 + this.#rand() * 2.0;
                    for (let k = -2; k <= 2; k += 1) {
                        const weight = k === 0 ? 1 : Math.abs(k) === 1 ? 0.7 : 0.36;
                        b[i + k] = Math.max(1.0, (b[i + k] ?? 0) - dropAmount * weight);
                    }
                    const worldX = ledge.x + i * BIN_WIDTH + BIN_WIDTH * 0.5;
                    const sideDrift = (i < n * 0.5 ? -1 : 1) * (10 + this.#rand() * 16);
                    this.#spawnLoose(worldX, ledge.y + 1, sideDrift, 20, 2.3, 2, "clump");
                    this.#spawnLoose(worldX, ledge.y, sideDrift * 0.6, 10, 1.3, 4, "powder");
                    this.edgeDropCount += 1;
                }
            }
        }
    }

    #stepLoose(dt: number): void {
        for (let i = this.looseParticles.length - 1; i >= 0; i -= 1) {
            const p = this.looseParticles[i]!;
            p.life += dt;
            if (p.life >= p.maxLife || p.y > this.height + 24) {
                this.looseParticles.splice(i, 1);
                continue;
            }
            p.vy += p.gravity * dt;
            p.vx *= p.drag;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
        }
    }

    #spawnLoose(x: number, y: number, vx: number, vy: number, size: number, count: number, kind: LooseSnowParticle["kind"]): void {
        for (let i = 0; i < count; i += 1) {
            if (this.looseParticles.length >= MAX_LOOSE_PARTICLES) this.looseParticles.shift();
            const spreadVx = kind === "clump" ? 26 : kind === "spark" ? 42 : 52;
            const spreadVy = kind === "clump" ? 18 : kind === "spark" ? 24 : 38;
            this.looseParticles.push({
                x: x + (this.#rand() - 0.5) * 6,
                y: y + (this.#rand() - 0.5) * 3,
                vx: vx + (this.#rand() - 0.5) * spreadVx,
                vy: vy + (this.#rand() - 0.5) * spreadVy,
                r: kind === "clump" ? size * (0.85 + this.#rand() * 0.5) : kind === "spark" ? 0.9 + this.#rand() * 1.0 : 1.0 + this.#rand() * 1.5,
                alpha: kind === "clump" ? 0.86 : kind === "spark" ? 0.82 : 0.60 + this.#rand() * 0.28,
                life: 0,
                maxLife: kind === "clump" ? 1.7 + this.#rand() * 1.3 : kind === "spark" ? 0.55 + this.#rand() * 0.35 : 0.85 + this.#rand() * 0.85,
                gravity: kind === "clump" ? 215 : kind === "spark" ? 48 : 118,
                drag: kind === "clump" ? 0.985 : 0.96,
                kind,
            });
        }
    }
}
