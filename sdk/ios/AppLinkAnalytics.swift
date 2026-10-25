import Foundation
import UIKit
import CryptoKit

/// AppLinkAnalytics —— iOS 设备指纹与行为事件采集（对标 MAX 的端侧数据能力）
///
/// 职责（与 RewardedAdSdk 同库，互相独立）：
///   1. 设备指纹：identifierForVendor + 机型/系统/屏幕/语言 → SHA-256 哈希（客户端先脱敏，
///      平台侧再加盐 HMAC 落库）。绝不读取 IDFA/IDFV 之外的任何标识，且 IDFA 完全不碰；
///   2. 行为事件：session_start / level_up / purchase … 批量聚合 → POST /api/sdk/collect；
///   3. SDK 情报：NSClassFromString 探测本 App 集成了哪些广告/归因 SDK（Appluck 式 namespace），
///      可并入竞价请求 app.ext.sdk_fingerprint。
///
/// 【鉴权】X-Api-Key 用媒体后台 api_key。⚠ 如果该 key 在你平台还挂着收款等敏感能力，
///   请让 App 服务端代理上报（base 换成你的代理地址，由代理补 X-Api-Key 转发）。
///
/// 【隐私】consent=false 时本地剥 props、指纹降级 coarse；服务端 privacy_mode 再兜底。
///
/// 用法：
///   AppLinkAnalytics.configure(base: "https://dellai.xyz", siteDomain: "example.com", apiKey: "pub_…")
///   AppLinkAnalytics.track("level_up", ["level": 12])
///   AppLinkAnalytics.flush()
public final class AppLinkAnalytics {

    public static let shared = AppLinkAnalytics()
    private init() {}

    // ── 配置 ──
    private var base = "https://dellai.xyz"
    private var siteDomain = ""
    private var apiKey = ""
    private var personalize = true
    private var enabled = true

    // ── 队列 ──
    private let lock = NSLock()
    private var queue: [[String: Any]] = []
    private var sessionId = ""
    private var lastActivity = Date.distantPast
    private let maxQueue = 500
    private let maxBatch = 50
    private let flushInterval: TimeInterval = 30
    private let sessionGap: TimeInterval = 30 * 60
    private var timer: Timer?
    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 8
        c.timeoutIntervalForResource = 12
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    /// 配置 & 启动（在 App 启动时调用一次）
    public func configure(base: String, siteDomain: String, apiKey: String,
                          personalize: Bool = true, enabled: Bool = true) {
        if !base.isEmpty { self.base = base.hasSuffix("/") ? String(base.dropLast()) : base }
        self.siteDomain = siteDomain
        self.apiKey = apiKey
        self.personalize = personalize
        self.enabled = enabled
        _ = ensureSession()
        startTimer()
    }

    /// 隐私闸门（CCPA / COPPA 变化时调用）
    public func setPersonalization(_ allowed: Bool) { personalize = allowed }

    // ── 会话 ──
    @discardableResult
    public func newSession() -> String {
        lock.lock(); defer { lock.unlock() }
        sessionId = UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(32).lowercased()
        lastActivity = Date()
        queue.append(eventJson("session_start", ["session": sessionId]))
        trimLocked()
        return sessionId
    }

    // ── 事件 ──
    /// 上报一条行为事件（事件名：字母开头，2~64 位 [a-z0-9_\-.:]）
    public func track(_ event: String, _ props: [String: Any] = [:]) {
        guard enabled else { return }
        let name = event.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard name.range(of: "^[a-z][a-z0-9_\\-.:]{1,63}$", options: .regularExpression) != nil else { return }
        var shouldFlush = false
        lock.lock()
        _ = ensureSessionLocked()
        queue.append(eventJson(name, personalize ? props : [:]))
        lastActivity = Date()
        shouldFlush = queue.count >= maxBatch
        trimLocked()
        lock.unlock()
        if shouldFlush { flush() }
    }

    /// 广告场景便利方法
    public func trackImpression(impId: String, cid: String = "") {
        track("ad_impression", cid.isEmpty ? ["imp_id": impId] : ["imp_id": impId, "cid": cid])
    }
    public func trackClick(impId: String) { track("ad_click", ["imp_id": impId]) }
    public func trackPurchase(value: Double, currency: String = "CNY", sku: String? = nil) {
        var p: [String: Any] = ["value": value, "currency": currency]
        if let s = sku { p["sku"] = s }
        track("purchase", p)
    }
    public func trackLevelUp(_ level: Int) { track("level_up", ["level": level]) }

    /// 立即上报（completion 在主队列回调是否成功）
    public func flush(completion: ((Bool) -> Void)? = nil) {
        guard enabled, !apiKey.isEmpty else { completion?(false); return }
        var batch: [[String: Any]] = []
        var sid = ""
        lock.lock()
        if queue.isEmpty { lock.unlock(); completion?(true); return }
        batch = queue; queue.removeAll(); sid = sessionId
        lock.unlock()
        let payload = buildPayload(events: batch, sid: sid)
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let url = URL(string: base + "/api/sdk/collect") else {
            lock.lock(); queue.insert(contentsOf: batch, at: 0); trimLocked(); lock.unlock()
            completion?(false); return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(apiKey, forHTTPHeaderField: "X-Api-Key")
        req.setValue("AppLinkIOSSDK/1.1.0", forHTTPHeaderField: "User-Agent")
        req.httpBody = data
        session.dataTask(with: req) { [weak self] _, resp, _ in
            let ok = (resp as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false
            if !ok, let self = self {
                self.lock.lock()
                self.queue.insert(contentsOf: batch, at: 0)      // 失败整批放回队首，下周期重试
                self.trimLocked()
                self.lock.unlock()
            }
            DispatchQueue.main.async { completion?(ok) }
        }.resume()
    }

    // ───────── 指纹与情报 ─────────

    /// 稳定设备指纹（sha256 40 hex）。coarse=true 时不含 IDFV（隐私降级）。
    public func fingerprint(coarse: Bool = false) -> String {
        var parts: [String] = []
        if !coarse, let v = UIDevice.current.identifierForVendor?.uuidString { parts.append(v) }
        parts.append(UIDevice.current.model)
        parts.append(UIDevice.current.systemName + UIDevice.current.systemVersion)
        let s = UIScreen.main.bounds
        parts.append("\(Int(s.width))x\(Int(s.height))x\(Int(UIScreen.main.scale * 100))")
        parts.append(Locale.current.identifier)
        parts.append(TimeZone.current.identifier)
        let joined = parts.joined(separator: "|")
        let digest = SHA256.hash(data: Data(joined.utf8))
        return String(digest.map { String(format: "%02x", $0) }.joined().prefix(40))
    }

    /// 竞价请求可用的 device.ext 片段：可并入 RewardedAdSdk 的 device 对象
    public func deviceExt() -> [String: Any] { ["fp": fingerprint(coarse: !personalize)] }

    /// app.ext 片段：SDK namespace 情报
    public func sdkExt() -> [String: Any] {
        let ns = sdkNamespaces()
        return ns.isEmpty ? [:] : ["sdk_fingerprint": ns]
    }

    /// SDK namespace 探测（只做 NSClassFromString 布尔判断，不调用任何方法）
    private let probes: [(String, String)] = [
        ("GADMobileAds", "com.google.ads"),
        ("ALSdk", "com.applovin"),
        ("UnityAds", "com.unity3d.ads"),
        ("FBAdSettings", "com.facebook.ads"),
        ("MTGSDK", "com.mbridge"),
        ("PAGAdManager", "com.bytedance.sdk.openadsdk"),
        ("GDTSDKConfig", "com.qq.e"),
        ("Chartboost", "com.chartboost"),
        ("IronSource", "com.ironsource"),
        ("VungleSDK", "com.vungle"),
        ("Tapjoy", "com.tapjoy"),
        ("TradPlusSDK", "com.tradplus"),
        ("ATAPI", "com.anythink"),
        ("Adjust", "com.adjust.sdk"),
        ("AppsFlyerLib", "com.appsflyer"),
        ("KVATracker", "com.kochava"),
        ("Singular", "com.singular.sdk"),
        ("FirebaseAnalytics", "com.google.firebase.analytics"),
        ("FIRAnalytics", "com.google.firebase.analytics"),
        ("UMCommon", "com.umeng"),
    ]
    public func sdkNamespaces() -> [String] {
        var out: [String] = []
        for (cls, ns) in probes where NSClassFromString(cls) != nil {
            if !out.contains(ns) { out.append(ns) }
        }
        return out
    }

    // ───────── 内部 ─────────

    private func eventJson(_ name: String, _ props: [String: Any]) -> [String: Any] {
        ["event": name, "props": props, "ts": Int(Date().timeIntervalSince1970 * 1000)]
    }

    private func ensureSession() -> String {
        lock.lock(); defer { lock.unlock() }
        return ensureSessionLocked()
    }
    private func ensureSessionLocked() -> String {
        if sessionId.isEmpty || Date().timeIntervalSince(lastActivity) > sessionGap {
            sessionId = UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(32).lowercased()
            queue.append(eventJson("session_start", ["session": sessionId]))
        }
        lastActivity = Date()
        return sessionId
    }
    private func trimLocked() {
        while queue.count > maxQueue { queue.removeFirst() }
    }
    private func startTimer() {
        guard timer == nil else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.timer = Timer.scheduledTimer(withTimeInterval: self.flushInterval, repeats: true) { [weak self] _ in
                self?.flush()
            }
            RunLoop.main.add(self.timer!, forMode: .common)
        }
    }

    private func buildPayload(events: [[String: Any]], sid: String) -> [String: Any] {
        var attrs: [String: Any] = [
            "os": "iOS",
            "osv": UIDevice.current.systemVersion,
            "model": UIDevice.current.model,
            "locale": Locale.current.identifier,
            "tz": TimeZone.current.identifier,
        ]
        if personalize {
            let s = UIScreen.main.bounds
            attrs["screen"] = "\(Int(s.width * UIScreen.main.scale))x\(Int(s.height * UIScreen.main.scale))x\(Int(UIScreen.main.scale * 100))"
            attrs["app_version"] = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? ""
        }
        return [
            "bundle": Bundle.main.bundleIdentifier ?? "",
            "fp": fingerprint(coarse: !personalize),
            "platform": "ios",
            "attrs": attrs,
            "session_id": sid,
            "app_version": (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "",
            "events": events,
            "consent": personalize,
            "source": "ios-sdk/1.1.0",
            "site": siteDomain,
        ]
    }
}
