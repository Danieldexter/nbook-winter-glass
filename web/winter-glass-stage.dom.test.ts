/**
 * WinterGlassStage 组件在 DOM 里的挂载与回收：背景层落在组件内，前景层传送到 body 且严格 `pointer-events: none`
 * 与 `aria-hidden="true"`，层级取宿主给的 `context.zIndex.foreground`，卸载后从 body 移除不留残留。
 */
import {mount} from "@vue/test-utils";
import {ref} from "vue";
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
});
