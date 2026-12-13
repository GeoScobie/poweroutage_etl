/**
 * Shared Japanese Power Utility ETL Helpers
 *
 * Provides:
 * - Complete 47-prefecture JIS reference table (Japanese/English names, regions, centroids)
 * - Major municipality coordinate lookup for sub-prefecture geocoding
 * - JST (UTC+9) timestamp parsing
 * - Japanese household count parsing & cause/status normalization
 * - Lightweight pure-TypeScript TopoJSON polygon decoder (for Shikoku native polygons)
 */

import type {
  CrewStatusCategory,
  GeoPoint,
  GeoPolygon,
  NormalizedCauseCategory,
} from '../types.ts';

export interface JapanPrefectureInfo {
  code: string;
  nameJa: string;
  nameEn: string;
  regionCode: string;
  location: GeoPoint;
}

export const JAPAN_PREFECTURES: Record<string, JapanPrefectureInfo> = {
  '01': { code: '01', nameJa: '北海道', nameEn: 'Hokkaido', regionCode: 'JP-HK', location: { lat: 43.0642, lng: 141.3469 } },
  '02': { code: '02', nameJa: '青森県', nameEn: 'Aomori', regionCode: 'JP-TH', location: { lat: 40.8244, lng: 140.74 } },
  '03': { code: '03', nameJa: '岩手県', nameEn: 'Iwate', regionCode: 'JP-TH', location: { lat: 39.7036, lng: 141.1527 } },
  '04': { code: '04', nameJa: '宮城県', nameEn: 'Miyagi', regionCode: 'JP-TH', location: { lat: 38.2688, lng: 140.8721 } },
  '05': { code: '05', nameJa: '秋田県', nameEn: 'Akita', regionCode: 'JP-TH', location: { lat: 39.7186, lng: 140.1024 } },
  '06': { code: '06', nameJa: '山形県', nameEn: 'Yamagata', regionCode: 'JP-TH', location: { lat: 38.2404, lng: 140.3633 } },
  '07': { code: '07', nameJa: '福島県', nameEn: 'Fukushima', regionCode: 'JP-TH', location: { lat: 37.7503, lng: 140.4676 } },
  '08': { code: '08', nameJa: '茨城県', nameEn: 'Ibaraki', regionCode: 'JP-KT', location: { lat: 36.3418, lng: 140.4468 } },
  '09': { code: '09', nameJa: '栃木県', nameEn: 'Tochigi', regionCode: 'JP-KT', location: { lat: 36.5657, lng: 139.8836 } },
  '10': { code: '10', nameJa: '群馬県', nameEn: 'Gunma', regionCode: 'JP-KT', location: { lat: 36.3911, lng: 139.0608 } },
  '11': { code: '11', nameJa: '埼玉県', nameEn: 'Saitama', regionCode: 'JP-KT', location: { lat: 35.8569, lng: 139.6489 } },
  '12': { code: '12', nameJa: '千葉県', nameEn: 'Chiba', regionCode: 'JP-KT', location: { lat: 35.6047, lng: 140.1233 } },
  '13': { code: '13', nameJa: '東京都', nameEn: 'Tokyo', regionCode: 'JP-KT', location: { lat: 35.6895, lng: 139.6917 } },
  '14': { code: '14', nameJa: '神奈川県', nameEn: 'Kanagawa', regionCode: 'JP-KT', location: { lat: 35.4478, lng: 139.6425 } },
  '15': { code: '15', nameJa: '新潟県', nameEn: 'Niigata', regionCode: 'JP-TH', location: { lat: 37.9026, lng: 139.0236 } },
  '16': { code: '16', nameJa: '富山県', nameEn: 'Toyama', regionCode: 'JP-HR', location: { lat: 36.6953, lng: 137.2113 } },
  '17': { code: '17', nameJa: '石川県', nameEn: 'Ishikawa', regionCode: 'JP-HR', location: { lat: 36.5947, lng: 136.6256 } },
  '18': { code: '18', nameJa: '福井県', nameEn: 'Fukui', regionCode: 'JP-HR', location: { lat: 36.0652, lng: 136.2216 } },
  '19': { code: '19', nameJa: '山梨県', nameEn: 'Yamanashi', regionCode: 'JP-KT', location: { lat: 35.6642, lng: 138.5684 } },
  '20': { code: '20', nameJa: '長野県', nameEn: 'Nagano', regionCode: 'JP-CB', location: { lat: 36.6513, lng: 138.181 } },
  '21': { code: '21', nameJa: '岐阜県', nameEn: 'Gifu', regionCode: 'JP-CB', location: { lat: 35.3912, lng: 136.7223 } },
  '22': { code: '22', nameJa: '静岡県', nameEn: 'Shizuoka', regionCode: 'JP-CB', location: { lat: 34.9769, lng: 138.3831 } },
  '23': { code: '23', nameJa: '愛知県', nameEn: 'Aichi', regionCode: 'JP-CB', location: { lat: 35.1802, lng: 136.9066 } },
  '24': { code: '24', nameJa: '三重県', nameEn: 'Mie', regionCode: 'JP-CB', location: { lat: 34.7303, lng: 136.5086 } },
  '25': { code: '25', nameJa: '滋賀県', nameEn: 'Shiga', regionCode: 'JP-KS', location: { lat: 35.0045, lng: 135.8686 } },
  '26': { code: '26', nameJa: '京都府', nameEn: 'Kyoto', regionCode: 'JP-KS', location: { lat: 35.0211, lng: 135.7556 } },
  '27': { code: '27', nameJa: '大阪府', nameEn: 'Osaka', regionCode: 'JP-KS', location: { lat: 34.6863, lng: 135.52 } },
  '28': { code: '28', nameJa: '兵庫県', nameEn: 'Hyogo', regionCode: 'JP-KS', location: { lat: 34.6913, lng: 135.183 } },
  '29': { code: '29', nameJa: '奈良県', nameEn: 'Nara', regionCode: 'JP-KS', location: { lat: 34.6851, lng: 135.8327 } },
  '30': { code: '30', nameJa: '和歌山県', nameEn: 'Wakayama', regionCode: 'JP-KS', location: { lat: 34.226, lng: 135.1675 } },
  '31': { code: '31', nameJa: '鳥取県', nameEn: 'Tottori', regionCode: 'JP-CG', location: { lat: 35.5039, lng: 134.2377 } },
  '32': { code: '32', nameJa: '島根県', nameEn: 'Shimane', regionCode: 'JP-CG', location: { lat: 35.4723, lng: 133.0505 } },
  '33': { code: '33', nameJa: '岡山県', nameEn: 'Okayama', regionCode: 'JP-CG', location: { lat: 34.6618, lng: 133.9344 } },
  '34': { code: '34', nameJa: '広島県', nameEn: 'Hiroshima', regionCode: 'JP-CG', location: { lat: 34.3966, lng: 132.4596 } },
  '35': { code: '35', nameJa: '山口県', nameEn: 'Yamaguchi', regionCode: 'JP-CG', location: { lat: 34.1861, lng: 131.4705 } },
  '36': { code: '36', nameJa: '徳島県', nameEn: 'Tokushima', regionCode: 'JP-SK', location: { lat: 34.0658, lng: 134.5593 } },
  '37': { code: '37', nameJa: '香川県', nameEn: 'Kagawa', regionCode: 'JP-SK', location: { lat: 34.3401, lng: 134.0434 } },
  '38': { code: '38', nameJa: '愛媛県', nameEn: 'Ehime', regionCode: 'JP-SK', location: { lat: 33.8416, lng: 132.7657 } },
  '39': { code: '39', nameJa: '高知県', nameEn: 'Kochi', regionCode: 'JP-SK', location: { lat: 33.5597, lng: 133.5311 } },
  '40': { code: '40', nameJa: '福岡県', nameEn: 'Fukuoka', regionCode: 'JP-KY', location: { lat: 33.6064, lng: 130.4183 } },
  '41': { code: '41', nameJa: '佐賀県', nameEn: 'Saga', regionCode: 'JP-KY', location: { lat: 33.2494, lng: 130.2988 } },
  '42': { code: '42', nameJa: '長崎県', nameEn: 'Nagasaki', regionCode: 'JP-KY', location: { lat: 32.7448, lng: 129.8737 } },
  '43': { code: '43', nameJa: '熊本県', nameEn: 'Kumamoto', regionCode: 'JP-KY', location: { lat: 32.7898, lng: 130.7417 } },
  '44': { code: '44', nameJa: '大分県', nameEn: 'Oita', regionCode: 'JP-KY', location: { lat: 33.2382, lng: 131.6126 } },
  '45': { code: '45', nameJa: '宮崎県', nameEn: 'Miyazaki', regionCode: 'JP-KY', location: { lat: 31.9111, lng: 131.4239 } },
  '46': { code: '46', nameJa: '鹿児島県', nameEn: 'Kagoshima', regionCode: 'JP-KY', location: { lat: 31.5602, lng: 130.5581 } },
  '47': { code: '47', nameJa: '沖縄県', nameEn: 'Okinawa', regionCode: 'JP-OK', location: { lat: 26.2124, lng: 127.6809 } },
};

const PREF_BY_JA_NAME = new Map<string, JapanPrefectureInfo>();
const PREF_BY_EN_NAME = new Map<string, JapanPrefectureInfo>();
for (const info of Object.values(JAPAN_PREFECTURES)) {
  PREF_BY_JA_NAME.set(info.nameJa, info);
  PREF_BY_JA_NAME.set(info.nameJa.replace(/[都道府県]$/, ''), info);
  PREF_BY_EN_NAME.set(info.nameEn.toLowerCase(), info);
}

/**
 * Coordinates for major cities/municipalities frequently appearing in Japanese outage feeds.
 */
const JAPAN_CITY_COORDS: Array<{ match: string; nameEn: string; lat: number; lng: number }> = [
  // Hokkaido
  { match: '札幌', nameEn: 'Sapporo', lat: 43.0618, lng: 141.3545 },
  { match: '旭川', nameEn: 'Asahikawa', lat: 43.7706, lng: 142.3649 },
  { match: '函館', nameEn: 'Hakodate', lat: 41.7688, lng: 140.7288 },
  { match: '釧路', nameEn: 'Kushiro', lat: 42.9849, lng: 144.3814 },
  { match: '帯広', nameEn: 'Obihiro', lat: 42.9239, lng: 143.1961 },
  { match: '北見', nameEn: 'Kitami', lat: 43.8079, lng: 143.8943 },
  { match: '小樽', nameEn: 'Otaru', lat: 43.1907, lng: 140.9947 },
  { match: '苫小牧', nameEn: 'Tomakomai', lat: 42.6362, lng: 141.6054 },
  { match: '室蘭', nameEn: 'Muroran', lat: 42.3152, lng: 140.9738 },
  { match: '稚内', nameEn: 'Wakkanai', lat: 45.4156, lng: 141.6731 },
  { match: '網走', nameEn: 'Abashiri', lat: 44.0206, lng: 144.2735 },
  // Tohoku + Niigata
  { match: '青森市', nameEn: 'Aomori', lat: 40.8222, lng: 140.7474 },
  { match: '八戸', nameEn: 'Hachinohe', lat: 40.5123, lng: 141.4883 },
  { match: '弘前', nameEn: 'Hirosaki', lat: 40.6031, lng: 140.464 },
  { match: '盛岡', nameEn: 'Morioka', lat: 39.702, lng: 141.1545 },
  { match: '仙台', nameEn: 'Sendai', lat: 38.2682, lng: 140.8694 },
  { match: '石巻', nameEn: 'Ishinomaki', lat: 38.4344, lng: 141.3029 },
  { match: '秋田市', nameEn: 'Akita', lat: 39.72, lng: 140.1025 },
  { match: '山形市', nameEn: 'Yamagata', lat: 38.2554, lng: 140.3396 },
  { match: '酒田', nameEn: 'Sakata', lat: 38.9144, lng: 139.8365 },
  { match: '鶴岡', nameEn: 'Tsuruoka', lat: 38.7273, lng: 139.8266 },
  { match: '福島市', nameEn: 'Fukushima', lat: 37.7608, lng: 140.4747 },
  { match: '郡山', nameEn: 'Koriyama', lat: 37.4005, lng: 140.3597 },
  { match: 'いわき', nameEn: 'Iwaki', lat: 37.0504, lng: 140.8877 },
  { match: '会津若松', nameEn: 'Aizuwakamatsu', lat: 37.4948, lng: 139.9298 },
  { match: '新潟市', nameEn: 'Niigata', lat: 37.9162, lng: 139.0364 },
  { match: '長岡', nameEn: 'Nagaoka', lat: 37.4462, lng: 138.8513 },
  { match: '上越', nameEn: 'Joetsu', lat: 37.1479, lng: 138.2363 },
  { match: '三条', nameEn: 'Sanjo', lat: 37.6367, lng: 138.9619 },
  { match: '柏崎', nameEn: 'Kashiwazaki', lat: 37.3676, lng: 138.5567 },
  { match: '佐渡', nameEn: 'Sado', lat: 38.0185, lng: 138.3688 },
  { match: '糸魚川', nameEn: 'Itoigawa', lat: 37.0378, lng: 137.8634 },
  { match: '妙高', nameEn: 'Myoko', lat: 37.0226, lng: 138.2544 },
  { match: '村上', nameEn: 'Murakami', lat: 38.2236, lng: 139.4801 },
  // Hokuriku
  { match: '富山市', nameEn: 'Toyama', lat: 36.6959, lng: 137.2137 },
  { match: '高岡', nameEn: 'Takaoka', lat: 36.754, lng: 137.0257 },
  { match: '金沢', nameEn: 'Kanazawa', lat: 36.5613, lng: 136.6562 },
  { match: '小松', nameEn: 'Komatsu', lat: 36.4083, lng: 136.4456 },
  { match: '輪島', nameEn: 'Wajima', lat: 37.3906, lng: 136.8993 },
  { match: '七尾', nameEn: 'Nanao', lat: 37.0432, lng: 136.9675 },
  { match: '福井市', nameEn: 'Fukui', lat: 36.0641, lng: 136.2195 },
  { match: '敦賀', nameEn: 'Tsuruga', lat: 35.6452, lng: 136.0554 },
  // Kansai
  { match: '大阪', nameEn: 'Osaka', lat: 34.6937, lng: 135.5023 },
  { match: '堺', nameEn: 'Sakai', lat: 34.5733, lng: 135.483 },
  { match: '京都', nameEn: 'Kyoto', lat: 35.0116, lng: 135.7681 },
  { match: '神戸', nameEn: 'Kobe', lat: 34.6901, lng: 135.1955 },
  { match: '姫路', nameEn: 'Himeji', lat: 34.8151, lng: 134.6853 },
  { match: '奈良', nameEn: 'Nara', lat: 34.6851, lng: 135.8048 },
  { match: '大津', nameEn: 'Otsu', lat: 35.0179, lng: 135.8546 },
  { match: '和歌山', nameEn: 'Wakayama', lat: 34.2305, lng: 135.1708 },
  // Chugoku
  { match: '広島', nameEn: 'Hiroshima', lat: 34.3853, lng: 132.4553 },
  { match: '福山', nameEn: 'Fukuyama', lat: 34.4859, lng: 133.3623 },
  { match: '呉', nameEn: 'Kure', lat: 34.2494, lng: 132.5656 },
  { match: '岡山', nameEn: 'Okayama', lat: 34.6551, lng: 133.9195 },
  { match: '倉敷', nameEn: 'Kurashiki', lat: 34.585, lng: 133.772 },
  { match: '鳥取', nameEn: 'Tottori', lat: 35.5011, lng: 134.2351 },
  { match: '米子', nameEn: 'Yonago', lat: 35.4281, lng: 133.3309 },
  { match: '松江', nameEn: 'Matsue', lat: 35.4681, lng: 133.0484 },
  { match: '出雲', nameEn: 'Izumo', lat: 35.367, lng: 132.7547 },
  { match: '山口', nameEn: 'Yamaguchi', lat: 34.1785, lng: 131.4737 },
  { match: '下関', nameEn: 'Shimonoseki', lat: 33.9578, lng: 130.9415 },
  // Shikoku
  { match: '高松', nameEn: 'Takamatsu', lat: 34.3428, lng: 134.0466 },
  { match: '松山', nameEn: 'Matsuyama', lat: 33.8392, lng: 132.7656 },
  { match: '今治', nameEn: 'Imabari', lat: 34.0662, lng: 132.9977 },
  { match: '新居浜', nameEn: 'Niihama', lat: 33.9603, lng: 133.2833 },
  { match: '宇和島', nameEn: 'Uwajima', lat: 33.2233, lng: 132.5606 },
  { match: '久万高原', nameEn: 'Kumakogen', lat: 33.6584, lng: 132.8998 },
  { match: '徳島', nameEn: 'Tokushima', lat: 34.0703, lng: 134.5548 },
  { match: '高知', nameEn: 'Kochi', lat: 33.5597, lng: 133.5311 },
  // Kyushu
  { match: '福岡', nameEn: 'Fukuoka', lat: 33.5902, lng: 130.4017 },
  { match: '北九州', nameEn: 'Kitakyushu', lat: 33.8835, lng: 130.8752 },
  { match: '久留米', nameEn: 'Kurume', lat: 33.3193, lng: 130.5084 },
  { match: '佐賀', nameEn: 'Saga', lat: 33.2635, lng: 130.3009 },
  { match: '長崎', nameEn: 'Nagasaki', lat: 32.7503, lng: 129.8777 },
  { match: '佐世保', nameEn: 'Sasebo', lat: 33.1799, lng: 129.7151 },
  { match: '熊本', nameEn: 'Kumamoto', lat: 32.8031, lng: 130.7079 },
  { match: '大分', nameEn: 'Oita', lat: 33.2382, lng: 131.6126 },
  { match: '別府', nameEn: 'Beppu', lat: 33.2846, lng: 131.4912 },
  { match: '宮崎', nameEn: 'Miyazaki', lat: 31.9077, lng: 131.4202 },
  { match: '鹿児島', nameEn: 'Kagoshima', lat: 31.5966, lng: 130.5571 },
  { match: '奄美', nameEn: 'Amami', lat: 28.3774, lng: 129.4938 },
  // Kanto (TEPCO PG)
  { match: '千代田', nameEn: 'Chiyoda, Tokyo', lat: 35.694, lng: 139.7536 },
  { match: '新宿', nameEn: 'Shinjuku, Tokyo', lat: 35.6938, lng: 139.7034 },
  { match: '渋谷', nameEn: 'Shibuya, Tokyo', lat: 35.664, lng: 139.6982 },
  { match: '世田谷', nameEn: 'Setagaya, Tokyo', lat: 35.6466, lng: 139.6533 },
  { match: '八王子', nameEn: 'Hachioji', lat: 35.6664, lng: 139.316 },
  { match: '横浜', nameEn: 'Yokohama', lat: 35.4437, lng: 139.638 },
  { match: '川崎', nameEn: 'Kawasaki', lat: 35.5308, lng: 139.703 },
  { match: '相模原', nameEn: 'Sagamihara', lat: 35.5713, lng: 139.3733 },
  { match: '横須賀', nameEn: 'Yokosuka', lat: 35.2814, lng: 139.6722 },
  { match: 'さいたま', nameEn: 'Saitama', lat: 35.8617, lng: 139.6455 },
  { match: '川越', nameEn: 'Kawagoe', lat: 35.9251, lng: 139.4858 },
  { match: '千葉市', nameEn: 'Chiba', lat: 35.6074, lng: 140.1065 },
  { match: '船橋', nameEn: 'Funabashi', lat: 35.6947, lng: 139.9826 },
  { match: '柏市', nameEn: 'Kashiwa', lat: 35.8676, lng: 139.9757 },
  { match: '水戸', nameEn: 'Mito', lat: 36.3659, lng: 140.4712 },
  { match: 'つくば', nameEn: 'Tsukuba', lat: 36.0835, lng: 140.0766 },
  { match: '宇都宮', nameEn: 'Utsunomiya', lat: 36.5551, lng: 139.8828 },
  { match: '前橋', nameEn: 'Maebashi', lat: 36.3895, lng: 139.0634 },
  { match: '高崎', nameEn: 'Takasaki', lat: 36.3219, lng: 139.0033 },
  { match: '甲府', nameEn: 'Kofu', lat: 35.6621, lng: 138.5683 },
  { match: '沼津', nameEn: 'Numazu', lat: 35.0956, lng: 138.8635 },
  // Chubu (Chubu EPCO PG)
  { match: '名古屋', nameEn: 'Nagoya', lat: 35.1815, lng: 136.9066 },
  { match: '豊田', nameEn: 'Toyota', lat: 35.0824, lng: 137.1563 },
  { match: '岡崎', nameEn: 'Okazaki', lat: 34.9547, lng: 137.1744 },
  { match: '豊橋', nameEn: 'Toyohashi', lat: 34.7692, lng: 137.3914 },
  { match: '一宮', nameEn: 'Ichinomiya', lat: 35.3039, lng: 136.8031 },
  { match: '静岡市', nameEn: 'Shizuoka', lat: 34.9756, lng: 138.3828 },
  { match: '浜松', nameEn: 'Hamamatsu', lat: 34.7108, lng: 137.7261 },
  { match: '岐阜市', nameEn: 'Gifu', lat: 35.4233, lng: 136.7607 },
  { match: '高山', nameEn: 'Takayama', lat: 36.1461, lng: 137.2522 },
  { match: '津市', nameEn: 'Tsu', lat: 34.7186, lng: 136.5057 },
  { match: '四日市', nameEn: 'Yokkaichi', lat: 34.965, lng: 136.6244 },
  { match: '長野市', nameEn: 'Nagano', lat: 36.6486, lng: 138.1942 },
  { match: '松本', nameEn: 'Matsumoto', lat: 36.238, lng: 137.972 },
  // Okinawa (Okiden)
  { match: '那覇', nameEn: 'Naha', lat: 26.2124, lng: 127.6809 },
  { match: '沖縄市', nameEn: 'Okinawa City', lat: 26.3344, lng: 127.8056 },
  { match: '浦添', nameEn: 'Urasoe', lat: 26.2458, lng: 127.7219 },
  { match: 'うるま', nameEn: 'Uruma', lat: 26.3792, lng: 127.8572 },
  { match: '名護', nameEn: 'Nago', lat: 26.5915, lng: 127.9773 },
  { match: '宮古島', nameEn: 'Miyakojima', lat: 24.8055, lng: 125.2811 },
  { match: '石垣', nameEn: 'Ishigaki', lat: 24.3407, lng: 124.1556 },
];

export function lookupJapanPrefecture(codeOrName: string | null | undefined): JapanPrefectureInfo | null {
  if (!codeOrName) return null;
  const trimmed = codeOrName.trim();
  const padded = /^\d{1,2}$/.test(trimmed) ? trimmed.padStart(2, '0') : trimmed;
  if (JAPAN_PREFECTURES[padded]) return JAPAN_PREFECTURES[padded];
  if (PREF_BY_JA_NAME.has(trimmed)) return PREF_BY_JA_NAME.get(trimmed)!;
  const lower = trimmed.toLowerCase();
  if (PREF_BY_EN_NAME.has(lower)) return PREF_BY_EN_NAME.get(lower)!;
  for (const [ja, info] of PREF_BY_JA_NAME.entries()) {
    if (ja.length >= 2 && trimmed.includes(ja)) return info;
  }
  return null;
}

export function lookupJapanCityGeo(
  cityName: string | null | undefined,
  prefFallback?: JapanPrefectureInfo | null
): { location: GeoPoint | null; cityEn: string | null } {
  const cleaned = (cityName ?? '').replace(/[\s　]+/g, '').trim();
  if (cleaned) {
    for (const c of JAPAN_CITY_COORDS) {
      if (cleaned.includes(c.match)) {
        return { location: { lat: c.lat, lng: c.lng }, cityEn: c.nameEn };
      }
    }
  }
  return {
    location: prefFallback ? { ...prefFallback.location } : null,
    cityEn: null,
  };
}

/**
 * Formats a Japanese municipality cleanly with English city/prefecture context when known.
 */
export function formatJapanMunicipality(
  cityJaOrEn: string | null | undefined,
  prefInfo: JapanPrefectureInfo | null
): string | null {
  const cleaned = (cityJaOrEn ?? '').replace(/　+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return prefInfo ? prefInfo.nameEn : null;
  const matched = lookupJapanCityGeo(cleaned, prefInfo);
  if (matched.cityEn && /[\u3040-\u9fff]/.test(cleaned)) {
    return prefInfo
      ? `${matched.cityEn} (${cleaned}), ${prefInfo.nameEn}`
      : `${matched.cityEn} (${cleaned})`;
  }
  return prefInfo && !cleaned.toLowerCase().includes(prefInfo.nameEn.toLowerCase())
    ? `${cleaned}, ${prefInfo.nameEn}`
    : cleaned;
}

/**
 * Parses Japanese JST (UTC+9) timestamps in common utility formats into ISO-8601 UTC.
 * Supports:
 * - "2026年12月13日 09:15 現在" / "2026年12月13日 9時25分 現在"
 * - "2026/12/13 09:06:00" / "2026-12-13 09:27"
 * - "20261213092913" (Kyuden XML RELEASE_DATE)
 * - "12月13日 07:41" (inferred current JST year)
 */
export function parseJapanDateTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.replace(/\u00a0/g, ' ').replace(/　/g, ' ').trim();
  if (!s) return null;

  // Compact 14-digit YYYYMMDDHHmmss (Kyuden XML)
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (compact) {
    const [, y, mo, d, h, mi, sec] = compact;
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h) - 9, Number(mi), Number(sec));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  // Full date with year: YYYY[年/-]M[月/-]D[日] H[時:]M[分]?(:S)?
  const full = s.match(
    /(\d{4})\s*[年/\-]\s*(\d{1,2})\s*[月/\-]\s*(\d{1,2})\s*日?\s+(\d{1,2})\s*[時:]\s*(\d{1,2})(?:\s*[分:]\s*(\d{1,2}))?/
  );
  if (full) {
    const [, y, mo, d, h, mi, sec] = full;
    const ms = Date.UTC(
      Number(y),
      Number(mo) - 1,
      Number(d),
      Number(h) - 9,
      Number(mi),
      sec ? Number(sec) : 0
    );
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  // Month/Day without year: "12月13日 07:41"
  const md = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日\s+(\d{1,2})\s*[時:]\s*(\d{1,2})/);
  if (md) {
    const nowJst = new Date(Date.now() + 9 * 3600 * 1000);
    let year = nowJst.getUTCFullYear();
    const mo = Number(md[1]);
    const d = Number(md[2]);
    const h = Number(md[3]);
    const mi = Number(md[4]);
    let ms = Date.UTC(year, mo - 1, d, h - 9, mi, 0);
    // Guard Dec->Jan wraparound
    if (ms > Date.now() + 48 * 3600 * 1000) {
      year -= 1;
      ms = Date.UTC(year, mo - 1, d, h - 9, mi, 0);
    }
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  return null;
}

/**
 * Parses Japanese household/customer counts such as "約80軒", "約1,830戸", "10軒未満", "31".
 */
export function parseJapanCount(raw: string | number | null | undefined): {
  count: number | null;
  masked: boolean;
} {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { count: Math.max(0, Math.round(raw)), masked: false };
  }
  if (typeof raw !== 'string') return { count: null, masked: false };
  const s = raw.replace(/,/g, '').replace(/\s+/g, '').trim();
  if (!s) return { count: null, masked: false };

  // "10軒未満" / "10戸未満" / "Fewer than 10"
  if (/未満|fewer than|less than/i.test(s)) {
    const m = s.match(/(\d+)/);
    const threshold = m ? Number(m[1]) : 10;
    return { count: Math.max(1, Math.min(5, threshold - 1)), masked: true };
  }

  const m = s.match(/(\d+)/);
  if (!m) return { count: null, masked: false };
  return { count: Number(m[1]), masked: false };
}

export function classifyJapanCause(raw: string | null | undefined): {
  category: NormalizedCauseCategory;
  label: string | null;
} {
  const s = (raw ?? '').trim();
  if (!s) return { category: 'unknown', label: null };

  if (/調査中|確認中|investigat/i.test(s)) {
    return { category: 'under_investigation', label: `Under investigation (${s})` };
  }
  if (/倒木|樹木|伐採|枝|竹|tree/i.test(s)) {
    return { category: 'vegetation', label: `Tree / vegetation contact (${s})` };
  }
  if (/鳥|カラス|蛇|ヘビ|動物|野生|bird|wildlife/i.test(s)) {
    return { category: 'wildlife', label: `Wildlife contact (${s})` };
  }
  if (/雷|落雷|強風|暴風|台風|雪|吹雪|着雪|大雨|豪雨|気象|weather|storm|lightning/i.test(s)) {
    return { category: 'weather', label: `Severe weather (${s})` };
  }
  if (/車両|自動車|車|衝突|vehicle|car/i.test(s)) {
    return { category: 'vehicle', label: `Vehicle collision (${s})` };
  }
  if (/設備|電線|電柱|変圧器|配電|機器|断線|故障|equipment/i.test(s)) {
    return { category: 'equipment', label: `Equipment fault (${s})` };
  }
  if (/工事|作業|計画|planned|maintenance/i.test(s)) {
    return { category: 'planned_maintenance', label: `Planned work (${s})` };
  }
  if (/火災|火事|安全|safety/i.test(s)) {
    return { category: 'public_safety', label: `Public safety (${s})` };
  }
  return { category: 'other', label: s };
}

export function classifyJapanCrewStatus(raw: string | null | undefined): CrewStatusCategory {
  const s = (raw ?? '').trim();
  if (!s) return 'unknown';
  if (/復旧作業|縮小作業|修理|作業中|restor/i.test(s)) return 'restoring';
  if (/探査|巡視|確認|現場|investigat|inspect/i.test(s)) return 'on_site';
  if (/出動|向かって|dispatch|en route/i.test(s)) return 'en_route';
  return 'unknown';
}

export interface TopoJsonGeometry {
  type: string;
  arcs?: number[][] | number[][][];
  properties?: Record<string, unknown>;
}

export interface TopoJsonDocument {
  type: 'Topology';
  arcs?: number[][][];
  transform?: {
    scale: [number, number];
    translate: [number, number];
  };
  objects?: Record<
    string,
    {
      type: string;
      geometries?: TopoJsonGeometry[];
    }
  >;
}

/**
 * Pure-TypeScript TopoJSON arc & polygon decoder (zero external packages).
 */
export function decodeTopoJsonPolygon(
  doc: TopoJsonDocument,
  geom: TopoJsonGeometry
): { polygon: GeoPolygon | null; centroid: GeoPoint | null } {
  const rawArcs = doc.arcs;
  if (!Array.isArray(rawArcs) || !geom.arcs) return { polygon: null, centroid: null };

  const scale = doc.transform?.scale ?? [1, 1];
  const translate = doc.transform?.translate ?? [0, 0];

  const decodeArc = (arcIndex: number): number[][] => {
    const reversed = arcIndex < 0;
    const idx = reversed ? ~arcIndex : arcIndex;
    const raw = rawArcs[idx];
    if (!Array.isArray(raw)) return [];
    const pts: number[][] = [];
    let x = 0;
    let y = 0;
    for (const delta of raw) {
      x += delta[0];
      y += delta[1];
      pts.push([
        Number((x * scale[0] + translate[0]).toFixed(6)),
        Number((y * scale[1] + translate[1]).toFixed(6)),
      ]);
    }
    return reversed ? pts.reverse() : pts;
  };

  const decodeRing = (arcIndices: number[]): number[][] => {
    const ring: number[][] = [];
    for (const idx of arcIndices) {
      const pts = decodeArc(idx);
      for (let i = 0; i < pts.length; i++) {
        if (ring.length > 0 && i === 0) continue; // drop duplicate stitch vertex
        ring.push(pts[i]);
      }
    }
    if (ring.length >= 3) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
      }
    }
    return ring;
  };

  let rings: number[][][] = [];
  if (geom.type === 'Polygon') {
    rings = (geom.arcs as number[][]).map(decodeRing).filter((r) => r.length >= 4);
  } else if (geom.type === 'MultiPolygon') {
    // Use the largest polygon ring set for NormalizedOutage.polygon
    const polySets = (geom.arcs as number[][][]).map((poly) =>
      poly.map(decodeRing).filter((r) => r.length >= 4)
    );
    polySets.sort((a, b) => (b[0]?.length ?? 0) - (a[0]?.length ?? 0));
    rings = polySets[0] ?? [];
  }

  if (rings.length === 0) return { polygon: null, centroid: null };

  const outer = rings[0];
  let sumLng = 0;
  let sumLat = 0;
  const count = Math.max(1, outer.length - 1);
  for (let i = 0; i < count; i++) {
    sumLng += outer[i][0];
    sumLat += outer[i][1];
  }

  return {
    polygon: { type: 'Polygon', coordinates: rings },
    centroid: {
      lat: Number((sumLat / count).toFixed(6)),
      lng: Number((sumLng / count).toFixed(6)),
    },
  };
}
