# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow==11.3.0"]
# ///
"""Render the editable shots. Run from promo/ with uv run render.py."""
import json
import math
import subprocess as sp
import sys
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFont

W, H, FPS = 1280, 720, 30
INK, PAPER, MINT, SUN, RED = "#101527", "#f5f4e9", "#67f8ca", "#ffcb72", "#ff816e"
GREY, LINE, PANEL = "#a4b1c9", "#35405c", "#1b233b"
SHOTS = [("route", 4), ("share", 5), ("check", 6), ("build", 6), ("start", 4)]
family = "Sarasa Mono SC"
face, index, found = sp.check_output(
    ["fc-match", "-f", "%{file}|%{index}|%{family}", family + ":style=Bold"], text=True
).split("|")
if family not in found:
    sys.exit("Install Sarasa Mono SC Bold first")


@cache
def font(size):
    return ImageFont.truetype(face, size, index=int(index))


def ease(t):
    return 1 - (1 - min(1, max(0, t))) ** 3


def frame(scene, t):
    im = Image.new("RGB", (W, H), INK)
    d = ImageDraw.Draw(im)

    def label(x, y, s, size=30, color=PAPER, anchor="lm"):
        f = font(size)
        bounds = d.textbbox((x, y), s, font=f, anchor=anchor)
        if bounds[0] < 0 or bounds[2] > W:
            raise ValueError(s)
        d.text((x, y), s, font=f, fill=color, anchor=anchor)

    def panel(x, y, w, h, fill=PANEL):
        d.rounded_rectangle((x, y, x+w, y+h), 18, fill, LINE, 2)

    def dot(x, y, r, color):
        d.ellipse((x-r, y-r, x+r, y+r), color)

    def fork(x, y, width, height, phase):
        for sign, color in [(-1, MINT), (1, SUN)]:
            def point(u):
                v = max(0, min(1, (u-.2)/.6))
                return x + width*u, y + sign*height*v*v*(3-2*v)
            d.line([point(i/100) for i in range(101)], color, 5)
            dot(*point(1), 8, color)
            dot(*point(phase % 1), 12, PAPER)
        dot(x, y, 9, PAPER)

    for x in range(32, W, 32):
        for y in range(128, 650, 32):
            dot(x, y, 1, "#242e48")
    fork(72, 65, 56, 14, t*.65)
    label(152, 63, "proxylang", 36)
    label(1208, 65, ["ROUTING", "TYPESCRIPT", "CASES", "OUTPUT", "QUICK START"][scene], 22, GREY, "rm")
    for i in range(5):
        x = 72+i*230
        d.line((x, 661, x+214, 661), LINE, 4)
        if i <= scene:
            p = 1 if i < scene else t/SHOTS[i][1]
            d.line((x, 661, x+214*p, 661), MINT, 4)

    def title(s):
        label(72, 174+22*(1-ease(t*3)), s, 56)

    if scene == 0:
        title("一条分流规则，两台设备。")
        panel(72, 348, 360, 108)
        label(252, 400, "chat.example", 44, MINT, "mm")
        fork(432, 402, 340, 100, t*.52)
        for i, (device, engine) in enumerate([("笔记本", "Surge"), ("网关", "sing-box")]):
            y = 302+200*i
            panel(792, y-65, 416, 130)
            label(828, y, device, 34)
            label(1174, y, engine, 36, [MINT, SUN][i], "rm")
    elif scene == 1:
        title("两台设备共用这一行。")
        panel(72, 254, 1136, 320)
        label(108, 307, "proxylang.config.ts", 26, GREY)
        label(108, 380, "defineRoutes({", 34, SUN)
        code = 'when: match.domainSuffix("chat.example"),'
        label(158, 438, code[:int(max(0, t-.4)*31)], 34)
        if t > 1.8:
            label(158, 496, "to: ai,"[:int((t-1.8)*15)], 34, MINT)
        if t > 2.3:
            label(108, 539, "})", 34, SUN)
            label(1140, 499, "→  AI 分组", 30, MINT, "rm")
    elif scene == 2:
        fixed = t >= 3
        color = MINT if fixed else RED
        title("改回 AI，两台都通过。" if fixed else "误写成直连？用例会报错。")
        panel(72, 247, 1136, 340)
        label(108, 300, "$ npx proxylang check", 34)
        label(108, 364, "Chat uses AI", 30, SUN)
        label(1156, 364, "expect: ai", 30, GREY, "rm")
        for i, device in enumerate(["laptop", "gateway"]):
            y = 432 + i*60
            if t % 3 > .38+i*.32:
                label(108, y, device, 34)
                label(1156, y, "expected ai, got ai" if fixed else "expected ai, got DIRECT", 32, color, "rm")
        if t % 3 > 1.1:
            label(108, 552, "2 passed, 0 failed" if fixed else "0 passed, 2 failed", 28, color)
    elif scene == 3:
        title("一次构建，生成两种格式。")
        label(76, 256, "$ npx proxylang build --validation", 32, GREY)
        for i, (name, lines) in enumerate([
            ("laptop.conf", ["[Rule]", "DOMAIN-SUFFIX,chat.example,AI"]),
            ("gateway.json", ['"domain_suffix": ["chat.example"],', '"outbound": "AI"']),
        ]):
            x = 72+i*580
            y = 320+int(36*(1-ease((t-.4*i)*2)))
            panel(x, y, 556, 244)
            label(x+30, y+52, name, 36, [MINT, SUN][i])
            label(x+30, y+130, lines[0], 28)
            label(x+30, y+180, lines[1], 28)
        label(1200, 610, "Surge 完整配置   /   sing-box 片段", 24, GREY, "rm")
    else:
        fork(222, 272, 180, 60, t*.6)
        label(460, 258, "proxylang", 126)
        label(640, 397, "一份 TypeScript，管理多台设备的代理配置。", 40, PAPER, "mm")
        panel(336, 480, 608, 94, MINT)
        label(640, 524, "npm install proxylang", 42, INK, "mm")
    return im


def music(path):
    # 120 BPM. Plucked pentatonic motif over a soft bass pulse.
    import array
    import wave
    rate = 44100
    samples = [0.] * (rate * sum(duration for _, duration in SHOTS))
    for beat in range(50):
        root = [38, 34, 41, 36][beat//4 % 4]
        for offset, note, gain in [(0, root, .13), (.02, [69, 72, 76, 79, 77, 76, 72, 67][beat%8], .08)]:
            start = int(rate*(beat/2+offset))
            for i in range(min(rate, len(samples)-start)):
                t = i/rate
                phase = math.tau * 440 * 2**((note-69)/12) * t
                env = min(1, t*120) * math.exp(-6*t) * min(1, (1-t)*10)
                samples[start+i] += gain*env*(math.sin(phase)+.22*math.sin(2*phase))
    with wave.open(str(path), "wb") as track:
        track.setparams((1, 2, rate, 0, "NONE", ""))
        track.writeframes(array.array("h", (int(v*32767*min(1,(len(samples)-i)/rate)) for i,v in enumerate(samples))).tobytes())


def render():
    Path("media").mkdir(exist_ok=True)
    ops = [{"op": "project.settings", "name": "proxylang", "aspect": "16:9", "fps": FPS}]
    for i, (name, duration) in enumerate(SHOTS):
        path = f"media/{name}.mp4"
        print(path, flush=True)
        with sp.Popen(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo",
                       "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
                       "-c:v", "libx264", "-crf", "14", "-pix_fmt", "yuv420p", path], stdin=sp.PIPE) as proc:
            for n in range(duration*FPS):
                proc.stdin.write(frame(i, n/FPS).tobytes())
        if proc.returncode:
            raise RuntimeError(path)
        ops.append({"op": "media.add", "path": path, "insert": True})
    music("media/theme.wav")
    ops.append({"op": "music.set", "path": "media/theme.wav", "fadeOut": .6})
    with TemporaryDirectory() as tmp:
        draft = Path(tmp)/"proxylang.gocut"
        sp.run(["gocut", "apply", "--create", "--stdin", draft], input=json.dumps(ops), text=True, check=True)
        project = json.loads(draft.read_text())
        for item in project["media"]:
            item["path"] = "media/" + Path(item["path"]).name
        Path("proxylang.gocut").write_text(json.dumps(project, indent=2)+"\n")
    cover = frame(0, 2.5)
    d = ImageDraw.Draw(cover)
    d.rectangle((0, 608, W, H), INK)
    d.polygon([(76, 639), (76, 677), (108, 658)], MINT)
    d.text((130, 654), "播放演示   /   25 秒", font=font(28), fill=MINT, anchor="lm")
    cover.save("cover.png")


if __name__ == "__main__":
    render()
