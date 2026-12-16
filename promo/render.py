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

W, H, FPS = 1920, 1080, 30
S = W / 1280
INK, PAPER, BLUE, RED = "#141411", "#f7f4e9", "#203fec", "#ff5128"
SHOTS = [("route", 4), ("share", 5), ("check", 6), ("build", 6), ("start", 4)]
FACES = {"display": "Helvetica Neue", "cn": "Sarasa UI SC", "code": "Sarasa Mono SC"}


@cache
def face(kind):
    name = FACES[kind]
    path, index, found = sp.check_output(
        ["fc-match", "-f", "%{file}|%{index}|%{family}", name + ":style=Bold"], text=True
    ).split("|")
    if name not in found:
        sys.exit("Missing font: " + name)
    return path, int(index)


@cache
def font(kind, size):
    path, index = face(kind)
    return ImageFont.truetype(path, round(size*S), index=index)


def smooth(p):
    p = max(0, min(1, p))
    return p*p*(3-2*p)


def frame(scene, t, cover=False):
    bg = [PAPER, BLUE, INK, PAPER, PAPER][scene]
    im = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(im)

    def text(x, y, value, size, color=INK, kind="display", tracking=-.039):
        f = font(kind, size)
        if kind != "display":
            d.text((x*S, y*S), value, font=f, fill=color, anchor="ls")
            return
        for c in value:
            d.text((round(x*S), round(y*S)), c, font=f, fill=color, anchor="ls")
            x += f.getlength(c)/S + size*tracking

    def disk(x, y, r, color):
        d.ellipse(((x-r)*S, (y-r)*S, (x+r)*S, (y+r)*S), color)

    def stop(x, y, radius=30, color=INK):
        disk(x, y, radius, color)
        disk(x, y, radius*.51, PAPER)

    def path(x, a, b, left, right):
        return a + (b-a)*smooth((x-left)/(right-left))

    def band(a, b, left, right, color, width=92, count=5, end=1290):
        # Parallel lanes share the same easing, including their negative space.
        pitch = width/count
        for n in range(count):
            offset = (n-(count-1)/2)*pitch
            points = [(x, path(x,a,b,left,right)+offset) for x in range(-10, int(end)+1, 4)]
            if len(points) < 2:
                continue
            half = pitch*.39
            polygon = [(x*S,(y-half)*S) for x,y in points]
            polygon += [(x*S,(y+half)*S) for x,y in reversed(points)]
            d.polygon(polygon, color)

    def mark(x, y, size, color):
        for j in (-1, 1):
            points = [(x+size*i/60, y+j*size*.36*smooth((i-12)/36)) for i in range(61)]
            d.line([(u*S,v*S) for u,v in points], color, round(size*.13))
            disk(*points[-1], size*.115, color)
        disk(x,y,size*.115,color)

    if scene in (0, 4):
        closing = scene == 4
        text(58, 205, "proxylang", 187)
        if closing:
            text(72, 308, "npm install proxylang", 42, BLUE, "code")
        else:
            text(72, 308, "不同设备，同一个代理。", 45, INK, "cn")
        if cover:
            disk(1122, 95, 57, INK)
            d.polygon([(1108*S,71*S),(1108*S,119*S),(1149*S,95*S)], PAPER)
        else:
            mark(1062, 90, 104, INK)
        p = 1 if cover else smooth((t+.12)/1.35)
        for j, color, device in [(-1, BLUE, "Surge 6.11.0"), (0, INK, "Surge 6.13.0"), (1, RED, "Linux / sing-box")]:
            a, b = 505+j*52, 468+j*(52+120*p)
            band(a, b, 314, 956, color, 52, 3)
            x = 924 if cover else -60+1420*smooth(t/3.85)
            stop(x, path(x,a,b,314,956), 25)
            if p == 1:
                text(968, b-45, device, 35)
        if not closing:
            text(73, 392, "chat.example", 31, INK, "code")
    elif scene == 1:
        text(65, 143, "共用一个节点。", 86, PAPER, "cn")
        text(938, 139, "proxylang.config.ts", 24, PAPER, "code")
        y = 345
        text(67, y, "chat.example", 147, PAPER)
        x = 75+1160*smooth(t/3.5)
        band(418, 418, 0, 1, PAPER, 16, 1, x)
        stop(x,418,30,RED)
        text(73, 525, 'when: match.domainSuffix("chat.example"),', 36, PAPER, "code")
        text(73, 592, "to: edge,", 36, PAPER, "code")
        if t > 2.3:
            disk(1118, 267, 94*smooth((t-2.3)/.48), PAPER)
        if t > 2.72:
            text(1057, 283, "Edge", 55, BLUE)
    elif scene == 2:
        fixed = t >= 3
        color = "#9dff98" if fixed else "#ff6942"
        text(69, 113, "npx proxylang check", 31, PAPER, "code")
        text(70, 213, "改回 Edge，三台设备都通过。" if fixed else "走了直连，检查失败。", 52, PAPER, "cn")
        text(63, 390, "Edge" if fixed else "DIRECT", 180, color)
        text(898, 377, "expect: edge", 37, PAPER, "code")
        y = 473 if fixed else 610
        band(550, y, 333, 810, color, 88)
        p = smooth((t%3)/2.1)
        x = -55+1090*p
        stop(x, path(x,550,y,333,810), 45, PAPER)
        disk(x,path(x,550,y,333,810),22,INK)
        if p == 1:
            disk(x,y,48,color)
            for sign in (-1,1):
                pts = [(x-17,y-17*sign),(x+17,y+17*sign)]
                if fixed:
                    pts = [(x-22,y),(x-6,y+16),(x+23,y-17)]
                d.line([(u*S,v*S) for u,v in pts],INK,11)
        text(70, 671, "3 passed" if fixed else "3 failed", 30, color, "code")
    else:
        text(65, 116, "三份配置，同一出口。", 61, INK, "cn")
        text(756, 112, "npx proxylang build --validation", 25, INK, "code")
        for j, color, name, line in [
            (-1, BLUE, "laptop.conf", "DOMAIN-SUFFIX,chat.example,Edge"),
            (0, INK, "desktop.conf", "DOMAIN-SUFFIX,chat.example,Edge"),
            (1, RED, "gateway.json", '"outbound": "Edge"'),
        ]:
            y = 400+j*172
            band(400+j*52, y, 35, 310, color, 52, 3, end=405)
            p = smooth((t-.45*(j+1))/1.3)
            x = -35+440*p
            stop(x,path(x,400+j*52,y,35,310),27)
            if p > .15:
                text(471+60*(1-p), y+14, name, 78)
                progress = smooth((t-1.1-.45*(j+1))/1.65)
                text(475, y+65, line[:round(len(line)*progress)], 29, INK, "code")
    # Carry the next shot's background through the cut.
    if not cover and scene < 4:
        wipe = smooth((t-SHOTS[scene][1]+.33)/.33)
        if wipe:
            disk(0, H/S/2, 1360*wipe, [BLUE, INK, PAPER, PAPER][scene])
    return im


def music(path):
    # 120 BPM. Plucked pentatonic motif over a soft bass pulse.
    import array
    import wave
    rate = 44100
    samples = [0.] * (rate * sum(duration for _, duration in SHOTS))
    for beat in range(round(len(samples)/rate*2)):
        root = [38, 34, 41, 36][beat//4 % 4]
        notes = [(0, root, .13)] if beat % 4 in (0, 3) else []
        if beat % 8 in (0, 2, 3, 6):
            notes.append((.02, [69, 72, 76, 79, 77, 76, 72, 67][beat%8], .065))
        if beat in (8, 18, 24, 30, 42):
            notes.extend([(.12, root+24, .06), (.24, root+31, .05)])
        for offset, note, gain in notes:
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
    frame(0, 2.5, cover=True).save("cover.png")


if __name__ == "__main__":
    render()
