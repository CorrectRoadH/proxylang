# proxylang 宣传片

[观看 25 秒成片](proxylang.mp4) · [返回上手示例](../README.md#五分钟上手)

要剪辑，直接用 [GoCut](https://gocut.egoist.dev) 打开 `proxylang.gocut`。保留旁边的 `media/` 目录，里面有五段无声动画和独立配乐 `theme.wav`。画面中的文字由脚本绘制，时间线可以调整片段顺序、时长和音量。

## 只导出当前剪辑

以下命令都在本目录执行。使用 GoCut 0.2.4，将 `gocut` 加入 PATH。macOS 也可以直接用应用里的 `/Applications/GoCut.app/Contents/MacOS/GoCut` 替换命令名。

```sh
gocut inspect proxylang.gocut
gocut export --height 1080 --normalize --loudness-target -18 --out proxylang.mp4 proxylang.gocut
```

## 修改文案或重做动画

在 macOS 上安装 uv、FFmpeg（含 libx264）、Fontconfig 和[更纱黑体](https://github.com/be5invis/Sarasa-Gothic)。脚本通过 fc-match 查找 Helvetica Neue、Sarasa UI SC 和 Sarasa Mono SC 的粗体。其他系统可在 `FACES` 中替换字体，替换后需检查字宽和行距。uv 会按脚本头部声明准备 Python 和 Pillow。

在 `render.py` 中改 `frame()` 的画面与文案、`SHOTS` 的时长或 `music()` 的旋律。画面用 README 示例的检查结果和配置摘录，更新示例时要同步修改。脚本会覆盖素材、封面和工程，手工剪辑过的版本请先另存并保留对应素材。

```sh
uv run render.py
gocut export --height 1080 --normalize --loudness-target -18 --out proxylang.mp4 proxylang.gocut
```

检查成片是否有配乐，特别留意第 12 秒从失败切到通过，以及第 15 秒两种输出格式的切换。GoCut 的 `MUTED_SPEECH` 提示来自无声动画，配乐在独立音轨上。
