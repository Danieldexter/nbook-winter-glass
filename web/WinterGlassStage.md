---
标签: [state:local, env:global, env:portal, env:timer]
---

# WinterGlassStage

冬夜极光玻璃外部皮肤插件的动态舞台组件：仅在“冬夜极光玻璃”皮肤处于激活或预览状态时由工作台挂起，渲染冬夜极光灯火背景、圣诞装饰、双层景深飘雪、毛玻璃卡片顶沿积雪、边沿滑落与鼠标扫雪雪粉。

## 布局

- 背景层（`.winter-stage__bg`）固定铺满视口并落在 `z-index: 0`，按文档顺序位于 `.nb-workbench-page` 底图之上、主内容根（`.workbench-shell-host` / `.bookshelf-page`）之下，不创建页面隔离上下文以免困住全局通知；
- 前景层（`.winter-stage__fg`）经 `<Teleport to="body">` 挂到文档顶层，层级取 `context.zIndex.foreground`，严格 `pointer-events: none` 与 `aria-hidden="true"`，不占文档流、在 `390×844` 下自动减半雪花数量且零横向溢出。
- 工作台两侧面板的外侧顶角叠一小片淡蓝冰纹，开着的弹窗遮到该角时暂时隐藏。冰纹可单独随面板移动，关掉飘雪仍可显示。减少透明度、高对比度或强制颜色时隐藏冰纹。
- 书架案头与书架工具行之间有一条细金线暖灯串，末端只系松枝和两颗红果；不挪动案头、工具与卡片，不靠近品牌字标。右下背景有一棵落在薄雪上的冷杉，带暖白灯、金星和少量暗红球。390px 窄屏树缩小并变淡。
- 进入作品后，主树和灯串撤下，只在可见左侧资源管理器卡片的下部保留一棵淡树；侧栏收起时跟着裁切，正文与右栏没有树。
- 原生 `neurobook-mood` 的书、猫、光环、动画与状态由宿主继续拥有。舞台只把透明圣诞帽附在原生头部组，姿态变化自动跟随，宿主重建 Shadow DOM 后重新附帽。书架和工作台标题栏的字标、窄屏图标只叠一顶小帽，不改写品牌成品、点击目标或布局测量副本。

## 交互

- 被动监听窗口 `pointermove` 实现鼠标划过卡片顶沿扫雪与扬粉，绝不拦截点击、选字、滚轮与拖放；
- 收起左侧栏时，卡片滑入布局外框，可见顶沿上的积雪随右边缘向左滑落。右侧 Bot／会话栏收窄时，积雪随左边缘向右滑落。弹窗遮住的顶沿不扬雪。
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
- **attrs 透传**：多根模板（背景容器 + 侧栏装饰与前景的 `Teleport`），不透传 attrs。

## 状态

- `snowMode === "off"`、`document.hidden`、`prefers-reduced-motion: reduce` 或 `prefers-contrast: more` / `forced-colors: active` 时立即停下雪动画并清空画布。静置时不再请求绘制帧，几何变化时才更新可见冰纹；
- `snowMode === "snow"` 时仅绘制背景与前景轻飘雪，不建高度场也不监听扫雪；
- `snowMode === "snow-ledge"`（默认）时开启完整积雪积累、圆角边沿滑落与鼠标扫雪；打开弹窗/浮层时按其圆角轮廓建立反选裁切，弹窗内部控件区零飘雪与零碎雪，弹窗顶沿保留薄雪；桌面卡片切换为窄屏列表时当帧清除旧承接面。
- 圣诞灯光常亮，不增加持续动画；关闭雪或减少动态时保留静态装饰，原生猫继续遵守自身的减少动态规则。高对比度或强制颜色时撤下圣诞装饰。
- 切换页面时重新定位可见装饰，不保留上一页的树、灯串与小帽；主题卸载时移除帽子、帽子专用 Shadow DOM 样式与所有观察器。

## 不支持

- 不修改宿主品牌素材与原有节点样式，不拦截页面指针事件。圣诞帽依赖个人版宿主公开可读的品牌 Shadow DOM 结构；找不到原生头部或 SVG 几何尚未就绪时省略帽子。

## 隐藏通道理由

- `env:portal`：前景飘雪与积雪画布传送到 `body` 才能跨卡片与浮层顶沿绘制。书内淡树传送到左侧卡片的装饰层，落在玻璃面之上、资源树内容之下，随原卡片一起裁切；所有传送节点在卸载时自动移除。
- `env:global` / `env:timer`：需要被动监听 `pointermove`、`pointerdown`、`keydown`、`resize`、`visibilitychange`、`input`、轻量 `MutationObserver`（仅置几何脏标志、由 `requestAnimationFrame` 合批同步）与 60fps Canvas 动画；所有监听、观察器与帧回调均在 `onBeforeUnmount` 中完整撤回并将画布宽高置零回收显存。
- `env:global`：圣诞帽是宿主品牌的临时装饰，观察原生猫的 Shadow DOM 重建与头部路径变化；只添加带 `data-winter-glass-mood-cap` 的图像及其专用媒体查询样式，卸载时还原。
