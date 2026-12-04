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
// Used to enrich chat messages when the owner asks about the weather.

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

// Resolve the city from the public IP (ip-api.com: free, no key,
// 45 req/min). Cached for the process lifetime; falls back to the
// default location when the network is unavailable.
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

// Windows Geolocation (WiFi/network based, usually tens of metres to a few
// hundred metres accurate). Runs the WinRT helper through Windows PowerShell.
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

// Reverse geocode a coordinate to a readable city name (OpenStreetMap
// Nominatim, free; a descriptive User-Agent is required).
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
    } catch (error) {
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

async function fetchWeather(options = {}) {
  const lat = Number(options.latitude);
  const lon = Number(options.longitude);
  const latitude = Number.isFinite(lat) ? lat : DEFAULT_LOCATION.latitude;
  const longitude = Number.isFinite(lon) ? lon : DEFAULT_LOCATION.longitude;
  const timezone = String(options.timezone || DEFAULT_LOCATION.timezone);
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

// Lightweight keyword check so we only hit the network when it matters.
const WEATHER_PATTERN = /天气|气温|温度|下雨|下雪|晴天|阴天|多云|刮风|冷吗|热吗|多冷|多热|几度|多少度|weather|forecast/i;

const FORECAST_PATTERN = /预报|明天|后天|未来|这周|下周|周末|一周|几天|会不会下雨|要下雨|会下雨|带伞/i;

function wantsWeather(text) {
  return WEATHER_PATTERN.test(String(text || ''));
}

function wantsForecast(text) {
  return FORECAST_PATTERN.test(String(text || ''));
}

module.exports = {
  fetchWeather,
  formatWeather,
  formatForecast,
  wantsWeather,
  wantsForecast,
  locateByIp,
  locateByWindows,
  locateOrDefault,
  reverseGeocode,
  DEFAULT_LOCATION,
  WEATHER_CODES,
};
