/* ===========================================================================
 * 大肥鱼桌宠 —— 非官方个人实验分支
 * ---------------------------------------------------------------------------
 * 源码来源：https://github.com/ygc06/fishpet-release
 * 本分支修改者：JTomBall
 *
 * 声明：未获原作者明确授权，仅供小范围测试交流，请勿商用或二次分发。
 *       原作者如有异议，请通过仓库 issue 联系，将立即停止分发并配合处理。
 *
 * 素材：Live2D「大肥鱼」角色模型、贴图、原角色形象版权归角色原作者
 *       （神宫凉子 / 霓虹猫_NeonNeko 等），详见《素材来源与授权说明.md》。
 *       第三方组件（Electron / Live2D Cubism / PixiJS / ws 等）各自受其许可证约束。
 * =========================================================================== */
// JTomBall和她刚出生的肥鱼仔

'use strict';

// Open-Meteo weather helper. Free, no API key required.
// Supports both local auto-location and querying ANY specified city/region worldwide.

const { execFile } = require('child_process');
const path = require('path');

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

const WEATHER_CODES = {
  0: '晴',
  1: '大致晴朗',
  2: '多云',
  3: '阴',
  45: '雾',
  48: '霜雾',
  51: '小毛毛雨',
  53: '毛毛雨',
  55: '大毛毛雨',
  56: '冻毛毛雨',
  57: '强冻毛毛雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  66: '冻雨',
  67: '强冻雨',
  71: '小雪',
  73: '中雪',
  75: '大雪',
  77: '雪粒',
  80: '小阵雨',
  81: '阵雨',
  82: '强阵雨',
  85: '小阵雪',
  86: '强阵雪',
  95: '雷阵雨',
  96: '雷阵雨伴冰雹',
  99: '强雷暴伴冰雹',
};

const DEFAULT_LOCATION = {
  latitude: 34.69,
  longitude: 135.50,
  label: '大阪',
  timezone: 'Asia/Tokyo',
};

// Built-in instant coordinates for major CN/JP/Global cities (0ms, zero rate limit)
const KNOWN_CITIES = {
  // China
  '北京': { latitude: 39.9042, longitude: 116.4074, label: '北京', timezone: 'Asia/Shanghai' },
  '上海': { latitude: 31.2304, longitude: 121.4737, label: '上海', timezone: 'Asia/Shanghai' },
  '广州': { latitude: 23.1291, longitude: 113.2644, label: '广州', timezone: 'Asia/Shanghai' },
  '深圳': { latitude: 22.5431, longitude: 114.0579, label: '深圳', timezone: 'Asia/Shanghai' },
  '南京': { latitude: 32.0603, longitude: 118.7969, label: '南京', timezone: 'Asia/Shanghai' },
  '杭州': { latitude: 30.2741, longitude: 120.1551, label: '杭州', timezone: 'Asia/Shanghai' },
  '苏州': { latitude: 31.2989, longitude: 120.5853, label: '苏州', timezone: 'Asia/Shanghai' },
  '成都': { latitude: 30.5728, longitude: 104.0668, label: '成都', timezone: 'Asia/Shanghai' },
  '重庆': { latitude: 29.5630, longitude: 106.5516, label: '重庆', timezone: 'Asia/Shanghai' },
  '武汉': { latitude: 30.5928, longitude: 114.3055, label: '武汉', timezone: 'Asia/Shanghai' },
  '西安': { latitude: 34.3416, longitude: 108.9398, label: '西安', timezone: 'Asia/Shanghai' },
  '天津': { latitude: 39.0842, longitude: 117.2009, label: '天津', timezone: 'Asia/Shanghai' },
  '郑州': { latitude: 34.7466, longitude: 113.6253, label: '郑州', timezone: 'Asia/Shanghai' },
  '长沙': { latitude: 28.2282, longitude: 112.9388, label: '长沙', timezone: 'Asia/Shanghai' },
  '沈阳': { latitude: 41.8057, longitude: 123.4315, label: '沈阳', timezone: 'Asia/Shanghai' },
  '哈尔滨': { latitude: 45.8038, longitude: 126.5350, label: '哈尔滨', timezone: 'Asia/Shanghai' },
  '长春': { latitude: 43.8171, longitude: 125.3235, label: '长春', timezone: 'Asia/Shanghai' },
  '大连': { latitude: 38.9140, longitude: 121.6147, label: '大连', timezone: 'Asia/Shanghai' },
  '青岛': { latitude: 36.0671, longitude: 120.3826, label: '青岛', timezone: 'Asia/Shanghai' },
  '济南': { latitude: 36.6512, longitude: 117.1201, label: '济南', timezone: 'Asia/Shanghai' },
  '厦门': { latitude: 24.4798, longitude: 118.0894, label: '厦门', timezone: 'Asia/Shanghai' },
  '福州': { latitude: 26.0745, longitude: 119.2965, label: '福州', timezone: 'Asia/Shanghai' },
  '合肥': { latitude: 31.8206, longitude: 117.2272, label: '合肥', timezone: 'Asia/Shanghai' },
  '宁波': { latitude: 29.8683, longitude: 121.5440, label: '宁波', timezone: 'Asia/Shanghai' },
  '无锡': { latitude: 31.4912, longitude: 120.3119, label: '无锡', timezone: 'Asia/Shanghai' },
  '常州': { latitude: 31.8112, longitude: 119.9741, label: '常州', timezone: 'Asia/Shanghai' },
  '昆明': { latitude: 25.0389, longitude: 102.7183, label: '昆明', timezone: 'Asia/Shanghai' },
  '贵阳': { latitude: 26.6470, longitude: 106.6302, label: '贵阳', timezone: 'Asia/Shanghai' },
  '南宁': { latitude: 22.8170, longitude: 108.3665, label: '南宁', timezone: 'Asia/Shanghai' },
  '海口': { latitude: 20.0440, longitude: 110.1999, label: '海口', timezone: 'Asia/Shanghai' },
  '三亚': { latitude: 18.2528, longitude: 109.5119, label: '三亚', timezone: 'Asia/Shanghai' },
  '兰州': { latitude: 36.0611, longitude: 103.8343, label: '兰州', timezone: 'Asia/Shanghai' },
  '乌鲁木齐': { latitude: 43.8256, longitude: 87.6168, label: '乌鲁木齐', timezone: 'Asia/Shanghai' },
  '拉萨': { latitude: 29.6500, longitude: 91.1000, label: '拉萨', timezone: 'Asia/Shanghai' },
  '香港': { latitude: 22.3193, longitude: 114.1694, label: '香港', timezone: 'Asia/Hong_Kong' },
  '澳门': { latitude: 22.1987, longitude: 113.5439, label: '澳门', timezone: 'Asia/Macau' },
  '台北': { latitude: 25.0330, longitude: 121.5654, label: '台北', timezone: 'Asia/Taipei' },
  '高雄': { latitude: 22.6273, longitude: 120.3014, label: '高雄', timezone: 'Asia/Taipei' },
  // Japan
  '东京': { latitude: 35.6762, longitude: 139.6503, label: '东京', timezone: 'Asia/Tokyo' },
  '東京': { latitude: 35.6762, longitude: 139.6503, label: '东京', timezone: 'Asia/Tokyo' },
  '大阪': { latitude: 34.6937, longitude: 135.5023, label: '大阪', timezone: 'Asia/Tokyo' },
  '京都': { latitude: 35.0116, longitude: 135.7681, label: '京都', timezone: 'Asia/Tokyo' },
  '名古屋': { latitude: 35.1815, longitude: 136.9066, label: '名古屋', timezone: 'Asia/Tokyo' },
  '横滨': { latitude: 35.4437, longitude: 139.6380, label: '横滨', timezone: 'Asia/Tokyo' },
  '横浜': { latitude: 35.4437, longitude: 139.6380, label: '横滨', timezone: 'Asia/Tokyo' },
  '福冈': { latitude: 33.5902, longitude: 130.4017, label: '福冈', timezone: 'Asia/Tokyo' },
  '福岡': { latitude: 33.5902, longitude: 130.4017, label: '福冈', timezone: 'Asia/Tokyo' },
  '札幌': { latitude: 43.0618, longitude: 141.3545, label: '札幌', timezone: 'Asia/Tokyo' },
  '北海道': { latitude: 43.0618, longitude: 141.3545, label: '北海道（札幌）', timezone: 'Asia/Tokyo' },
  '仙台': { latitude: 38.2682, longitude: 140.8694, label: '仙台', timezone: 'Asia/Tokyo' },
  '冲绳': { latitude: 26.2124, longitude: 127.6809, label: '冲绳', timezone: 'Asia/Tokyo' },
  '那霸': { latitude: 26.2124, longitude: 127.6809, label: '那霸', timezone: 'Asia/Tokyo' },
  '奈良': { latitude: 34.6851, longitude: 135.8048, label: '奈良', timezone: 'Asia/Tokyo' },
  '神户': { latitude: 34.6901, longitude: 135.1956, label: '神户', timezone: 'Asia/Tokyo' },
  '千叶': { latitude: 35.6074, longitude: 140.1065, label: '千叶', timezone: 'Asia/Tokyo' },
  '千葉': { latitude: 35.6074, longitude: 140.1065, label: '千叶', timezone: 'Asia/Tokyo' },
  '白井': { latitude: 35.7915, longitude: 140.0561, label: '白井市', timezone: 'Asia/Tokyo' },
  // Global
  '首尔': { latitude: 37.5665, longitude: 126.9780, label: '首尔', timezone: 'Asia/Seoul' },
  '新加坡': { latitude: 1.3521, longitude: 103.8198, label: '新加坡', timezone: 'Asia/Singapore' },
  '曼谷': { latitude: 13.7563, longitude: 100.5018, label: '曼谷', timezone: 'Asia/Bangkok' },
  '悉尼': { latitude: -33.8688, longitude: 151.2093, label: '悉尼', timezone: 'Australia/Sydney' },
  '墨尔本': { latitude: -37.8136, longitude: 144.9631, label: '墨尔本', timezone: 'Australia/Melbourne' },
  '伦敦': { latitude: 51.5072, longitude: -0.1276, label: '伦敦', timezone: 'Europe/London' },
  '巴黎': { latitude: 48.8566, longitude: 2.3522, label: '巴黎', timezone: 'Europe/Paris' },
  '柏林': { latitude: 52.5200, longitude: 13.4050, label: '柏林', timezone: 'Europe/Berlin' },
  '纽约': { latitude: 40.7128, longitude: -74.0060, label: '纽约', timezone: 'America/New_York' },
  '洛杉矶': { latitude: 34.0522, longitude: -118.2437, label: '洛杉矶', timezone: 'America/Los_Angeles' },
  '旧金山': { latitude: 37.7749, longitude: -122.4194, label: '旧金山', timezone: 'America/Los_Angeles' },
  '西雅图': { latitude: 47.6062, longitude: -122.3321, label: '西雅图', timezone: 'America/Los_Angeles' },
  '多伦多': { latitude: 43.6532, longitude: -79.3832, label: '多伦多', timezone: 'America/Toronto' },
  '温哥华': { latitude: 49.2827, longitude: -123.1207, label: '温哥华', timezone: 'America/Vancouver' },
  'tokyo': { latitude: 35.6762, longitude: 139.6503, label: '东京', timezone: 'Asia/Tokyo' },
  'osaka': { latitude: 34.6937, longitude: 135.5023, label: '大阪', timezone: 'Asia/Tokyo' },
  'nanjing': { latitude: 32.0603, longitude: 118.7969, label: '南京', timezone: 'Asia/Shanghai' },
  'beijing': { latitude: 39.9042, longitude: 116.4074, label: '北京', timezone: 'Asia/Shanghai' },
  'shanghai': { latitude: 31.2304, longitude: 121.4737, label: '上海', timezone: 'Asia/Shanghai' },
  'london': { latitude: 51.5072, longitude: -0.1276, label: '伦敦', timezone: 'Europe/London' },
  'new york': { latitude: 40.7128, longitude: -74.0060, label: '纽约', timezone: 'America/New_York' },
};

const placeCache = new Map();

// Resolve the city from the public IP (free, multi-provider fallback).
let cachedLocation = null;
async function locateByIp() {
  if (cachedLocation) return cachedLocation;
  const providers = [
    async () => {
      const r = await fetch('http://ip-api.com/json/?fields=status,country,city,lat,lon,timezone', { signal: AbortSignal.timeout(4500) });
      if (!r.ok) throw new Error('ip-api HTTP ' + r.status);
      const d = await r.json();
      if (!d || d.status !== 'success') throw new Error('ip-api unavailable');
      return { lat: Number(d.lat), lon: Number(d.lon), label: String(d.city || d.country || '当地'), timezone: d.timezone };
    },
    async () => {
      const r = await fetch('https://api.ip.sb/geoip', { headers: { 'User-Agent': 'FishPet/1.0' }, signal: AbortSignal.timeout(4500) });
      if (!r.ok) throw new Error('ipsb HTTP ' + r.status);
      const d = await r.json();
      return { lat: Number(d.latitude), lon: Number(d.longitude), label: String(d.city || d.country || '当地'), timezone: d.timezone };
    },
    async () => {
      const r = await fetch('https://ipwho.is/', { headers: { 'User-Agent': 'FishPet/1.0' }, signal: AbortSignal.timeout(4500) });
      if (!r.ok) throw new Error('ipwho HTTP ' + r.status);
      const d = await r.json();
      if (!d || d.success === false) throw new Error('ipwho failed');
      return { lat: Number(d.latitude), lon: Number(d.longitude), label: String(d.city || d.country || '当地'), timezone: d.timezone && d.timezone.id };
    },
  ];
  let lastErr = null;
  for (const probe of providers) {
    try {
      const p = await probe();
      if (Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
        cachedLocation = {
          latitude: p.lat,
          longitude: p.lon,
          label: p.label || '当地',
          timezone: String(p.timezone || DEFAULT_LOCATION.timezone),
        };
        return cachedLocation;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('geo unavailable');
}

function locateByWindows() {
  const script = path.join(__dirname, 'locate-windows.ps1');
  return new Promise((resolve, reject) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script],
      { timeout: 12000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          const data = JSON.parse(String(stdout || '').trim());
          if (data && data.error) {
            reject(new Error(String(data.error)));
            return;
          }
          const lat = Number(data.latitude);
          const lon = Number(data.longitude);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            reject(new Error('windows location invalid'));
            return;
          }
          resolve({
            latitude: lat,
            longitude: lon,
            accuracy: Number(data.accuracy) || 0,
            label: '定位',
            source: 'windows',
          });
        } catch (parseError) {
          reject(parseError);
        }
      },
    );
  });
}

let cachedCity = null;
async function reverseGeocode(latitude, longitude) {
  if (cachedCity) return cachedCity;
  const url = 'https://nominatim.openstreetmap.org/reverse?format=json&zoom=10'
    + '&accept-language=zh,ja,en'
    + '&lat=' + encodeURIComponent(latitude)
    + '&lon=' + encodeURIComponent(longitude);
  const response = await fetch(url, {
    headers: { 'User-Agent': 'FishPet-Weather/1.0 (desktop companion)' },
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('geocode HTTP ' + response.status);
  const data = await response.json();
  const address = data && data.address ? data.address : {};
  const city = address.city || address.town || address.village
    || address.county || address.state_district || address.state || '';
  if (!city) throw new Error('geocode no city');
  cachedCity = String(city);
  return cachedCity;
}

async function locateOrDefault() {
  const precise = await locateByWindows().catch(() => null);
  const named = await locateByIp().catch(() => null);
  if (precise) {
    let city = '';
    try {
      city = await reverseGeocode(precise.latitude, precise.longitude);
    } catch {
      city = '';
    }
    return {
      ...precise,
      label: city || (named ? named.label : '当前位置'),
      timezone: (named && named.timezone) || DEFAULT_LOCATION.timezone,
    };
  }
  if (named) return named;
  return { ...DEFAULT_LOCATION };
}

/**
 * Forward geocode ANY city/region name worldwide (Chinese / Japanese / English).
 * 1) Built-in fast table -> 2) OpenStreetMap Nominatim -> 3) Open-Meteo Geocoding fallback.
 */
async function geocodePlace(rawPlace) {
  const cleaned = String(rawPlace || '').trim().replace(/[？?！!。，,、\s]+$/g, '');
  if (!cleaned) return null;
  const key = cleaned.toLowerCase();
  if (placeCache.has(key)) return placeCache.get(key);

  const strippedSuffix = cleaned.replace(/(?:市|省|县|区|都|府)$/, '');
  const known = KNOWN_CITIES[cleaned]
    || KNOWN_CITIES[key]
    || (strippedSuffix && (KNOWN_CITIES[strippedSuffix] || KNOWN_CITIES[strippedSuffix.toLowerCase()]));
  if (known) {
    const res = { ...known };
    placeCache.set(key, res);
    return res;
  }

  // 1. OpenStreetMap Nominatim (best accuracy for Chinese & Japanese city names)
  try {
    const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=zh,ja,en&q='
      + encodeURIComponent(cleaned);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'FishPet-Weather/1.0 (desktop companion)' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const list = await res.json();
      const top = Array.isArray(list) && list[0];
      if (top && Number.isFinite(Number(top.lat)) && Number.isFinite(Number(top.lon))) {
        const rawLabel = String(top.name || cleaned).split(/[;；/]/)[0].trim() || cleaned;
        const loc = {
          latitude: Number(top.lat),
          longitude: Number(top.lon),
          label: rawLabel,
          timezone: 'auto',
        };
        placeCache.set(key, loc);
        return loc;
      }
    }
  } catch { /* fallback to Open-Meteo */ }

  // 2. Open-Meteo Geocoding fallback (sort by population desc so major cities win)
  try {
    const url = 'https://geocoding-api.open-meteo.com/v1/search?name='
      + encodeURIComponent(cleaned)
      + '&count=5&language=zh&format=json';
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const j = await res.json();
      const results = Array.isArray(j && j.results) ? j.results : [];
      if (results.length) {
        results.sort((a, b) => (Number(b.population) || 0) - (Number(a.population) || 0));
        const top = results[0];
        if (Number.isFinite(Number(top.latitude)) && Number.isFinite(Number(top.longitude))) {
          const loc = {
            latitude: Number(top.latitude),
            longitude: Number(top.longitude),
            label: String(top.name || cleaned),
            timezone: String(top.timezone || 'auto'),
          };
          placeCache.set(key, loc);
          return loc;
        }
      }
    }
  } catch { /* give up */ }

  return null;
}

async function fetchWeather(options = {}) {
  const lat = Number(options.latitude);
  const lon = Number(options.longitude);
  const latitude = Number.isFinite(lat) ? lat : DEFAULT_LOCATION.latitude;
  const longitude = Number.isFinite(lon) ? lon : DEFAULT_LOCATION.longitude;
  const timezone = String(options.timezone || 'auto');
  const url = 'https://api.open-meteo.com/v1/forecast'
    + '?latitude=' + encodeURIComponent(latitude)
    + '&longitude=' + encodeURIComponent(longitude)
    + '&current_weather=true'
    + '&daily=temperature_2m_max,temperature_2m_min,weathercode,precipitation_probability_max'
    + '&forecast_days=3'
    + '&timezone=' + encodeURIComponent(timezone);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('weather HTTP ' + response.status);
  const data = await response.json();
  const current = data && data.current_weather ? data.current_weather : {};
  const code = Number(current.weathercode);
  const daily = data && data.daily ? data.daily : {};
  const days = [];
  if (Array.isArray(daily.time)) {
    for (let i = 0; i < daily.time.length; i += 1) {
      const dayCode = Number(Array.isArray(daily.weathercode) ? daily.weathercode[i] : NaN);
      days.push({
        date: String(daily.time[i] || ''),
        max: Number(Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max[i] : NaN),
        min: Number(Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min[i] : NaN),
        code: dayCode,
        description: WEATHER_CODES[dayCode] || '',
        rain: Number(Array.isArray(daily.precipitation_probability_max)
          ? daily.precipitation_probability_max[i]
          : NaN),
      });
    }
  }
  return {
    temperature: Number(current.temperature),
    windspeed: Number(current.windspeed),
    weathercode: code,
    isDay: Number(current.is_day) === 1,
    description: WEATHER_CODES[code] || '未知',
    label: String(options.label || DEFAULT_LOCATION.label),
    observedAt: String(current.time || ''),
    days,
  };
}

function formatWeather(w) {
  if (!w) return '';
  const parts = [];
  parts.push(w.label + '当前「' + w.description + '」');
  if (Number.isFinite(w.temperature)) parts.push(Math.round(w.temperature) + '°C');
  if (Number.isFinite(w.windspeed)) parts.push('风速 ' + Math.round(w.windspeed) + ' km/h');
  return parts.join('，');
}

const DAY_NAMES = ['今天', '明天', '后天'];
function formatForecast(w) {
  if (!w || !Array.isArray(w.days) || w.days.length === 0) return '';
  const lines = w.days.slice(0, 3).map((day, index) => {
    const name = DAY_NAMES[index] || day.date;
    const desc = day.description || '未知';
    let line = name + ' ' + desc;
    if (Number.isFinite(day.min) && Number.isFinite(day.max)) {
      line += ' ' + Math.round(day.min) + '~' + Math.round(day.max) + '°C';
    }
    if (Number.isFinite(day.rain)) line += '，降雨概率 ' + Math.round(day.rain) + '%';
    return line;
  });
  return '未来三天：' + lines.join('；');
}

const HARDWARE_TEMP_GUARD = /(CPU|处理器|显卡|GPU|主板|硬盘|SSD|内存|电脑|主机|硬件|机箱|风扇)/i;
const STRICT_WEATHER_WORD = /天气|气温|下雨|下雪|晴天|阴天|多云|刮风|带伞|预报|weather|forecast/i;
const WEATHER_PATTERN = /天气|气温|温度|下雨|下雪|晴天|阴天|多云|刮风|带伞|冷吗|热吗|冷不冷|热不热|多冷|多热|几度|多少度|weather|forecast/i;
const FORECAST_PATTERN = /预报|明天|后天|未来|这周|下周|周末|一周|几天|会不会下雨|要下雨|会下雨|带伞/i;

function wantsWeather(text) {
  const s = String(text || '');
  if (!WEATHER_PATTERN.test(s)) return false;
  // Do not hijack hardware temperature queries like "查询CPU温度" / "显卡温度多少"
  if (HARDWARE_TEMP_GUARD.test(s) && !STRICT_WEATHER_WORD.test(s)) return false;
  return true;
}

function wantsForecast(text) {
  return FORECAST_PATTERN.test(String(text || ''));
}

const PLACE_STOPWORDS = new Set([
  '我', '你', '她', '他', '这里', '这儿', '这边', '当地', '本地', '附近', '家里', '我家', '外面', '室外', '室内', '房间',
  '现在', '当前', '目前', '此刻', '今天', '今日', '明天', '明日', '后天', '今晚', '明早', '明晚', '早上', '上午', '中午', '下午', '晚上',
  '这周', '本周', '下周', '周末', '未来', '最近', '一周', '三天', '几天',
  '怎么', '怎么样', '如何', '多少', '几', '是不是', '会不会', '有没有', '到底', '好', '太', '很', '真', '有点', '有点儿', '蛮', '挺',
  '需要', '要不要', '出门', '穿什么', '带伞', 'in', 'of', 'the', 'today', 'tomorrow', 'now', 'here', 'local',
]);

/**
 * Extract an explicit target city/region from a natural weather query.
 * Examples:
 *   "查询南京温度" -> "南京"
 *   "帮我看看东京明天会不会下雨" -> "东京"
 *   "上海多少度" -> "上海"
 *   "查天气 北海道" -> "北海道"
 *   "weather in London" -> "London"
 *   "今天冷吗" -> "" (empty = use local GPS/IP location)
 */
function extractWeatherLocation(text) {
  let s = String(text || '').trim();
  if (!s || HARDWARE_TEMP_GUARD.test(s)) return '';

  // 1) English pattern: "weather in London" / "London weather"
  const enIn = s.match(/(?:weather|temperature|forecast)\s+(?:in|of|at|for)\s+([a-zA-Z][a-zA-Z\s-]{1,24})/i);
  if (enIn) {
    const c = enIn[1].replace(/\b(today|tomorrow|now|please)\b/gi, '').trim();
    if (c && !PLACE_STOPWORDS.has(c.toLowerCase())) return c;
  }
  const enPre = s.match(/^([a-zA-Z][a-zA-Z\s-]{1,24})\s+(?:weather|temperature|forecast)\b/i);
  if (enPre) {
    const c = enPre[1].replace(/\b(check|get|show|what|is|the|today|tomorrow)\b/gi, '').trim();
    if (c && !PLACE_STOPWORDS.has(c.toLowerCase())) return c;
  }

  // 2) Prefix-after-keyword pattern: "查天气 南京" / "天气：东京"
  const afterKw = s.match(/(?:查一?下|查询|看看)?(?:天气|气温|温度)[\s:：]+([\u4e00-\u9fa5A-Za-z·-]{2,14})/);
  if (afterKw) {
    const c = afterKw[1].replace(/(?:的|吗|呢|呀|吧|啊|今天|明天|后天|现在|怎么样|多少度|几度).*$/, '').trim();
    if (c && !PLACE_STOPWORDS.has(c.toLowerCase())) return c;
  }

  // 3) Standard Chinese/Japanese pattern: [verb] [place] [time] [weather_kw] ...
  s = s.replace(/[？?！!。，,、~～]+/g, ' ').trim();
  // Cut everything starting at the first [time + weather keyword] so "今天气温" never splits as "今|天气|温"
  const kwMatch = s.match(/(?:(?:今天|今日|明天|明日|后天|大后天|今晚|明早|明晚|现在|当前|目前|此刻|未来(?:几天|三天|[2-7]天)?|这周|本周|下周|周末)\s*)*(?:的)?(?:气温|天气|温度|会不会下雨|会不会下雪|要下雨|下雨|下雪|晴天|阴天|多云|刮风|冷不冷|热不热|冷吗|热吗|多冷|多热|几度|多少度|预报|带伞|weather|forecast)/i);
  if (!kwMatch || kwMatch.index == null) return '';

  let head = s.slice(0, kwMatch.index).trim();
  if (!head) return '';

  // Strip leading polite / command phrases repeatedly
  let prev;
  do {
    prev = head;
    head = head
      .replace(/^(?:大肥鱼|小肥鱼|肥鱼|喂|诶|那个|顺便|帮我|麻烦|请问|请|给我|能不能|可以|想知道|我想|想问|问一下|问下|问|查一下|查下|查询|查|看一下|看下|看看|搜一下|搜|告诉我|说说|聊一下)[\s,，]*/g, '')
      .trim();
  } while (head !== prev);

  // Strip time/adverb phrases from either end of the candidate
  do {
    prev = head;
    head = head
      .replace(/^(?:今天|今日|明天|明日|后天|大后天|今晚|明早|明晚|现在|当前|目前|此刻|最近|这周|本周|下周|周末|未来(?:几天|三天|[2-7]天)?|一周|早上|上午|中午|下午|晚上|那|在)\s*/g, '')
      .replace(/(?:今天|今日|明天|明日|后天|大后天|今晚|明早|明晚|现在|当前|目前|此刻|最近|这周|本周|下周|周末|未来(?:几天|三天|[2-7]天)?|一周|早上|上午|中午|下午|晚上|那边|这边|这里|当地|外面|到底|是不是|会不会|有没有|大概|大概有|现在有|的|那边|那儿)\s*$/g, '')
      .trim();
  } while (head !== prev);

  head = head.replace(/^的+|的+$/g, '').trim();
  if (!head || head.length < 2 || head.length > 16) return '';
  if (PLACE_STOPWORDS.has(head) || PLACE_STOPWORDS.has(head.toLowerCase())) return '';
  // Reject strings containing verbs/digits that clearly aren't place names
  if (/[0-9]|[吃喝玩睡买看写打做开关去来走跑发给说问想觉得如果因为所以但是]/.test(head)) return '';
  return head;
}

module.exports = {
  fetchWeather,
  formatWeather,
  formatForecast,
  wantsWeather,
  wantsForecast,
  extractWeatherLocation,
  geocodePlace,
  locateByIp,
  locateByWindows,
  locateOrDefault,
  reverseGeocode,
  DEFAULT_LOCATION,
  WEATHER_CODES,
};
