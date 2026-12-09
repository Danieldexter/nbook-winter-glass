---
标签: [state:local, env:global, env:portal, env:timer]
---

# WinterGlassStage

冬夜极光玻璃外部皮肤插件的动态舞台组件：仅在“冬夜极光玻璃”皮肤处于激活或预览状态时由工作台挂起，渲染收敛后的冬夜极光灯火背景、双层景深飘雪、毛玻璃卡片顶沿积雪（含冷蓝 AO 接触影与圆角收薄）、边沿滑落与鼠标扫雪雪粉。

## 布局

- 背景层（`.winter-stage__bg`）固定铺满视口并落在 `z-index: 0`，按文档顺序位于 `.nb-workbench-page` 底图之上、主内容根（`.workbench-shell-host` / `.bookshelf-page`）之下，不创建页面隔离上下文以免困住全局通知；
- 前景层（`.winter-stage__fg`）经 `<Teleport to="body">` 挂到文档顶层，层级取 `context.zIndex.foreground`，严格 `pointer-events: none` 与 `aria-hidden="true"`，不占文档流、在 `390×844` 下自动减半雪花数量且零横向溢出。
- 工作台两侧面板的外侧顶角叠一小片淡蓝冰纹，开着的弹窗遮到该角时暂时隐藏。冰纹可单独随面板移动，关掉飘雪仍可显示。减少透明度、高对比度或强制颜色时隐藏冰纹。

## 交互

- 被动监听窗口 `pointermove` 实现鼠标划过卡片顶沿扫雪与扬粉，绝不拦截点击、选字、滚轮与拖放；
- 右侧 Bot／会话栏收窄时，顶沿积雪随回收边向右聚拢，少量碎雪滑落。窄工具条不留积雪。
- 被动监听窗口 `input` 事件，仅在 `.nb-ui-control` 输入框内打字时扬起极轻冰晶微闪；
- 所有持续动效均受设置项 `snowMode` 与命令 `toggle-snow` 控制，满足暂停与关闭要求。

## 数据

```ts
interface Props {
    /** 工作台注入的只读皮肤舞台上下文（皮肤 id、明暗、工作中状态、前景层级、可见承接面查询）。 */
    readonly context: ThemeStageContext;
    /** 飘雪与积雪模式（受控，来自插件设置）："off" | "snow" | "snow-ledge"。 */
    readonly snowMode: SnowMode;
    /** 积雪积累速度（受控，来自插件设置）："slow" | "normal" | "brisk"。 */
    readonly snowRate: SnowRate;
    /** 递增时触发抖落全部已积累积雪。 */
    readonly shakeSeq: number;
}
```

- **emits**：无。
- **slots**：无。
- **expose**：无。
- **attrs 透传**：多根模板（背景容器 + `Teleport`），不透传 attrs。

## 状态

- `snowMode === "off"`、`document.hidden`、`prefers-reduced-motion: reduce` 或 `prefers-contrast: more` / `forced-colors: active` 时立即停下雪动画并清空画布。静置时不再请求绘制帧，几何变化时才更新可见冰纹；
- `snowMode === "snow"` 时仅绘制背景与前景轻飘雪，不建高度场也不监听扫雪；
- `snowMode === "snow-ledge"`（默认）时开启完整积雪积累、圆角边沿滑落与鼠标扫雪；打开弹窗/浮层时按其圆角轮廓建立反选裁切，弹窗内部控件区零飘雪与零碎雪，弹窗顶沿保留薄雪；桌面卡片切换为窄屏列表时当帧清除旧承接面。

## 不支持

- 不支持直接修改宿主 DOM 样式或拦截页面指针事件。

## 隐藏通道理由

- `env:portal`：前景飘雪与积雪画布必须传送到 `body` 才能跨卡片与浮层顶沿绘制，避免被局部 `overflow: hidden` 裁切；目标固定为 `body`，卸载时自动移除。
- `env:global` / `env:timer`：需要被动监听 `pointermove`、`pointerdown`、`keydown`、`resize`、`visibilitychange`、`input`、轻量 `MutationObserver`（仅置几何脏标志、由 `requestAnimationFrame` 合批同步）与 60fps Canvas 动画；所有监听、观察器与帧回调均在 `onBeforeUnmount` 中完整撤回并将画布宽高置零回收显存。
