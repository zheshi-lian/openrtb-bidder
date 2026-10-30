package com.zhuque.adsdk

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

/**
 * AdSdk —— 全局初始化与隐私合规单例（对标商业 SDK 的 SdkConfiguration / MobileAds.initialize）。
 *
 * 在 Application.onCreate() 调一次 AdSdk.init(...) 即可；之后所有 AdView / RewardedAdSdk 自动共用该配置。
 * 隐私开关用 AdSdk.setConsent(...)。
 *
 * 用法：
 *   AdSdk.init(this, AdSdk.Config(
 *       appKey            = "你的媒体AppKey",
 *       serverUrl         = "https://ssp.your-adx.com",   // OpenRTB SSP 竞价服务基址
 *       appServerRewardUrl = "https://你的服务端/reward",  // 仅激励视频发奖需要
 *       siteDomain        = "mygame.example.com"          // 在 ADX 注册的媒体域名
 *   ))
 */
object AdSdk {

    /** SDK 版本（事件上报 source 字段 / 排查用） */
    const val SDK_VERSION = "1.1.0"

    data class Config(
        val appKey: String,                   // ADX 分配的媒体 AppKey（参与竞价鉴权与发奖 HMAC 签名）
        val serverUrl: String,                // SSP 竞价服务基址，如 https://ssp.your-adx.com
        val appServerRewardUrl: String = "",  // App 自有服务端发奖回调地址（仅激励视频需要）
        val siteDomain: String = "",          // 在 ADX 注册的媒体域名（投放定向 / 归因）
        val appId: String = "",              // 应用ID（归因用，留空取包名）
        val geoCountry: String = "CN",        // 国家码（GDPR 区域判定 / 投放定向）
        val testMode: Boolean = false,        // 测试模式：不下发真实计费广告
        // 行为事件采集（/api/sdk/collect）的鉴权 key：媒体后台 api_key。
        // 留空回落 appKey（便于演示）；生产建议让 App 服务端代理上报（见 EventTracker 头注释）。
        val mediaApiKey: String = ""
    )

    /**
     * AI 应用原生位的【端侧交互信号】（2026-10-31 新增）。
     *
     * 为什么必须有它：ai_result / ai_inline / ai_hint / ai_followup / ai_task / ai_reward 这几种形态
     * 是按"用户此刻处在任务的哪个阶段"下发的，而阶段判定在服务端做（ai_interaction.analyze）。
     * 判据就是这里这 9 个数值/枚举。**不传 = 服务端不知道阶段 = 只能退到默认形态**，效果打折。
     *
     * ⚠ 红线：只允许数值与枚举，**绝不能**带对话原文、prompt、生成内容等字段名。
     *   服务端 ai_interaction.hygiene() 一旦发现 content / text / prompt / transcript 等键，
     *   会【整包拒绝】本次信号（不是忽略，是整包拒），表现为"传了却完全没生效"。
     *
     * 字段名与服务端 normalize() 严格一致，不要自造简写（turn / depth 之类不会被识别）。
     */
    data class AiSignals(
        val sessionTurnCount: Int = 0,                  // 本会话对话轮次           0–100
        val taskCompletionDepth: Double = 0.0,          // 任务完成深度             0–1
        val contentGenerationEngagement: Double = 0.0,  // 对已生成内容的互动强度   0–1
        val sessionDurationSec: Int = 0,                // 会话时长(秒)             0–7200
        val retryCount: Int = 0,                        // 重试/追问次数            0–20
        val toolInvocationCount: Int = 0,               // 工具/插件调用次数        0–50
        val generatedUnitsBucket: Int = 0,              // 生成内容量分档           0–4
        val editRatio: Double = 0.0,                    // 结果编辑比例             0–1
        val modality: String = "text"                   // text|image|audio|video|mixed
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("session_turn_count", sessionTurnCount)
            put("task_completion_depth", taskCompletionDepth)
            put("content_generation_engagement", contentGenerationEngagement)
            put("session_duration_sec", sessionDurationSec)
            put("retry_count", retryCount)
            put("tool_invocation_count", toolInvocationCount)
            put("generated_units_bucket", generatedUnitsBucket)
            put("edit_ratio", editRatio)
            put("modality", modality)
        }
    }

    /** 隐私合规：GDPR / CCPA / COPPA（对标商业 SDK 的 Consent / Mediation 合规开关） */
    data class Consent(
        val gdprApplies: Boolean = false,     // 是否适用 GDPR（欧洲用户）
        val consentString: String = "",       // TCF v2 同意字符串，或 "1" / "0"
        val ccpaOptOut: Boolean = false,      // CCPA：用户选择退出个性化广告（us_privacy=1---）
        val isChild: Boolean = false          // COPPA：面向儿童，禁止行为定向
    )

    private var _config: Config? = null
    private var _consent: Consent = Consent()
    private var _context: Context? = null

    val isInitialized: Boolean get() = _config != null
    val config: Config
        get() = _config ?: throw IllegalStateException("AdSdk 未初始化：请先在 Application.onCreate() 调用 AdSdk.init(context, config)")
    val consent: Consent get() = _consent
    val appContext: Context
        get() = _context ?: throw IllegalStateException("AdSdk 未初始化：请先在 Application.onCreate() 调用 AdSdk.init(context, config)")

    fun init(context: Context, config: Config) {
        _context = context.applicationContext
        _config = config
        EventTracker.init(context.applicationContext)   // 行为事件采集随 SDK 一起上岗（可用即开）
    }

    fun setConsent(consent: Consent) { _consent = consent }

    /**
     * 上报一条行为事件（level_up / purchase / login …），批量聚合后回 /api/sdk/collect。
     * 这是"更深层行为数据"的入口：pLTV 与意图模型的燃料。
     */
    fun track(event: String, props: org.json.JSONObject? = null) = EventTracker.track(event, props)

    /** 立即把事件队列送出去（集成自检 / App 退后台前调用） */
    fun flushEvents(cb: ((Boolean) -> Unit)? = null) = EventTracker.flush(cb)

    /** SSP 基址（去尾部斜杠） */
    fun serverBase(): String = config.serverUrl.removeSuffix("/")

    /** 是否允许个性化广告（隐私合规闸门；SDK 据此在竞价请求里收窄定向字段） */
    fun allowPersonalization(): Boolean = !consent.ccpaOptOut && !consent.isChild

    /**
     * 构造 OpenRTB 2.5 竞价请求（被 AdView / RewardedAdSdk 复用，保证字段一致）。
     * 结构：app(bundle+publisher.id=appKey) / device(geo) / user(consent) / regs(gdpr,coppa) / imp.ext(ad_unit_id,ad_type) / ext。
     */
    fun buildBidRequest(
        impId: String,
        adUnitId: String,
        adType: String,
        siteDomain: String,
        keywords: String = "",
        bidfloor: Double = 1.0,
        cat: String = "",
        aiSignals: JSONObject? = null
    ): JSONObject {
        val c = config
        val ctx = _context!!
        val dm = ctx.resources.displayMetrics
        return JSONObject().apply {
            put("id", impId)
            put("app", JSONObject().apply {
                put("bundle", ctx.packageName)
                put("publisher", JSONObject().apply {
                    put("id", c.appKey)
                    if (siteDomain.isNotBlank()) put("domain", siteDomain)
                })
                // SDK namespace 情报（Appluck 式）：本 App 装了哪些广告/归因 SDK。
                // 只做 Class.forName 布尔探测，不读任何数据；服务端 sdk_intel 归一化落库。
                if (allowPersonalization() && !c.testMode) {
                    try {
                        val ns = Fingerprint.sdkNamespaces()
                        if (ns.length() > 0) put("ext", JSONObject().put("sdk_fingerprint", ns))
                    } catch (e: Exception) { }
                }
            })
            put("device", JSONObject().apply {
                put("ua", System.getProperty("http.agent") ?: "")
                put("os", "Android"); put("osv", Build.VERSION.RELEASE)
                put("w", dm.widthPixels); put("h", dm.heightPixels)
                put("make", Build.MANUFACTURER); put("model", Build.MODEL)
                put("geo", JSONObject().put("country", c.geoCountry))
                // 设备指纹（客户端已哈希，40 hex）：服务端用于设备级频控/风控/跨会话识别。
                // 个性化关闭时降级为 coarse（不含 ANDROID_ID），COPPA 场景同样降级。
                try {
                    put("ext", JSONObject().put("fp", Fingerprint.rawId(ctx, allowPersonalization())))
                } catch (e: Exception) { }
            })
            put("user", JSONObject().put("consent", consent.consentString))
            put("regs", JSONObject().apply {
                put("gdpr", if (consent.gdprApplies) 1 else 0)
                put("coppa", if (consent.isChild) 1 else 0)
            })
            put("imp", JSONArray().put(JSONObject().apply {
                put("id", impId)
                put("bidfloor", bidfloor)
                put("ext", JSONObject().apply {
                    put("ad_unit_id", adUnitId)
                    put("ad_type", adType)
                    if (cat.isNotBlank()) put("cat", cat)
                    if (keywords.isNotBlank()) put("keywords", keywords)
                    // AI 应用原生位（ai_result / ai_inline / ai_hint / ai_followup / ai_task / ai_reward）
                    // 的阶段判定在服务端做，判据是端侧信号。键名必须叫 ai_signals：
                    // 服务端 bid_kernel.js 读的就是 imp.ext.ai_signals，与 Web SDK（pub_sdk.js）同一口径。
                    // 只放数值/枚举（见下方字段表），绝不能带对话原文——服务端 ai_interaction.hygiene()
                    // 检测到 content/text/prompt 等字段会【整包拒绝】本次信号（红线）。
                    if (aiSignals != null && aiSignals.length() > 0) put("ai_signals", aiSignals)
                })
            }))
            put("ext", JSONObject().apply {
                put("app_key", c.appKey)
                put("ccpa_opt_out", if (consent.ccpaOptOut) 1 else 0)
                put("test", c.testMode)
                put("consent", consent.consentString)
            })
        }
    }
}
