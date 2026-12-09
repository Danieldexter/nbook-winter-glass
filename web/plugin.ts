/**
 * 向 `workbench.theme-stages` 贡献动态舞台，向 `commands.definitions` 贡献
 * “抖落积雪”与“切换飘雪模式”两条命令。
 *
 * - 入口声明 `activationEvents: ["onStartup"]`：启用本插件后整份浏览器入口脚本随启动加载，工作台不替提供者激活入口；
 *   未选中“冬夜极光玻璃”时不会执行舞台的 `load` 回调，也不会挂载组件或启动画布动画循环，仅在激活或预览本皮肤时按需挂载。
 * - `settingsKey` 读取三档设置（`off` / `snow` / `snow-ledge`）与积累速度（`slow` / `normal` / `brisk`），始终以设置服务的有效值为单一真相源。
 */

import {ref} from "vue";

import {ok} from "@notnotype/nb-plugin-sdk";
import {settingsKey} from "@notnotype/nb-plugin-sdk/settings";
import type {SettingLayer} from "@notnotype/nb-plugin-sdk/settings";
import {stageProvider} from "@notnotype/nb-plugin-sdk/workbench";

import {plugin, shakeSnowCommand, snowModeSetting, snowRateSetting, toggleSnowCommand, WINTER_STAGE_PROVIDER_NAME} from "../shared/contracts";
import type {SnowMode} from "../shared/contracts";

const snowStage = stageProvider(plugin, {
    name: WINTER_STAGE_PROVIDER_NAME,
    title: {"zh-CN": "冬夜飘雪与可扫积雪", "en-US": "Winter snowfall & snow ledges"},
    load: () => import("./WinterGlassStage.vue"),
});

const MODE_ORDER: ReadonlyArray<SnowMode> = ["snow-ledge", "snow", "off"];
const MAX_TOGGLE_RETRIES = 5;

export const winterGlassBrowserPlugin = plugin.definition([plugin.entry({
    location: "browser",
    activationEvents: ["onStartup"],
    dependencies: [{key: settingsKey}],
    contributions: {
        snowStage,
        shakeSnow: shakeSnowCommand,
        toggleSnow: toggleSnowCommand,
    },
    activate: (context) => {
        const settings = context.services.require(settingsKey);
        const settingsRevision = ref(0);
        const shakeSeq = ref(0);
        /** 串行化本窗口内并发触发的切换命令，避免多次并发读到同一个旧值而丢失一次推进。 */
        let toggleQueue: Promise<void> = Promise.resolve();

        // 随入口代次自动退订；由设置的当前有效值唯一驱动舞台，不从命令异步返回体回写过期本地 ref。
        settings.onDidChange((keys) => {
            if (keys.has(snowModeSetting.key) || keys.has(snowRateSetting.key)) {
                settingsRevision.value += 1;
            }
        });

        async function runToggleOnce(): Promise<{readonly ok: true; readonly value: SnowMode} | {readonly ok: false; readonly code: "execution-error"; readonly reason: string}> {
            for (let attempt = 0; attempt < MAX_TOGGLE_RETRIES; attempt += 1) {
                const inspection = settings.inspect(snowModeSetting);
                const layer: SettingLayer = inspection.project.status === "ok" && inspection.project.value !== undefined ? "project" : "user";
                const layerState = layer === "project" ? inspection.project : inspection.user;
                const expectedValue = layerState.status === "ok" ? layerState.value : undefined;
                const current = inspection.value;
                const next = MODE_ORDER[(MODE_ORDER.indexOf(current) + 1) % MODE_ORDER.length] ?? "snow-ledge";
                const result = await settings.update(snowModeSetting, next, {layer, expect: {value: expectedValue}});
                if (result.ok) {
                    settingsRevision.value += 1;
                    return ok(next);
                }
                if (result.code === "conflict") continue;
                return {ok: false, code: "execution-error", reason: `更新设置失败：${result.code}`};
            }
            return {ok: false, code: "execution-error", reason: "更新设置失败：并发冲突超出重试次数"};
        }

        return {
            contributions: {
                snowStage: snowStage.implement(() => {
                    // 显式读取 revision 以确保在纯替身设置服务下同样触发重渲染；值本身始终来自 settings.get。
                    void settingsRevision.value;
                    return {
                        snowMode: settings.get(snowModeSetting),
                        snowRate: settings.get(snowRateSetting),
                        shakeSeq: shakeSeq.value,
                    };
                }),
                shakeSnow: shakeSnowCommand.implement(() => {
                    shakeSeq.value += 1;
                    return ok(null);
                }),
                toggleSnow: toggleSnowCommand.implement(() => {
                    const task = toggleQueue.then(runToggleOnce, runToggleOnce);
                    toggleQueue = task.then(() => undefined, () => undefined);
                    return task;
                }),
            },
        };
    },
})]);
