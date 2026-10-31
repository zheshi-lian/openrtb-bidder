// AppLink Unity Ads SDK · version 0.9.0（版本真源：仓库 sdk_version.js PLATFORM_VERSIONS.unity；升级时两处同步）
// AppLinkAds.cs —— Unity 接入参考实现（Unity 2020.3+ / .NET Standard 2.0）
//
// 定位：与 Android(Kotlin) / iOS(Swift) SDK 同 semantics，只是宿主换成 Unity：
//   ① 向平台 SSP 端点 POST 一份 OpenRTB 2.6 简化请求（/ssp/bid）
//   ② 拿到 adm 后按形态渲染：banner/interstitial/splash 用 Unity 内置 WebView 或直接开系统浏览器；
//      rewarded 返回 VAST 4.0，交给媒体自己的视频播放器播放
//   ③ 曝光 / 点击 / 激励完播分别回调 /ssp/imp、/ssp/click、/s2s/reward（激励务必走服务端 S2S 裁决）
//
// 为什么激励必须服务端裁决：客户端"我看完了"是不可信证据，可被改包伪造。
// 正确链路：客户端上报观看证据 → 你的游戏服务端 HMAC 签名 → POST /s2s/reward，由平台裁决是否发奖。
//
// 用法：
//   var ad = new GameObject("AppLinkAds").AddComponent<AppLinkAds>();
//   ad.Configure(publisherDomain: "your.domain.com", adUnitId: "au_xxx");
//   yield return ad.Load("banner");
//   ad.ShowHtml(ad.LastAdm);   // 或用你自己的 WebView 组件渲染 ad.LastAdm

using System;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using UnityEngine;
using UnityEngine.Networking;

namespace AppLink.Ads
{
    [Serializable]
    public class BidRequest
    {
        public string id;
        public int at = 2;
        public string[] cur = { "CNY" };
        public Imp[] imp;
        public Site site;
        public App app;
        public Device device;
        public User user;
    }

    [Serializable]
    public class Imp
    {
        public string id = "imp1";
        public float bidfloor = 1;      // 注意：本平台单位是「元/千次」不是 micros（对接时最易踩的坑）
        public Ext ext = new Ext();
    }

    [Serializable]
    public class Ext
    {
        public string ad_unit_id;
        public string ad_type = "banner";
        public string cat = "";
        public string device_fp = "";
        // AI 原生位（ai_result / ai_inline / ai_hint / ai_followup / ai_task / ai_reward）的端侧信号。
        // 阶段判定在服务端做，判据就是这 9 个值：不传 = 服务端不知道阶段 = 退到默认形态，效果打折。
        // 键名必须叫 ai_signals（服务端读 imp.ext.ai_signals，与 Web SDK 同一口径）。
        // ⚠ 红线：只允许数值与枚举，绝不能带对话原文 / prompt / 生成内容，否则服务端整包拒绝。
        public AiSignals ai_signals = null;
    }

    /// <summary>
    /// AI 应用原生位的端侧交互信号（2026-10-31 新增）。
    /// 字段名与服务端 normalize() 严格一致，不要自造简写（turn / depth 之类不会被识别）。
    /// </summary>
    [Serializable]
    public class AiSignals
    {
        public int session_turn_count = 0;                      // 对话轮次          0–100
        public float task_completion_depth = 0f;                // 任务完成深度      0–1
        public float content_generation_engagement = 0f;        // 生成内容互动强度  0–1
        public int session_duration_sec = 0;                    // 会话时长(秒)      0–7200
        public int retry_count = 0;                             // 重试/追问次数     0–20
        public int tool_invocation_count = 0;                   // 工具调用次数      0–50
        public int generated_units_bucket = 0;                  // 生成内容量分档    0–4
        public float edit_ratio = 0f;                           // 结果编辑比例      0–1
        public string modality = "text";                        // text|image|audio|video|mixed

        /// <summary>便捷构造：任务刚完成（AI 应用的最佳变现窗口 —— 意图最强、打断成本最低）</summary>
        public static AiSignals TaskDone(int turn = 6, float depth = 0.9f, float engagement = 0.7f)
        {
            return new AiSignals { session_turn_count = turn, task_completion_depth = depth, content_generation_engagement = engagement };
        }
        /// <summary>便捷构造：生成中（推荐内容旁的赞助提示 ai_hint，不构成打断）</summary>
        public static AiSignals Generating(int turn = 4, float depth = 0.45f, float engagement = 0.7f)
        {
            return new AiSignals { session_turn_count = turn, task_completion_depth = depth, content_generation_engagement = engagement };
        }
    }

    [Serializable]
    public class Site { public string domain; public string page; }

    [Serializable]
    public class App { public string bundle; public string name; }

    [Serializable]
    public class Device
    {
        public string ua;
        public string os = "android";
        public string osv;
        public int devicetype = 1;   // 1=手机 2=平板
        public int w;
        public int h;
        public Geo geo;
        public DeviceExt ext = new DeviceExt();
    }

    [Serializable]
    public class Geo { public string country = "CN"; }

    [Serializable]
    public class DeviceExt { public string fp = ""; }

    [Serializable]
    public class User { public string id = ""; }

    [Serializable]
    public class BidResponse
    {
        public string id;
        public string cur;
        public SeatBid[] seatbid;
    }

    [Serializable]
    public class SeatBid
    {
        public string seat;
        public Bid[] bid;
    }

    [Serializable]
    public class Bid
    {
        public string impid;
        public float price;      // micros
        public string adm;
        public string crid;
        public string nurl;      // 标准胜出通知（渲染后回调，媒体侧即可自证成交）
        public string burl;
        public string lurl;
        public BidExt ext;
    }

    [Serializable]
    public class BidExt
    {
        public string ad_format;
        public string adm_type;
        public int freq_cap;
        public int refresh_interval;
        public string size;
    }

    public class AppLinkAds : MonoBehaviour
    {
        public string Endpoint = "https://dellai.xyz/ssp/bid";
        public string PublisherDomain = "";
        public string AdUnitId = "";
        public int TimeoutMs = 3000;

        [HideInInspector] public string LastAdm = "";
        [HideInInspector] public float LastPriceMicros = 0;
        [HideInInspector] public string LastImpId = "";
        [HideInInspector] public string LastNurl = "";

        // device_fp：同一设备稳定标识；无 IDFA 授权时用 SystemInfo.deviceUniqueIdentifier 的哈希（不上传原始值）
        private string _fp;

        public void Configure(string publisherDomain, string adUnitId, string endpoint = null)
        {
            PublisherDomain = publisherDomain;
            AdUnitId = adUnitId;
            if (!string.IsNullOrEmpty(endpoint)) Endpoint = endpoint;
            _fp = Sha256(SystemInfo.deviceUniqueIdentifier).Substring(0, 32);
        }

        /// <summary>请求一次广告。回调参数：adm（空串表示无填充）、priceMicros。</summary>
        /// <param name="aiSignals">AI 原生位（ai_*）的端侧信号；普通形态传 null 即可。
        /// 阶段判定在服务端做，判据就是这 9 个值——不传 = 退到默认形态，效果打折。</param>
        public IEnumerator Load(string format, Action<string, float> onDone = null, AiSignals aiSignals = null)
        {
            var body = BuildRequest(format, aiSignals);
            var json = JsonUtility.ToJson(body);
            using (var req = new UnityWebRequest(Endpoint, "POST"))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                req.uploadHandler = new UploadHandlerRaw(bytes);
                req.downloadHandler = new DownloadHandlerBuffer();
                req.SetRequestHeader("Content-Type", "application/json");
                req.timeout = Mathf.Max(1, Mathf.RoundToInt(TimeoutMs / 1000f));
                yield return req.SendWebRequest();

                if (req.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning("[AppLinkAds] bid failed: " + req.error);
                    LastAdm = "";
                    onDone?.Invoke("", 0);
                    yield break;
                }
                var resp = JsonUtility.FromJson<BidResponse>(req.downloadHandler.text);
                if (resp == null || resp.seatbid == null || resp.seatbid.Length == 0 ||
                    resp.seatbid[0].bid == null || resp.seatbid[0].bid.Length == 0)
                {
                    LastAdm = "";
                    onDone?.Invoke("", 0);
                    yield break;
                }
                var b = resp.seatbid[0].bid[0];
                LastAdm = b.adm ?? "";
                LastPriceMicros = b.price;
                LastImpId = b.impid;
                LastNurl = b.nurl ?? "";
                onDone?.Invoke(LastAdm, LastPriceMicros);
            }
        }

        /// <summary>渲染成功后上报曝光（nurl 与 /ssp/imp 二选一即可，nurl 为标准做法）。</summary>
        public void ReportImpression()
        {
            if (!string.IsNullOrEmpty(LastNurl))
            {
                StartCoroutine(Get(LastNurl.Replace("${AUCTION_PRICE}", (LastPriceMicros / 1000f).ToString("F6"))
                                          .Replace("${AUCTION_TIME}", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString())));
                return;
            }
            StartCoroutine(Get($"{Endpoint.Replace("/ssp/bid", "/ssp/imp")}?imp={LastImpId}&price={LastPriceMicros}&pub={PublisherDomain}"));
        }

        public void ReportClick()
        {
            StartCoroutine(Get($"{Endpoint.Replace("/ssp/bid", "/ssp/click")}?imp={LastImpId}&cid=0&pub={PublisherDomain}"));
        }

        /// <summary>
        /// 激励视频：不要把发权交给客户端。把 (impId, watchedMs, durationMs) 交给你的游戏服务端，
        /// 由服务端 HMAC 签名后 POST /s2s/reward，平台裁决 granted 后才发奖。
        /// </summary>
        public void UploadRewardEvidence(string impId, long watchedMs, long durationMs, Action<bool> onServerDecision)
        {
            // TODO: 换成你自己的游戏服务端地址；服务端实现见 sdk/media-server/appServer.js
            Debug.Log($"[AppLinkAds] 请由服务端签名上报 /s2s/reward impId={impId} watched={watchedMs} duration={durationMs}");
            onServerDecision?.Invoke(false);
        }

        private IEnumerator Get(string url)
        {
            using (var r = UnityWebRequest.Get(url)) { r.timeout = 3; yield return r.SendWebRequest(); }
        }

        private BidRequest BuildRequest(string format, AiSignals aiSignals = null)
        {
            var imp = new Imp { ext = { ad_unit_id = AdUnitId, ad_type = format, device_fp = _fp, ai_signals = aiSignals } };
            return new BidRequest
            {
                id = Guid.NewGuid().ToString(),
                imp = new[] { imp },
                site = new Site { domain = PublisherDomain, page = "https://" + PublisherDomain + "/" },
                app = new App { bundle = Application.identifier, name = Application.productName },
                device = new Device
                {
                    ua = "Unity/" + Application.unityVersion,
                    os = Application.platform == RuntimePlatform.IPhonePlayer ? "iOS" : "Android",
                    osv = SystemInfo.operatingSystem,
                    w = Screen.width, h = Screen.height,
                    geo = new Geo(),
                    ext = new DeviceExt { fp = _fp },
                },
                user = new User { id = "" },
            };
        }

        private static string Sha256(string s)
        {
            var sb = new StringBuilder();
            foreach (var b in System.Security.Cryptography.SHA256.Create().ComputeHash(Encoding.UTF8.GetBytes(s ?? "")))
                sb.Append(b.ToString("x2"));
            return sb.ToString();
        }
    }
}
