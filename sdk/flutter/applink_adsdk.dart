// AppLink Flutter Ads SDK · version 0.9.0（版本真源：仓库 sdk_version.js PLATFORM_VERSIONS.flutter；升级时两处同步）
// applink_adsdk.dart —— Flutter 接入参考实现（Dart 3 / Flutter 3.x，仅依赖 http）
//
// 与原生 SDK 同语义：POST /ssp/bid（OpenRTB 2.6 简化）→ 取 adm 渲染 → 曝光/点击上报 →
// 激励视频的"发奖"必须由你的服务端走 /s2s/reward 裁决（客户端不可信）。
//
// 用法：
//   final ads = AppLinkAds(publisher: 'your.domain.com', adUnitId: 'au_xxx');
//   final bid = await ads.load('banner');
//   if (bid != null) { /* 用 webview_flutter 渲染 bid.adm */ await ads.impression(); }

import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;
import 'package:http/http.dart' as http;

class AppLinkBid {
  final String impId;
  final String adm;
  final double priceMicros;
  final String format;
  final String admType;
  final String? nurl;
  final int freqCap;
  final int refreshInterval;
  final String size;

  AppLinkBid({
    required this.impId,
    required this.adm,
    required this.priceMicros,
    required this.format,
    required this.admType,
    this.nurl,
    this.freqCap = 0,
    this.refreshInterval = 0,
    this.size = '',
  });

  /// 单次曝光的实际成交价（元）
  double get priceCny => priceMicros / 1000000.0;
}

/// AI 应用原生位的端侧交互信号（2026-10-31 新增）。
///
/// ai_* 形态按"用户此刻处在任务哪个阶段"下发，阶段判定在服务端做，判据就是这 9 个值。
/// ⚠ 红线：只允许数值与枚举，绝不能带对话原文 / prompt / 生成内容——
///   服务端发现 content / text / prompt / transcript 等键会【整包拒绝】本次信号。
/// 字段名与服务端 normalize() 严格一致，不要自造简写（turn / depth 之类不会被识别）。
class AppLinkAiSignals {
  int sessionTurnCount = 0;               // 对话轮次          0–100
  double taskCompletionDepth = 0;         // 任务完成深度      0–1
  double contentGenerationEngagement = 0; // 生成内容互动强度  0–1
  int sessionDurationSec = 0;             // 会话时长(秒)      0–7200
  int retryCount = 0;                     // 重试/追问次数     0–20
  int toolInvocationCount = 0;            // 工具调用次数      0–50
  int generatedUnitsBucket = 0;           // 生成内容量分档    0–4
  double editRatio = 0;                   // 结果编辑比例      0–1
  String modality = 'text';               // text|image|audio|video|mixed

  AppLinkAiSignals({
    this.sessionTurnCount = 0,
    this.taskCompletionDepth = 0,
    this.contentGenerationEngagement = 0,
    this.sessionDurationSec = 0,
    this.retryCount = 0,
    this.toolInvocationCount = 0,
    this.generatedUnitsBucket = 0,
    this.editRatio = 0,
    this.modality = 'text',
  });

  Map<String, Object?> toMap() => {
        'session_turn_count': sessionTurnCount,
        'task_completion_depth': taskCompletionDepth,
        'content_generation_engagement': contentGenerationEngagement,
        'session_duration_sec': sessionDurationSec,
        'retry_count': retryCount,
        'tool_invocation_count': toolInvocationCount,
        'generated_units_bucket': generatedUnitsBucket,
        'edit_ratio': editRatio,
        'modality': modality,
      };
}

class AppLinkAds {
  final String publisher;
  final String adUnitId;
  final String endpoint;
  final Duration timeout;
  final String country;

  AppLinkAds({
    required this.publisher,
    required this.adUnitId,
    this.endpoint = 'https://dellai.xyz/ssp/bid',
    this.timeout = const Duration(seconds: 3),
    this.country = 'CN',
  });

  AppLinkBid? _last;
  String? _cachedFp;

  String _fp() {
    // 稳定设备指纹：不要上传 IDFA/GAID 原始值，传哈希即可。
    // 注意：进程内缓存的指纹保持稳定（每次随机会让服务端频控/风控失效）；
    // 接入方有 device_info_plus 等插件时，可把更稳定的设备特征拼进来再哈希。
    _cachedFp ??= _hash('${Platform.operatingSystem}|${Platform.operatingSystemVersion}|'
        '${DateTime.now().millisecondsSinceEpoch.toRadixString(36)}');
    return _cachedFp!;
  }

  static String _hash(String s) {
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (final c in s.codeUnits) {
      h1 = ((h1 ^ c) * 0x01000193) & 0xFFFFFFFF;
      h2 = ((h2 + c) * 0x85ebca6b) & 0xFFFFFFFF;
    }
    return 'fp' + h1.toRadixString(16).padLeft(8, '0') + h2.toRadixString(16).padLeft(8, '0');
  }

  /// 请求广告。返回 null 表示无填充（nbr=3 表示被品牌安全/反作弊/预算拦截）。
  ///
  /// [aiSignals]：AI 原生位（ai_result / ai_inline / ai_hint / ai_followup / ai_task /
  /// ai_reward）的端侧交互信号。阶段判定在服务端做，判据就是这 9 个值——
  /// 不传 = 服务端不知道用户此刻在任务的哪个阶段 = 只能退到默认形态，效果打折。
  Future<AppLinkBid?> load(String format,
      {String cat = '', double floorCny = 1, Map<String, Object?>? aiSignals}) async {
    final fp = _fp();
    // imp.ext.ai_signals：键名与 Web SDK（pub_sdk.js）一致，服务端读的就是这个
    final impExt = <String, Object?>{
      'ad_unit_id': adUnitId,
      'ad_type': format,
      'cat': cat,
      'device_fp': fp,
    };
    if (aiSignals != null && aiSignals.isNotEmpty) impExt['ai_signals'] = aiSignals;
    final body = {
      'id': 'flutter-${DateTime.now().millisecondsSinceEpoch}',
      'at': 2,
      'cur': ['CNY'],
      'imp': [
        {
          'id': 'imp1',
          // 注意：本平台 bidfloor 单位是「元/千次」，不是 micros（对接最易踩的坑）
          'bidfloor': floorCny,
          'ext': impExt,
        }
      ],
      'site': {'domain': publisher, 'page': 'https://$publisher/'},
      'device': {
        'ua': 'Flutter/${Platform.operatingSystem}',
        'os': Platform.isIOS ? 'iOS' : (Platform.isAndroid ? 'Android' : Platform.operatingSystem),
        'osv': Platform.operatingSystemVersion,
        'devicetype': 1,
        'geo': {'country': country},
        'ext': {'fp': fp},
      },
      'user': {'id': ''},
    };
    try {
      final resp = await http
          .post(Uri.parse(endpoint), headers: {'Content-Type': 'application/json'}, body: jsonEncode(body))
          .timeout(timeout);
      if (resp.statusCode != 200) return null;
      final j = jsonDecode(resp.body) as Map<String, dynamic>;
      final seats = (j['seatbid'] as List?) ?? const [];
      if (seats.isEmpty) return null;
      final bids = (seats.first['bid'] as List?) ?? const [];
      if (bids.isEmpty) return null;
      final b = bids.first as Map<String, dynamic>;
      final ext = (b['ext'] as Map<String, dynamic>?) ?? {};
      final bid = AppLinkBid(
        impId: (b['impid'] ?? '').toString(),
        adm: (b['adm'] ?? '').toString(),
        priceMicros: ((b['price'] ?? 0) as num).toDouble(),
        format: (ext['ad_format'] ?? format).toString(),
        admType: (ext['adm_type'] ?? 'html').toString(),
        nurl: b['nurl']?.toString(),
        freqCap: ((ext['freq_cap'] ?? 0) as num).toInt(),
        refreshInterval: ((ext['refresh_interval'] ?? 0) as num).toInt(),
        size: (ext['size'] ?? '').toString(),
      );
      _last = bid;
      return bid;
    } catch (_) {
      return null;
    }
  }

  /// 曝光上报：优先走标准 nurl（媒体侧自证成交），没有 nurl 时回落 /ssp/imp
  Future<void> impression() async {
    final b = _last;
    if (b == null) return;
    if (b.nurl != null && b.nurl!.isNotEmpty) {
      final url = b.nurl!
          .replaceAll('\${AUCTION_PRICE}', (b.priceMicros / 1000).toStringAsFixed(6))
          .replaceAll('\${AUCTION_TIME}', DateTime.now().millisecondsSinceEpoch.toString());
      await http.get(Uri.parse(url)).timeout(timeout).catchError((_) => http.Response('', 200));
      return;
    }
    final base = endpoint.replaceAll('/ssp/bid', '/ssp/imp');
    await http.get(Uri.parse('$base?imp=${b.impId}&price=${b.priceMicros.toInt()}&pub=$publisher'))
        .timeout(timeout).catchError((_) => http.Response('', 200));
  }

  Future<void> click() async {
    final b = _last;
    if (b == null) return;
    final base = endpoint.replaceAll('/ssp/bid', '/ssp/click');
    await http.get(Uri.parse('$base?imp=${b.impId}&cid=0&pub=$publisher'))
        .timeout(timeout).catchError((_) => http.Response('', 200));
  }

  /// 激励视频：客户端只负责"上报观看证据"，发奖由服务端 POST /s2s/reward（HMAC 签名）裁决。
  /// 签名：HMAC-SHA256(api_key, "$impId|$cid|$watchedMs|$durationMs|$ts")
  Future<bool> requestReward(String impId, int watchedMs, int durationMs, int cid,
      Future<http.Response> Function(Map<String, dynamic> body) serverCall) async {
    final resp = await serverCall({
      'impid': impId,
      'cid': cid,
      'publisher': publisher,
      'watchedMs': watchedMs,
      'durationMs': durationMs,
      'ts': DateTime.now().millisecondsSinceEpoch,
    });
    if (resp.statusCode != 200) return false;
    final j = jsonDecode(resp.body) as Map<String, dynamic>;
    return j['granted'] == true;
  }
}

/// AppLinkAnalytics —— Flutter 端行为事件采集（→ /api/sdk/collect）。
///
/// 与 Android EventTracker / iOS AppLinkAnalytics 同语义：批量聚合、会话切分（30 分钟）、
/// 失败重发、隐私闸门。事件是 pLTV / 意图模型的燃料 —— 只报"发生了什么"，
/// 不报用户内容；consent=false 时本地就剥 props、服务端再兜底。
///
/// ⚠ X-Api-Key 用媒体后台 api_key；若该 key 有敏感能力（收款等），请让自有服务端代理上报。
///
/// 用法：
///   final an = AppLinkAnalytics(apiKey: 'pub_xxx', publisher: 'your.domain.com');
///   an.track('level_up', {'level': 12});
///   await an.flush();   // 或交给 30s 定时批量
class AppLinkAnalytics {
  final String apiKey;
  final String publisher;
  final String endpoint; // 采集端点（可指向自有代理）
  final bool personalize;

  AppLinkAnalytics({
    required this.apiKey,
    required this.publisher,
    this.endpoint = 'https://dellai.xyz/api/sdk/collect',
    this.personalize = true,
  }) {
    _sid = _newSid();
    _put('session_start', {'session': _sid});
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => flush());
  }

  static const int _maxQueue = 500;
  static const int _maxBatch = 50;
  final List<Map<String, dynamic>> _queue = [];
  String _sid = '';
  Timer? _timer;
  DateTime _lastActivity = DateTime.now();

  static String _newSid() => DateTime.now().microsecondsSinceEpoch.toRadixString(16) +
      (DateTime.now().millisecondsSinceEpoch % 0xFFFF).toRadixString(16);

  /// 显式切新会话（冷启动/前台恢复）；不调也会按 30 分钟空档自动切
  String newSession() {
    _sid = _newSid();
    _lastActivity = DateTime.now();
    _put('session_start', {'session': _sid});
    return _sid;
  }

  /// 上报一条行为事件（事件名：字母开头，2~64 位 [a-z0-9_\-.:]）
  void track(String event, [Map<String, dynamic> props = const {}]) {
    final name = event.toLowerCase().trim();
    if (!RegExp(r'^[a-z][a-z0-9_\-.:]{1,63}$').hasMatch(name)) return;
    if (DateTime.now().difference(_lastActivity) > const Duration(minutes: 30)) newSession();
    _lastActivity = DateTime.now();
    _put(name, personalize ? props : const {});
    if (_queue.length >= _maxBatch) flush();
  }

  void trackImpression(String impId, {String cid = ''}) =>
      track('ad_impression', {'imp_id': impId, if (cid.isNotEmpty) 'cid': cid});
  void trackPurchase(double value, {String currency = 'CNY', String? sku}) =>
      track('purchase', {'value': value, 'currency': currency, if (sku != null) 'sku': sku});

  /// 立即上报（不等待批量阈值）
  Future<bool> flush() async {
    if (_queue.isEmpty || apiKey.isEmpty) return true;
    final batch = List<Map<String, dynamic>>.from(_queue);
    _queue.clear();
    final payload = {
      'bundle': publisher,
      'fp': _fp(),
      'platform': Platform.isIOS ? 'ios' : 'android',
      'attrs': {
        'os': Platform.isIOS ? 'iOS' : 'Android',
        'osv': Platform.operatingSystemVersion,
        'locale': Platform.localeName,
      },
      'session_id': _sid,
      'events': batch,
      'consent': personalize,
      'source': 'flutter-sdk/1.1.0',
    };
    try {
      final r = await http
          .post(Uri.parse(endpoint),
              headers: {'Content-Type': 'application/json', 'X-Api-Key': apiKey},
              body: jsonEncode(payload))
          .timeout(const Duration(seconds: 8));
      if (r.statusCode >= 200 && r.statusCode < 300) return true;
    } catch (_) {}
    _queue.insertAll(0, batch); // 失败整批放回队首，下周期重试
    while (_queue.length > _maxQueue) {
      _queue.removeAt(0);
    }
    return false;
  }

  void dispose() {
    _timer?.cancel();
    _timer = null;
  }

  void _put(String name, Map<String, dynamic> props) {
    _queue.add({'event': name, 'props': props, 'ts': DateTime.now().millisecondsSinceEpoch});
    while (_queue.length > _maxQueue) {
      _queue.removeAt(0);
    }
  }

  String _fp() => AppLinkAds._hash('${Platform.operatingSystem}|${Platform.operatingSystemVersion}|$publisher');
}
