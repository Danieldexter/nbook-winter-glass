/** 圣诞装饰只叠加、不接管品牌，并随页面、Shadow DOM 重建和舞台生命周期回收。 */
import {afterEach, describe, expect, it, vi} from "vitest";

import {ChristmasTrim, readChristmasLayout, readMoodCapPlacement} from "./christmas-trim";
import type {TrimRect} from "./christmas-trim";

const fixtures: HTMLElement[] = [];
const trims: ChristmasTrim[] = [];

afterEach(() => {
    for (const trim of trims.splice(0)) trim.dispose();
    for (const fixture of fixtures.splice(0)) fixture.remove();
});

function fixture(markup: string): HTMLDivElement {
    const root = document.createElement("div");
    root.innerHTML = markup;
    document.body.append(root);
    fixtures.push(root);
    return root;
}

function rect(element: Element, box: TrimRect): void {
    element.getBoundingClientRect = () => ({...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => box});
}

/** happy-dom 没有 SVG 路径测量；场地仅提供浏览器的三个几何入口，轮廓的右耳明确低于左耳。 */
function drawNativeCat(root: ShadowRoot): {head: SVGGElement; face: SVGPathElement; book: Element; halo: Element} {
    root.innerHTML = '<svg><g class="headg"><path d="native-head" /></g><g data-part="book"><path /></g><g class="halo"><path /></g></svg>';
    const head = root.querySelector<SVGGElement>(".headg")!;
    const face = head.querySelector<SVGPathElement>("path")!;
    Object.defineProperties(face, {
        getBBox: {value: () => ({x: 10, y: 4, width: face.getAttribute("d") === "wider-head" ? 100 : 80, height: 60})},
        getTotalLength: {value: () => 100},
        getPointAtLength: {value: (position: number) => position < 50 ? {x: 20, y: 4} : {x: 80, y: 10}},
    });
    return {head, face, book: root.querySelector("[data-part=book]")!, halo: root.querySelector(".halo")!};
}

describe("ChristmasTrim", () => {
    it.each([0.785, 0.817, 0.843, 0.871, 0.907])("非恒定右耳轮廓 %s 与原 1201 点定位一致，几何调用不超过 100 次", (tip) => {
        const face = document.createElementNS("http://www.w3.org/2000/svg", "path");
        const pointAt = (position: number) => {
            const t = position / 1200;
            return {x: 87 + 69 * Math.cos(t * Math.PI * 2), y: 45 + 30 * Math.sin(t * Math.PI * 2) - 26 * Math.exp(-(((t - tip) / 0.025) ** 2))};
        };
        const getPoint = vi.fn(pointAt);
        Object.defineProperties(face, {
            getBBox: {value: () => ({x: 18, y: 0, width: 138, height: 80})},
            getTotalLength: {value: () => 1200},
            getPointAtLength: {value: getPoint},
        });
        let ear = {x: 0, y: Infinity};
        for (let index = 0; index <= 1200; index += 1) {
            const point = pointAt(index);
            if (point.x > 87 && point.y < ear.y) ear = point;
        }
        const placement = readMoodCapPlacement(face)!;
        expect(Math.abs(placement.left - (ear.x - 37))).toBeLessThanOrEqual(0.5);
        expect(Math.abs(placement.top - (ear.y - 17))).toBeLessThanOrEqual(0.5);
        expect(placement.width).toBe(86);
        expect(placement.height).toBe(53);
        expect(getPoint.mock.calls.length).toBeLessThanOrEqual(100);
        expect(getPoint.mock.calls.length).toBeGreaterThan(49);
    });

    it("稳定装饰复用布局对象，品牌几何独立改变时更新布局", () => {
        const root = fixture('<header data-titlebar-brand><span class="nb-brand-mark"></span></header>');
        const brand = root.querySelector(".nb-brand-mark")!;
        rect(brand, {left: 20, top: 8, width: 24, height: 24});
        const trim = new ChristmasTrim("cap", () => undefined);
        trims.push(trim);
        const first = trim.sync();
        expect(trim.sync()).toBe(first);
        rect(brand, {left: 40, top: 8, width: 24, height: 24});
        const moved = trim.sync();
        expect(moved).not.toBe(first);
        expect(moved.brands[0]!.left - first.brands[0]!.left).toBe(20);
        expect(trim.sync()).toBe(moved);
    });

    it("帽子落在原生右耳并随头部组保留，轮廓与 Shadow DOM 换新后重新附帽", async () => {
        const host = document.createElement("neurobook-mood");
        document.body.append(host);
        fixtures.push(host);
        const shadow = host.attachShadow({mode: "open"});
        const native = drawNativeCat(shadow);
        const placement = readMoodCapPlacement(native.face);
        expect(placement?.left).toBeCloseTo(58.55, 2);
        expect(placement?.top).toBeCloseTo(0.145, 2);

        const trim: ChristmasTrim = new ChristmasTrim("data:image/webp;base64,cap", () => trim.sync());
        trims.push(trim);
        trim.sync();
        const cap = shadow.querySelector("[data-winter-glass-mood-cap]")!;
        expect(cap.parentElement).toBe(native.head);
        expect(cap.getAttribute("aria-hidden")).toBe("true");
        expect(cap.getAttribute("style")).toContain("pointer-events: none");
        expect(shadow.querySelector("[data-part=book]")).toBe(native.book);
        expect(shadow.querySelector(".halo")).toBe(native.halo);

        native.head.setAttribute("transform", "translate(0 3) rotate(-12 50 30)");
        trim.sync();
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")).toBe(cap);
        expect(native.head.getAttribute("transform")).toBe("translate(0 3) rotate(-12 50 30)");
        native.face.setAttribute("d", "wider-head");
        await vi.waitFor(() => expect(Number(shadow.querySelector("[data-winter-glass-mood-cap]")?.getAttribute("width"))).toBeGreaterThan(60));

        const rebuilt = drawNativeCat(shadow);
        await vi.waitFor(() => expect(shadow.querySelector("[data-winter-glass-mood-cap]")?.parentElement).toBe(rebuilt.head));
        expect(shadow.querySelectorAll("[data-winter-glass-mood-cap]")).toHaveLength(1);
        expect(shadow.querySelectorAll("[data-winter-glass-cap-style]")).toHaveLength(1);
        trim.dispose();
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")).toBeNull();
        expect(shadow.querySelector("[data-winter-glass-cap-style]")).toBeNull();
        expect(shadow.querySelector("[data-part=book]")).toBe(rebuilt.book);
        expect(shadow.querySelector(".halo")).toBe(rebuilt.halo);
    });

    it("高对比度时撤帽，恢复后重新附帽，路由移除的猫不留下装饰", () => {
        const host = document.createElement("neurobook-mood");
        document.body.append(host);
        fixtures.push(host);
        const shadow = host.attachShadow({mode: "open"});
        const native = drawNativeCat(shadow);
        const trim = new ChristmasTrim("data:image/webp;base64,cap", () => undefined);
        trims.push(trim);
        trim.sync();
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")).not.toBeNull();
        expect(trim.sync(false)).toEqual({scene: "none", garland: null, sidebar: null, brands: []});
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")).toBeNull();
        trim.sync();
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")?.parentElement).toBe(native.head);
        host.remove();
        trim.sync();
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")).toBeNull();
        expect(shadow.querySelector("[data-winter-glass-cap-style]")).toBeNull();
    });

    it("390px 书架的灯串把多出的间隙留给案头，窄间隙仍容得下灯线", () => {
        const viewport = vi.spyOn(window, "innerWidth", "get").mockReturnValue(390);
        try {
            const root = fixture('<main data-bookshelf-page><section data-shelf-desk></section><div class="bookshelf-page__shelf-head"></div></main>');
            rect(root.querySelector("section")!, {left: 12, top: 40, width: 366, height: 100});
            const tools = root.querySelector(".bookshelf-page__shelf-head")!;
            rect(tools, {left: 12, top: 178, width: 366, height: 30});
            expect(readChristmasLayout().garland).toEqual({left: 18, top: 145, width: 354, height: 30});
            rect(tools, {left: 12, top: 150, width: 366, height: 30});
            expect(readChristmasLayout().garland).toEqual({left: 18, top: 141, width: 354, height: 8});
        } finally {
            viewport.mockRestore();
        }
    });

    it("灯串只占案头与工具行之间，进入作品后换成被左侧外框裁切的淡树", () => {
        const root = fixture('<main data-bookshelf-page><span class="nb-brand-lockup bookshelf-page__lockup"></span><section data-shelf-desk></section><div class="bookshelf-page__shelf-head"></div></main>');
        const shelf = root.querySelector("main")!;
        const desk = root.querySelector("[data-shelf-desk]")!;
        const tools = root.querySelector(".bookshelf-page__shelf-head")!;
        const brand = root.querySelector(".nb-brand-lockup")!;
        rect(desk, {left: 40, top: 100, width: 1000, height: 150});
        rect(tools, {left: 40, top: 290, width: 1000, height: 32});
        rect(brand, {left: 40, top: 40, width: 140, height: 24});
        const opening = readChristmasLayout();
        expect(opening.scene).toBe("shelf");
        expect(opening.garland?.top).toBeGreaterThan(250);
        expect(opening.garland!.top + opening.garland!.height).toBeLessThan(290);
        expect(opening.garland?.width).toBeLessThan(1000);
        expect(opening.sidebar).toBeNull();
        expect(opening.brands.map((cap) => cap.kind)).toEqual(["lockup"]);
        rect(tools, {left: 40, top: 266, width: 1000, height: 32});
        const compact = readChristmasLayout();
        expect(compact.garland).not.toBeNull();
        expect(compact.garland!.height).toBe(14);
        expect(compact.garland!.top + compact.garland!.height).toBeLessThan(266);

        shelf.remove();
        root.innerHTML = '<header data-workbench-titlebar><button data-titlebar-brand><span class="nb-brand-mark"></span></button><div inert><span class="nb-brand-lockup" data-measure="lockup"></span></div></header><div data-leaf><div data-panel-name="sidebar" data-nb-snow-ledge="shell-card"></div></div><span class="nb-brand-mark editor-group__mark"></span>';
        const frame = root.querySelector("[data-leaf]")!;
        const card = root.querySelector("[data-panel-name=sidebar]")!;
        rect(frame, {left: 55, top: 43, width: 250, height: 750});
        rect(card, {left: 55, top: 43, width: 300, height: 750});
        for (const mark of root.querySelectorAll(".nb-brand-lockup, .nb-brand-mark")) rect(mark, {left: 18, top: 8, width: 20, height: 20});
        const book = readChristmasLayout();
        expect(book.scene).toBe("book");
        expect(book.garland).toBeNull();
        expect(book.sidebar).toEqual({left: 55, top: 43, width: 250, height: Math.min(window.innerHeight, 793) - 43, target: card});
        expect(book.brands.map((cap) => cap.kind)).toEqual(["mark"]);
        rect(frame, {left: 55, top: 43, width: 0, height: 750});
        expect(readChristmasLayout().sidebar).toBeNull();
    });
});
