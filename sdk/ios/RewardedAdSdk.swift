// AppLink iOS Rewarded Ads SDK · version 0.9.0（版本真源：仓库 sdk_version.js PLATFORM_VERSIONS.ios；升级时两处同步）
import Foundation
import AVKit
import UIKit
import WebKit

/// RewardedAdSdk —— 激励视频原生 SDK（iOS 原型）
///
/// 【责任边界｜客户端不可信原则】
///   1. SDK 负责：向 ADX 竞价 → 解析 VAST 4.0 → 播放视频 → 上报 tracking → 把「观看证据」交给 App 服务端
///   2. SDK **绝不自行判定是否发奖**；由 App 服务端 S2S 回调 ADX `/s2s/reward`（HMAC 签名）裁决
///   3. 奖励由 App 服务端下发到用户账户（服务端到服务端，客户端无法伪造）
///
/// 【服务端约定】App 服务端收到观看证据后调用：
///   POST {ADX}/s2s/reward  body: { impid, cid, publisher, watchedMs, durationMs, ts, sig }
///   sig = HMAC_SHA256(api_key, "impid|cid|watchedMs|durationMs|ts")
///
/// 【用法】
///   RewardedAdSdk.shared.load(cfg: cfg, keywords: "休闲游戏,激励视频") { result in
///       switch result {
///       case .success(let ad):
///           RewardedAdSdk.shared.show(from: self, ad: ad) { granted, rewardOrReason in
///               granted ? grantItem(rewardOrReason) : print("拒绝:", rewardOrReason)
///           }
///       case .failure(let e): print(e)
///       }
///   }
public final class RewardedAdSdk {

    public struct Config {
        public let adxBase: String            // 例 "https://dellai.xyz"（留空则默认 https://dellai.xyz）
        public let siteDomain: String         // 须与 ADX 注册的 publisher 域名一致
        public let appServerRewardUrl: String // App 服务端接口：由它做 S2S 签名回调
        // AI 原生位（ai_result / ai_inline / ai_hint / ai_followup / ai_task / ai_reward）的端侧信号。
        // 普通 rewarded 不用传；见 AiSignals 的字段说明与红线（禁止带对话原文）。
        public let aiSignals: AiSignals?
        public init(adxBase: String, siteDomain: String, appServerRewardUrl: String, aiSignals: AiSignals? = nil) {
            self.adxBase = adxBase; self.siteDomain = siteDomain; self.appServerRewardUrl = appServerRewardUrl
            self.aiSignals = aiSignals
        }
    }

    /// AI 应用原生位的端侧交互信号（2026-10-31 新增）。
    ///
    /// ai_* 形态按"用户此刻处在任务哪个阶段"下发，阶段判定在服务端做，判据就是这 9 个值。
    /// 不传 = 服务端不知道阶段 = 只能退到默认形态，效果打折。
    /// ⚠ 红线：只允许数值与枚举，绝不能带对话原文 / prompt / 生成内容；
    ///   服务端发现 content / text / prompt / transcript 等键会【整包拒绝】本次信号。
    public struct AiSignals {
        public var sessionTurnCount: Int = 0                  // 对话轮次          0–100
        public var taskCompletionDepth: Double = 0            // 任务完成深度      0–1
        public var contentGenerationEngagement: Double = 0    // 生成内容互动强度  0–1
        public var sessionDurationSec: Int = 0                // 会话时长(秒)      0–7200
        public var retryCount: Int = 0                        // 重试/追问次数     0–20
        public var toolInvocationCount: Int = 0               // 工具调用次数      0–50
        public var generatedUnitsBucket: Int = 0              // 生成内容量分档    0–4
        public var editRatio: Double = 0                      // 结果编辑比例      0–1
        public var modality: String = "text"                  // text|image|audio|video|mixed
        public init() {}

        /// 字段名与服务端 normalize() 严格一致，不要自造简写
        public func toDict() -> [String: Any] {
            return [
                "session_turn_count": sessionTurnCount,
                "task_completion_depth": taskCompletionDepth,
                "content_generation_engagement": contentGenerationEngagement,
                "session_duration_sec": sessionDurationSec,
                "retry_count": retryCount,
                "tool_invocation_count": toolInvocationCount,
                "generated_units_bucket": generatedUnitsBucket,
                "edit_ratio": editRatio,
                "modality": modality
            ]
        }
    }

    public struct Ad {
        public let impid: String
        public let cid: String
        public let priceMicros: Int64
        public let mediaUrl: URL?               // 仅视频形态(rewarded)有
        public let duration: String
        public let tracking: [String: String]   // impression/start/firstQuartile/midpoint/thirdQuartile/complete
        public let appServerRewardUrl: String
        public let format: String               // rewarded/interstitial/splash/native/icon/push/banner
        public let admType: String              // vast4/html/native_json/push
        public let rawAdm: String
        public let nativeJson: String?          // admType=native_json 时的结构化字段
        public let pushJson: String?            // admType=push 时的推送内容
    }

    public static let shared = RewardedAdSdk()
    private init() {}

    // ---------- 竞价：向 ADX 请求激励视频（OpenRTB） ----------
    public func load(cfg: Config, keywords: String, completion: @escaping (Result<Ad, Error>) -> Void) {
        let base = cfg.adxBase.isEmpty ? "https://dellai.xyz" : cfg.adxBase
        let impid = "rw_ios_\(Int(Date().timeIntervalSince1970 * 1000))"
        // imp.ext.ai_signals：AI 原生位阶段判定的唯一判据（键名与 Web SDK 一致，服务端读 imp.ext.ai_signals）
        var impExt: [String: Any] = ["cat": "gaming", "ad_type": "rewarded"]
        if let s = cfg.aiSignals { impExt["ai_signals"] = s.toDict() }
        let body: [String: Any] = [
            "id": impid,
            "site": ["domain": cfg.siteDomain, "keywords": keywords],
            "imp": [["id": impid, "bidfloor": 2.0, "ext": impExt]],
            // device.ext.fp：设备指纹（AppLinkAnalytics 客户端已哈希），服务端设备级风控/频控用
            "device": ["geo": ["country": "CN"], "ext": AppLinkAnalytics.shared.deviceExt()]
        ]
        guard let url = URL(string: base + "/ssp/bid"),
              let data = try? JSONSerialization.data(withJSONObject: body) else {
            completion(.failure(NSError(domain: "sdk", code: -1, userInfo: [NSLocalizedDescriptionKey: "bad request"])))
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        URLSession.shared.dataTask(with: req) { d, _, err in
            if let err = err { return completion(.failure(err)) }
            guard let d = d,
                  let json = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let seat = (json["seatbid"] as? [[String: Any]])?.first,
                  let bid = (seat["bid"] as? [[String: Any]])?.first,
                  let adm = bid["adm"] as? String else {
                return completion(.failure(NSError(domain: "sdk", code: -2, userInfo: [NSLocalizedDescriptionKey: "NO_FILL"])))
            }
            let ext = bid["ext"] as? [String: Any]
            let fmt = (ext?["ad_format"] as? String) ?? "rewarded"
            let admType = (ext?["adm_type"] as? String) ?? "vast4"
            let vast = VastParser.parse(adm)
            if fmt == "rewarded" && (vast == nil || URL(string: vast!.mediaUrl) == nil) {
                return completion(.failure(NSError(domain: "sdk", code: -3, userInfo: [NSLocalizedDescriptionKey: "BAD_VAST"])))
            }
            let ad = Ad(
                impid: impid,
                cid: (ext?["cid"] as? String) ?? "",
                priceMicros: (bid["price"] as? NSNumber)?.int64Value ?? 0,
                mediaUrl: vast.flatMap { URL(string: $0.mediaUrl) },
                duration: vast?.duration ?? "",
                tracking: vast?.tracking ?? [:],
                appServerRewardUrl: cfg.appServerRewardUrl,
                format: fmt,
                admType: admType,
                rawAdm: adm,
                nativeJson: admType == "native_json" ? adm : nil,
                pushJson: (ext?["push"] as? [String: Any])
                    .flatMap { try? JSONSerialization.data(withJSONObject: $0) }
                    .flatMap { String(data: $0, encoding: .utf8) }
            )
            completion(.success(ad))
        }.resume()
    }

    // ---------- 播放：渲染 VAST 素材并按进度上报 tracking ----------
    public func show(from vc: UIViewController, ad: Ad, cb: @escaping (_ granted: Bool, _ rewardOrReason: String) -> Void) {
        var fired = Set<String>()
        func track(_ ev: String) {
            if fired.contains(ev) { return }
            guard let u = ad.tracking[ev], let url = URL(string: u) else { return }
            fired.insert(ev)
            URLSession.shared.dataTask(with: url).resume()
        }
        track("impression")

        guard let mediaUrl = ad.mediaUrl else { cb(false, "NO_MEDIA"); return }
        let player = AVPlayer(url: mediaUrl)
        let pvc = AVPlayerViewController()
        pvc.player = player
        vc.present(pvc, animated: true) {
            player.play()
            track("start")
        }

        // 播放进度 → 四分位上报
        let obs = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { t in
            guard let dur = player.currentItem?.duration.seconds, dur > 0 else { return }
            let r = t.seconds / dur
            if r >= 0.25 { track("firstQuartile") }
            if r >= 0.50 { track("midpoint") }
            if r >= 0.75 { track("thirdQuartile") }
        }

        // 完播 → 不自己发奖，交 App 服务端裁决
        NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime,
                                               object: player.currentItem, queue: .main) { _ in
            track("complete")
            player.removeTimeObserver(obs)
            let total = player.currentItem?.duration.seconds ?? 0
            pvc.dismiss(animated: true) {
                self.reportToAppServer(ad: ad, watchedMs: Int(total * 1000), durationMs: Int(total * 1000), cb: cb)
            }
        }
    }

    // ---------- 结算：上报观看证据给 App 服务端（真正的裁决在服务端） ----------
    private func reportToAppServer(ad: Ad, watchedMs: Int, durationMs: Int,
                                   cb: @escaping (_ granted: Bool, _ rewardOrReason: String) -> Void) {
        let body: [String: Any] = ["impid": ad.impid, "cid": ad.cid,
                                   "watchedMs": watchedMs, "durationMs": durationMs]
        guard let url = URL(string: ad.appServerRewardUrl),
              let data = try? JSONSerialization.data(withJSONObject: body) else {
            cb(false, "BAD_CONFIG"); return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        URLSession.shared.dataTask(with: req) { d, _, err in
            if let err = err { return cb(false, err.localizedDescription) }
            guard let d = d, let json = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else {
                return cb(false, "BAD_RESPONSE")
            }
            let ok = (json["ok"] as? Bool) ?? false
            cb(ok, ok ? ((json["reward"] as? String) ?? "") : ((json["reason"] as? String) ?? "SERVER_DENIED"))
        }.resume()
    }

    // ---------- 多形态分发：按 ADX 返回的 format 选择渲染方式 ----------
    /// rewarded 用 AVPlayer；HTML 类（插屏/开屏/icon/banner）用 WKWebView；native/push 不由此渲染
    public func showAny(from vc: UIViewController, webView: WKWebView, ad: Ad,
                        cb: @escaping (_ granted: Bool, _ rewardOrReason: String) -> Void) {
        switch ad.format {
        case "rewarded":
            show(from: vc, ad: ad, cb: cb)
        case "native":
            cb(false, "NATIVE_RENDER_BY_APP")      // 用 ad.nativeJson 自行渲染，样式由 App 决定
        case "push":
            cb(false, "PUSH_DELIVERED_BY_SERVER")  // 由媒体推送系统下发，不经 SDK 渲染
        default:
            webView.loadHTMLString(ad.rawAdm, baseURL: nil)  // interstitial / splash / icon / banner
        }
    }
}

// ---------- VAST 4.0 解析 ----------
private final class VastParser: NSObject, XMLParserDelegate {
    var mediaUrl = "", duration = ""
    var tracking: [String: String] = [:]
    private var curEvent: String?, curTag = "", buf = ""

    static func parse(_ xml: String) -> (mediaUrl: String, duration: String, tracking: [String: String])? {
        let p = VastParser()
        let parser = XMLParser(data: Data(xml.utf8))
        parser.delegate = p
        guard parser.parse(), !p.mediaUrl.isEmpty else { return nil }
        return (p.mediaUrl, p.duration, p.tracking)
    }

    func parser(_ parser: XMLParser, didStartElement elementName: String,
                namespaceURI: String?, qualifiedName qName: String?, attributes: [String: String] = [:]) {
        curTag = elementName; buf = ""
        if elementName == "Tracking" { curEvent = attributes["event"] }
    }
    func parser(_ parser: XMLParser, foundCharacters string: String) { buf += string }
    func parser(_ parser: XMLParser, didEndElement elementName: String,
                namespaceURI: String?, qualifiedName qName: String?) {
        let t = buf.trimmingCharacters(in: .whitespacesAndNewlines)
        switch elementName {
        case "MediaFile":  mediaUrl = t
        case "Duration":   duration = t
        case "Impression": tracking["impression"] = t
        case "Tracking":   if let e = curEvent { tracking[e] = t }
        default: break
        }
        buf = ""; curEvent = nil
    }
}
