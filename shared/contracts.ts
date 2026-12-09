/**
 * 插件身份、主题与舞台提供者 id、三档飘雪和积雪设置项及交互命令。
 */

import {Type} from "typebox";

import {definePlugin} from "@notnotype/nb-plugin-sdk";
import {command} from "@notnotype/nb-plugin-sdk/commands";
import {section, setting} from "@notnotype/nb-plugin-sdk/settings";
import {pluginText} from "@notnotype/nb-plugin-sdk/text";

export const plugin = definePlugin({id: "danieldexter.winter-glass", version: "0.1.0", locations: ["browser"]});

const text = pluginText<typeof import("../locales/zh-CN.json")>(plugin.id);

export const WINTER_THEME_ID = `${plugin.id}.winter`;
export const WINTER_STAGE_PROVIDER_NAME = "snow-stage";
export const WINTER_STAGE_PROVIDER = `${plugin.id}.${WINTER_STAGE_PROVIDER_NAME}`;

export type SnowMode = "off" | "snow" | "snow-ledge";
export type SnowRate = "slow" | "normal" | "brisk";

/** 设置窗口“插件”分组下的分区，提供飘雪与可扫积雪的三档开关。 */
export const winterSection = section(plugin, {
    name: "winter",
    icon: "i-lucide-snowflake",
    groups: [{id: "snow"}],
});

/** 三档模式：关闭 / 仅飘雪 / 飘雪+可扫积雪（默认开启缓慢积雪 + 边沿滑落 + 鼠标扫雪）。 */
export const snowModeSetting = setting(plugin, {
    name: "snowMode",
    schema: Type.Union([Type.Literal("off"), Type.Literal("snow"), Type.Literal("snow-ledge")]),
    default: "snow-ledge",
    description: text("settings.snowMode.description"),
    layers: ["user", "project"],
    applies: "now",
    section: winterSection,
    group: "snow",
    order: 10,
    choices: [
        {value: "off", title: text("settings.snowMode.choices.off.title")},
        {value: "snow", title: text("settings.snowMode.choices.snow.title")},
        {value: "snow-ledge", title: text("settings.snowMode.choices.snowLedge.title")},
    ],
});

/** 卡片顶沿积雪积累节奏（默认缓慢，适合长文写作）。 */
export const snowRateSetting = setting(plugin, {
    name: "snowRate",
    schema: Type.Union([Type.Literal("slow"), Type.Literal("normal"), Type.Literal("brisk")]),
    default: "slow",
    description: text("settings.snowRate.description"),
    layers: ["user", "project"],
    applies: "now",
    section: winterSection,
    group: "snow",
    order: 20,
    choices: [
        {value: "slow", title: text("settings.snowRate.choices.slow.title")},
        {value: "normal", title: text("settings.snowRate.choices.normal.title")},
        {value: "brisk", title: text("settings.snowRate.choices.brisk.title")},
    ],
});

/** 一键抖落当前所有玻璃卡片上的积雪（只影响视口内临时动效，不写设置）。 */
export const shakeSnowCommand = command(plugin, {
    name: "shake-snow",
    description: "Shake off accumulated snow from all frosted glass cards in the current window",
    effect: "read",
    expose: {agent: "never"},
});

/** 循环切换飘雪与积雪模式（snow-ledge → snow → off → snow-ledge），为持续动效提供键盘可达的暂停/关闭入口。 */
export const toggleSnowCommand = command(plugin, {
    name: "toggle-snow",
    description: "Cycle Winter Glass snowfall mode between snow-ledge, snow, and off",
    effect: "write",
    expose: {agent: "never"},
});

export const SHAKE_SNOW_COMMAND = shakeSnowCommand.id;
export const TOGGLE_SNOW_COMMAND = toggleSnowCommand.id;
