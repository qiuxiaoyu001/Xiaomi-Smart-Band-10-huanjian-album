package com.huanjian.sender;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.RectF;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 单页界面：选图 → 取景/切线 → 压缩 → 逐张发送。只用系统控件，不引 AppCompat。
 *
 * 两档：
 *   色 212 —— 整张发一张（真机已验证：完整、不偏色）
 *   自定义 —— 取景框里能缩放/拖动，红线竖切列、蓝线横切行；框里 + 线内才是要发的部分
 */
public class MainActivity extends Activity implements Sender.Listener {

    private static final int REQ_PICK = 1001;
    private static final int REQ_PICK_MULTI = 1002;

    private TextView status;
    private TextView counter;
    private TextView logView;
    private TextView info;
    private ProgressBar progress;
    private Button pickBtn;
    private Button sendBtn;
    private Button retryBtn;

    private Sender sender;
    private final List<Uri> picked = new ArrayList<>();
    private final List<Sender.Job> prepared = new ArrayList<>();
    private final ExecutorService prep = Executors.newSingleThreadExecutor();

    private CropView cropView;
    private final List<TextView> qualityViews = new ArrayList<>();
    private final List<TextView> modeViews = new ArrayList<>();
    private final List<Integer> modeVals = new ArrayList<>();
    private TextView screenChip;
    private TextView rectChip;
    private boolean screenMode = true;
    private int rot = 0;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        android.content.SharedPreferences sp = getSharedPreferences("huanjian", MODE_PRIVATE);
        PhotoPrep.setMode(sp.getInt("prep_mode", PhotoPrep.M_COLOR_212));
        PhotoPrep.setQuality(sp.getInt("prep_quality", 1));
        float[] cr = parseCrop(sp.getString("prep_crop", ""));
        if (cr != null) PhotoPrep.setCrop(cr[0], cr[1], cr[2], cr[3]);
        screenMode = sp.getBoolean("prep_screen", true);
        rot = ((sp.getInt("prep_rot", 0) % 360) + 360) % 360;
        PhotoPrep.setRotation(rot);
        PhotoPrep.setScreenMask(screenMode);
        setContentView(buildUi());
        sender = new Sender(this, this);
        sender.connect();
    }

    private View buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(0xff101317);
        int pad = dp(16);
        root.setPadding(pad, dp(20), pad, dp(12));

        TextView title = new TextView(this);
        title.setText("环间传图");
        title.setTextColor(0xffffffff);
        title.setTextSize(22);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        status = new TextView(this);
        status.setText("正在启动…");
        status.setTextColor(0xff9aa1ab);
        status.setTextSize(12);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, dp(4), 0, dp(10));
        root.addView(status);

        counter = new TextView(this);
        counter.setText("未选择照片 · " + PhotoPrep.modeLabel());
        counter.setTextColor(0xff7be0c8);
        counter.setTextSize(13);
        counter.setGravity(Gravity.CENTER);
        root.addView(counter);

        // 两档：色 212 / 自定义
        LinearLayout modeRow = new LinearLayout(this);
        modeRow.setOrientation(LinearLayout.HORIZONTAL);
        modeRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams mlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        mlp.topMargin = dp(6);
        modeRow.setLayoutParams(mlp);
        for (int m : PhotoPrep.modeList()) {
            TextView chip = chip(PhotoPrep.labelOf(m));
            chip.setOnClickListener(v -> selectMode(m));
            modeRow.addView(chip, chipLp());
            modeViews.add(chip);
            modeVals.add(m);
        }
        root.addView(modeRow);

        // 取景方式：表盘（跑道环固定）/ 自定义框（可拖矩形）
        LinearLayout shapeRow = new LinearLayout(this);
        shapeRow.setOrientation(LinearLayout.HORIZONTAL);
        shapeRow.setGravity(Gravity.CENTER);
        screenChip = chip("表盘取景");
        screenChip.setOnClickListener(v -> setScreenMode(true));
        rectChip = chip("自定义框选");
        rectChip.setOnClickListener(v -> setScreenMode(false));
        shapeRow.addView(screenChip, chipLp());
        shapeRow.addView(rectChip, chipLp());
        root.addView(shapeRow);

        // 画质档：1× / 1.5× / 2×
        LinearLayout qRow = new LinearLayout(this);
        qRow.setOrientation(LinearLayout.HORIZONTAL);
        qRow.setGravity(Gravity.CENTER);
        String[] qLabels = {"1×", "1.5×", "2×", "2.5×"};
        for (int qi = 0; qi < 4; qi++) {
            final int q = qi;
            TextView chip = chip(qLabels[qi]);
            chip.setOnClickListener(v -> selectQuality(q));
            qRow.addView(chip, chipLp());
            qualityViews.add(chip);
        }
        root.addView(qRow);

        // 取景 + 切线（合成一块）
        cropView = new CropView(this);
        cropView.onChange = this::infoRefresh;
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        clp.topMargin = dp(6);
        root.addView(cropView, clp);

        info = new TextView(this);
        info.setTextSize(11);
        info.setTextColor(0xff8a929c);
        info.setGravity(Gravity.CENTER);
        info.setPadding(0, dp(4), 0, dp(2));
        root.addView(info);

        // 接缝重叠
        LinearLayout actRow = new LinearLayout(this);
        actRow.setOrientation(LinearLayout.HORIZONTAL);
        actRow.setGravity(Gravity.CENTER);
        actRow.addView(btn("复位取景", () -> { cropView.reset(); infoRefresh(); }), chipLp());
        actRow.addView(btn("旋转 90°", () -> rotateImage()), chipLp());
        actRow.addView(btn("按框发送", () -> applyCrop()), chipLp());
        root.addView(actRow);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setProgress(0);
        LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(8));
        plp.topMargin = dp(8);
        root.addView(progress, plp);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rlp.topMargin = dp(8);
        root.addView(row, rlp);

        pickBtn = mkBtn("选照片", 0xff2a3138);
        pickBtn.setOnClickListener(v -> pickImages());
        row.addView(pickBtn, btnLp());

        sendBtn = mkBtn("发送到手环", 0xff1f8f74);
        sendBtn.setEnabled(false);
        sendBtn.setOnClickListener(v -> startSend());
        row.addView(sendBtn, btnLp());

        retryBtn = mkBtn("重新连接", 0xff2a3138);
        retryBtn.setOnClickListener(v -> {
            retryBtn.setEnabled(false);
            sender.disconnect();
            sender.connect();
            retryBtn.postDelayed(() -> retryBtn.setEnabled(true), 1200);
        });
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        tlp.topMargin = dp(6);
        tlp.gravity = Gravity.CENTER;
        root.addView(retryBtn, tlp);

        Button openBtn = mkBtn("在手环上打开相册", 0xff24405a);
        openBtn.setOnClickListener(v -> sender.launchWatchApp());
        LinearLayout.LayoutParams olp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        olp.topMargin = dp(4);
        olp.gravity = Gravity.CENTER;
        root.addView(openBtn, olp);

        ScrollView sv = new ScrollView(this);
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        slp.topMargin = dp(6);
        root.addView(sv, slp);

        logView = new TextView(this);
        logView.setTextColor(0xff8a929c);
        logView.setTextSize(11);
        logView.setLineSpacing(dp(3), 1f);
        sv.addView(logView);

        refreshModeChips();
        refreshQualityChips();
        infoRefresh();
        return root;
    }

    // ---------------- 档位 / 参数 ----------------

    private void selectMode(int m) {
        PhotoPrep.setMode(m);
        put("prep_mode", m);
        refreshModeChips();
        counter.setText(PhotoPrep.modeLabel());
        note("→ " + PhotoPrep.modeLabel());
        if (m == PhotoPrep.M_COLOR_212) {
            // 高清切片档：整图裁框，并切到非表盘取景（整图不走表盘遮罩）。
            // 先定整图裁框再切取景，setScreenMode 里的重压缩用的就是整图。
            PhotoPrep.setCrop(0f, 0f, 1f, 1f);
            put("prep_crop", "");
            if (screenMode) {
                // 内部完成持久化、刷新取景 chip、重压缩；return 避免下面再压一次
                setScreenMode(false);
                return;
            }
            cropView.reset();
            infoRefresh();
        }
        if (!picked.isEmpty()) compressPicked();
    }


    private void applyCrop() {
        float[] cp = cropView.cropRect();
        PhotoPrep.setCrop(cp[0], cp[1], cp[2], cp[3]);
        PhotoPrep.setScreenMask(screenMode);
        // 自定义框（含全图框选）和表盘取景都走高清切片
        PhotoPrep.setMode(screenMode ? PhotoPrep.M_SPLIT : PhotoPrep.M_COLOR_212);
        put("prep_mode", PhotoPrep.modeIndex());
        put("prep_crop", joinCuts(cp));
        getSharedPreferences("huanjian", MODE_PRIVATE).edit()
                .putBoolean("prep_screen", screenMode).apply();
        refreshModeChips();
        note(String.format(java.util.Locale.US, "%s %.0f%%~%.0f%% × %.0f%%~%.0f%%，放大 %.1f×",
                screenMode ? "表盘取景" : "自定义框",
                cp[0] * 100, cp[2] * 100, cp[1] * 100, cp[3] * 100, cropView.zoomRatio())
                + (rot != 0 ? " · 成图旋转 " + rot + "°" : ""));
        if (!picked.isEmpty()) compressPicked();
        else toast("取景记住了，选照片后按它发");
    }

    /** 每点一次转 90°：只作用于成图（先按框裁、再旋转），预览保持原图好对框。 */
    private void rotateImage() {
        rot = (rot + 90) % 360;
        PhotoPrep.setRotation(rot);
        getSharedPreferences("huanjian", MODE_PRIVATE).edit().putInt("prep_rot", rot).apply();
        if (cropView != null) cropView.setRotation(rot);
        note("旋转 → " + rot + "°");
        infoRefresh();
        if (!picked.isEmpty()) compressPicked();
    }
    private void setScreenMode(boolean on) {
        screenMode = on;
        PhotoPrep.setScreenMask(on);
        getSharedPreferences("huanjian", MODE_PRIVATE).edit().putBoolean("prep_screen", on).apply();
        if (cropView != null) cropView.setScreenMode(on);
        refreshShapeChips();
        infoRefresh();
        note(on ? "取景方式 → 表盘（跑道环固定）" : "取景方式 → 自定义框（可拖矩形）");
        if (!picked.isEmpty()) compressPicked();
    }

    private void refreshShapeChips() {
        if (screenChip == null || rectChip == null) return;
        screenChip.setTextColor(screenMode ? 0xff101317 : 0xffc9d2dc);
        screenChip.setBackgroundColor(screenMode ? 0xff7be0c8 : 0xff232a31);
        rectChip.setTextColor(screenMode ? 0xffc9d2dc : 0xff101317);
        rectChip.setBackgroundColor(screenMode ? 0xff232a31 : 0xff7be0c8);
    }

    private void infoRefresh() {
        if (cropView == null || info == null) return;
        float[] cp = cropView.cropRect();
        info.setText(String.format(java.util.Locale.US,
                "%s %.0f%%~%.0f%% × %.0f%%~%.0f%% · 放大 %.1f×",
                screenMode ? "表盘框" : "自定义框",
                cp[0] * 100, cp[2] * 100, cp[1] * 100, cp[3] * 100, cropView.zoomRatio())
                + (rot != 0 ? " · 成图旋转 " + rot + "°" : ""));
    }
    private void selectQuality(int q) {
        PhotoPrep.setQuality(q);
        put("prep_quality", q);
        refreshQualityChips();
        note("画质 → " + new String[]{"1×", "1.5×", "2×", "2.5×"}[q]);
        if (!picked.isEmpty()) compressPicked();
    }

    private void refreshQualityChips() {
        for (int i = 0; i < qualityViews.size(); i++) {
            boolean on = i == PhotoPrep.qualityIndex();
            qualityViews.get(i).setTextColor(on ? 0xff101317 : 0xffc9d2dc);
            qualityViews.get(i).setBackgroundColor(on ? 0xff7be0c8 : 0xff232a31);
        }
    }

    private void refreshModeChips() {
        for (int i = 0; i < modeViews.size(); i++) {
            boolean on = modeVals.get(i) == PhotoPrep.modeIndex();
            modeViews.get(i).setTextColor(on ? 0xff101317 : 0xffc9d2dc);
            modeViews.get(i).setBackgroundColor(on ? 0xff7be0c8 : 0xff232a31);
        }
    }




    private void put(String key, int v) {
        getSharedPreferences("huanjian", MODE_PRIVATE).edit().putInt(key, v).apply();
    }

    private void put(String key, String v) {
        getSharedPreferences("huanjian", MODE_PRIVATE).edit().putString(key, v).apply();
    }

    private TextView chip(String text) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextSize(12);
        v.setTextColor(0xffc9d2dc);
        v.setBackgroundColor(0xff232a31);
        v.setGravity(Gravity.CENTER);
        v.setPadding(dp(4), dp(8), dp(4), dp(8));
        return v;
    }

    private TextView btn(String text, Runnable r) {
        TextView v = chip(text);
        v.setOnClickListener(x -> r.run());
        return v;
    }

    private LinearLayout.LayoutParams chipLp() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.leftMargin = dp(3);
        lp.rightMargin = dp(3);
        return lp;
    }

    private Button mkBtn(String text, int color) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(0xffffffff);
        b.setBackgroundColor(color);
        return b;
    }

    private LinearLayout.LayoutParams btnLp() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.leftMargin = dp(4);
        lp.rightMargin = dp(4);
        return lp;
    }

    private int dp(int v) { return Math.round(getResources().getDisplayMetrics().density * v); }

    // ---------------- 选图 ----------------

    private void pickImages() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("image/*");
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(i, REQ_PICK_MULTI);
        } catch (Exception e) {
            Intent j = new Intent(Intent.ACTION_GET_CONTENT);
            j.setType("image/*");
            startActivityForResult(Intent.createChooser(j, "选择照片"), REQ_PICK);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (res != RESULT_OK || data == null) return;
        picked.clear();
        if (data.getClipData() != null) {
            int n = data.getClipData().getItemCount();
            for (int i = 0; i < n; i++) picked.add(data.getClipData().getItemAt(i).getUri());
        } else if (data.getData() != null) {
            picked.add(data.getData());
        }
        if (picked.isEmpty()) return;
        for (Uri u : picked) {
            try { getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION); }
            catch (Exception ignored) {}
        }
        loadPreview();
        compressPicked();
    }

    /** 拿第一张照片做取景预览（缩到 ~700 宽即可）。 */
    private void loadPreview() {
        if (picked.isEmpty()) return;
        final Uri u = picked.get(0);
        new Thread(() -> {
            try {
                BitmapFactory.Options o = new BitmapFactory.Options();
                o.inJustDecodeBounds = true;
                InputStream a = getContentResolver().openInputStream(u);
                BitmapFactory.decodeStream(a, null, o);
                a.close();
                int s = 1;
                while (o.outWidth / (s * 2) >= 700) s *= 2;
                BitmapFactory.Options o2 = new BitmapFactory.Options();
                o2.inSampleSize = s;
                o2.inPreferredConfig = Bitmap.Config.RGB_565;
                InputStream b = getContentResolver().openInputStream(u);
                Bitmap bmp = BitmapFactory.decodeStream(b, null, o2);
                b.close();
                if (bmp != null) runOnUiThread(() -> {
                    cropView.setPreview(bmp);
                    cropView.setScreenMode(screenMode);
                    cropView.setRotation(rot);
                    infoRefresh();
                });
            } catch (Exception ignored) {}
        }).start();
    }

    private void compressPicked() {
        counter.setText("正在压缩 " + picked.size() + " 张…");
        sendBtn.setEnabled(false);
        prepared.clear();
        final List<Uri> src = new ArrayList<>(picked);
        prep.execute(() -> {
            List<Sender.Job> out = new ArrayList<>();
            List<String> errs = new ArrayList<>();
            List<String> diags = new ArrayList<>();
            for (int i = 0; i < src.size(); i++) {
                Uri u = src.get(i);
                try {
                    List<PhotoPrep.Result> rs = PhotoPrep.prepareAll(
                            getContentResolver().openInputStream(u), u.getLastPathSegment());
                    String base = PhotoPrep.safeName(u.getLastPathSegment(), i + 1);
                    for (int k = 0; k < rs.size(); k++) {
                        PhotoPrep.Result r = rs.get(k);
                        String nm = rs.size() == 1 ? base
                                : base.substring(0, base.length() - 4) + "_" + tileChar(k) + ".jpg";
                        out.add(new Sender.Job(nm, r.bytes, r.w, r.h,
                                "手机照片 " + (i + 1) + (r.label == null ? "" : " " + r.label)));
                        diags.add("第 " + (i + 1) + " 张编码 " + r.diag);
                    }
                    final int at = i + 1, tot = src.size();
                    runOnUiThread(() -> counter.setText("已压缩 " + at + "/" + tot));
                } catch (Exception e) {
                    errs.add("第 " + (i + 1) + " 张：" + e.getMessage());
                }
            }
            runOnUiThread(() -> {
                prepared.clear();
                prepared.addAll(out);
                if (out.isEmpty()) {
                    counter.setText("没有可用照片");
                    note("压缩全部失败：" + String.join("；", errs));
                    return;
                }
                int kb = 0;
                for (Sender.Job j : out) kb += j.jpeg.length;
                counter.setText("已就绪 " + out.size() + " 份（共 " + src.size() + " 张）· 共 "
                        + String.format("%.1f", kb / 1024.0 / 1024.0) + " MB · 档 "
                        + PhotoPrep.modeLabel());
                sendBtn.setEnabled(true);
                for (String g : diags) note(g);
                for (String s : errs) note(s);
            });
        });
    }

    // ---------------- 发送 ----------------

    private void startSend() {
        if (prepared.isEmpty()) { toast("先选照片"); return; }
        if (sender.isBusy()) { toast("正在发送，稍等"); return; }
        progress.setProgress(0);
        sendBtn.setEnabled(false);
        pickBtn.setEnabled(false);
        sender.send(new ArrayList<>(prepared));
    }

    @Override
    public void onState(String text, boolean connected) {
        if (connected) {
            sendBtn.setText("发送到手环");
            sendBtn.setEnabled(!prepared.isEmpty());
        }
        status.setText(text);
        status.setTextColor(connected ? 0xff7be0c8 : 0xffff9f9f);
        retryBtn.setVisibility(connected ? View.GONE : View.VISIBLE);
    }

    @Override
    public void onLog(String text) {
        logView.append(text + "\n");
        if (text.contains("没有同名应用") || text.contains("没装") || text.contains("not installed")) {
            sendBtn.setText("仍要发送");
        }
    }

    @Override
    public void onPhotoStart(String name, int index, int total) {
        status.setText("正在发送第 " + index + "/" + total + " 份");
        progress.setProgress(0);
    }

    @Override
    public void onPhotoProgress(int pct) {
        progress.setProgress(pct);
    }

    @Override
    public void onPhotoDone(String name, boolean ok, String reason) {
        note((ok ? "✓ " : "✗ ") + name + (ok ? "" : "：" + reason));
        if (!ok) toast("有一张没发成功：" + reason);
    }

    @Override
    public void onAllDone(int okCount, int failCount) {
        String s = "发完 " + okCount + " 份" + (failCount > 0 ? "，失败 " + failCount : "");
        status.setText(s);
        progress.setProgress(100);
        sendBtn.setEnabled(true);
        pickBtn.setEnabled(true);
        toast(s);
        if (failCount == 0) {
            prepared.clear();
            picked.clear();
            counter.setText("已全部送到手环 · 可以再选 · 档 " + PhotoPrep.modeLabel());
        }
    }

    private void toast(String s) { Toast.makeText(this, s, Toast.LENGTH_SHORT).show(); }

    private void note(String text) { logView.append(text + "\n"); }

    private char tileChar(int k) { return (char) ('a' + Math.max(0, Math.min(24, k))); }

    private String joinCuts(float[] cs) {
        StringBuilder sb = new StringBuilder();
        for (float f : cs) {
            if (sb.length() > 0) sb.append(",");
            sb.append(String.format(java.util.Locale.US, "%.4f", f));
        }
        return sb.toString();
    }

    private float[] parseCuts(String s) {
        if (s == null || s.length() == 0) return null;
        try {
            String[] parts = s.split(",");
            float[] arr = new float[parts.length];
            for (int i = 0; i < parts.length; i++) arr[i] = Float.parseFloat(parts[i].trim());
            return arr;
        } catch (Exception e) {
            return null;
        }
    }

    private float[] parseCrop(String s) {
        float[] a = parseCuts(s);
        return (a != null && a.length == 4) ? a : null;
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (sender != null) sender.disconnect();
        prep.shutdownNow();
    }

    /**
     * 取景控件，两种方式：
     *   · 表盘（默认）：212:520 的固定跑道环框（左右半圆、上下直边），尺寸不可改，照片在框后拖动/缩放；
     *   · 自定义：可拖的矩形框（四角 + 四边 8 个手柄），框里那块单独成一张。
     * 平移边界都是相对「框」算的，所以左右上下都能挪满整张照片。
     */
    static final class CropView extends View {
        private Bitmap bmp;
        private Bitmap orig;
        private int rot = 0;
        private boolean screenMode = true;

        private final float[] box = {0f, 0f, 1f, 1f};
        private float scale = 1f, minScale = 1f, maxScale = 1f, tx = 0f, ty = 0f;
        private float d0 = 1f, s0 = 1f, tx0 = 0f, ty0 = 0f, fx = 0f, fy = 0f;
        private float lastX = 0f, lastY = 0f;
        private int handle = 0;
        private boolean panning = false, pinching = false;
        Runnable onChange;
        private final Paint pFrame = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pDim = new Paint();
        private final Paint pText = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF frame = new RectF();
        private final RectF boxRect = new RectF();

        CropView(Context c) {
            super(c);
            pFrame.setColor(0xff35d07f);
            pFrame.setStrokeWidth(dp(2f));
            pFrame.setStyle(Paint.Style.STROKE);
            pDim.setColor(0xaa000000);
            pText.setColor(0xff8a929c);
            pText.setTextSize(dp(11));
            pText.setTextAlign(Paint.Align.CENTER);
        }

        private float dp(float v) {
            return getResources().getDisplayMetrics().density * v;
        }

        void setScreenMode(boolean on) {
            screenMode = on;
            if (!on) {
                box[0] = 0f; box[1] = 0f; box[2] = 1f; box[3] = 1f;
            }
            fitPhoto();
            invalidate();
        }

        boolean isScreenMode() { return screenMode; }

        /** 当前取景框（矩形 = 自定义框；表盘 = 居中的跑道环）。 */
        private void layoutFrame() {
            if (screenMode) {
                float h = getHeight() * 0.94f;
                float w = h * 212f / 520f;
                if (w > getWidth() * 0.96f) {
                    w = getWidth() * 0.96f;
                    h = w * 520f / 212f;
                }
                float l = (getWidth() - w) / 2f;
                float t = (getHeight() - h) / 2f;
                frame.set(l, t, l + w, t + h);
            } else {
                frame.set(box[0] * getWidth(), box[1] * getHeight(),
                        box[2] * getWidth(), box[3] * getHeight());
            }
        }

        void setPreview(Bitmap b) {
            orig = b;
            rot = 0;
            bmp = b;
            fitPhoto();
            invalidate();
        }

        /** 整图旋转 0/90/180/270：预览跟着转，重压时 PhotoPrep 用同一角度。 */
        /** 旋转只作用于成图；预览保持原图，方便你对框。 */
        void setRotation(int deg) {
            rot = ((deg % 360) + 360) % 360;
            invalidate();
        }

        int rotation() { return rot; }

        private Bitmap rotateBitmap(Bitmap b, int deg) {
            if (b == null || deg == 0) return b;
            try {
                android.graphics.Matrix mtx = new android.graphics.Matrix();
                mtx.postRotate(deg);
                return Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), mtx, true);
            } catch (Throwable t) {
                return b;
            }
        }

        void fitPhoto() {
            if (bmp == null || getWidth() == 0 || getHeight() == 0) return;
            layoutFrame();
            // 只要「盖住框」就够了，这样相对框四周都留出可平移的余量
            minScale = Math.max(frame.width() / (float) bmp.getWidth(),
                    frame.height() / (float) bmp.getHeight());
            if (minScale <= 0f) minScale = 1f;
            maxScale = minScale * 12f;
            scale = minScale;
            tx = frame.centerX() - bmp.getWidth() * scale / 2f;
            ty = frame.centerY() - bmp.getHeight() * scale / 2f;
            clamp();
        }

        void reset() {
            fitPhoto();
            invalidate();
        }


        /** 框里可见的图像比例（左/上/右/下）。 */
        float[] cropRect() {
            if (bmp == null || scale <= 0f) return new float[]{0f, 0f, 1f, 1f};
            layoutFrame();
            float w = bmp.getWidth() * scale, h = bmp.getHeight() * scale;
            if (w <= 0f || h <= 0f) return new float[]{0f, 0f, 1f, 1f};
            float l = (frame.left - tx) / w, r = (frame.right - tx) / w;
            float t = (frame.top - ty) / h, b = (frame.bottom - ty) / h;
            return new float[]{c01(l), c01(t), c01(r), c01(b)};
        }

        float zoomRatio() { return minScale > 0f ? scale / minScale : 1f; }

        private float c01(float v) { return v < 0f ? 0f : (v > 1f ? 1f : v); }

        /** 平移边界相对「框」：保证框始终被照片盖住，四周都能拖。 */
        private void clamp() {
            if (bmp == null) return;
            layoutFrame();
            float w = bmp.getWidth() * scale, h = bmp.getHeight() * scale;
            float minTx = frame.right - w, maxTx = frame.left;
            float minTy = frame.bottom - h, maxTy = frame.top;
            tx = Math.min(maxTx, Math.max(minTx, tx));
            ty = Math.min(maxTy, Math.max(minTy, ty));
        }

        @Override
        protected void onMeasure(int ws, int hs) {
            setMeasuredDimension(MeasureSpec.getSize(ws), Math.round(dp(300)));
        }

        @Override
        protected void onDraw(Canvas c) {
            c.drawColor(0xff000000);
            if (bmp == null) {
                c.drawText("选一张照片后这里取景", getWidth() / 2f, getHeight() / 2f, pText);
                return;
            }
            if (scale <= 0f) fitPhoto();
            layoutFrame();
            RectF d = new RectF(tx, ty, tx + bmp.getWidth() * scale, ty + bmp.getHeight() * scale);
            c.drawBitmap(bmp, null, d, null);

            // 框外压暗：不发
            c.drawRect(0, 0, getWidth(), frame.top, pDim);
            c.drawRect(0, frame.bottom, getWidth(), getHeight(), pDim);
            c.drawRect(0, frame.top, frame.left, frame.bottom, pDim);
            c.drawRect(frame.right, frame.top, getWidth(), frame.bottom, pDim);

            android.graphics.Path path = new android.graphics.Path();
            if (screenMode) {
                path.addRoundRect(frame, frame.width() / 2f, frame.width() / 2f,
                        android.graphics.Path.Direction.CW);
                c.drawPath(path, pFrame);
            } else {
                c.drawRect(frame, pFrame);
                float hz = dp(6f);
                float cx = frame.centerX(), cy = frame.centerY();
                c.drawRect(frame.left - hz, frame.top - hz, frame.left + hz, frame.top + hz, pFrame);
                c.drawRect(frame.right - hz, frame.top - hz, frame.right + hz, frame.top + hz, pFrame);
                c.drawRect(frame.left - hz, frame.bottom - hz, frame.left + hz, frame.bottom + hz, pFrame);
                c.drawRect(frame.right - hz, frame.bottom - hz, frame.right + hz, frame.bottom + hz, pFrame);
                c.drawRect(cx - hz, frame.top - hz, cx + hz, frame.top + hz, pFrame);
                c.drawRect(cx - hz, frame.bottom - hz, cx + hz, frame.bottom + hz, pFrame);
                c.drawRect(frame.left - hz, cy - hz, frame.left + hz, cy + hz, pFrame);
                c.drawRect(frame.right - hz, cy - hz, frame.right + hz, cy + hz, pFrame);
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            if (bmp == null) return false;
            int act = e.getActionMasked();
            int n = e.getPointerCount();
            float x = e.getX(), y = e.getY();
            if (act == MotionEvent.ACTION_DOWN) {
                handle = 0;
                panning = true;
                pinching = false;
                lastX = x;
                lastY = y;
                if (!screenMode) {
                    layoutFrame();
                    float tol = dp(30);
                    float cx = frame.centerX(), cy = frame.centerY();
                    if (near(x, y, frame.left, frame.top, tol)) handle = 1;
                    else if (near(x, y, frame.right, frame.top, tol)) handle = 2;
                    else if (near(x, y, frame.left, frame.bottom, tol)) handle = 3;
                    else if (near(x, y, frame.right, frame.bottom, tol)) handle = 4;
                    else if (Math.abs(y - frame.top) < tol && x > frame.left && x < frame.right) handle = 5;
                    else if (Math.abs(y - frame.bottom) < tol && x > frame.left && x < frame.right) handle = 6;
                    else if (Math.abs(x - frame.left) < tol && y > frame.top && y < frame.bottom) handle = 7;
                    else if (Math.abs(x - frame.right) < tol && y > frame.top && y < frame.bottom) handle = 8;
                    if (handle != 0) panning = false;
                }
                return true;
            }
            if (act == MotionEvent.ACTION_POINTER_DOWN && n >= 2) {
                panning = false;
                pinching = true;
                d0 = Math.max(1f, dist(e));
                s0 = scale; tx0 = tx; ty0 = ty;
                fx = (e.getX(0) + e.getX(1)) / 2f;
                fy = (e.getY(0) + e.getY(1)) / 2f;
                return true;
            }
            if (act == MotionEvent.ACTION_MOVE) {
                if (handle != 0) {
                    float bx = Math.max(0f, Math.min(1f, x / getWidth()));
                    float by = Math.max(0f, Math.min(1f, y / getHeight()));
                    float minSize = 0.15f;
                    if (handle == 1) { box[0] = Math.min(box[2] - minSize, bx); box[1] = Math.min(box[3] - minSize, by); }
                    if (handle == 2) { box[2] = Math.max(box[0] + minSize, bx); box[1] = Math.min(box[3] - minSize, by); }
                    if (handle == 3) { box[0] = Math.min(box[2] - minSize, bx); box[3] = Math.max(box[1] + minSize, by); }
                    if (handle == 4) { box[2] = Math.max(box[0] + minSize, bx); box[3] = Math.max(box[1] + minSize, by); }
                    if (handle == 5) box[1] = Math.min(box[3] - minSize, by);
                    if (handle == 6) box[3] = Math.max(box[1] + minSize, by);
                    if (handle == 7) box[0] = Math.min(box[2] - minSize, bx);
                    if (handle == 8) box[2] = Math.max(box[0] + minSize, bx);
                    clamp();
                    invalidate();
                    return true;
                }
                if (pinching && n >= 2) {
                    float d = Math.max(1f, dist(e));
                    float ns = Math.max(minScale, Math.min(maxScale, s0 * d / d0));
                    float k = ns / s0;
                    tx = fx - (fx - tx0) * k;
                    ty = fy - (fy - ty0) * k;
                    scale = ns;
                    clamp();
                    invalidate();
                    return true;
                }
                if (panning) {
                    tx += x - lastX;
                    ty += y - lastY;
                    lastX = x;
                    lastY = y;
                    clamp();
                    invalidate();
                    return true;
                }
                return true;
            }
            if (act == MotionEvent.ACTION_POINTER_UP && n == 2) {
                pinching = false;
                panning = true;
                int rest = e.getActionIndex() == 0 ? 1 : 0;
                lastX = e.getX(rest);
                lastY = e.getY(rest);
                if (onChange != null) onChange.run();
                return true;
            }
            if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
                handle = 0;
                panning = false;
                pinching = false;
                if (onChange != null) onChange.run();
                return true;
            }
            return super.onTouchEvent(e);
        }

        private boolean near(float x, float y, float hx, float hy2, float tol) {
            return Math.abs(x - hx) < tol && Math.abs(y - hy2) < tol;
        }

        private float dist(MotionEvent e) {
            float dx = e.getX(0) - e.getX(1);
            float dy = e.getY(0) - e.getY(1);
            return (float) Math.sqrt(dx * dx + dy * dy);
        }
    }
}
