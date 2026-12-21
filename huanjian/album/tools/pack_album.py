# -*- coding: utf-8 -*-
"""环间相册 · 照片打包脚本

把任意数量的照片处理成手环 10 能直接显示的尺寸，写入快应用工程并生成照片清单：
  src/common/photos/NN.jpg   查看页大图（fit: 等比缩进 212x520 框内；cover: 居中裁切到 212x520）
  src/common/thumbs/NN.jpg   相册页 128x128 方形缩略图
  src/common/album-data.js   照片清单（供 index.ux / viewer.ux 引用；含大图 w/h 供查看页计算缩放平移）

用法:
  python tools/pack_album.py --photos "D:/我的照片"            # 默认 fit 模式
  python tools/pack_album.py --photos "D:/我的照片" --mode cover
  可选参数: --project <工程目录> --quality 84 --thumb-quality 78 --budget-kb 2048
"""
import argparse
import html
import json
import os
import re
import sys

try:
    from PIL import Image, ImageOps
except ImportError:
    print('需要 Pillow：pip install pillow')
    sys.exit(1)

SCREEN_W, SCREEN_H = 212, 520   # 小米手环 10 屏幕物理分辨率
THUMB_SIZE = 128                 # 缩略图边长（2 倍图，缩到 96x96 展示更清晰）
EXTS = ('.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif')


def natural_key(name):
    """自然排序：pic2 排在 pic10 前面"""
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', name)]


def clean_title(stem):
    """文件名 -> 照片标题：去掉序号前缀、下划线换空格，最长 10 个字"""
    t = re.sub(r'^\s*\d+\s*[-_.、]?\s*', '', stem)
    t = t.replace('_', ' ').strip()
    if not t:
        t = stem.strip()
    return t[:10]


def flatten_rgb(im):
    """统一成 RGB；带透明通道的图铺在黑色底上（相册查看页背景为纯黑）"""
    if im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info):
        im = im.convert('RGBA')
        bg = Image.new('RGB', im.size, (0, 0, 0))
        bg.paste(im, mask=im.split()[-1])
        return bg
    return im.convert('RGB')


def process_one(path, mode, quality, thumb_quality):
    im = Image.open(path)
    # gif 只取第一帧
    if getattr(im, 'is_animated', False):
        im.seek(0)
    im = ImageOps.exif_transpose(im)   # 按 EXIF 方向摆正（手机竖拍照片常见）
    im = flatten_rgb(im)

    # 大图：fit 保持完整画幅缩进 212x520；cover 居中裁切成 212x520 全屏
    if mode == 'cover':
        big = ImageOps.fit(im, (SCREEN_W, SCREEN_H), method=Image.LANCZOS, centering=(0.5, 0.5))
    else:
        big = im.copy()
        big.thumbnail((SCREEN_W, SCREEN_H), Image.LANCZOS)

    # 缩略图：居中裁成正方形
    thumb = ImageOps.fit(im, (THUMB_SIZE, THUMB_SIZE), method=Image.LANCZOS, centering=(0.5, 0.4))
    return big, thumb, im.size


def main():
    ap = argparse.ArgumentParser(description='环间相册照片打包工具')
    ap.add_argument('--photos', required=True, help='原始照片目录')
    ap.add_argument('--project', default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                    help='快应用工程根目录（默认本脚本上级目录）')
    ap.add_argument('--mode', choices=['fit', 'cover'], default='fit',
                    help='fit=保留整张画面(默认)；cover=居中裁切铺满 212x520')
    ap.add_argument('--quality', type=int, default=84, help='大图 JPEG 质量（默认 84）')
    ap.add_argument('--thumb-quality', type=int, default=78, help='缩略图 JPEG 质量（默认 78）')
    ap.add_argument('--budget-kb', type=int, default=2048, help='素材总大小提醒阈值(KB)，默认 2048')
    args = ap.parse_args()

    src_dir = args.photos
    if not os.path.isdir(src_dir):
        print('照片目录不存在：', src_dir)
        sys.exit(1)

    files = [f for f in os.listdir(src_dir)
             if os.path.isfile(os.path.join(src_dir, f))
             and f.lower().endswith(EXTS) and not f.startswith(('.', '_'))]
    files.sort(key=natural_key)

    common = os.path.join(args.project, 'src', 'common')
    photos_dir = os.path.join(common, 'photos')
    thumbs_dir = os.path.join(common, 'thumbs')
    for d in (photos_dir, thumbs_dir):
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):          # 清掉上一次打包生成的旧图
            os.remove(os.path.join(d, f))

    pad = max(2, len(str(len(files))))
    items = []
    total_bytes = 0
    print('%-4s %-12s %-14s %-11s %8s %8s' % ('序号', '标题', '原图尺寸', '输出尺寸', '大图', '缩略图'))
    for i, fn in enumerate(files):
        no = str(i + 1).zfill(pad)
        try:
            big, thumb, orig = process_one(os.path.join(src_dir, fn), args.mode, args.quality, args.thumb_quality)
        except Exception as e:  # 单张损坏不影响整本相册
            print('  [跳过] %s: %s' % (fn, e))
            continue
        big_path = os.path.join(photos_dir, no + '.jpg')
        thumb_path = os.path.join(thumbs_dir, no + '.jpg')
        big.save(big_path, 'JPEG', quality=args.quality, optimize=True)
        thumb.save(thumb_path, 'JPEG', quality=args.thumb_quality, optimize=True)
        b1, b2 = os.path.getsize(big_path), os.path.getsize(thumb_path)
        total_bytes += b1 + b2
        title = clean_title(os.path.splitext(fn)[0])
        items.append({
            'id': 'p' + no,
            'no': no,
            'title': title,
            'src': '/common/photos/%s.jpg' % no,
            'thumb': '/common/thumbs/%s.jpg' % no,
            'w': big.size[0],
            'h': big.size[1]
        })
        print('%-4s %-12s %-14s %-11s %7.1fK %7.1fK' % (
            no, title, '%dx%d' % orig, '%dx%d' % big.size, b1 / 1024.0, b2 / 1024.0))

    # 生成清单模块（ES Module，供页面 import）
    lines = [
        '// 本文件由 tools/pack_album.py 自动生成，请勿手工修改。',
        '// 重新打包照片：python tools/pack_album.py --photos <照片目录>',
        'export default ['
    ]
    for it in items:
        lines.append("  { id: '%s', no: '%s', title: '%s', src: '%s', thumb: '%s', w: %d, h: %d }," % (
            it['id'], it['no'], it['title'].replace("'", "\\'"), it['src'], it['thumb'], it['w'], it['h']))
    lines.append(']')
    data_js = os.path.join(common, 'album-data.js')
    with open(data_js, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines) + '\n')

    total_kb = total_bytes / 1024.0
    print('-' * 62)
    print('完成：%d 张照片，素材合计 %.1f KB（大图+缩略图），清单已写入 %s' % (len(items), total_kb, data_js))
    if not items:
        print('提示：目录里没有找到图片（支持 %s），相册将显示空状态引导页。' % ' / '.join(EXTS))
    elif total_kb > args.budget_kb:
        print('⚠ 素材超过提醒阈值 %d KB：快应用安装包过大会拖慢安装/启动，建议减少张数或调低 --quality。' % args.budget_kb)
        print('  估算：每张照片约占 %.1f KB，%d KB 预算约可放 %d 张。' % (
            total_kb / len(items), args.budget_kb, int(args.budget_kb / max(total_kb / len(items), 0.01))))
    print('下一步：在工程目录执行  npm run release  生成 dist/*.release.*.rpk')


if __name__ == '__main__':
    main()