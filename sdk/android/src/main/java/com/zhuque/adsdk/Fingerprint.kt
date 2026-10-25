package com.zhuque.adsdk

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.Locale
import java.util.TimeZone

/**
 * Fingerprint —— 设备指纹与端侧环境采集（对标 MAX 类 SDK 的设备信息层）。
 *
 * 采集纪律（这是合规红线，不是可选风格）：
 *   · 不申请任何敏感权限：不读 IMEI / 序列号 / MAC / 厂商广告 ID（那需要额外权限与用户授权）；
 *   · 指纹在【客户端先哈希】再上报（sha256 → 40 hex），平台上再二次加盐 HMAC 落库 —— 原始值不出设备；
 *   · 个性化关闭（CCPA opt-out）时降级为 coarse 指纹（不含 ANDROID_ID），只服务反作弊与频控；
 *   · COPPA（isChild）：调用方不应调用 full 指纹（AdSdk 已按 consent 自动降级）。
 *
 * 用途：
 *   · AdSdk.buildBidRequest → device.ext.fp（服务端设备级风控 / 频控 / 跨会话识别）；
 *   · app.ext.sdk_fingerprint → 该 App 装了哪些广告 SDK（Appluck 式 namespace 情报）；
 *   · EventTracker.attrs() → /api/sdk/collect 的环境明细。
 */
object Fingerprint {

    /** 客户端哈希（不引入 PII：输出不可逆，平台侧仍会二次加盐） */
    private fun sha256(s: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        val out = md.digest(s.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder()
        for (b in out) sb.append(String.format("%02x", b))
        return sb.toString()
    }

    private fun screen(ctx: Context): String {
        return try {
            val dm = ctx.resources.displayMetrics
            "${dm.widthPixels}x${dm.heightPixels}x${dm.densityDpi}"
        } catch (e: Exception) { "" }
    }

    @Suppress("DEPRECATION")
    private fun androidId(ctx: Context): String = try {
        Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ANDROID_ID) ?: ""
    } catch (e: Exception) { "" }

    /**
     * 稳定设备指纹（40 hex）。
     * @param full true=含 ANDROID_ID（个性化开启时）；false=coarse（仅机型/系统/屏幕，重装不变、跨用户不唯一）
     */
    fun rawId(ctx: Context, full: Boolean = true): String {
        val parts = mutableListOf<String>()
        if (full) parts += androidId(ctx)
        parts += Build.MANUFACTURER
        parts += Build.MODEL
        parts += Build.DEVICE
        parts += "android" + Build.VERSION.SDK_INT
        parts += screen(ctx)
        return sha256(parts.joinToString("|")).substring(0, 40)
    }

    /** /api/sdk/collect 的 attrs：环境明细（隐私模式下服务端会整包丢弃，本地也就不采集了） */
    fun attrs(ctx: Context, privacy: Boolean): JSONObject {
        val o = JSONObject()
        o.put("os", "Android")
        o.put("osv", Build.VERSION.RELEASE ?: "")
        o.put("make", Build.MANUFACTURER ?: "")
        o.put("model", Build.MODEL ?: "")
        o.put("locale", Locale.getDefault().toString())
        o.put("tz", TimeZone.getDefault().id ?: "")
        if (!privacy) {
            o.put("screen", screen(ctx))
            o.put("sdk_int", Build.VERSION.SDK_INT)
            o.put("device", Build.DEVICE ?: "")
            try {
                val pi = ctx.packageManager.getPackageInfo(ctx.packageName, 0)
                o.put("app_version", pi.versionName ?: "")
                o.put("app_build", if (Build.VERSION.SDK_INT >= 28) pi.longVersionCode else pi.versionCode.toLong())
            } catch (e: Exception) { }
        }
        return o
    }

    /**
     * SDK namespace 扫描（L1 情报）：用 Class.forName 探测常见广告 SDK 的入口类 ——
     * 只做"装了没有"的布尔判断，不反射任何方法、不读数据。
     * 相比扫描 ActivityThread 已加载类清单（Appluck 式），Class.forName 更轻更稳（O(名单) 次查找，无隐私面）。
     * 结果由 buildBidRequest 放进 app.ext.sdk_fingerprint，服务端 sdk_intel 模块归一化落库。
     */
    private val SDK_PROBES = listOf(
        "com.google.android.gms.ads.MobileAds" to "com.google.android.gms.ads",
        "com.google.android.ump.ConsentInformation" to "com.google.android.ump",
        "com.applovin.sdk.AppLovinSdk" to "com.applovin",
        "com.unity3d.ads.UnityAds" to "com.unity3d.ads",
        "com.facebook.ads.AudienceNetworkAds" to "com.facebook.ads",
        "com.mbridge.msdk.out.MBridgeSDK" to "com.mbridge",
        "com.bytedance.sdk.openadsdk.TTAdSdk" to "com.bytedance.sdk.openadsdk",
        "com.qq.e.comm.managers.GDTADManager" to "com.qq.e",
        "com.baidu.mobads.sdk.api.BDAdConfig" to "com.baidu.mobads",
        "com.inmobi.sdk.InMobiSdk" to "com.inmobi",
        "com.vungle.warren.Vungle" to "com.vungle",
        "com.ironsource.mediationsdk.IronSource" to "com.ironsource",
        "com.chartboost.sdk.Chartboost" to "com.chartboost",
        "com.tapjoy.Tapjoy" to "com.tapjoy",
        "com.adcolony.sdk.AdColony" to "com.adcolony",
        "com.smaato.sdk.core.SmaatoSdk" to "com.smaato",
        "com.amazon.device.ads.AdRegistration" to "com.amazon.device.ads",
        "com.yandex.mobile.ads.common.MobileAds" to "com.yandex.mobile.ads",
        "com.anythink.core.api.ATSDK" to "com.anythink",
        "com.tradplus.ads.open.TradPlusSdk" to "com.tradplus",
        // 归因 / 分析（同样只探测入口类）
        "com.adjust.sdk.Adjust" to "com.adjust.sdk",
        "com.appsflyer.AppsFlyerLib" to "com.appsflyer",
        "com.kochava.base.Tracker" to "com.kochava",
        "com.singular.sdk.Singular" to "com.singular.sdk",
        "com.google.firebase.analytics.FirebaseAnalytics" to "com.google.firebase.analytics",
        "com.umeng.commonsdk.UMConfigure" to "com.umeng",
    )

    fun sdkNamespaces(): JSONArray {
        val out = JSONArray()
        for ((cls, ns) in SDK_PROBES) {
            try {
                Class.forName(cls, false, Fingerprint::class.java.classLoader)
                out.put(ns)
            } catch (e: Throwable) { /* 未集成 → 正常 */ }
        }
        return out
    }

    /** 应用基础信息（供聚合上报使用，不含 PII） */
    fun appInfo(ctx: Context): JSONObject {
        val o = JSONObject()
        o.put("bundle", ctx.packageName)
        try {
            val pm: PackageManager = ctx.packageManager
            val pi = pm.getPackageInfo(ctx.packageName, 0)
            o.put("version", pi.versionName ?: "")
            val ai = pi.applicationInfo
            o.put("label", ai?.loadLabel(pm)?.toString() ?: "")
            o.put("system_app", if (ai != null && (ai.flags and android.content.pm.ApplicationInfo.FLAG_SYSTEM) != 0) 1 else 0)
        } catch (e: Exception) { }
        return o
    }
}
