package com.zhuque.adsdk

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.ArrayDeque
import java.util.UUID
import java.util.concurrent.Executors

/**
 * EventTracker —— 行为事件采集与聚合上报（对标 MAX 的 user journey / 事件回流能力）。
 *
 * 为什么服务端需要一个新端点：SDK 此前只有"要广告"，没有任何"报数据"的通道 ——
 * 设备库是空的、行为序列是空的，pLTV / 意图模型没有燃料。
 * 本模块把 App 侧的真实现场（会话、关卡、购买意图）以最小化后的形态送回 /api/sdk/collect。
 *
 * 设计要点：
 *   · 批量：事件先入内存队列，满 [MAX_BATCH] 条或每 [FLUSH_INTERVAL_MS] 毫秒整批上报（省电省流量）；
 *   · 会话：30 分钟无活动自动切新会话，并在新会话里补一条 session_start（服务端按它统计 sessions）；
 *   · 失败重试：整批放回队首，下个周期重发；队列上限 [MAX_QUEUE]，溢出丢最老的（不 OOM）；
 *   · 隐私闸门：consent=false 时（CCPA/COPPA）本地就剥掉 props、指纹降级为 coarse，
 *     服务端 privacy_mode 再兜底剥 IP/props —— 双层最小化；
 *   · 鉴权：X-Api-Key 用 Config.mediaApiKey（媒体后台 api_key，竞价/上报同一把钥匙）；
 *     ⚠ 该 key 只应授予"事件采集"用途的客户端。若你的 api_key 还挂着收款等敏感能力，
 *       请让你的 App 服务端代理上报（把 serverUrl 指向自有代理，代理再加 X-Api-Key 转发）。
 *
 * 用法（一般不用手写，AdSdk.init 已自动初始化）：
 *   AdSdk.track("level_up", JSONObject().put("level", 12))
 *   AdSdk.track("purchase", JSONObject().put("value", 6.99).put("currency", "USD"))
 */
object EventTracker {

    private const val MAX_QUEUE = 500
    private const val MAX_BATCH = 50
    private const val FLUSH_INTERVAL_MS = 30_000L
    private const val SESSION_GAP_MS = 30 * 60 * 1000L
    private val EVENT_RE = Regex("^[a-z][a-z0-9_\\-.:]{1,63}$", RegexOption.IGNORE_CASE)

    private var ctx: Context? = null
    private val lock = Any()
    private val queue = ArrayDeque<JSONObject>()
    private var sessionId = ""
    private var lastActivity = 0L
    private var scheduled = false
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    fun init(context: Context) {
        ctx = context.applicationContext
        synchronized(lock) { ensureSessionLocked() }
        scheduleFlush()
    }

    fun isReady(): Boolean = ctx != null

    /** 当前队列里待上报的事件数（调试/自检用） */
    fun pendingCount(): Int = synchronized(lock) { queue.size }

    /** 显式开新会话（冷启动 / 前台恢复时调用）；不调也会按 30 分钟空档自动切分 */
    fun newSession(): String = synchronized(lock) {
        val sid = UUID.randomUUID().toString().replace("-", "").take(32)
        sessionId = sid
        lastActivity = System.currentTimeMillis()
        queue.addLast(eventJson("session_start", JSONObject().put("session", sid)))
        if (queue.size > MAX_QUEUE) queue.pollFirst()
        sid
    }

    /**
     * 上报一条行为事件。事件名形态与服务端一致：字母开头，2~64 位 [a-z0-9_\-.:]。
     * @param props 业务键值（金额/关卡/商品等）；隐私关闭时本地即剥离
     */
    fun track(event: String, props: JSONObject? = null) {
        val name = String(event ?: "").trim().lowercase()
        if (!EVENT_RE.matches(name)) return          // 非法事件名直接丢：不污染数据也比上报垃圾强
        val shouldFlush: Boolean
        synchronized(lock) {
            if (ctx == null) return
            ensureSessionLocked()
            val safeProps = if (allowPersonalization()) (props ?: JSONObject()) else JSONObject()
            queue.addLast(eventJson(name, safeProps))
            if (queue.size > MAX_QUEUE) queue.pollFirst()
            lastActivity = System.currentTimeMillis()
            shouldFlush = queue.size >= MAX_BATCH
        }
        if (shouldFlush) flush()
    }

    /** Map 形态的便利重载 */
    fun track(event: String, props: Map<String, Any?>) {
        val o = JSONObject()
        for ((k, v) in props) { try { o.put(k, v) } catch (e: Exception) { } }
        track(event, o)
    }

    // ── 广告场景的常用事件（等价调用 track，语义更清晰） ──
    fun trackImpression(impId: String, cid: Any? = null) {
        val p = JSONObject().put("imp_id", String(impId ?: ""))
        if (cid != null) p.put("cid", cid.toString())
        track("ad_impression", p)
    }
    fun trackClick(impId: String) { track("ad_click", JSONObject().put("imp_id", String(impId ?: ""))) }
    fun trackPurchase(value: Double, currency: String = "CNY", sku: String? = null) {
        val p = JSONObject().put("value", value).put("currency", currency)
        if (sku != null) p.put("sku", sku)
        track("purchase", p)
    }
    fun trackLevelUp(level: Int) { track("level_up", JSONObject().put("level", level)) }

    /**
     * 立即上报（不等待批量阈值）。cb 在主线程回调 ok。
     * 集成自检工具用它验证"端 → 平台"链路是否真的通。
     */
    fun flush(cb: ((Boolean) -> Unit)? = null) {
        val c = ctx
        if (c == null) { cb?.invoke(false); return }
        val batch: List<JSONObject>
        val sid: String
        synchronized(lock) {
            if (queue.isEmpty()) { cb?.invoke(true); return }
            batch = ArrayList(queue)
            queue.clear()
            sid = sessionId
        }
        var payload: String
        try { payload = buildPayload(c, batch, sid).toString() }
        catch (e: Exception) { synchronized(lock) { requeueLocked(batch) }; cb?.invoke(false); return }
        io.execute {
            val ok = post(c, payload)
            if (!ok) synchronized(lock) { requeueLocked(batch) }
            if (cb != null) main.post { cb.invoke(ok) }
        }
    }

    /** 直接发送一次自定义载荷（集成自检用，不走队列） */
    fun sendTest(events: List<JSONObject>, cb: ((Boolean) -> Unit)?) {
        val c = ctx ?: return cb?.invoke(false)
        val sid = synchronized(lock) { sessionId.ifEmpty { UUID.randomUUID().toString().replace("-", "").take(32) } }
        val payload = buildPayload(c, events, sid).toString()
        io.execute {
            val ok = post(c, payload)
            if (cb != null) main.post { cb.invoke(ok) }
        }
    }

    // ───────── 内部实现 ─────────

    private fun allowPersonalization(): Boolean = try { AdSdk.allowPersonalization() } catch (e: Exception) { false }

    private fun eventJson(name: String, props: JSONObject): JSONObject = JSONObject()
        .put("event", name)
        .put("props", props)
        .put("ts", System.currentTimeMillis())

    private fun ensureSessionLocked() {
        val now = System.currentTimeMillis()
        if (sessionId.isEmpty() || (lastActivity > 0 && now - lastActivity > SESSION_GAP_MS)) {
            sessionId = UUID.randomUUID().toString().replace("-", "").take(32)
            queue.addLast(eventJson("session_start", JSONObject().put("session", sessionId)))
        }
        lastActivity = now
    }

    private fun requeueLocked(batch: List<JSONObject>) {
        val it = batch.asReversed().iterator()      // 放回队首，保持原有顺序
        while (it.hasNext()) queue.addFirst(it.next())
        while (queue.size > MAX_QUEUE) queue.pollFirst()
    }

    private fun scheduleFlush() {
        if (scheduled) return
        scheduled = true
        val tick = object : Runnable {
            override fun run() {
                try { flush() } catch (e: Exception) { }
                main.postDelayed(this, FLUSH_INTERVAL_MS)
            }
        }
        main.postDelayed(tick, FLUSH_INTERVAL_MS)
    }

    private fun buildPayload(c: Context, batch: List<JSONObject>, sid: String): JSONObject {
        val personalize = allowPersonalization()
        val o = JSONObject()
        o.put("bundle", c.packageName)
        o.put("fp", Fingerprint.rawId(c, personalize))
        o.put("platform", "android")
        o.put("attrs", Fingerprint.attrs(c, !personalize))
        o.put("session_id", sid)
        try {
            val pi = c.packageManager.getPackageInfo(c.packageName, 0)
            o.put("app_version", pi.versionName ?: "")
        } catch (e: Exception) { o.put("app_version", "") }
        val arr = JSONArray()
        for (e in batch) arr.put(e)
        o.put("events", arr)
        o.put("consent", personalize)               // false → 服务端 privacy_mode 兜底(丢 props/不落 IP)
        o.put("source", "android-sdk/" + AdSdk.SDK_VERSION)
        return o
    }

    private fun key(): String {
        val c = try { AdSdk.config } catch (e: Exception) { return "" }
        return if (c.mediaApiKey.isNotBlank()) c.mediaApiKey else c.appKey
    }

    private fun post(c: Context, payload: String): Boolean {
        val k = key()
        if (k.isBlank()) return false
        var conn: HttpURLConnection? = null
        return try {
            val url = AdSdk.serverBase() + "/api/sdk/collect"
            conn = URL(url).openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-Api-Key", k)
            conn.setRequestProperty("User-Agent", "AppLinkAndroidSDK/" + AdSdk.SDK_VERSION)
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            conn.doOutput = true
            conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            code in 200..299
        } catch (e: Exception) { false } finally { try { conn?.disconnect() } catch (e: Exception) { } }
    }
}
