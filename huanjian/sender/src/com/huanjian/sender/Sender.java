package com.huanjian.sender;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import com.xiaomi.xms.wearable.Wearable;
import com.xiaomi.xms.wearable.auth.AuthApi;
import com.xiaomi.xms.wearable.auth.Permission;
import com.xiaomi.xms.wearable.message.MessageApi;
import com.xiaomi.xms.wearable.message.OnMessageReceivedListener;
import com.xiaomi.xms.wearable.node.Node;
import com.xiaomi.xms.wearable.node.NodeApi;
import com.xiaomi.xms.wearable.service.OnServiceConnectionListener;
import com.xiaomi.xms.wearable.service.ServiceApi;
import com.xiaomi.xms.wearable.tasks.Task;

import org.json.JSONObject;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 手机侧发送端：找手环 -> 要权限 -> 注册监听 -> 按 ack 窗口逐片推 JPEG。
 *
 * 关键点（真机踩过的坑）：
 * 1) 必须先 addListener 再 sendMessage，否则手环的回执没人收，会一直等到超时；
 * 2) 手环端是「一片落盘才回 ack」，所以这里严格串行等待，不做乐观连发；
 * 3) 蓝牙偶发丢帧，同一 seq 重发是安全的——手环按 seq 校验，重复片会回 err，
 *    这里收到 err 就整体中止，让用户重发，绝不写坏文件。
 */
final class Sender {

    interface Listener {
        void onState(String text, boolean connected);
        void onLog(String text);
        void onPhotoStart(String name, int index, int total);
        void onPhotoProgress(int pct);
        void onPhotoDone(String name, boolean ok, String reason);
        void onAllDone(int okCount, int failCount);
    }

    static final class Job {
        final String name; final byte[] jpeg; final int w; final int h; final String title;
        Job(String name, byte[] jpeg, int w, int h, String title) {
            this.name = name; this.jpeg = jpeg; this.w = w; this.h = h; this.title = title;
        }
    }

    private static final String TAG = "HuanjianSender";
    private static final int CHUNK = 20 * 1024;
    private static final int ACK_TIMEOUT_MS = 12000;
    private static final int MAX_RETRY = 8;
    /** 手环 rpk 包名，必须与 src/manifest.json 的 package 完全一致。 */
    static final String WEAR_PKG = "com.huanjian.album";

    private final Context app;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Listener cb;
    private final AtomicBoolean busy = new AtomicBoolean(false);

    private MessageApi msgApi;
    private AuthApi authApi;
    private NodeApi nodeApi;
    private String nodeId;
    private String nodeName;

    private static final Permission[] PERMS =
            new Permission[]{ Permission.DEVICE_MANAGER, Permission.NOTIFY };

    private final AtomicBoolean connecting = new AtomicBoolean(false);
    private volatile boolean bound = false;
    private boolean connRegistered = false;
    private final AtomicBoolean picked = new AtomicBoolean(false);
    private volatile boolean nodesFound = false;

    private final Object lock = new Object();
    private int ackedSeq = -1;
    private String remoteErr;
    private boolean finished;   // 手环回了 done，正式文件已落盘
    private boolean ready;      // 手环回了 ready，begin 已被接受
    private String readyName;
    private boolean alive;      // 手环回过 hello/pong，说明传图页开着

    /** 手环回执回调；addListener 时注册，整生命周期复用一份。 */
    private final OnMessageReceivedListener frameListener = (from, data) -> onFrame(data);

    Sender(Context ctx, Listener cb) {
        this.app = ctx.getApplicationContext();
        this.cb = cb;
    }

    // ---------------- 连接 ----------------

    // 1) SDK 的 getServiceApi() 只是建个壳，apiClient.f 要等 ServiceConnection 回调才有值；
    //    绑定完成前调 checkPermissions 之类会直接抛 IllegalStateException("not bond")。
    // 2) 小米穿戴按「手机包名 == 手环 rpk 包名」路由消息，
    //    手环上没有同名应用就回 RESULT_PACKAGE_NOT_INSTALLED -> "app not installed"。
    private final java.util.List<String> targets = new java.util.ArrayList<>();
    private int targetAt = 0;
    private OnServiceConnectionListener connListener;

    void connect() {
        if (!connecting.compareAndSet(false, true)) { log("正在连接，别连点"); return; }
        picked.set(false);
        nodesFound = false;
        targets.clear();
        targetAt = 0;
        state("正在启动手环服务…", false);
        try {
            nodeApi = Wearable.getNodeApi(app);
            authApi = Wearable.getAuthApi(app);
            msgApi = Wearable.getMessageApi(app);
        } catch (Throwable t) {
            connecting.set(false);
            state("SDK 初始化失败", false);
            log("Wearable.getXxxApi 失败：" + desc(t));
            return;
        }
        final ServiceApi svc = Wearable.getServiceApi(app);
        if (connListener == null) {
            connListener = new OnServiceConnectionListener() {
                @Override public void onServiceConnected() {
                    if (bound) return;
                    bound = true;
                    log("手环服务已绑定");
                    // getConnectedNodes 在未绑定时会入队，connect() 里已经发过一次；
                    // 这里只在那一轮没发出去时补一次，避免同一轮回调两次。
                    if (picked.compareAndSet(false, true)) pickNode();
                }
                @Override public void onServiceDisconnected() {
                    bound = false;
                    connecting.set(false);
                    state("手环服务断开，点重连", false);
                    log("onServiceDisconnected");
                }
            };
        }
        if (!connRegistered) {
            try {
                svc.registerServiceConnectionListener(connListener);
                connRegistered = true;
            } catch (Throwable t) {
                log("注册服务回调失败：" + desc(t));
            }
        }
        // getConnectedNodes 走的是排队代理（未绑定时入队、绑定后补发），
        // 所以这里可以直接调，不怕抢跑；真绑不上再走超时提示。
        if (picked.compareAndSet(false, true)) pickNode();
        ui.postDelayed(() -> {
            if (connecting.get() && !nodesFound) {
                connecting.set(false);
                state("连接超时，点重连再试", false);
                log("10 秒内没拿到设备列表。确认：①小米运动健康在跑 ②手环已连 ③手环装了 " + WEAR_PKG);
            }
        }, 10000);
        // 权限弹窗可能一直挂着；兜底把重连按钮放开，别让界面卡死
        ui.postDelayed(() -> {
            if (connecting.get()) {
                connecting.set(false);
                log("连接流程超时放开（权限弹窗没点？）");
            }
        }, 40000);
    }

    private void pickNode() {
        if (nodeApi == null) return;
        state("正在查找手环…", false);
        Task<List<Node>> t;
        try {
            t = nodeApi.getConnectedNodes();
        } catch (Throwable e) {
            log("getConnectedNodes 异常：" + desc(e));
            return;
        }
        t.addOnSuccessListener(nodes -> {
            if (nodes == null || nodes.isEmpty()) {
                connecting.set(false);
                state("手环未连接", false);
                log("设备列表为空：先在小米运动健康里连上手环");
                return;
            }
            nodesFound = true;
            targets.clear();
            for (Node n : nodes) {
                if (n != null && n.id != null && !targets.contains(n.id)) targets.add(n.id);
            }
            Node pick = nodes.get(0);
            for (Node n : nodes) {
                String nm = (n.name == null ? "" : n.name).toLowerCase();
                if (nm.contains("band") || nm.contains("手环") || nm.contains("watch")) { pick = n; break; }
            }
            nodeName = pick.name == null ? "手环" : pick.name;
            nodeId = pick.id;
            log("找到设备：" + nodeName + "（共 " + targets.size() + " 台）");
            targetAt = 0;
            checkWearApp(targets.get(0));
        });
        t.addOnFailureListener(e -> {
            connecting.set(false);
            state("读取设备列表失败", false);
            log("getConnectedNodes 失败：" + desc(e));
        });
    }

    /** 先问一句手环上有没有同名 rpk，有/没有都给一句人话，然后照常往下走。 */
    private void checkWearApp(String nid) {
        state("正在申请权限…", false);
        try {
            nodeApi.isWearAppInstalled(WEAR_PKG)
                    .addOnSuccessListener(inst -> {
                        if (Boolean.TRUE.equals(inst)) log("手环已装 " + WEAR_PKG);
                        else log("手环没装 " + WEAR_PKG + "（用 AIoT-IDE / 表盘自定义工具把 rpk 装进去）");
                        askPermission(nid);
                    })
                    .addOnFailureListener(e -> {
                        log("查手环应用失败：" + desc(e));
                        askPermission(nid);
                    });
        } catch (Throwable e) {
            log("查手环应用异常：" + desc(e));
            askPermission(nid);
        }
    }

    private void askPermission(String nid) {
        state("正在申请权限…", false);
        try {
            Task<boolean[]> chk = authApi.checkPermissions(nid, PERMS);
            chk.addOnSuccessListener(r -> {
                boolean ok = r != null && r.length >= PERMS.length;
                if (r != null) for (boolean v : r) if (!v) ok = false;
                if (ok) listenOne(nid); else requestPermission(nid);
            });
            chk.addOnFailureListener(e -> {
                log("查权限失败：" + desc(e));
                requestPermission(nid);
            });
        } catch (Throwable e) {
            log("checkPermissions 异常：" + desc(e));
            requestPermission(nid);
        }
    }

    private void requestPermission(String nid) {
        try {
            Task<Permission[]> req = authApi.requestPermission(nid, PERMS);
            req.addOnSuccessListener(p -> listenOne(nid));
            req.addOnFailureListener(e -> {
                log("requestPermission 失败：" + desc(e));
                // 权限失败也把监听装上：手环传图页会主动 hello，能收到就说明通道是通的
                listenOne(nid);
            });
        } catch (Throwable e) {
            log("requestPermission 异常：" + desc(e));
            listenOne(nid);
        }
    }

    private void listenOne(String nid) {
        try {
            Task<Void> t = msgApi.addListener(nid, frameListener);
            t.addOnSuccessListener(v -> {
                nodeId = nid;
                connecting.set(false);
                state("已连接 " + nodeName, true);
                log("通道就绪，正在确认手环页面…");
                io.execute(() -> probe());
            });
            t.addOnFailureListener(e -> {
                log("addListener 失败：" + desc(e));
                nextTarget();
            });
        } catch (Throwable e) {
            log("addListener 异常：" + desc(e));
            nextTarget();
        }
    }

    private void nextTarget() {
        if (targetAt + 1 < targets.size()) {
            targetAt++;
            log("换下一台设备再试");
            askPermission(targets.get(targetAt));
        } else {
            connecting.set(false);
            state("连不上手环通道", false);
        }
    }

    void disconnect() {
        try {
            if (msgApi != null && nodeId != null) msgApi.removeListener(nodeId);
        } catch (Exception ignored) {}
    }

    /** 在手表上拉起环间相册（手环装了 rpk 才成功）。 */
    void launchWatchApp() {
        if (nodeApi == null || nodeId == null) { log("还没连上手环"); return; }
        try {
            nodeApi.launchWearApp(nodeId, "").addOnSuccessListener(v -> {
                log("已在手环上打开环间相册，进去点「传照片」");
            }).addOnFailureListener(e -> log("拉起手环应用失败：" + desc(e)));
        } catch (Throwable t) {
            log("launchWearApp 异常：" + desc(t));
        }
    }


    private String desc(Throwable e) {
        String m = e == null ? "" : String.valueOf(e.getMessage());
        String n = e == null ? "" : e.getClass().getSimpleName();
        if (m.contains("app not installed")) {
            return "手环上没有同名应用（要装 com.huanjian.album 的 rpk）";
        }
        if (m.contains("not bond")) {
            return "手环服务还没绑定好，等 2 秒再点重连";
        }
        if (m.contains("fingerprint verify failed")) {
            return "两端签名指纹不一致（APK 必须用 rpk 那套证书重签）";
        }
        if (m.contains("permission denied")) {
            return "权限被拒（在手机端授权弹窗里点允许）";
        }
        return n + ": " + m;
    }
    // ---------------- 回执 ----------------

    private void onFrame(byte[] data) {
        JSONObject o = Frame.parse(data);
        if (o == null) { log("收到一帧无法解析的回执"); return; }
        String k = o.optString("k");
        if ("hello".equals(k)) {
            synchronized (lock) { alive = true; lock.notifyAll(); }
            log("手环端已就绪");
            return;
        }
        if ("ready".equals(k)) {
            synchronized (lock) {
                ready = true;
                readyName = o.optString("name", "");
                lock.notifyAll();
            }
            return;
        }
        if ("need".equals(k)) {
            synchronized (lock) {
                remoteErr = "need-restart";
                lock.notifyAll();
            }
            log("手环要求整张重来：" + o.optString("why", ""));
            return;
        }
        if ("pong".equals(k)) {
            synchronized (lock) { alive = true; lock.notifyAll(); }
            return;
        }
        if ("ack".equals(k)) {
            synchronized (lock) {
                // 幂等补发的 ack 可能带回较小的 seq，只让序号往前走，
                // 否则迟到的旧 ack 会把已确认的进度抹掉，白白多等一轮超时。
                int sq = o.optInt("seq", -1);
                if (sq > ackedSeq) ackedSeq = sq;
                lock.notifyAll();
            }
            return;
        }
        if ("done".equals(k)) {
            synchronized (lock) {
                finished = true;
                lock.notifyAll();
            }
            return;
        }
        if ("err".equals(k)) {
            synchronized (lock) {
                remoteErr = o.optString("code", "err");
                lock.notifyAll();
            }
        }
    }

    // ---------------- 发送 ----------------

    void send(List<Job> jobs) {
        if (!busy.compareAndSet(false, true)) { log("上一批还没发完"); return; }
        if (msgApi == null || nodeId == null) { busy.set(false); log("还没连上手环"); return; }
        io.execute(() -> {
            int ok = 0, fail = 0;
            for (int i = 0; i < jobs.size(); i++) {
                Job j = jobs.get(i);
                int idx = i + 1, tot = jobs.size();
                ui.post(() -> cb.onPhotoStart(j.name, idx, tot));
                String why = sendOne(j, tot, idx);
                // 会话在传输中途被判死（no-session / bad-seq）时，整张从头再来一次：
                // begin 会把 .part 清掉重写，比让用户手动再点一遍可靠。
                // 手环回任何 err 都意味着那边会话已经清空（fail() 里 cur=null），
// 继续往下推只会一路 no-session。所以只要本轮失败就整张重来一次：
// begin 会重建目录/清半截文件，比让用户手动再点一遍可靠。
if (why != null) {
                    log("这张被手环打断了，整张重发一次");
                    sleepQuiet(600);
                    why = sendOne(j, tot, idx);
                }
                if (why == null) ok++; else fail++;
                final int k = ok, f = fail;
                final String nm = j.name, w = why;
                ui.post(() -> cb.onPhotoDone(nm, w == null, w));
            }
            final int k = ok, f = fail;
            ui.post(() -> cb.onAllDone(k, f));
            busy.set(false);
        });
    }

    private String sendOne(Job job, int totalFrames, int index) {
        final int n = (job.jpeg.length + CHUNK - 1) / CHUNK;
        synchronized (lock) { ackedSeq = -1; remoteErr = null; finished = false; ready = false; readyName = null; }
        String title = job.title == null ? "" : job.title;
        // 必须等手环回 ready 再发第一片。以前发完 begin 立刻灌 chunk，
        // 手环上 begin 还在建目录/删半截文件时 chunk 就到了，会话当场被判 no-session。
        // ready 和 ack 一样会丢，所以 begin 本身也要重推：手环对同名未完成会话是幂等的，
        // 重复 begin 只会再回一次 ready，不会清进度。
        boolean gotReady = false;
        for (int attempt = 0; attempt < 3 && !gotReady; attempt++) {
            synchronized (lock) { remoteErr = null; }
            if (!push(Frame.begin(job.name, job.jpeg.length, n, job.w, job.h, title, "s" + index))) {
                return "手环拒绝了文件头（" + remoteErr + "）";
            }
            gotReady = waitReady();
            if (!gotReady) {
                if (remoteErr != null) return "手环拒绝了文件头（" + remoteErr + "）";
                log("文件头没回执，重推第 " + (attempt + 1) + " 次");
            }
        }
        if (!gotReady) return "手环没确认文件头（3 次）";
        for (int seq = 0; seq < n; seq++) {
            int from = seq * CHUNK;
            int to = Math.min(job.jpeg.length, from + CHUNK);
            byte[] part = new byte[to - from];
            System.arraycopy(job.jpeg, from, part, 0, part.length);
            String b64 = Base64.encodeToString(part, Base64.NO_WRAP);
            boolean sent = false;
            for (int retry = 0; retry <= MAX_RETRY && !sent; retry++) {
                synchronized (lock) { remoteErr = null; }
                if (!push(Frame.chunk(seq, b64))) {
                    // sendMessage 偶发失败不整张放弃：等一下重发同一分片
                    log("分片 " + seq + " 发送失败，重发第 " + (retry + 1) + " 次");
                    sleepQuiet(800);
                    continue;
                }
                sent = waitAck(seq);
                if (!sent) {
                    if (remoteErr != null) return "分片 " + seq + " 被拒（" + remoteErr + "）";
                    log("分片 " + seq + " 超时，重发第 " + (retry + 1) + " 次");
                }
            }
            if (!sent) return "蓝牙超时，卡在分片 " + seq;
            final int pct = (int) Math.floor((seq + 1) * 100.0 / n);
            ui.post(() -> cb.onPhotoProgress(pct));
        }
        if (!push(Frame.of("end"))) return "收尾帧发送失败";
        long deadline = System.currentTimeMillis() + ACK_TIMEOUT_MS;
        synchronized (lock) {
            while (System.currentTimeMillis() < deadline) {
                if (remoteErr != null) return "手环校验失败（" + remoteErr + "）";
                if (finished) return null;
                try { lock.wait(200); } catch (InterruptedException e) { return "被中断"; }
            }
        }
        return "等手环写盘超时";
    }

    private void sleepQuiet(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException e) { }
    }

    private boolean push(Frame f) {
        try {
            Task<Void> t = msgApi.sendMessage(nodeId, f.bytes());
            // sendMessage 失败会在 onFailure 里回调；这里同步等结果最多 8 秒
            final Object gate = new Object();
            final boolean[] result = {false};
            final String[] error = {null};
            t.addOnSuccessListener(v -> { synchronized (gate) { result[0] = true; gate.notifyAll(); } });
            t.addOnFailureListener(e -> { synchronized (gate) { error[0] = e.getMessage(); gate.notifyAll(); } });
            synchronized (gate) {
                long dl = System.currentTimeMillis() + 8000;
                while (!result[0] && error[0] == null) {
                    long left = dl - System.currentTimeMillis();
                    if (left <= 0) break;
                    try { gate.wait(Math.min(left, 250)); } catch (InterruptedException e) { break; }
                }
            }
            if (!result[0] && error[0] != null) { remoteErr = error[0]; return false; }
            return result[0];
        } catch (Exception e) {
            Log.w(TAG, "send", e);
            remoteErr = e.getMessage();
            return false;
        }
    }

    private boolean waitReady() {
        long deadline = System.currentTimeMillis() + 4000;
        synchronized (lock) {
            while (System.currentTimeMillis() < deadline) {
                if (ready) return true;
                if (remoteErr != null) return false;
                try { lock.wait(100); } catch (InterruptedException e) { return false; }
            }
        }
        return false;
    }
    private boolean waitAck(int seq) {
        long deadline = System.currentTimeMillis() + ACK_TIMEOUT_MS;
        synchronized (lock) {
            while (System.currentTimeMillis() < deadline) {
                if (ackedSeq == seq) return true;
                if (remoteErr != null) return false;
                try { lock.wait(200); } catch (InterruptedException e) { return false; }
            }
        }
        return false;
    }

    /** ping 一次：手环的传图页开着才会回 pong，用来提前给出可读提示。 */
    void probe() {
        if (msgApi == null || nodeId == null) return;
        synchronized (lock) { alive = false; }
        if (!push(Frame.of("ping"))) return;
        boolean ok;
        synchronized (lock) {
            long dl = System.currentTimeMillis() + 3000;
            while (!alive && System.currentTimeMillis() < dl) {
                try { lock.wait(150); } catch (InterruptedException e) { break; }
            }
            ok = alive;
        }
        if (ok) log("手环传图页已就绪");
        else log("手环没应答：请在手表上打开「环间相册 → 传照片」");
    }

    private void state(String text, boolean connected) { ui.post(() -> cb.onState(text, connected)); }
    private void log(String text) { Log.i(TAG, text); ui.post(() -> cb.onLog(text)); }

    boolean isBusy() { return busy.get(); }
}
