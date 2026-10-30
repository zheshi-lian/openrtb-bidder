package com.zhuque.adsdk

import android.os.Handler
import android.os.Looper
import android.util.Xml
import org.xmlpull.v1.XmlPullParser
import android.widget.VideoView
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * RewardedAdSdk —— 激励视频原生 SDK（Android），复用 AdSdk 全局配置与隐私合规。
 *
 * 【责任边界｜客户端不可信原则】
 *   1. SDK 负责：向 SSP 竞价 → 解析 VAST 4.0 → 播放视频 → 上报 tracking → 把「观看证据」交给 App 服务端
 *   2. SDK **绝不自行判定是否发奖**；由 App 服务端 S2S 回调 ADX `/s2s/reward`（HMAC 签名）裁决
 *   3. 奖励由 App 服务端下发到用户账户（服务端到服务端，客户端无法伪造）
 *
 * 【服务端约定】App 服务端收到观看证据后调用：
 *   POST {ADX}/s2s/reward
 *   body: { impid, cid, token, watchedMs, durationMs, ts, sig }
 *   sig  = HMAC_SHA256(api_key, "impid|cid|token|watchedMs|durationMs|ts")
 *
 * 【用法】
 *   AdSdk.init(application, AdSdk.Config(appKey="...", serverUrl="https://ssp.your-adx.com",
 *       appServerRewardUrl="https://你的服务端/reward", siteDomain="mygame.example.com"))
 *   RewardedAdSdk.load("休闲游戏,激励视频", object : RewardedAdSdk.LoadCallback {
 *       override fun onLoaded(ad: RewardedAdSdk.Ad) { RewardedAdSdk.show(videoView, ad, cb) }
 *       override fun onFailed(error: AdError) {}
 *   })
 */
object RewardedAdSdk {

    data class Config(
        val rewardUrl: String = "",         // 覆盖 AdSdk.config.appServerRewardUrl
        val adUnitId: String = "rewarded",  // 预缓存键
        // AI 原生激励位（ai_reward）的端侧信号；普通 rewarded 不用设。
        // 见 AdSdk.AiSignals 的字段说明与红线（禁止带对话原文）。
        val aiSignals: AdSdk.AiSignals? = null
    )

    data class Ad(
        val impid: String,
        val cid: String,
        val priceMicros: Long,
        val mediaUrl: String,
        val duration: String,
        val tracking: Map<String, String>,
        val rawVast: String,
        val appServerRewardUrl: String,
        val format: String = "rewarded",
        val admType: String = "vast4",
        val rawAdm: String = "",
        val nativeJson: String? = null,
        val pushJson: String? = null,
        val rwToken: String = "",
        val adUnitId: String = "rewarded"
    ) {
        /** 转成统一缓存形态，便于 AdView.loadFromCache 命中 */
        fun toViewAd(): AdView.Ad = AdView.Ad(
            impId = impid, cid = cid, crid = "", price = priceMicros,
            format = format, admType = admType,
            vastUrl = mediaUrl, vastDuration = duration, tracking = tracking,
            rwToken = rwToken, advertiser = ""
        )
    }

    interface LoadCallback { fun onLoaded(ad: Ad); fun onFailed(error: AdError) }
    interface RewardCallback { fun onGranted(reward: String); fun onDenied(error: AdError) }

    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    // ---------- 竞价：向 SSP 请求激励视频（OpenRTB，统一走 AdSdk.buildBidRequest） ----------
    fun load(cfg: Config = Config(), keywords: String, cb: LoadCallback) {
        val base = AdSdk.serverBase()
        val siteDomain = AdSdk.config.siteDomain
        val adUnitId = cfg.adUnitId
        io.execute {
            try {
                val impid = "rw_and_${System.currentTimeMillis()}"
                val body = AdSdk.buildBidRequest(impid, adUnitId, "rewarded", siteDomain, keywords,
                    bidfloor = 2.0, cat = "gaming", aiSignals = cfg.aiSignals?.toJson())
                val res = JSONObject(postJson(base + "/ssp/bid", body.toString()))
                val bids = res.optJSONArray("seatbid")?.optJSONObject(0)?.optJSONArray("bid")
                val bid = bids?.optJSONObject(0) ?: run { fail(cb, AdError.NO_FILL); return@execute }
                val adm = bid.optString("adm", "")
                val ext = bid.optJSONObject("ext")
                val fmt = ext?.optString("ad_format") ?: "rewarded"
                val admType = ext?.optString("adm_type") ?: "vast4"
                val vast = parseVast(adm)
                if (fmt == "rewarded" && (vast == null || vast.mediaUrl.isBlank())) { fail(cb, AdError.BAD_VAST); return@execute }
                val ad = Ad(
                    impid = impid,
                    cid = ext?.optString("cid", "") ?: "",
                    priceMicros = bid.optLong("price"),
                    mediaUrl = vast?.mediaUrl ?: "",
                    duration = vast?.duration ?: "",
                    tracking = vast?.tracking ?: emptyMap(),
                    rawVast = adm,
                    appServerRewardUrl = if (cfg.rewardUrl.isBlank()) AdSdk.config.appServerRewardUrl else cfg.rewardUrl,
                    format = fmt, admType = admType, rawAdm = adm,
                    nativeJson = if (admType == "native_json") adm else null,
                    pushJson = ext?.optJSONObject("push")?.toString(),
                    rwToken = ext?.optJSONObject("rw")?.optString("token", "") ?: "",
                    adUnitId = adUnitId
                )
                AdCache.put(adUnitId, ad.toViewAd())   // 预缓存
                main.post { cb.onLoaded(ad) }
            } catch (e: AdException) {
                main.post { cb.onFailed(e.error) }
            } catch (e: Exception) {
                main.post { cb.onFailed(AdError.NETWORK) }
            }
        }
    }

    // ---------- 播放：渲染 VAST 素材并按进度上报 tracking ----------
    fun show(videoView: VideoView, ad: Ad, cb: RewardCallback) {
        val fired = HashSet<String>()
        fun track(ev: String) {
            val url = ad.tracking[ev] ?: return
            if (fired.add(ev)) io.execute { fireGet(url) }
        }
        track("impression")

        videoView.setVideoPath(ad.mediaUrl)
        videoView.setOnPreparedListener { mp ->
            mp.setOnVideoSizeChangedListener { _, _, _ -> }
            videoView.start()
            track("start")
        }

        val progressHandler = Handler(Looper.getMainLooper())
        val ticker = object : Runnable {
            override fun run() {
                val dur = videoView.duration
                if (dur > 0) {
                    val r = videoView.currentPosition.toFloat() / dur
                    if (r >= 0.25f) track("firstQuartile")
                    if (r >= 0.50f) track("midpoint")
                    if (r >= 0.75f) track("thirdQuartile")
                    if (r >= 0.95f) return
                }
                progressHandler.postDelayed(this, 250)
            }
        }
        progressHandler.post(ticker)

        videoView.setOnCompletionListener {
            progressHandler.removeCallbacks(ticker)
            track("complete")
            reportToAppServer(ad, videoView.duration, videoView.duration, cb)
        }
    }

    // ---------- 结算：上报观看证据给 App 服务端（真正的裁决在服务端） ----------
    private fun reportToAppServer(ad: Ad, watchedMs: Int, durationMs: Int, cb: RewardCallback) {
        if (ad.appServerRewardUrl.isBlank()) { main.post { cb.onDenied(AdError.NO_REWARD_URL) }; return }
        io.execute {
            try {
                val body = JSONObject().apply {
                    put("impid", ad.impid)
                    put("cid", ad.cid)
                    put("token", ad.rwToken)
                    put("watchedMs", watchedMs)
                    put("durationMs", durationMs)
                }
                val r = JSONObject(postJson(ad.appServerRewardUrl, body.toString()))
                val ok = r.optBoolean("ok", false)
                val reward = r.optString("reward", "")
                main.post { if (ok) cb.onGranted(reward) else cb.onDenied(AdError.SERVER_DENIED) }
            } catch (e: Exception) {
                main.post { cb.onDenied(AdError.NETWORK) }
            }
        }
    }

    // ---------- VAST 4.0 解析 ----------
    private data class VastAd(val mediaUrl: String, val duration: String, val tracking: Map<String, String>)

    private fun parseVast(xml: String): VastAd? {
        val p = Xml.newPullParser()
        p.setInput(xml.reader())
        var mediaUrl = ""
        var duration = ""
        val tracking = HashMap<String, String>()
        var event = p.eventType
        var curEvent: String? = null
        while (event != XmlPullParser.END_DOCUMENT) {
            when (event) {
                XmlPullParser.START_TAG -> when (p.name) {
                    "MediaFile" -> { /* CDATA 作为 text 出现在下个 TEXT 事件 */ }
                    "Duration" -> duration = p.nextText()
                    "Tracking" -> curEvent = p.getAttributeValue(null, "event")
                    "Impression" -> tracking["impression"] = p.nextText()
                }
                XmlPullParser.TEXT -> {
                    val text = p.text.trim()
                    if (text.startsWith("http")) {
                        if (curEvent != null) tracking[curEvent!!] = text else if (mediaUrl.isBlank()) mediaUrl = text
                    }
                }
                XmlPullParser.END_TAG -> if (p.name == "Tracking") curEvent = null
            }
            event = p.next()
        }
        return if (mediaUrl.isBlank()) null else VastAd(mediaUrl, duration, tracking)
    }

    // ---------- HTTP ----------
    private fun postJson(urlStr: String, body: String): String {
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        return try {
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.doOutput = true
            conn.outputStream.write(body.toByteArray())
            conn.inputStream.bufferedReader().readText()
        } finally { conn.disconnect() }
    }

    private fun fireGet(urlStr: String) {
        val conn = URL(urlStr).openConnection() as HttpURLConnection
        try { conn.requestMethod = "GET"; conn.responseCode } finally { conn.disconnect() }
    }

    // ---------- 多形态分发 ----------
    fun showAny(webView: android.webkit.WebView, videoView: VideoView, ad: Ad, cb: RewardCallback) {
        when (ad.format) {
            "rewarded" -> show(videoView, ad, cb)
            "native"   -> cb.onDenied(AdError.UNKNOWN)      // 用 ad.nativeJson 自行渲染
            "push"     -> cb.onDenied(AdError.UNKNOWN)      // 由推送系统下发，不经 SDK 渲染
            else       -> showHtml(webView, ad)             // interstitial / splash / icon / banner
        }
    }

    private fun showHtml(webView: android.webkit.WebView, ad: Ad) {
        val html = if (ad.rawAdm.isNotBlank()) ad.rawAdm else ad.rawVast
        webView.settings.javaScriptEnabled = true
        webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
    }

    private fun fail(cb: LoadCallback, error: AdError) { main.post { cb.onFailed(error) } }
}
