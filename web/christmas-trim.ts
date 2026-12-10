/**
 * 个人版宿主的临时圣诞装饰。原生品牌节点和动画始终由宿主拥有；这里只附帽、读取装饰位置，并在舞台卸载时撤回。
 * 帽子留在原生头部组里，因此摇头、下沉与跟随鼠标不需要第二条动画循环。
 */

export interface TrimRect {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

export interface BrandCap extends TrimRect {
    readonly kind: "lockup" | "mark";
}

export interface SidebarScene extends TrimRect {
    readonly target: HTMLElement;
}

export interface ChristmasLayout {
    readonly scene: "shelf" | "book" | "none";
    readonly garland: TrimRect | null;
    readonly sidebar: SidebarScene | null;
    readonly brands: ReadonlyArray<BrandCap>;
}

export const EMPTY_CHRISTMAS_LAYOUT: ChristmasLayout = {scene: "none", garland: null, sidebar: null, brands: []};

/**
 * 从头部轮廓的右半边找耳尖，而非依赖成品导出时的固定坐标。坐标留在头部组内，左右耳高低变化与整组姿态互不干扰。
 * 尚未升级的自定义元素或不支持 SVG 几何的环境不附帽，不阻塞宿主渲染。
 */
export function readMoodCapPlacement(face: SVGPathElement): TrimRect | null {
    if (typeof face.getBBox !== "function" || typeof face.getTotalLength !== "function" || typeof face.getPointAtLength !== "function") return null;
    try {
        const box = face.getBBox();
        const length = face.getTotalLength();
        if (box.width <= 0 || !Number.isFinite(length) || length <= 0) return null;
        let ear: {readonly x: number; readonly y: number} | null = null;
        for (let index = 0; index <= 1200; index += 1) {
            const point = face.getPointAtLength(length * index / 1200);
            if (point.x > box.x + box.width / 2 && (ear === null || point.y < ear.y)) ear = {x: point.x, y: point.y};
        }
        if (ear === null) return null;
        const unit = box.width / 138;
        return {left: ear.x - 37 * unit, top: ear.y - 17 * unit, width: 86 * unit, height: 53 * unit};
    } catch {
        // 路径刚被宿主换下时 SVG 几何可能不可读；下一次结构变化会重新尝试，不改写或重建品牌元素。
        return null;
    }
}

class MoodCap {
    private readonly observer: MutationObserver;
    private face: SVGPathElement | null = null;
    private cap: SVGImageElement | null = null;
    private style: HTMLStyleElement | null = null;
    private path = "";

    constructor(private readonly root: ShadowRoot, private readonly capUrl: string, onDirty: () => void) {
        this.observer = new MutationObserver(onDirty);
        this.observe();
    }

    private observe(): void {
        this.observer.disconnect();
        this.observer.observe(this.root, {childList: true, subtree: true});
        // 猫每帧会更新眼睛、尾巴和 transform；只观察头部轮廓，避免装饰跟着原生动画反复测量布局。
        if (this.face !== null) this.observer.observe(this.face, {attributes: true, attributeFilter: ["d"]});
    }

    sync(): void {
        const head = this.root.querySelector<SVGGElement>(".headg");
        const face = head?.querySelector<SVGPathElement>("path") ?? null;
        if (head === null || face === null) return;
        const path = face.getAttribute("d") ?? "";
        if (face === this.face && path === this.path && this.cap?.parentNode === head) return;
        this.cap?.remove();
        this.face = face;
        this.path = path;
        this.observe();
        const placement = readMoodCapPlacement(face);
        if (placement === null) return;
        if (!this.style?.isConnected) {
            this.style = document.createElement("style");
            this.style.dataset.winterGlassCapStyle = "";
            this.style.textContent = "@media (prefers-contrast: more), (forced-colors: active) { [data-winter-glass-mood-cap] { display: none; } }";
            this.root.append(this.style);
        }
        const cap = document.createElementNS("http://www.w3.org/2000/svg", "image");
        cap.setAttribute("href", this.capUrl);
        cap.setAttribute("x", String(placement.left));
        cap.setAttribute("y", String(placement.top));
        cap.setAttribute("width", String(placement.width));
        cap.setAttribute("height", String(placement.height));
        cap.setAttribute("aria-hidden", "true");
        cap.setAttribute("data-winter-glass-mood-cap", "");
        cap.style.pointerEvents = "none";
        head.append(cap);
        this.cap = cap;
    }

    dispose(): void {
        this.observer.disconnect();
        this.cap?.remove();
        this.style?.remove();
    }
}

/** 只读真实可见品牌，跳过标题栏的 inert 测量副本和正文空态水印。 */
export function readChristmasLayout(): ChristmasLayout {
    const brands: BrandCap[] = [];
    for (const brand of document.querySelectorAll<HTMLElement>(".bookshelf-page__lockup, [data-titlebar-brand] .nb-brand-lockup, [data-titlebar-brand] .nb-brand-mark, .desktop-frame__mark")) {
        if (brand.closest("[inert], [data-measure]")) continue;
        const rect = brand.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
        const kind = brand.classList.contains("nb-brand-mark") ? "mark" : "lockup";
        // 品牌成品 viewBox 的耳尖与头宽。这里只定位独立帽子，不复制或改写 logo。
        const geometry = kind === "lockup"
            ? {height: 165.88, earX: 111.8, earY: 26, headWidth: 110.65}
            : {height: 90.7, earX: 62.85, earY: 14.45, headWidth: 60.5};
        const scale = rect.height / geometry.height;
        const unit = geometry.headWidth / 138;
        brands.push({kind, left: rect.left + (geometry.earX - 37 * unit) * scale, top: rect.top + (geometry.earY - 17 * unit) * scale, width: 86 * unit * scale, height: 53 * unit * scale});
    }

    const shelf = document.querySelector<HTMLElement>("[data-bookshelf-page]");
    if (shelf !== null) {
        const desk = shelf.querySelector<HTMLElement>("[data-shelf-desk]")?.getBoundingClientRect();
        const tools = shelf.querySelector<HTMLElement>(".bookshelf-page__shelf-head")?.getBoundingClientRect();
        let garland: TrimRect | null = null;
        if (desk && tools && desk.width > 0) {
            const top = desk.bottom + 1;
            const height = Math.min(30, tools.top - top - 1);
            const width = Math.min(desk.width - 12, window.innerWidth <= 600 ? desk.width - 12 : 820);
            if (height >= 8 && width >= 120 && top + height > 0 && top < window.innerHeight) garland = {left: desk.left + 6, top, width, height};
        }
        return {scene: "shelf", garland, sidebar: null, brands};
    }

    const sidebar = document.querySelector<HTMLElement>('[data-panel-name="sidebar"][data-nb-snow-ledge="shell-card"]');
    if (sidebar !== null) {
        const card = sidebar.getBoundingClientRect();
        const frame = sidebar.closest("[data-leaf]")?.getBoundingClientRect() ?? card;
        const left = Math.max(0, card.left, frame.left);
        const right = Math.min(window.innerWidth, card.right, frame.right);
        const top = Math.max(0, card.top, frame.top);
        const bottom = Math.min(window.innerHeight, card.bottom, frame.bottom);
        if (right > left && bottom > top) return {scene: "book", garland: null, sidebar: {left, top, width: right - left, height: bottom - top, target: sidebar}, brands};
    }
    return {scene: "none", garland: null, sidebar: null, brands};
}

export class ChristmasTrim {
    private readonly moods = new Map<HTMLElement, MoodCap>();
    private disposed = false;

    constructor(private readonly capUrl: string, private readonly onDirty: () => void) {
        // Vue 可以先挂自定义元素、品牌脚本再完成注册；仅在这次舞台还活着时补一次同步。
        if (typeof customElements !== "undefined") void customElements.whenDefined("neurobook-mood").then(() => {
            if (!this.disposed) this.onDirty();
        });
    }

    sync(enabled = true): ChristmasLayout {
        const live = enabled ? new Set(document.querySelectorAll<HTMLElement>("neurobook-mood")) : new Set<HTMLElement>();
        for (const [host, cap] of this.moods) {
            if (!live.has(host)) {
                cap.dispose();
                this.moods.delete(host);
            }
        }
        for (const host of live) {
            if (host.shadowRoot === null) continue;
            let cap = this.moods.get(host);
            if (cap === undefined) {
                cap = new MoodCap(host.shadowRoot, this.capUrl, this.onDirty);
                this.moods.set(host, cap);
            }
            cap.sync();
        }
        return enabled ? readChristmasLayout() : EMPTY_CHRISTMAS_LAYOUT;
    }

    dispose(): void {
        this.disposed = true;
        for (const cap of this.moods.values()) cap.dispose();
        this.moods.clear();
    }
}
