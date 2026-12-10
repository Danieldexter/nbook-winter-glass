/**
 * WinterGlassStage 组件在 DOM 里的挂载与回收：背景层落在组件内，前景层传送到 body 且严格 `pointer-events: none`
 * 与 `aria-hidden="true"`，层级取宿主给的 `context.zIndex.foreground`，卸载后从 body 移除不留残留。
 */
import {mount} from "@vue/test-utils";
import {nextTick, ref} from "vue";
import {describe, expect, it} from "vitest";

import type {ThemeStageContext} from "@notnotype/nb-plugin-sdk/workbench";

import {WINTER_THEME_ID} from "../shared/contracts";
import WinterGlassStage from "./WinterGlassStage.vue";

describe("WinterGlassStage", () => {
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
