# 冬夜极光玻璃 · Winter Glass

NeuroBook 个人版的冬季主题。雪落在玻璃卡片的上沿，鼠标扫过会扬起雪粉。**0.1.2 圣诞版**给读书猫戴上小红帽，书架右下角多了一棵挂着暖灯的冷杉。

适用于带有主题舞台的 **NeuroBook 个人版 0.19.2**。[下载安装包（ZIP）](https://github.com/Danieldexter/nbook-winter-glass/releases/download/v0.1.2/winter-glass-0.1.2-christmas.zip) · [查看版本说明](https://github.com/Danieldexter/nbook-winter-glass/releases/tag/v0.1.2)

![深色书架实拍。原版读书猫戴着圣诞帽，灯串末端用金线系着松枝与两颗红果，右下角是一棵圣诞树。](docs/images/christmas-bookshelf.webp)

## 安装与升级

1. 下载并解压上方 ZIP，在个人版「设置 → 插件」里安装解压出的 `winter-glass-0.1.2-christmas` 文件夹。已装 0.1.1 的用户也可以用同一步骤升级。
2. 重启 NeuroBook 服务，在「设置 → 外观 → 主题」中选择「冬夜极光玻璃」。书架上的猫戴上小红帽，即表示圣诞版已生效。
3. 在「设置 → 冬夜极光玻璃」里可以调整积雪速度，或在关闭、仅飘雪、飘雪加可扫积雪之间切换。

如果用过 `example.winter-glass` 示例版，设置里可能有两个同名主题。圣诞版的插件 ID 是 `danieldexter.winter-glass`，两者分别保存飘雪设置。

## 圣诞版实拍

帽子跟着原版猫头一起动。移动鼠标时，猫仍会转头看向光标，书和金色光环都保留。

![连续 32 帧实录，圣诞帽随读书猫的头部移动。](docs/images/christmas-mascot.gif)

打开作品后，小树只出现在左侧资源管理器底部。收起左栏或右侧会话栏，顶沿的积雪会沿着收栏方向落下。

![工作台实拍。淡淡的冷杉位于资源管理器下方，正文与右侧会话区保持清晰。](docs/images/christmas-workbench.webp)

390 像素窄屏上，灯串和松枝收在标题上方，右下角的小树也随之缩小。开启系统「减少动态」会停止飘雪并保留静态装饰，高对比度或强制颜色模式会隐藏装饰。[窄屏书架](docs/images/christmas-mobile.webp) · [浅色书架](docs/images/christmas-bookshelf-light.webp) · [扫雪前](docs/images/snow-detail.png) · [扫雪后](docs/images/snow-sweep.png)

## 兼容性

宿主需要支持 `Look.glass` 和 `workbench.theme-stages`。官方 0.19.2 与个人版报告相同的版本号，但官方版缺少这两个接口，安装后无法加载主题。展开的 Bot／会话栏承接积雪还需要个人版的[右轨修复](https://github.com/Danieldexter/neuro-book/commit/4eadf1d0787946082b5623d4e147aa8b7b8fc513)。

## 从源码构建

安装 Bun 1.4.4 或以上版本。先从已安装依赖、含上述两个皮肤接口的 NeuroBook 个人版源码构建 SDK，记下命令最后打印的 `.tgz` 路径，再到本仓库构建插件。

```sh
bun run --cwd /path/to/neuro-book-personal/packages/neuro-book build:sdk
bun add --dev --no-save /path/to/notnotype-nb-plugin-sdk-0.19.2.tgz
bun run build
nbook plugin install ./dist
```

也可以在「设置 → 插件」中选择生成的 `dist/` 文件夹，然后按上面的步骤重启并启用主题。

## 来源与许可

插件提取自 [NeuroBook](https://github.com/notnotype/neuro-book) 的插件 SDK 示例，沿用 [AGPL-3.0-only](LICENSE)。

原生品牌标志与动画由宿主提供，插件叠加独立的圣诞帽。[圣诞装饰的素材来源](web/assets/README.md)
