package com.huanjian.sender;

import org.json.JSONException;
import org.json.JSONObject;

/** 一帧：序列化成 UTF-8 JSON 后由 interconnect 透传。 */
final class Frame {
    final JSONObject o;

    private Frame(JSONObject o) { this.o = o; }

    static Frame begin(String name, int size, int total, int w, int h, String title, String id) {
        JSONObject o = new JSONObject();
        try {
            o.put("v", Proto.V);
            o.put("k", "begin");
            o.put("name", name);
            o.put("size", size);
            o.put("total", total);
            o.put("w", w);
            o.put("h", h);
            o.put("title", title);
            o.put("id", id);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return new Frame(o);
    }

    static Frame chunk(int seq, String b64) {
        JSONObject o = new JSONObject();
        try {
            o.put("v", Proto.V);
            o.put("k", "chunk");
            o.put("seq", seq);
            o.put("data", b64);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return new Frame(o);
    }

    static Frame of(String k) {
        JSONObject o = new JSONObject();
        try {
            o.put("v", Proto.V);
            o.put("k", k);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return new Frame(o);
    }

    byte[] bytes() { return o.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8); }

    /**
     * 手环端如果用字符串发帧，框架可能把它再包一层 {"data":"{\"v\":1,...}"}。
     * 手环端 parseFrame 早就在解这一层，手机端以前没解，结果 hello/ready/ack
     * 全被当成「不是 JSON」丢掉 —— 真机表现就是「手环没应答」但 chunk 照样到。
     * 这里最多剥 4 层，剥到有 k 字段为止。
     */
    static JSONObject parse(byte[] raw) {
        if (raw == null || raw.length == 0) return null;
        try {
            JSONObject o = new JSONObject(new String(raw, java.nio.charset.StandardCharsets.UTF_8));
            for (int i = 0; i < 4; i++) {
                if (o.has("k")) return o;
                if (!o.has("data")) return o;
                Object inner = o.opt("data");
                if (inner instanceof JSONObject) { o = (JSONObject) inner; continue; }
                if (inner instanceof String) {
                    String t = ((String) inner).trim();
                    if (!t.startsWith("{")) return o;
                    o = new JSONObject(t);
                    continue;
                }
                return o;
            }
            return o;
        } catch (JSONException e) {
            return null;
        }
    }
}
