// applink_adsdk.dart —— Flutter 接入参考实现（Dart 3 / Flutter 3.x，仅依赖 http）
//
// 与原生 SDK 同语义：POST /ssp/bid（OpenRTB 2.6 简化）→ 取 adm 渲染 → 曝光/点击上报 →
// 激励视频的"发奖"必须由你的服务端走 /s2s/reward 裁决（客户端不可信）。
//
// 用法：
//   final ads = AppLinkAds(publisher: 'your.domain.com', adUnitId: 'au_xxx');
//   final bid = await ads.load('banner');
//   if (bid != null) { /* 用 webview_flutter 渲染 bid.adm */ await ads.impression(); }

import 'dart:convert';
import 'dart:math';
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

  String _fp() {
    // 稳定设备指纹：不要上传 IDFA/GAID 原始值，传哈希即可
    final rnd = Random();
    return DateTime.now().millisecondsSinceEpoch.toRadixString(36) + rnd.nextInt(1 << 20).toRadixString(36);
  }

  /// 请求广告。返回 null 表示无填充（nbr=3 表示被品牌安全/反作弊/预算拦截）。
  Future<AppLinkBid?> load(String format, {String cat = '', double floorCny = 1}) async {
    final fp = _fp();
    final body = {
      'id': 'flutter-${DateTime.now().millisecondsSinceEpoch}',
      'at': 2,
      'cur': ['CNY'],
      'imp': [
        {
          'id': 'imp1',
          // 注意：本平台 bidfloor 单位是「元/千次」，不是 micros（对接最易踩的坑）
          'bidfloor': floorCny,
          'ext': {'ad_unit_id': adUnitId, 'ad_type': format, 'cat': cat, 'device_fp': fp},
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
