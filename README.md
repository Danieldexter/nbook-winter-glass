# 冬夜极光玻璃 · Winter Glass

NeuroBook 主题皮肤。冬夜极光和暖色灯火衬着冰透玻璃，雪会积在卡片上沿，鼠标扫过时扬起雪粉。可以在插件设置里选择关闭、仅飘雪或飘雪加可扫积雪。

书架主页，左侧为深色，右侧为浅色。

![同一书架主页的深色与浅色实拍对照。](docs/images/bookshelf-dark-light.png)

![个人版工作台。资源管理器、正文和对话卡片上沿结着薄雪。](docs/images/snow-accumulation.png)

| 卡片上沿的积雪 | 鼠标扫过，积雪被推开并扬起雪粉 |
| --- | --- |
| ![扫雪前，编辑器卡片上沿有一条连续的薄雪。](docs/images/snow-detail.png) | ![扫雪时，薄雪出现缺口，碎雪从卡片上沿飞起。](docs/images/snow-sweep.png) |

## 兼容性

插件 ID 为 `danieldexter.winter-glass`。0.1.1 适用于包含 `Look.glass` 和 `workbench.theme-stages` 的 NeuroBook 个人版 0.19.2。展开的 Bot／会话栏积雪需要宿主包含[右轨修复](https://github.com/Danieldexter/neuro-book/commit/4eadf1d0787946082b5623d4e147aa8b7b8fc513)。官方 0.19.2 虽能登记插件，但会拒绝主题声明，且无法激活浏览器入口。两种宿主报告同一个版本号，仅靠 `engines.neurobook` 无法区分。

## 构建与安装

从 [v0.1.1 预发行](https://github.com/Danieldexter/nbook-winter-glass/releases/tag/v0.1.1) 下载 ZIP，解压后安装包含 `package.json` 的目录。

安装 Bun 1.4.4 或以上版本。先从已安装依赖、含上述两个皮肤接口的 NeuroBook 个人版源码构建 SDK，记下命令最后打印的 `.tgz` 路径，再到本仓库构建插件。

```sh
bun run --cwd /path/to/neuro-book-personal/packages/neuro-book build:sdk
bun add --dev --no-save /path/to/notnotype-nb-plugin-sdk-0.19.2.tgz
bun run build
nbook plugin install ./dist
```

也可以在「设置 → 插件」中选择生成的 `dist/` 文件夹。重启个人版，在「设置 → 外观 → 主题」选择「冬夜极光玻璃」。如果之前装过 `example.winter-glass` 示例版，两个插件各自登记，安装后需要重新选中对应的主题。

## 来源与许可

插件提取自 [NeuroBook](https://github.com/notnotype/neuro-book) 的插件 SDK 示例，沿用 [AGPL-3.0-only](LICENSE)。
