# -*- coding: utf-8 -*-
"""生成环间相册的应用图标 src/common/logo.png（192x192）与空相册占位说明用图。
用法: python gen_icon.py [输出路径]
"""
import os
import sys
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'src', 'common', 'logo.png')


def rounded(draw, box, radius, fill):
    draw.rounded_rectangle(box, radius=radius, fill=fill)


def make_icon(size=192):
    S = size * 4  # 4x 超采样后缩小，边缘更干净
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # 圆角方形底板（深色渐变用两层叠加模拟）
    rounded(d, (0, 0, S - 1, S - 1), int(S * 0.235), (18, 21, 29, 255))
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-int(S * 0.25), -int(S * 0.35), int(S * 0.85), int(S * 0.55)),
               fill=(255, 122, 69, 90))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.12))
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, S - 1, S - 1), radius=int(S * 0.235), fill=255)
    img = Image.composite(Image.alpha_composite(img, glow), img, mask)
    d = ImageDraw.Draw(img)

    # 后面一张倾斜的相片卡片
    def card(w, h, radius, body, border):
        c = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        cd = ImageDraw.Draw(c)
        rounded(cd, (0, 0, w - 1, h - 1), radius, body)
        cd.rounded_rectangle((0, 0, w - 1, h - 1), radius=radius, outline=border, width=max(2, int(w * 0.018)))
        return c

    cw, ch = int(S * 0.46), int(S * 0.58)
    back = card(cw, ch, int(cw * 0.16), (36, 46, 64, 255), (74, 92, 122, 255)).rotate(9, expand=True, resample=Image.BICUBIC)
    front = card(cw, ch, int(cw * 0.16), (44, 67, 102, 255), (255, 255, 255, 60))

    # 前卡画面：日落圆 + 山 + 波纹
    fd = ImageDraw.Draw(front)
    sun_r = int(cw * 0.16)
    sx, sy = int(cw * 0.66), int(ch * 0.30)
    fd.ellipse((sx - sun_r, sy - sun_r, sx + sun_r, sy + sun_r), fill=(255, 184, 107, 255))
    # 山（两个三角）
    fd.polygon([(int(cw * -0.02), int(ch * 0.78)), (int(cw * 0.34), int(ch * 0.44)),
                (int(cw * 0.72), int(ch * 0.78))], fill=(63, 100, 146, 255))
    fd.polygon([(int(cw * 0.30), int(ch * 0.80)), (int(cw * 0.62), int(ch * 0.52)),
                (int(cw * 1.02), int(ch * 0.80))], fill=(86, 130, 180, 255))
    rounded(fd, (int(cw * 0.14), int(ch * 0.82), int(cw * 0.86), int(ch * 0.82) + int(cw * 0.055)),
            int(cw * 0.03), (255, 255, 255, 70))

    bx = int((S - back.width) / 2 - S * 0.075)
    by = int((S - back.height) / 2 - S * 0.045)
    img.alpha_composite(back, (bx, by))
    fx = int((S - front.width) / 2 + S * 0.065)
    fy = int((S - front.height) / 2 + S * 0.035)
    img.alpha_composite(front.rotate(-7, expand=True, resample=Image.BICUBIC),
                        (fx, fy - int(S * 0.02)))

    # 圆角裁切，防止旋转卡片溢出底板
    clip = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    cd = ImageDraw.Draw(clip)
    rounded(cd, (0, 0, S - 1, S - 1), int(S * 0.235), (255, 255, 255, 255))
    out = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    out.paste(img, (0, 0), clip)
    return out.resize((size, size), Image.LANCZOS)


if __name__ == '__main__':
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    icon = make_icon(192)
    icon.save(OUT)
    print('icon saved:', OUT, icon.size)