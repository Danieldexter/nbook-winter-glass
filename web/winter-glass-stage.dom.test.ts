/**
 * WinterGlassStage 组件在 DOM 里的挂载与回收：背景层落在组件内，前景层传送到 body 且严格 `pointer-events: none`
 * 与 `aria-hidden="true"`，层级取宿主给的 `context.zIndex.foreground`，卸载后从 body 移除不留残留。
 */
import {mount} from "@vue/test-utils";
import {nextTick, ref} from "vue";
import {afterEach, describe, expect, it, vi} from "vitest";

import type {ThemeStageContext} from "@notnotype/nb-plugin-sdk/workbench";

import {WINTER_THEME_ID} from "../shared/contracts";
import WinterGlassStage from "./WinterGlassStage.vue";
import frostLeft from "./assets/frost-corner-left.webp";
import frostLeftLight from "./assets/frost-corner-left-light.webp";
import frostRight from "./assets/frost-corner-right.webp";
import frostRightLight from "./assets/frost-corner-right-light.webp";
import {ChristmasTrim} from "./christmas-trim";
import {SnowWorld} from "./snow-physics";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    document.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function fixture(markup: string): HTMLDivElement {
    const root = document.createElement("div");
    root.innerHTML = markup;
    document.body.append(root);
    cleanups.push(() => root.remove());
    return root;
}

function animationFrames() {
    const pending = new Map<number, FrameRequestCallback>();
    let id = 0;
    let now = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        pending.set(++id, callback);
        return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => pending.delete(handle));
    return {
        pending,
        advance(count = 1): void {
            for (let index = 0; index < count; index += 1) {
                const callbacks = [...pending.values()];
                pending.clear();
                now += 16;
                for (const callback of callbacks) callback(now);
            }
        },
    };
}

/** 等同一批 MutationObserver 投递完成，不靠任意延迟等待正文或舞台更新。 */
async function mutationTurn(): Promise<void> {
    await new Promise<void>((resolve) => {
        const node = document.createElement("span");
        const observer = new MutationObserver(() => {
            observer.disconnect();
            resolve();
        });
        observer.observe(node, {childList: true});
        node.append("flush");
    });
    await nextTick();
}

function stage(readLedges: ThemeStageContext["readLedges"] = () => []) {
    const appearance = ref<"light" | "dark">("dark");
    const context: ThemeStageContext = {
        skinId: WINTER_THEME_ID, appearance, working: ref(false),
        zIndex: {foreground: 9250}, readLedges,
    };
    const wrapper = mount(WinterGlassStage, {props: {context, snowMode: "snow-ledge", snowRate: "slow", shakeSeq: 0}});
    let active = true;
    const dispose = (): void => {
        if (!active) return;
        active = false;
        wrapper.unmount();
    };
    cleanups.push(dispose);
    return {context, wrapper, appearance, dispose};
}

function canvasContexts() {
    const contexts = new Map<HTMLCanvasElement, CanvasRenderingContext2D>();
    const radial = vi.fn(() => ({addColorStop: vi.fn()}));
    const linear = vi.fn(() => ({addColorStop: vi.fn()}));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        let ctx = contexts.get(this);
        if (ctx === undefined) {
            const alphas: number[] = [];
            const drawing = {
                globalAlpha: 1,
                save: () => alphas.push(drawing.globalAlpha), restore: () => { drawing.globalAlpha = alphas.pop() ?? 1; },
                setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), closePath: vi.fn(),
                moveTo: vi.fn(), lineTo: vi.fn(), arcTo: vi.fn(), arc: vi.fn(), rect: vi.fn(),
                quadraticCurveTo: vi.fn(), fill: vi.fn(), stroke: vi.fn(), clip: vi.fn(), fillRect: vi.fn(),
                createRadialGradient: radial, createLinearGradient: linear, drawImage,
                measureText: (text: string) => ({width: text.length * 7}),
            };
            ctx = drawing as unknown as CanvasRenderingContext2D;
            contexts.set(this, ctx);
        }
        return ctx;
    });
    return {contexts, radial, linear, drawImage};
}

describe("WinterGlassStage", () => {
    it("左右窗霜挂在各自的卡片内、随配色与同位置的卡片换新，卸载撤回", async () => {
        const frames = animationFrames();
        const root = fixture('<section data-nb-snow-ledge="shell-card" data-shell-card="left"></section><section data-nb-snow-ledge="shell-card" data-shell-card="right"></section>');
        const [left, right] = root.querySelectorAll("section");
        const read = vi.fn(() => ["left", "right"].map((id, index) => ({
            id, kind: "shell-card" as const, left: 200 * index, top: 50, width: 170, height: 300, radius: 12,
        })));
        const {appearance, dispose} = stage(read);
        await nextTick();
        const image = (card: Element, side: string) => card.querySelector(`[data-winter-glass-corner="${side}"] img`)?.getAttribute("src");
        expect(new Set([frostLeft, frostRight, frostLeftLight, frostRightLight]).size).toBe(4);
        expect(image(left!, "left")).toBe(frostLeft);
        expect(image(right!, "right")).toBe(frostRight);
        expect(right!.querySelector("[data-winter-glass-corner]")?.getAttribute("aria-hidden")).toBe("true");
        appearance.value = "light";
        await nextTick();
        expect(image(left!, "left")).toBe(frostLeftLight);
        expect(image(right!, "right")).toBe(frostRightLight);

        const replacement = left!.cloneNode(false) as Element;
        left!.replaceWith(replacement);
        await mutationTurn();
        frames.advance();
        await nextTick();
        expect(image(replacement, "left")).toBe(frostLeftLight);
        expect(image(left!, "left")).toBeUndefined();
        await mutationTurn();
        frames.advance(30);
        read.mockClear();
        await mutationTurn();
        frames.advance(24);
        expect(read).not.toHaveBeenCalled();
        dispose();
        expect(document.querySelector("[data-winter-glass-corner]")).toBeNull();
    });

    it("只有承接面矩形时贴到 body，按左右半径裁切并避开弹窗", async () => {
        const frames = animationFrames();
        const cards = ["left", "right"].map((id, index) => ({
            id, kind: "shell-card" as const, left: 60 + 340 * index, top: 44, width: 300, height: 250, radius: 10, radiusRight: 18,
        }));
        let covered = false;
        stage(() => covered ? [...cards, {id: "dialog", kind: "dialog", left: 63, top: 55, width: 60, height: 40, radius: 4}] : cards);
        await nextTick();
        const corner = (side: string) => document.body.querySelector<HTMLElement>(`:scope > [data-winter-glass-corner="${side}"]`);
        expect(corner("left")?.style.left).toBe("60px");
        expect(corner("left")?.style.top).toBe("44px");
        expect(corner("left")?.style.borderTopLeftRadius).toBe("10px");
        expect(corner("right")?.style.left).toBe("592px");
        expect(corner("right")?.style.borderTopRightRadius).toBe("18px");
        covered = true;
        fixture('<aside class="nb-ui-dialog-surface"></aside>');
        await mutationTurn();
        frames.advance();
        await nextTick();
        expect(corner("left")).toBeNull();
        expect(corner("right")).not.toBeNull();
    });

    it("普通打字、正文追加、消息流自动滚动和内容动画不重测承接面", async () => {
        const frames = animationFrames();
        const root = fixture('<section data-panel-name="editor" data-nb-snow-ledge="shell-card"><div class="markdown-control__scroller" data-editor-control="markdown"><div class="markdown-control"><div data-editor-prose contenteditable="true"></div></div></div></section><section data-panel-name="auxiliarybar"><div class="acv-stream" data-agent-stream><div class="acv-stream__content"></div></div></section>');
        const read = vi.fn(() => []);
        const trim = vi.spyOn(ChristmasTrim.prototype, "sync");
        stage(read);
        await mutationTurn();
        frames.advance(30);
        await mutationTurn();
        frames.advance(30);
        read.mockClear();
        trim.mockClear();
        const editor = root.querySelector<HTMLElement>("[data-editor-prose]")!;
        const scroller = root.querySelector(".markdown-control__scroller")!;
        const stream = root.querySelector("[data-agent-stream]")!;
        const messages = stream.querySelector(".acv-stream__content")!;
        for (let index = 0; index < 24; index += 1) {
            editor.dispatchEvent(new KeyboardEvent("keydown", {key: "a", bubbles: true}));
            editor.dispatchEvent(new PointerEvent("pointerdown", {buttons: 1, bubbles: true}));
            editor.dispatchEvent(new PointerEvent("pointermove", {buttons: 1, bubbles: true}));
            editor.append(document.createElement("p"));
            editor.dispatchEvent(new Event("input", {bubbles: true}));
            scroller.dispatchEvent(new Event("scroll"));
            messages.append(document.createElement("span"));
            stream.dispatchEvent(new Event("scroll"));
            messages.dispatchEvent(new Event("animationend", {bubbles: true}));
            editor.dispatchEvent(new Event("transitionend", {bubbles: true}));
            await mutationTurn();
            frames.advance();
        }
        expect(read).not.toHaveBeenCalled();
        expect(trim).not.toHaveBeenCalled();
    });

    it("真实弹窗、面板、包装树与消息流通知卡增删仍触发同步", async () => {
        const frames = animationFrames();
        const root = fixture('<div data-agent-stream></div>');
        const read = vi.fn(() => []);
        stage(read);
        await mutationTurn();
        frames.advance(30);
        read.mockClear();
        for (const markup of ['<div class="nb-ui-dialog-surface"></div>', '<div><section data-panel-name="sidebar" data-nb-snow-ledge="shell-card"></section></div>', '<div><aside class="acv-notice-card"></aside></div>']) {
            const wrapper = document.createElement("div");
            wrapper.innerHTML = markup;
            root.querySelector("[data-agent-stream]")!.append(wrapper);
            await mutationTurn();
            frames.advance();
            expect(read).toHaveBeenCalled();
            frames.advance(30);
            read.mockClear();
            wrapper.remove();
            await mutationTurn();
            frames.advance();
            expect(read).toHaveBeenCalled();
            frames.advance(30);
            read.mockClear();
        }
        const panel = document.createElement("section");
        panel.dataset.panelName = "sidebar";
        root.append(panel);
        await mutationTurn();
        frames.advance(30);
        read.mockClear();
        panel.style.width = "200px";
        await mutationTurn();
        frames.advance();
        expect(read).toHaveBeenCalled();
    });

    it("几何稳定时复用承接面与装饰，同数量可见区间端点和圆角变化仍同步", async () => {
        const frames = animationFrames();
        let radius = 12;
        let end = 360;
        const read = () => [{id: "card", kind: "shell-card" as const, left: 50, top: 100, width: 400, height: 500, radius, visibleSpans: [{start: 0, end}]}];
        const sync = vi.spyOn(SnowWorld.prototype, "syncLedges");
        const trim = vi.spyOn(ChristmasTrim.prototype, "sync");
        stage(read);
        await mutationTurn();
        frames.advance(30);
        sync.mockClear();
        trim.mockClear();
        frames.advance(30);
        expect(sync).not.toHaveBeenCalled();
        expect(trim).not.toHaveBeenCalled();
        radius = 18;
        end = 300;
        window.dispatchEvent(new Event("resize"));
        expect(sync).toHaveBeenCalledWith([expect.objectContaining({radius: 18, visibleSpans: [{start: 0, end: 300}]})], false, false);
    });

    it("布局按钮的嵌套 span 启动逐帧跟踪", async () => {
        const frames = animationFrames();
        const root = fixture('<header data-workbench-titlebar><button><span>收起侧栏</span></button></header>');
        let left = 50;
        const read = vi.fn(() => [{id: "card", kind: "shell-card" as const, left, top: 100, width: 400, height: 500, radius: 12}]);
        stage(read);
        await mutationTurn();
        frames.advance(30);
        read.mockClear();
        root.querySelector("span")!.dispatchEvent(new PointerEvent("pointerdown", {bubbles: true, buttons: 1}));
        left = 70;
        frames.advance();
        expect(read).toHaveBeenCalledTimes(1);
        left = 90;
        frames.advance();
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("Shadow DOM 头部变化独立更新帽子，卸载断开其观察器并撤回装饰", async () => {
        const frames = animationFrames();
        const root = fixture("<neurobook-mood></neurobook-mood>");
        const shadow = root.querySelector("neurobook-mood")!.attachShadow({mode: "open"});
        shadow.innerHTML = '<svg><g class="headg"><path d="head" /></g></svg>';
        const face = shadow.querySelector<SVGPathElement>("path")!;
        Object.defineProperties(face, {
            getBBox: {value: () => ({x: 10, y: 4, width: face.getAttribute("d") === "wider" ? 110 : 80, height: 60})},
            getTotalLength: {value: () => 100},
            getPointAtLength: {value: (position: number) => position < 50 ? {x: 20, y: 4} : {x: 80, y: 10}},
        });
        const observed = vi.spyOn(MutationObserver.prototype, "observe");
        const disconnected = vi.spyOn(MutationObserver.prototype, "disconnect");
        const read = vi.fn(() => []);
        const {dispose} = stage(read);
        await mutationTurn();
        frames.advance(30);
        await mutationTurn();
        frames.advance(30);
        const width = Number(shadow.querySelector("[data-winter-glass-mood-cap]")!.getAttribute("width"));
        read.mockClear();
        face.setAttribute("d", "wider");
        await mutationTurn();
        frames.advance();
        expect(Number(shadow.querySelector("[data-winter-glass-mood-cap]")!.getAttribute("width"))).toBeGreaterThan(width);
        expect(read).not.toHaveBeenCalled();
        const shadowObservers = observed.mock.contexts.filter((_, index) => observed.mock.calls[index]![0] === shadow || observed.mock.calls[index]![0] === face);
        disconnected.mockClear();
        dispose();
        for (const observer of shadowObservers) expect(disconnected.mock.contexts).toContain(observer);
        expect(shadow.querySelector("[data-winter-glass-mood-cap]")).toBeNull();
        expect(shadow.querySelector("[data-winter-glass-cap-style]")).toBeNull();
    });

    it("输入微闪优先跟随本控件的折叠 Range，并按单行光标位置退化", async () => {
        animationFrames();
        canvasContexts();
        const sparks = vi.spyOn(SnowWorld.prototype, "spawnInputSparks");
        const root = fixture('<div class="nb-ui-control"><div class="ProseMirror" contenteditable="true">一段很长的输入内容</div></div><input class="nb-ui-control" value="abcdefghij" /><textarea class="nb-ui-control"></textarea><div contenteditable="true">独立输入框</div>');
        const box = {x: 40, y: 100, left: 40, top: 100, right: 340, bottom: 220, width: 300, height: 120, toJSON: () => ({})};
        for (const field of root.querySelectorAll<HTMLElement>(".nb-ui-control, [contenteditable]")) field.getBoundingClientRect = () => box;
        stage();
        const editor = root.querySelector<HTMLElement>(".ProseMirror")!;
        const range = document.createRange();
        range.setStart(editor.firstChild!, 3);
        range.collapse(true);
        range.getBoundingClientRect = () => ({...box, left: 172, top: 144, right: 172, bottom: 162, width: 0, height: 18});
        document.getSelection()!.addRange(range);
        editor.dispatchEvent(new Event("input", {bubbles: true}));
        expect(sparks).toHaveBeenLastCalledWith(172, 153);
        const input = root.querySelector("input")!;
        input.setSelectionRange(2, 2);
        input.dispatchEvent(new Event("input", {bubbles: true}));
        expect(sparks).toHaveBeenLastCalledWith(62, 160);
        document.getSelection()!.removeAllRanges();
        const independent = root.querySelector<HTMLElement>('div[contenteditable]:not(.ProseMirror)')!;
        independent.dispatchEvent(new Event("input", {bubbles: true}));
        expect(sparks).toHaveBeenLastCalledWith(190, 160);
        const textarea = root.querySelector("textarea")!;
        textarea.value = "很长的正文\n".repeat(1000);
        textarea.dispatchEvent(new Event("input", {bubbles: true}));
        expect(sparks).toHaveBeenLastCalledWith(190, 160);
        await nextTick();
    });

    it("虚焦 sprite 与紧凑雪段缓存跨微小堆雪复用，换色和抖落立即更新，卸载归零", async () => {
        const frames = animationFrames();
        vi.spyOn(Math, "random").mockReturnValue(0.1);
        const drawing = canvasContexts();
        const added = vi.spyOn(window, "addEventListener");
        const removed = vi.spyOn(window, "removeEventListener");
        const observed = vi.spyOn(MutationObserver.prototype, "observe");
        const disconnected = vi.spyOn(MutationObserver.prototype, "disconnect");
        const {wrapper, appearance, dispose} = stage(() => [{id: "card", kind: "shell-card", left: 50, top: 200, width: 400, height: 500, radius: 12}]);
        frames.advance();
        const radialCount = drawing.radial.mock.calls.length;
        const bodyCount = drawing.linear.mock.calls.length;
        expect(radialCount).toBe(1);
        expect(bodyCount).toBeGreaterThan(0);
        frames.advance(20);
        expect(drawing.radial).toHaveBeenCalledTimes(radialCount);
        expect(drawing.linear).toHaveBeenCalledTimes(bodyCount);
        const fg = document.body.querySelector<HTMLCanvasElement>("[data-winter-glass-stage]")!;
        const bg = wrapper.find("canvas").element;
        const bitmaps = [...drawing.contexts.keys()].filter((canvas) => canvas !== fg && canvas !== bg);
        expect(bitmaps).toHaveLength(2);
        const ledge = bitmaps.find((canvas) => canvas.width > 64)!;
        expect(ledge.height).toBeLessThan(100);
        expect(drawing.drawImage.mock.calls.some(([source]) => source === ledge)).toBe(true);
        const setWidth = vi.spyOn(ledge, "width", "set");
        const setHeight = vi.spyOn(ledge, "height", "set");
        const bitmapCtx = drawing.contexts.get(ledge)!;
        drawing.drawImage.mockClear();
        appearance.value = "light";
        await nextTick();
        frames.advance();
        expect(drawing.radial).toHaveBeenCalledTimes(radialCount + 1);
        expect(drawing.linear.mock.calls.length).toBeGreaterThan(bodyCount);
        expect(setWidth).not.toHaveBeenCalled();
        expect(setHeight).not.toHaveBeenCalled();
        expect(bitmapCtx.clearRect).toHaveBeenCalledWith(0, 0, ledge.width, ledge.height);
        expect(drawing.drawImage.mock.calls.some(([source]) => source === ledge)).toBe(true);
        const snowyHeight = ledge.height;
        await wrapper.setProps({shakeSeq: 1});
        frames.advance();
        expect(ledge.height).toBeLessThan(snowyHeight);
        const liveObservers = [...new Set(observed.mock.contexts)];
        disconnected.mockClear();
        const listeners = added.mock.calls.filter(([name]) => ["resize", "scroll", "transitionend", "animationend", "pointerdown", "pointermove", "pointerleave", "input"].includes(name));
        dispose();
        expect(frames.pending.size).toBe(0);
        for (const [name, listener] of listeners) expect(removed.mock.calls.some(([removedName, removedListener]) => removedName === name && removedListener === listener)).toBe(true);
        expect(added.mock.calls.some(([name]) => name === "keydown")).toBe(false);
        for (const observer of liveObservers) expect(disconnected.mock.contexts).toContain(observer);
        for (const canvas of drawing.contexts.keys()) expect([canvas.width, canvas.height]).toEqual([0, 0]);
    });

    it("前景画布传送到 body、遵守层级与 aria-hidden，卸载后干净清理", () => {
        const context: ThemeStageContext = {
            skinId: WINTER_THEME_ID,
            appearance: ref<"light" | "dark">("dark"),
            working: ref(false),
            zIndex: {foreground: 9250},
            readLedges: () => [],
        };

        const wrapper = mount(WinterGlassStage, {
            props: {context, snowMode: "snow-ledge", snowRate: "slow", shakeSeq: 0},
        });

        expect(wrapper.find("[data-winter-glass-bg]").attributes("aria-hidden")).toBe("true");
        const fg = document.body.querySelector<HTMLCanvasElement>("[data-winter-glass-stage=\"active\"]");
        expect(fg).not.toBeNull();
        expect(fg?.getAttribute("aria-hidden")).toBe("true");
        expect(fg?.getAttribute("data-snow-mode")).toBe("snow-ledge");
        expect(fg?.style.zIndex).toBe("9250");

        wrapper.unmount();
        expect(document.body.querySelector("[data-winter-glass-stage=\"active\"]")).toBeNull();
    });

    it("书内淡树挂在左卡片的玻璃面之上，关闭飘雪仍显示，卸载后连同装饰层撤回", async () => {
        const frame = document.createElement("div");
        frame.dataset.leaf = "sidebar";
        const sidebar = document.createElement("div");
        sidebar.dataset.panelName = "sidebar";
        sidebar.dataset.nbSnowLedge = "shell-card";
        const bounds = {x: 55, y: 43, left: 55, top: 43, right: 355, bottom: 743, width: 300, height: 700, toJSON: () => ({})};
        frame.getBoundingClientRect = () => bounds;
        sidebar.getBoundingClientRect = () => bounds;
        frame.append(sidebar);
        document.body.append(frame);
        const context: ThemeStageContext = {
            skinId: WINTER_THEME_ID,
            appearance: ref<"light" | "dark">("dark"),
            working: ref(false),
            zIndex: {foreground: 9250},
            readLedges: () => [],
        };
        const wrapper = mount(WinterGlassStage, {props: {context, snowMode: "off", snowRate: "slow", shakeSeq: 0}});
        try {
            await nextTick();
            const tree = sidebar.querySelector("[data-winter-glass-tree=sidebar]");
            expect(tree).not.toBeNull();
            expect(tree?.parentElement?.parentElement).toBe(sidebar);
            expect(tree?.parentElement?.getAttribute("aria-hidden")).toBe("true");
            expect(wrapper.find("[data-winter-glass-bg] [data-winter-glass-tree=sidebar]").exists()).toBe(false);
            wrapper.unmount();
            expect(sidebar.querySelector(".winter-stage__sidebar-scene")).toBeNull();
        } finally {
            wrapper.unmount();
            frame.remove();
        }
    });
});
