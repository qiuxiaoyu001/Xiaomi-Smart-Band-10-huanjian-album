package com.huanjian.sender;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.ImageFormat;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.os.Build;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * 把手机照片压成手环能看清、且颜色正确的 JPEG。
 *
 * 唯一的交付格式：**3 分量 4:2:0、宽 ≤ 212**（真机验证：4:4:4 会整张品红；
 * 宽度 > 212 色度平面错位；单分量灰度右侧会被截掉一块）。
 *
 * 两档：
 *   色 212 —— 框内那块，最高 212 宽，不遮罩；
 *   自定义 —— 表盘取景：固定 212×520，按跑道环遮罩，铺满表盘。
 * 旋转在裁切之后应用，只影响成图。
 */
final class PhotoPrep {

    static final class Result {
        final byte[] bytes; final int w; final int h; final String diag; final String label;
        Result(byte[] b, int w, int h, String d, String l) {
            this.bytes = b; this.w = w; this.h = h; this.diag = d; this.label = l;
        }
    }

    // ---------------- 两档 ----------------
    static final int M_COLOR_212 = 0;   // 整张/框内一块（不遮罩）
    static final int M_SPLIT = 1;       // 表盘取景（跑道环遮罩，212×520）
    private static final String[] LABELS = {"整图", "自定义"};
    private static volatile int mode = M_COLOR_212;

    /** 最近一次实际用到的 JPEG 质量，写进日志好核对。 */
    private static volatile int lastQ = 0;
    /** 整图旋转角度（0/90/180/270），在裁切之后应用。 */
    private static volatile int rotation = 0;
    /** 裁框（左/上/右/下 的比例，0~1）：框外的东西不发。 */
    private static volatile float[] crop = {0f, 0f, 1f, 1f};
    /** true = 表盘跑道环遮罩，false = 矩形框内一块。 */
    private static volatile boolean screenMask = true;

    private static final class Plan {
        final int w, h, cap, q, align;
        Plan(int w, int h, int cap, int q, int align) {
            this.w = w; this.h = h; this.cap = cap; this.q = q; this.align = align;
        }
    }

    // 画质档：1×=424宽 / 1.5×=636宽 / 2×=848宽（2×条带多、手环可能重启）
    private static volatile int quality = 1;
    static void setQuality(int q) { quality = Math.max(0, Math.min(3, q)); }
    static int qualityIndex() { return quality; }
    static int qW() { return quality == 0 ? 420 : (quality == 1 ? 628 : (quality == 2 ? 836 : 1044)); }
    static int qH() { return quality == 0 ? 1036 : (quality == 1 ? 1552 : (quality == 2 ? 2068 : 2584)); }
    static int qTiles() { return quality + 2; }

    private static Plan planOf(int m) {
        // 表盘：212×520 就够；矩形框那档放宽高度上限，窄长条也能整块带走
        if (m == M_SPLIT) return new Plan(212, 1200, 240 * 1024, 98, 2);
        return new Plan(qW(), qH(), 360 * 1024, 98, 2);
    }

    static int modeIndex() { return mode; }
    static String modeLabel() { return LABELS[mode]; }
    static String labelOf(int m) { return (m >= 0 && m < LABELS.length) ? LABELS[m] : "?"; }
    static int[] modeList() { return new int[]{M_COLOR_212, M_SPLIT}; }
    static void setMode(int m) { mode = (m == M_SPLIT) ? M_SPLIT : M_COLOR_212; }

    static void setScreenMask(boolean b) { screenMask = b; }
    static void setRotation(int deg) { rotation = ((deg % 360) + 360) % 360; }

    static void setCrop(float l, float t, float r, float b) {
        float ll = c01(l), tt = c01(t), rr = c01(r), bb = c01(b);
        if (rr - ll < 0.05f) { rr = ll + 0.05f; if (rr > 1f) { rr = 1f; ll = 0.95f; } }
        if (bb - tt < 0.05f) { bb = tt + 0.05f; if (bb > 1f) { bb = 1f; tt = 0.95f; } }
        crop = new float[]{ll, tt, rr, bb};
    }

    static float[] cropRect() { return crop.clone(); }

    private static float c01(float v) { return v < 0f ? 0f : (v > 1f ? 1f : v); }

    private PhotoPrep() {}

    /** 一次选图可能出 1 张（普通）或 1 张表盘图；统一用 List 方便以后扩展。 */
    static List<Result> prepareAll(InputStream in, String name) throws Exception {
        byte[] head = readAll(in);
        BitmapFactory.Options probe = new BitmapFactory.Options();
        probe.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(head, 0, head.length, probe);
        int sw = probe.outWidth, sh = probe.outHeight;
        if (sw <= 0 || sh <= 0) throw new Exception("这张图读不出来");

        Plan p = planOf(mode);
        // 解码抽样必须按「裁框内那块」算，不能按整图算：表盘取景出
        // 424×1040 切片，若还按旧的 212 宽抽样，4000×3000 的图会先被
        // 缩到约 250×187 再硬拉大到 424×1040，切了片也是假高清。
        float[] cr0 = cropRect();
        double fw = Math.max(0.05d, cr0[2] - cr0[0]);
        double fh = Math.max(0.05d, cr0[3] - cr0[1]);
        boolean turned90 = rotation == 90 || rotation == 270;
        double need;
        if (screenMask) {
            // 表盘：裁框那块（旋转后）要能铺满 424×1040，取两边较大的倍率
            need = turned90
                    ? Math.max((double) qW() / (sh * fh), (double) qH() / (sw * fw))
                    : Math.max((double) qW() / (sw * fw), (double) qH() / (sh * fh));
        } else {
            // 自定义框：裁框那块缩到 p.w×p.h 以内，取两边较小的倍率
            need = turned90
                    ? Math.min((double) p.w / (sh * fh), (double) p.h / (sw * fw))
                    : Math.min((double) p.w / (sw * fw), (double) p.h / (sh * fh));
        }
        if (need > 1d) need = 1d;
        int sample = 1;
        while ((sample * 2) * need <= 1d && sample * 2 <= 16) sample *= 2;
        // 裁框极小时 need 会顶到 1（整图解码），给解码像素数封个顶防 OOM
        while ((long) (sw / sample) * (sh / sample) > 16_000_000L && sample < 16) sample *= 2;

        BitmapFactory.Options opt = new BitmapFactory.Options();
        opt.inSampleSize = sample;
        opt.inPreferredConfig = Bitmap.Config.ARGB_8888;
        // HEIC 常见 Display-P3 / 10bit：解码前就点名要 sRGB，别把宽色域原值当 sRGB 用。
        if (Build.VERSION.SDK_INT >= 26) {
            try { opt.inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB); } catch (Throwable ignored) {}
        }
        Bitmap src = BitmapFactory.decodeByteArray(head, 0, head.length, opt);
        if (src == null) throw new Exception("这张图解码失败");

        List<Result> list = new ArrayList<>(1);
        int w0 = src.getWidth(), h0 = src.getHeight();
        float[] cr = cropRect();
        int cx0 = clampI(Math.round(cr[0] * w0), 0, w0 - 16);
        int cx1 = clampI(Math.round(cr[2] * w0), cx0 + 16, w0);
        int cy0 = clampI(Math.round(cr[1] * h0), 0, h0 - 16);
        int cy1 = clampI(Math.round(cr[3] * h0), cy0 + 16, h0);

        if (screenMask) {
            list.addAll(encodeScreen(src, cx0, cy0, cx1 - cx0, cy1 - cy0));
        } else {
            list.addAll(encodeRegion(src, cx0, cy0, cx1 - cx0, cy1 - cy0, p, ""));
        }
        src.recycle();
        return list;
    }

    /**
     * 表盘取景：出 212×520，按「跑道环」遮罩（左右两端半圆、上下直边）。
     * 先按框裁、再旋转、最后居中铺满 —— 手环 1:1 贴屏就是整块表盘。
     */
    private static List<Result> encodeScreen(Bitmap src, int x0, int y0, int rw, int rh) throws Exception {
        final int W = qW() + 4 * (qTiles() - 1), H = qH() + 4 * (qTiles() - 1);
        Bitmap out = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888);
        if (Build.VERSION.SDK_INT >= 26) {
            try { out.setColorSpace(ColorSpace.get(ColorSpace.Named.SRGB)); } catch (Throwable ignored) {}
        }
        Canvas c = new Canvas(out);
        c.drawColor(Color.WHITE);
        android.graphics.Path path = new android.graphics.Path();
        path.addRoundRect(new android.graphics.RectF(0f, 0f, W, H), W / 2f, W / 2f,
                android.graphics.Path.Direction.CW);
        c.save();
        c.clipPath(path);

        Bitmap region = Bitmap.createBitmap(src, x0, y0, rw, rh);
        Bitmap turned = rotateBmp(region);
        if (turned != region) region.recycle();
        region = turned;
        double k = Math.max((double) W / region.getWidth(), (double) H / region.getHeight());
        int sw = Math.min(region.getWidth(), Math.max(16, (int) Math.round(W / k)));
        int sh = Math.min(region.getHeight(), Math.max(16, (int) Math.round(H / k)));
        int sx = Math.max(0, (region.getWidth() - sw) / 2);
        int sy = Math.max(0, (region.getHeight() - sh) / 2);
        Bitmap fitted = (sw == region.getWidth() && sh == region.getHeight()) ? region
                : Bitmap.createBitmap(region, sx, sy, sw, sh);
        Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
        // 逐级减半再收到 424×1040，避免一次性大比例缩小漏采样（同 encodeRegion）
        Bitmap small = downscale(fitted, W, H);
        c.drawBitmap(small, new Rect(0, 0, small.getWidth(), small.getHeight()),
                new Rect(0, 0, W, H), paint);
        if (small != fitted) small.recycle();
        if (fitted != region) fitted.recycle();
        region.recycle();
        c.restore();

        // 表盘取景也走高清切片：424×1040 切成 2×2 条带，手环端拼回整张
        List<Result> tiles = new ArrayList<>();
        for (int r = 0; r < qTiles(); r++) {
            for (int cc = 0; cc < qTiles(); cc++) {
                Bitmap tile = Bitmap.createBitmap(out, cc * 212, r * 520, 212, 520);
                byte[] jpg = encode420(tile, 212, 520, 98, 360 * 1024);
                if (!is420(jpg)) {
                    byte[] again = encodeSkia(tile, 360 * 1024);
                    if (again != null && again.length > 0) jpg = again;
                }
                if (jpg == null || jpg.length == 0) {
                    tile.recycle(); out.recycle();
                    throw new Exception("压缩失败");
                }
                tiles.add(new Result(jpg, 212, 520,
                        W + "x" + H + "·表盘切片" + qTiles() + "x" + qTiles() + " q" + lastQ, "T" + qTiles() + "x" + qTiles()));
                tile.recycle();
            }
        }
        out.recycle();
        return tiles;
    }

    /** 矩形框：框内那块，先裁、再旋转，最高 212 宽，长边不超过 1200。 */
    private static List<Result> encodeRegion(Bitmap src, int x0, int y0, int rw, int rh, Plan p, String tag)
            throws Exception {
        Bitmap region = (x0 == 0 && y0 == 0 && rw == src.getWidth() && rh == src.getHeight()) ? src
                : Bitmap.createBitmap(src, x0, y0, rw, rh);
        Bitmap turned = rotateBmp(region);
        if (turned != region && region != src) region.recycle();
        region = turned;
        int cw = region.getWidth(), ch = region.getHeight();
        double k = Math.min((double) p.w / cw, (double) p.h / ch);
        if (k > 1d) k = 1d;
        int dw = alignDim(Math.min(p.w, (int) Math.round(cw * k)), p.align);
        int dh = alignDim(Math.min(p.h, (int) Math.round(ch * k)), p.align);
        if (dw > p.w) dw = Math.max(1, dw - Math.max(1, p.align));
        if (dh > p.h) dh = Math.max(1, dh - Math.max(1, p.align));

        Bitmap out = Bitmap.createBitmap(dw, dh, Bitmap.Config.ARGB_8888);
        if (Build.VERSION.SDK_INT >= 26) {
            try { out.setColorSpace(ColorSpace.get(ColorSpace.Named.SRGB)); } catch (Throwable ignored) {}
        }
        Canvas c = new Canvas(out);
        c.drawColor(Color.WHITE);   // 铺白底：不能留透明，文档的白纸必须真的是白
        Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
        // 一次 drawBitmap 直接把 3000px 缩到 212，Skia 只取 4 个邻点，文字会碎成麻点；
        // 先反复减半到 2 倍以内再收到目标尺寸，等于盒式平均，边缘才干净。
        Bitmap small = downscale(region, dw, dh);
        c.drawBitmap(small, new Rect(0, 0, small.getWidth(), small.getHeight()),
                new Rect(0, 0, dw, dh), paint);
        if (small != null && small != region && small != src) small.recycle();
        if (region != src) region.recycle();

        // 切片高清：整图缩到 424 宽后切成 212 宽条带逐张传，手环端拼回整张
        // 条带重叠 4px：相邻条带盖住接缝，手环拼图不留黑线也不挤字
        int cols = dw <= 212 ? 1 : 1 + (dw - 212 + 207) / 208;
        int rows = dh <= 520 ? 1 : 1 + (dh - 520 + 515) / 516;
        List<Result> tiles = new ArrayList<>();
        for (int r = 0; r < rows; r++) {
            for (int cc = 0; cc < cols; cc++) {
                int tx = cc * 208, ty = r * 516;
                int tw = Math.min(212, dw - tx), th = Math.min(520, dh - ty);
                Bitmap tile = Bitmap.createBitmap(out, tx, ty, tw, th);
                byte[] jpg = encode420(tile, tw, th, p.q, p.cap);
                if (!is420(jpg)) {
                    byte[] again = encodeSkia(tile, p.cap);
                    if (again != null && again.length > 0) jpg = again;
                }
                if (jpg == null || jpg.length == 0) {
                    tile.recycle(); out.recycle();
                    throw new Exception("压缩失败");
                }
                String diag = dw + "x" + dh + " 切片" + cols + "x" + rows
                        + " q" + (lastQ > 0 ? String.valueOf(lastQ) : "?");
                tiles.add(new Result(jpg, tw, th, diag, "T" + cols + "x" + rows + "O4"));
                tile.recycle();
            }
        }
        out.recycle();
        return tiles;
    }

    /** 整块旋转 0/90/180/270；0 度原样返回。 */
    private static Bitmap rotateBmp(Bitmap b) {
        if (b == null || rotation == 0) return b;
        try {
            android.graphics.Matrix m = new android.graphics.Matrix();
            m.postRotate(rotation);
            Bitmap r = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
            return r == null ? b : r;
        } catch (Throwable t) {
            return b;
        }
    }

    /**
     * 逐级减半再收到目标：每次只缩一半时每个输出像素正好覆盖 2×2 输入，
     * 等价于 2×2 盒式平均，不会像一次性大比例缩小那样漏采样。
     */
    private static Bitmap downscale(Bitmap src, int dw, int dh) {
        Bitmap cur = src;
        while (cur.getWidth() >= dw * 2 && cur.getHeight() >= dh * 2
                && cur.getWidth() > 32 && cur.getHeight() > 32) {
            int nw = Math.max(dw, cur.getWidth() / 2);
            int nh = Math.max(dh, cur.getHeight() / 2);
            Bitmap n = Bitmap.createScaledBitmap(cur, nw, nh, true);
            if (n == null || n == cur) break;
            if (cur != src) cur.recycle();
            cur = n;
        }
        if (cur.getWidth() == dw && cur.getHeight() == dh) return cur;
        Bitmap fin = Bitmap.createScaledBitmap(cur, dw, dh, true);
        if (fin == null) return cur;
        if (cur != src && fin != cur) cur.recycle();
        return fin;
    }

    /** 出 JPEG，死守 4:2:0：ARGB -> NV21 -> YuvImage（libjpeg，采样固定 h2v2、只写 JFIF、不写 ICC）。 */
    private static byte[] encode420(Bitmap out, int dw, int dh, int qStart, int cap) {
        byte[] best = null;
        try {
            byte[] nv21 = toNv21(out, dw, dh);
            sharpenLuma(nv21, dw, dh);   // 只锐化 Y，色度一个字节都不动，绝不引入色边
            for (int q = qStart; q >= 60; q -= 2) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                new YuvImage(nv21, ImageFormat.NV21, dw, dh, null)
                        .compressToJpeg(new Rect(0, 0, dw, dh), q, bos);
                best = bos.toByteArray();
                lastQ = q;
                if (best.length > 0 && best.length <= cap) break;
            }
        } catch (Throwable ignored) {
            best = null;
        }
        return best;
    }

    /** 兜底：Skia 压，质量封在 88 —— q>=90 会切成 4:4:4，那是手环偏色的元凶。 */
    private static byte[] encodeSkia(Bitmap out, int cap) {
        byte[] best = null;
        for (int q = 88; q >= 60; q -= 2) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            if (!out.compress(Bitmap.CompressFormat.JPEG, q, bos)) continue;
            best = bos.toByteArray();
            if (best.length > 0 && best.length <= cap) break;
        }
        return best;
    }

    /** 结构自检：3 分量 + Y 采样 2x2 + Cb/Cr 1x1，且无 Adobe APP14。 */
    private static boolean is420(byte[] jpg) {
        int[] sof = findSof(jpg);
        if (sof == null) return false;
        return sof[0] == 3 && sof[1] == 0x22 && sof[2] == 0x11 && sof[3] != 0xEE;
    }

    /** {分量数, 第1分量 hv, 第2分量 hv, APP14?} —— 解析失败返回 null。 */
    private static int[] findSof(byte[] jpg) {
        if (jpg == null || jpg.length < 20) return null;
        int i = 2;
        while (i + 9 < jpg.length) {
            if ((jpg[i] & 0xff) != 0xFF) { i++; continue; }
            int m = jpg[i + 1] & 0xff;
            if (m == 0xD8 || m == 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
            if (m == 0xD9) break;
            int len = ((jpg[i + 2] & 0xff) << 8) | (jpg[i + 3] & 0xff);
            boolean sofMark = (m >= 0xC0 && m <= 0xC3) || (m >= 0xC5 && m <= 0xC7)
                    || (m >= 0xC9 && m <= 0xCB) || (m >= 0xCD && m <= 0xCF);
            if (sofMark) {
                int nc = jpg[i + 9] & 0xff;
                int h0 = jpg[i + 11] & 0xff;
                int h1 = nc > 1 ? jpg[i + 14] & 0xff : 0;
                boolean adobe = hasAdobe(jpg);
                return new int[]{nc, h0, h1, adobe ? 0xEE : 0};
            }
            i += 2 + len;
        }
        return null;
    }

    private static boolean hasAdobe(byte[] jpg) {
        int i = 2;
        while (i + 4 < jpg.length) {
            if ((jpg[i] & 0xff) != 0xFF) { i++; continue; }
            int m = jpg[i + 1] & 0xff;
            if (m == 0xD8 || m == 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
            if (m == 0xD9) return false;
            if (m == 0xEE) return true;
            int len = ((jpg[i + 2] & 0xff) << 8) | (jpg[i + 3] & 0xff);
            i += 2 + len;
        }
        return false;
    }

    /** 维度对齐：4:2:0 的色度块要成对，取最近的整数倍。 */
    private static int alignDim(int v, int g) {
        int step = Math.max(2, g);
        int x = ((v + step / 2) / step) * step;
        if (x < step) x = step;
        return x;
    }

    private static int clampI(int v, int lo, int hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    /**
     * ARGB_8888 -> NV21（Y 平面 + VU 交错），2×2 求平均取一个色度样本。
     * 全范围（full-range）YCbCr，和 JFIF 的约定一致；系数用整数运算，避免逐像素浮点。
     */
    private static byte[] toNv21(Bitmap bmp, int w, int h) {
        int[] px = new int[w * h];
        bmp.getPixels(px, 0, w, 0, 0, w, h);
        byte[] out = new byte[w * h * 3 / 2];
        int uv = w * h;
        for (int row = 0; row < h; row++) {
            int base = row * w;
            for (int col = 0; col < w; col++) {
                int p = px[base + col];
                int r = (p >> 16) & 0xff, g = (p >> 8) & 0xff, bl = p & 0xff;
                // Y = 0.299R + 0.587G + 0.114B
                int y = ((r * 77) + (g * 150) + (bl * 29) + 128) >> 8;
                out[base + col] = (byte) (y < 0 ? 0 : (y > 255 ? 255 : y));
            }
            if ((row & 1) == 0) {
                int uvRow = uv + (row / 2) * w;
                for (int col = 0; col < w; col += 2) {
                    int r0 = row * w, r1 = (row + 1 < h ? row + 1 : row) * w;
                    int c1 = (col + 1 < w ? col + 1 : col);
                    int sumR = 0, sumG = 0, sumB = 0;
                    for (int q2 = 0; q2 < 2; q2++) {
                        int off = (q2 == 0 ? r0 : r1);
                        int p0 = px[off + col], p1 = px[off + c1];
                        sumR += ((p0 >> 16) & 0xff) + ((p1 >> 16) & 0xff);
                        sumG += ((p0 >> 8) & 0xff) + ((p1 >> 8) & 0xff);
                        sumB += (p0 & 0xff) + (p1 & 0xff);
                    }
                    int r = sumR / 4, g = sumG / 4, bl = sumB / 4;
                    // V(Cr) = 0.5R - 0.4187G - 0.0813B + 128
                    int v = ((r * 128) - (g * 107) - (bl * 21) + 32768) >> 8;
                    // U(Cb) = -0.1687R - 0.3313G + 0.5B + 128
                    int u = (-(r * 43) - (g * 85) + (bl * 128) + 32768) >> 8;
                    out[uvRow + col] = (byte) (v < 0 ? 0 : (v > 255 ? 255 : v));      // NV21: V 在前
                    out[uvRow + col + 1] = (byte) (u < 0 ? 0 : (u > 255 ? 255 : u));  //        U 在后
                }
            }
        }
        return out;
    }

    /** 只锐化 NV21 的 Y 平面（前 w*h 字节）：4/5 + 阈值 2。 */
    private static void sharpenLuma(byte[] nv21, int w, int h) {
        sharpenPlane(nv21, w, h, 4, 5, 2);
    }

    /**
     * 3×3 unsharp：v = c + (c - avg) * num / den，但差值 ≤ thr 时不动 ——
     * 只推真正的边缘，不把纸纹和噪声一起放大。边缘一列一行不碰。
     */
    private static void sharpenPlane(byte[] plane, int w, int h, int num, int den, int thr) {
        if (w < 3 || h < 3) return;
        int n = w * h;
        int[] src = new int[n];
        for (int i = 0; i < n; i++) src[i] = plane[i] & 0xff;
        for (int y = 1; y < h - 1; y++) {
            int row = y * w;
            for (int x = 1; x < w - 1; x++) {
                int i = row + x;
                int sum = src[i - w - 1] + src[i - w] + src[i - w + 1]
                        + src[i - 1] + src[i] + src[i + 1]
                        + src[i + w - 1] + src[i + w] + src[i + w + 1];
                int avg = sum / 9;
                int d = src[i] - avg;
                int v = (d > thr || d < -thr) ? src[i] + d * num / den : src[i];
                plane[i] = (byte) (v < 0 ? 0 : (v > 255 ? 255 : v));
            }
        }
    }

    /**
     * 给日志区看的 JPEG 头探针：直接读出 SOF 采样因子和 APP 标记。
     * 手环解不对色的根因就在这几个字节里 —— 真机日志一眼能看出是 4:2:0 还是 4:4:4。
     */
    private static String probeJpeg(byte[] jpg, int w, int h, Bitmap src) {
        String samp = "?";
        boolean jfif = false, icc = false, adobe = false;
        int i = 2;
        while (i + 9 < jpg.length) {
            if ((jpg[i] & 0xff) != 0xFF) { i++; continue; }
            int m = jpg[i + 1] & 0xff;
            if (m == 0xD8 || m == 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
            if (m == 0xD9) break;
            int len = ((jpg[i + 2] & 0xff) << 8) | (jpg[i + 3] & 0xff);
            if (m == 0xE0) jfif = true;
            if (m == 0xE2) icc = true;
            if (m == 0xEE) adobe = true;
            boolean sof = (m >= 0xC0 && m <= 0xC3) || (m >= 0xC5 && m <= 0xC7)
                    || (m >= 0xC9 && m <= 0xCB) || (m >= 0xCD && m <= 0xCF);
            if (sof) {
                int nc = jpg[i + 9] & 0xff;
                StringBuilder sb = new StringBuilder();
                sb.append(nc).append("comp");
                for (int k = 0; k < nc && i + 10 + k * 3 + 1 < jpg.length; k++) {
                    int hv = jpg[i + 10 + k * 3 + 1] & 0xff;
                    sb.append(k == 0 ? " Y" : (k == 1 ? " Cb" : " Cr"))
                            .append((hv >> 4) & 0x0f).append("x").append(hv & 0x0f);
                }
                int hh = ((jpg[i + 5] & 0xff) << 8) | (jpg[i + 6] & 0xff);
                int ww = ((jpg[i + 7] & 0xff) << 8) | (jpg[i + 8] & 0xff);
                if (ww != w || hh != h) sb.append(" !dims ").append(ww).append("x").append(hh);
                samp = sb.toString();
                break;
            }
            i += 2 + len;
        }
        String cs = "";
        if (Build.VERSION.SDK_INT >= 26 && src != null) {
            try { cs = " src=" + src.getColorSpace().getName(); } catch (Throwable ignored) {}
        }
        return samp + (jfif ? " jfif" : " no-jfif") + (icc ? " icc" : "") + (adobe ? " adobe" : "")
                + " " + (jpg.length / 1024) + "KB" + cs;
    }

    private static byte[] readAll(InputStream in) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[16 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return bos.toByteArray();
    }

    /**
     * 从文件名生成手环端能接受的安全文件名（只留字母数字 . _ -）。
     * 前缀是完整毫秒的 36 进制（9 位，不会回绕），手环端按名字升序即时间升序。
     */
    static String safeName(String raw, int index) {
        String base = raw == null ? "photo" : raw;
        int cut = Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\'));
        if (cut >= 0) base = base.substring(cut + 1);
        base = base.replaceAll("[^A-Za-z0-9._-]", "_");
        if (base.length() == 0 || base.equals(".") || base.equals("..")) base = "photo";
        base = base.replaceAll("(?i)\\.jpe?g$", "");
        if (base.length() > 40) base = base.substring(0, 40);
        String stamp = Long.toString(System.currentTimeMillis(), 36);
        return stamp + "_" + index + "_" + base + ".jpg";
    }
}