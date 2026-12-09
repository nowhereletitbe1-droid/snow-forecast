/* 10日間 降雪予報 — Open-Meteo の複数モデルを統合 */
{
'use strict';
const API = 'https://api.open-meteo.com/v1/forecast';
const GSI = 'https://msearch.gsi.go.jp/address-search/AddressSearch';
const NOM = 'https://nominatim.openstreetmap.org/search';
const MODELS = [
  {id:'ecmwf_ifs025', name:'ECMWF', color:'#1565c0'},
  {id:'gfs_seamless', name:'GFS', color:'#e65100'},
  {id:'jma_seamless', name:'気象庁', color:'#c62828'},
  {id:'icon_seamless', name:'ICON', color:'#2e7d32'},
  {id:'gem_seamless', name:'GEM', color:'#6a1b9a'},
];
const PRESETS = [
  ['札幌',43.062,141.354],['ニセコ(倶知安)',42.901,140.759],['旭川',43.771,142.365],['青森・酸ヶ湯',40.648,140.848],
  ['蔵王',38.170,140.396],['湯沢',36.936,138.811],['白馬',36.698,137.862],['志賀高原',36.718,138.493],
  ['金沢',36.561,136.656],['高山',36.146,137.252],['東京',35.681,139.767],
];
const HV = ['temperature_2m','relative_humidity_2m','precipitation','rain','snowfall','snow_depth','weather_code',
  'wind_speed_10m','wind_gusts_10m','wind_direction_10m','freezing_level_height','temperature_850hPa','temperature_500hPa'];
const WIN = [6,12,24,48];
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d){ try{ const v = localStorage.getItem('snowfc.'+k); return v == null ? d : JSON.parse(v); }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem('snowfc.'+k, JSON.stringify(v)); }catch(e){} },
};

let loc = store.get('loc', {name:'ニセコ(倶知安)', lat:42.901, lon:140.759});
let enabled = store.get('models', MODELS.map(m => m.id));
let D = null;            // 統合データ
let chart = null, tab = 'pr';

/* ---------- UI: プリセット・モデル ---------- */
$('presets').innerHTML = PRESETS.map((p,i) => `<button type="button" class="ghost" data-i="${i}">${esc(p[0])}</button>`).join('');
$('presets').addEventListener('click', e => {
  const b = e.target.closest('button'); if(!b) return;
  const p = PRESETS[+b.dataset.i]; setLoc({name:p[0], lat:p[1], lon:p[2]});
});
$('models').innerHTML = '<span>使用モデル:</span>' + MODELS.map(m =>
  `<label><input type="checkbox" value="${m.id}" ${enabled.includes(m.id)?'checked':''}>${esc(m.name)}</label>`).join('');
$('models').addEventListener('change', () => {
  enabled = [...$('models').querySelectorAll('input:checked')].map(i => i.value);
  store.set('models', enabled); if(D) build(D.raw);
});
$('elev').value = loc.elev ?? '';

/* ---------- 地点検索: 内蔵スキー場一覧 → 国土地理院 住所検索 → OpenStreetMap ---------- */
const norm = t => String(t).normalize('NFKC').toLowerCase()
  .replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60)) // カタカナ→ひらがな
  .replace(/[\s・･.\-‐－]/g, '');
const strip = t => t.replace(/(すきーじょう|すのーりぞーと|すきーりぞーと|すのーぱーく|すきーぱーく|りぞーと|スキー場)$/, '');
const PREF = /(北海道|東京都|京都府|大阪府|.{2,3}県)/;
const SKIP = new Set(['amenity','shop','office','craft','building','healthcare','emergency','club','man_made','power','highway']);
function searchResorts(q){
  const n = strip(norm(q)); if(!n) return [];
  return RESORTS.filter(r => norm(r[0]).includes(n) || r[1].includes(n))
    .map(r => ({name:r[0], sub:`${r[4]}・スキー場`, lat:r[2], lon:r[3], ski:true}));
}
async function searchGSI(q){
  try{
    const j = await getJSON(`${GSI}?q=${encodeURIComponent(q)}`, 1);
    const all = (Array.isArray(j) ? j : []).map(f => ({name:f.properties.title, lat:+f.geometry.coordinates[1].toFixed(4), lon:+f.geometry.coordinates[0].toFixed(4)}));
    const addr = all.filter(r => PREF.test(r.name)).slice(0, 6).map(r => ({...r, sub:'住所（国土地理院）'}));
    const feat = all.filter(r => !PREF.test(r.name)).slice(0, 3).map(r => ({...r, sub:'地名・山・川など（国土地理院）'})); // 沢や岩などは3件まで
    return [...addr, ...feat];
  }catch(e){ return []; }
}
async function searchOSM(q){
  try{
    const p = new URLSearchParams({q, format:'jsonv2', countrycodes:'jp', 'accept-language':'ja', limit:10});
    const j = await getJSON(`${NOM}?${p}`, 1);
    return (Array.isArray(j) ? j : []).filter(r => !SKIP.has(r.category)).map(r => {
      const ski = r.type === 'ski_resort' || r.type === 'winter_sports' || r.category === 'aerialway';
      const pref = (r.display_name.match(PREF) || [''])[0];
      return {name:r.name || r.display_name.split(',')[0], sub:`${pref}${ski ? '・スキー場' : ''}（OpenStreetMap）`, lat:+(+r.lat).toFixed(4), lon:+(+r.lon).toFixed(4), ski};
    }).sort((a,b) => b.ski - a.ski);
  }catch(e){ return []; }
}
const near = (a, b) => Math.abs(a.lat - b.lat) < 0.02 && Math.abs(a.lon - b.lon) < 0.02;
$('sf').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('q').value.trim(); if(!q) return;
  const own = searchResorts(q);
  $('results').innerHTML = '<div>検索中…</div>';
  let ext = [];
  const tries = [q];
  if(!own.length && !/スキー|すきー|ski/i.test(q) && q.length <= 8) tries.push(q + ' スキー場'); // 「かぐら」→「かぐら スキー場」も探す
  const [g, ...o] = await Promise.all([searchGSI(q), ...tries.map(searchOSM)]);
  const exact = g.filter(r => r.name.endsWith(q)); // 市町村名などの完全一致を最優先
  ext = [...exact, ...o.flat().filter(r => r.ski), ...g.filter(r => !exact.includes(r)), ...o.flat().filter(r => !r.ski)];
  const list = [];
  for(const r of [...own, ...ext]) if(!list.some(x => near(x, r) || (x.name === r.name && Math.abs(x.lat - r.lat) < 0.1))) list.push(r);
  const show = list.slice(0, 8);
  if(!show.length){ $('results').innerHTML = '<div>見つかりませんでした。漢字やカタカナ、「〇〇スキー場」などでもお試しください。</div>'; return; }
  $('results').innerHTML = show.map((r,i) => `<button type="button" data-i="${i}">${esc(r.name)}　<span style="opacity:.7">${esc(r.sub)}</span></button>`).join('');
  $('results').onclick = ev => {
    const b = ev.target.closest('button'); if(!b) return;
    const r = show[+b.dataset.i]; $('results').innerHTML = '';
    setLoc({name:r.name, lat:r.lat, lon:r.lon});
  };
});
$('geo').addEventListener('click', () => {
  if(!navigator.geolocation){ status('この環境では現在地を取得できません', true); return; }
  navigator.geolocation.getCurrentPosition(
    p => setLoc({name:'現在地', lat:+p.coords.latitude.toFixed(3), lon:+p.coords.longitude.toFixed(3)}),
    () => status('現在地を取得できませんでした', true));
});
$('reload').addEventListener('click', () => load());
$('elev').addEventListener('change', () => { loc.elev = $('elev').value === '' ? null : +$('elev').value; store.set('loc', loc); load(); });
$('obs').addEventListener('input', () => { store.set('obs.'+key(), $('obs').value); if(D) render(); });

function key(){ return loc.lat.toFixed(2)+','+loc.lon.toFixed(2); }
function status(t, err){ $('status').textContent = t; $('status').style.color = err ? '#ffab91' : ''; }
function setLoc(l){
  loc = {...l, elev: $('elev').value === '' ? null : +$('elev').value};
  store.set('loc', loc); load(); markLoc();
}

/* ---------- 取得 ---------- */
async function getJSON(url, tries = 2){
  let last;
  for(let t = 0; t < tries; t++){
    try{
      const r = await fetch(url);
      let j = null; try{ j = await r.json(); }catch(e){}
      if(r.ok && j && !j.error) return j;
      last = new Error(j && j.reason ? j.reason : `HTTP ${r.status}`);
      if(r.status === 400 || /limit/i.test(last.message)) break; // 再試行しても無駄
    }catch(e){ last = new Error('NETWORK'); }
    await new Promise(ok => setTimeout(ok, 800*(t+1)));
  }
  throw last;
}
/* 複数モデルを models=a,b,c の1リクエストで取得し、モデル別に分ける。
   応答の変数名は「変数名_モデルID」になる（1モデルだけのときは接尾辞なし）。 */
function splitModels(o, ids, vars){
  const out = {}, errors = {};
  for(const id of ids){
    const hourly = {time: o.hourly.time};
    for(const v of vars) hourly[v] = o.hourly[v+'_'+id] ?? (ids.length === 1 ? o.hourly[v] : null) ?? null;
    // 結合リクエストでは、データの無いモデルもエラーにならず全て null で返る
    if(vars.every(v => !hourly[v] || hourly[v].every(x => x == null))) errors[id] = new Error('データなし');
    else out[id] = {...o, hourly};
  }
  return {out, errors};
}
async function fetchModels(base, ids, vars){ // 戻り値: {data: [地点ごとの {モデルID: 応答}], errors: {モデルID: Error}}
  const once = async list => {
    const p = new URLSearchParams(base); p.set('hourly', vars.join(',')); p.set('models', list.join(','));
    const j = await getJSON(`${API}?${p}`);
    return (Array.isArray(j) ? j : [j]).map(o => splitModels(o, list, vars));
  };
  let parts;
  try{ parts = await once(ids); }
  catch(e){
    // 通信不可・回数上限は個別に取り直しても同じなのでそのまま返す。それ以外（一部モデルが原因の400など）はモデル別に再取得
    if(ids.length === 1 || e.message === 'NETWORK' || /limit/i.test(e.message)) return {data: [], errors: Object.fromEntries(ids.map(id => [id, e]))};
    const res = await Promise.allSettled(ids.map(id => once([id])));
    const errors = {}; let data = null;
    res.forEach((r, k) => {
      if(r.status === 'rejected'){ errors[ids[k]] = r.reason; return; }
      data = data || r.value.map(() => ({}));
      r.value.forEach((x, i) => { Object.assign(data[i], x.out); Object.assign(errors, x.errors); });
    });
    return {data: data || [], errors};
  }
  const errors = {};
  parts.forEach(x => Object.assign(errors, x.errors));
  return {data: parts.map(x => x.out), errors};
}
function pointBase(){
  const p = {latitude:loc.lat, longitude:loc.lon, past_days:2, forecast_days:11, timezone:'auto', wind_speed_unit:'ms'};
  if(loc.elev != null) p.elevation = loc.elev;
  return p;
}
function why(errs){
  if(!errs.length) return 'データを取得できませんでした（モデルのデータがありません）';
  if(errs.every(e => e.message === 'NETWORK'))
    return '気象データのサーバーに接続できませんでした。アプリ内のファイルプレビュー画面では外部通信が遮断されるため表示できません。ファイルをダウンロードして Chrome や Safari などのブラウザで開いてください。オフラインの場合は通信状態を確認してください。';
  const m = errs.find(e => e.message !== 'NETWORK');
  if(/limit/i.test(m.message)) return 'Open-Meteo の利用回数上限に達しました（' + m.message + '）。時間をおいて再度お試しください。';
  return 'データを取得できませんでした: ' + m.message;
}
async function load(){
  $('obs').value = store.get('obs.'+key(), '');
  status(`${loc.name} の予報を取得中…`);
  const ids = MODELS.map(m => m.id);
  const {data, errors} = await fetchModels(pointBase(), ids, HV); // 5モデルを1回のリクエストで取得
  const raw = data[0] || {};
  const fails = ids.filter(id => !raw[id]).map(id => MODELS.find(m => m.id === id).name);
  const errs = Object.values(errors);
  if(!Object.keys(raw).length){
    const cached = store.get('cache', null);
    if(cached && cached.k === key()){
      build(cached.raw);
      status(why(errs) + `　※ ${new Date(cached.at).toLocaleString('ja-JP')} 取得の前回データを表示中`, true);
    } else status(why(errs), true);
    return;
  }
  store.set('cache', {k: key(), at: Date.now(), raw}); // 直近1地点のみ保存
  build(raw);
  const any = Object.values(raw)[0];
  status(`${loc.name}（${loc.lat.toFixed(3)}, ${loc.lon.toFixed(3)}・モデル標高 ${Math.round(any.elevation)}m）取得 ${new Date().toLocaleString('ja-JP')}` + (fails.length ? `　取得失敗: ${fails.join(', ')}` : ''));
  if(seen.coldmap) loadGrid();
  if(seen.snowmap) drawSnow();
}

/* ---------- 統合 ---------- */
const pick = (h, v, id) => h[v] ?? h[v+'_'+id] ?? null;
const mean = a => { const b = a.filter(x => x != null && !isNaN(x)); return b.length ? b.reduce((s,x)=>s+x,0)/b.length : null; };
const sum = a => a.reduce((s,x) => s + (x||0), 0);
const sumN = a => a.some(x => x != null) ? sum(a) : null; // データが全く無ければ null
const parseT = s => Date.UTC(+s.slice(0,4), +s.slice(5,7)-1, +s.slice(8,10), +s.slice(11,13), +s.slice(14,16));
function psnow(T, RH){ if(T == null) return null; RH = RH ?? 85; return 1/(1+Math.exp(-22+2.7*T+0.2*RH)); }
function ratio(T){ // 雪水比 cm/mm
  if(T == null) return 1; if(T >= 0) return 0.8; if(T >= -3) return 0.8 + (-T)/3*0.2;
  if(T >= -8) return 1 + (-3-T)/5*0.5; if(T >= -12) return 1.5 + (-8-T)/4*0.5; return 2;
}
function ptype(p, P){ if(P == null || P < 0.1) return 'none'; if(p == null) return 'none'; return p >= 0.7 ? 'snow' : p >= 0.3 ? 'mix' : 'rain'; }
const TNAME = {snow:'雪', mix:'みぞれ', rain:'雨', none:'降水なし'};
const pill = t => `<span class="pill p-${t}">${TNAME[t]}</span>`;

function build(raw){
  const ids = MODELS.map(m => m.id).filter(id => raw[id] && enabled.includes(id));
  const use = ids.length ? ids : Object.keys(raw);
  const base = raw[use[0]];
  const times = base.hourly.time;
  const n = times.length;
  const per = {};
  for(const id of use){
    const h = raw[id].hourly; const idx = new Map(h.time.map((t,i) => [t,i]));
    per[id] = {};
    for(const v of HV){
      const arr = pick(h, v, id);
      per[id][v] = times.map(t => { const i = idx.get(t); return arr && i != null ? arr[i] : null; });
    }
    per[id].snow_depth = per[id].snow_depth.map(x => x == null ? null : x*100);
    if(per[id].snowfall.every(x => x == null)) // 降雪量が無いモデルは降水量×判別で補う
      per[id].snowfall = per[id].precipitation.map((P,i) => P == null ? null : P*(psnow(per[id].temperature_2m[i], per[id].relative_humidity_2m[i])||0)*0.7);
  }
  const C = {};
  for(const v of HV) C[v] = times.map((_,i) => mean(use.map(id => per[id][v][i])));
  C.snowMin = times.map((_,i) => { const a = use.map(id => per[id].snowfall[i]).filter(x => x != null); return a.length ? Math.min(...a) : null; });
  C.ps = times.map((_,i) => psnow(C.temperature_2m[i], C.relative_humidity_2m[i]));
  C.type = times.map((_,i) => ptype(C.ps[i], C.precipitation[i]));
  C.est = times.map((_,i) => (C.precipitation[i]||0) * (C.ps[i]||0) * ratio(C.temperature_2m[i]));
  const off = base.utc_offset_seconds*1000;
  const x = times.map(parseT);
  const nowX = Date.now() + off;
  let now = 0; for(let i=0;i<n;i++) if(x[i] <= nowX) now = i;
  D = {raw, use, per, C, times, x, nowX, now, n, elev:base.elevation, tz:base.timezone_abbreviation};
  render();
}

/* ---------- 描画 ---------- */
const f1 = v => v == null ? '—' : (Math.abs(v) >= 10 ? Math.round(v) : Math.round(v*10)/10).toString();
const fT = v => v == null ? '—' : (Math.round(v*10)/10).toFixed(1);
const domType = (C, a, b) => { const c = {snow:0,mix:0,rain:0}; for(let i=a;i<b;i++) if(C.type[i] in c) c[C.type[i]] += C.precipitation[i]||0;
  const best = Object.entries(c).sort((p,q) => q[1]-p[1])[0]; return best[1] > 0.1 ? best[0] : 'none'; };
const typeMix = (C, a, b) => ['snow','mix','rain'].filter(t => { let s=0; for(let i=a;i<b;i++) if(C.type[i]===t) s+=C.precipitation[i]||0; return s >= 0.5; });

function depthNow(){
  const {C, per, use, now} = D;
  const obs = $('obs').value; const model = C.snow_depth[now];
  return {model, obs: obs === '' ? null : +obs, val: obs === '' ? model : +obs,
    n: use.filter(id => per[id].snow_depth[now] != null).length};
}
function projDepth(i){
  const d = depthNow(); const {C, now} = D;
  if(d.val == null || C.snow_depth[i] == null || C.snow_depth[now] == null) return C.snow_depth[i];
  return Math.max(0, d.val + C.snow_depth[i] - C.snow_depth[now]);
}

function render(){
  const {C, per, use, now, n} = D;
  $('place').textContent = `${loc.name}・標高 ${Math.round(D.elev)}m・${use.length}モデル統合`;
  const d = depthNow();
  $('depth').innerHTML = `${d.val == null ? '—' : Math.round(d.val)}<small>cm</small>`;
  $('depthNote').textContent = d.obs != null ? `実測値（モデル推定 ${f1(d.model)}cm）` : d.n ? `モデル推定（${d.n}モデル平均）` : '積雪データなし';
  $('nT').textContent = fT(C.temperature_2m[now]) + '℃';
  $('nW').textContent = `${f1(C.wind_speed_10m[now])} / ${f1(C.wind_gusts_10m[now])} m/s`;
  $('nP').innerHTML = C.precipitation[now] >= 0.1 ? `${pill(C.type[now])} ${f1(C.precipitation[now])}mm` : '<span style="font-size:16px">なし</span>';
  $('n850').textContent = fT(C.temperature_850hPa[now]) + '℃';
  $('n500').textContent = fT(C.temperature_500hPa[now]) + '℃';
  $('nFz').textContent = C.freezing_level_height[now] == null ? '—' : C.freezing_level_height[now] <= 0 ? '地表以下' : Math.round(C.freezing_level_height[now]) + 'm';

  $('fut').innerHTML = WIN.map(h => {
    const a = now+1, b = Math.min(n, now+1+h);
    const tot = sum(C.snowfall.slice(a,b));
    const ms = use.map(id => per[id].snowfall.slice(a,b)).filter(v => v.every(x => x != null)).map(sum);
    const tmin = Math.min(...C.temperature_2m.slice(a,b).filter(v => v != null));
    const g = Math.max(...C.wind_gusts_10m.slice(a,b).filter(v => v != null));
    const t850 = Math.min(...C.temperature_850hPa.slice(a,b).filter(v => v != null));
    const types = typeMix(C, a, b);
    return `<div class="tile"><div class="h">今後 ${h}時間</div><div class="v">${f1(tot)}<small>cm</small></div>
      <div class="r">モデル幅 ${ms.length ? f1(Math.min(...ms)) + '〜' + f1(Math.max(...ms)) + 'cm' : '—'}<br>判別式 ${f1(sum(C.est.slice(a,b)))}cm</div>
      <div class="t">${types.length ? types.map(pill).join('') : pill('none')}<span>最低 ${fT(tmin)}℃</span><span>瞬間 ${f1(g)}m/s</span><span>850hPa ${fT(t850)}℃</span>
      <span>積雪 ${f1(projDepth(b-1))}cm</span></div></div>`;
  }).join('');

  $('past').innerHTML = WIN.map(h => {
    const a = Math.max(0, now+1-h), b = now+1;
    const tot = sum(C.snowfall.slice(a,b)); const rain = sum(C.rain.slice(a,b));
    const d0 = C.snow_depth[a], d1 = C.snow_depth[now];
    const dd = d0 == null || d1 == null ? null : d1 - d0;
    const types = typeMix(C, a, b);
    return `<div class="tile"><div class="h">直近 ${h}時間</div><div class="v">${f1(tot)}<small>cm</small></div>
      <div class="r">積雪の増減 ${dd == null ? '—' : (dd >= 0 ? '+' : '') + f1(dd) + 'cm'}</div>
      <div class="t">${types.length ? types.map(pill).join('') : pill('none')}<span>雨 ${f1(rain)}mm</span><span>${h}h前の積雪 ${f1(d0)}cm</span></div></div>`;
  }).join('');

  renderDays(); renderTable(); renderChart();
}

function daily(){
  const {C, per, use, times, now} = D;
  const today = times[now].slice(0,10);
  const by = new Map();
  times.forEach((t,i) => { const k = t.slice(0,10); if(k < today) return; if(!by.has(k)) by.set(k, []); by.get(k).push(i); });
  return [...by.entries()].slice(0,10).map(([k, ix]) => {
    const g = v => ix.map(i => C[v][i]).filter(x => x != null);
    return {k, ix,
      snow: sum(ix.map(i => C.snowfall[i])), est: sum(ix.map(i => C.est[i])), rain: sum(ix.map(i => C.rain[i])),
      tmax: Math.max(...g('temperature_2m')), tmin: Math.min(...g('temperature_2m')),
      gust: Math.max(...g('wind_gusts_10m')), t850: Math.min(...g('temperature_850hPa')),
      type: domType(C, ix[0], ix[ix.length-1]+1), depth: projDepth(ix[ix.length-1]),
      models: Object.fromEntries(use.map(id => [id, sumN(ix.map(i => per[id].snowfall[i]))])),
    };
  });
}
const WD = '日月火水木金土';
function dlabel(k){ const dt = new Date(k+'T12:00:00Z'); const w = dt.getUTCDay();
  return {t:`${+k.slice(5,7)}/${+k.slice(8,10)}(${WD[w]})`, c: w===0 ? 'sun' : w===6 ? 'sat' : ''}; }

function renderDays(){
  const ds = daily(); const mx = Math.max(10, ...ds.map(d => d.snow));
  $('days').innerHTML = ds.map(d => { const l = dlabel(d.k);
    return `<div class="day"><div class="d ${l.c}">${l.t}</div>
      <div class="col"><i style="height:${(d.snow/mx*100).toFixed(1)}%"></i></div>
      <div class="sv">${f1(d.snow)}<small>cm</small></div><div>${pill(d.type)}</div>
      <div class="tmp"><span class="mx">${Math.round(d.tmax)}</span>/<span class="mn">${Math.round(d.tmin)}</span>℃</div>
      <div>瞬間${Math.round(d.gust)}m/s</div><div>850: ${Math.round(d.t850)}℃</div>
      <div>積雪${d.depth == null ? '—' : Math.round(d.depth)}cm</div></div>`; }).join('');
}
function renderTable(){
  const ds = daily(); const {use} = D;
  const name = id => MODELS.find(m => m.id === id).name;
  const head = `<thead><tr><th>モデル</th>${ds.map(d => `<th>${dlabel(d.k).t}</th>`).join('')}<th>10日計</th></tr></thead>`;
  const rows = use.map(id => `<tr><td>${esc(name(id))}</td>${ds.map(d => `<td>${f1(d.models[id])}</td>`).join('')}<td><b>${ds.every(d => d.models[id] != null) ? f1(sum(ds.map(d => d.models[id]))) : '—'}</b></td></tr>`);
  rows.push(`<tr><td><b>平均</b></td>${ds.map(d => `<td><b>${f1(d.snow)}</b></td>`).join('')}<td><b>${f1(sum(ds.map(d => d.snow)))}</b></td></tr>`);
  rows.push(`<tr><td>判別式</td>${ds.map(d => `<td>${f1(d.est)}</td>`).join('')}<td>${f1(sum(ds.map(d => d.est)))}</td></tr>`);
  rows.push(`<tr><td>雨 (mm)</td>${ds.map(d => `<td>${f1(d.rain)}</td>`).join('')}<td>${f1(sum(ds.map(d => d.rain)))}</td></tr>`);
  $('mt').innerHTML = head + '<tbody>' + rows.join('') + '</tbody>';
}

/* ---------- グラフ ---------- */
const probe = document.createElement('i'); probe.style.display = 'none'; document.body.appendChild(probe);
const css = v => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color || '#888'; };
const nowPlugin = {id:'now', beforeDatasetsDraw(c){
  if(!D) return; const {ctx, chartArea:a, scales:{x}} = c; const px = x.getPixelForValue(D.nowX);
  ctx.save(); ctx.fillStyle = 'rgba(128,128,128,.10)'; ctx.fillRect(a.left, a.top, Math.max(0, px-a.left), a.bottom-a.top);
  ctx.strokeStyle = css('--warn'); ctx.lineWidth = 1.5; ctx.setLineDash([4,3]);
  ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke(); ctx.restore(); }};
const fmtX = v => { const d = new Date(v); const h = d.getUTCHours();
  return h === 0 ? `${d.getUTCMonth()+1}/${d.getUTCDate()}(${WD[d.getUTCDay()]})` : `${h}時`; };
function renderChart(){
  if(!D || !window.Chart) return;
  const {C, per, use, x, now} = D;
  const pts = arr => x.map((t,i) => ({x:t, y:arr[i]}));
  const ink = css('--ink'), mute = css('--mute'), line = css('--line');
  let ds = [], y = {}, note = '';
  const mcol = id => MODELS.find(m => m.id === id).color;
  if(tab === 'pr'){
    let acc = 0; const cum = x.map((t,i) => i <= now ? null : (acc += C.snowfall[i]||0));
    ds = [
      {type:'bar', label:'降雪 cm/h (平均)', data:pts(C.snowfall), backgroundColor:css('--snow'), yAxisID:'y', stack:'s'},
      {type:'bar', label:'雨 mm/h', data:pts(C.rain.map((r,i) => C.type[i]==='snow' ? 0 : r)), backgroundColor:css('--rain'), yAxisID:'y', stack:'s'},
      {type:'line', label:'今後の積算降雪 cm', data:pts(cum), borderColor:ink, borderWidth:2, pointRadius:0, yAxisID:'y2'},
      ...use.map(id => { let a = 0; return {type:'line', label:`${MODELS.find(m=>m.id===id).name} 積算`, data:pts(x.map((t,i) => i <= now ? null : (a += per[id].snowfall[i]||0))),
        borderColor:mcol(id), borderWidth:1, borderDash:[4,3], pointRadius:0, yAxisID:'y2'}; }),
    ];
    y = {y:{title:{display:true,text:'cm/h・mm/h'}, beginAtZero:true, stacked:true}, y2:{position:'right', beginAtZero:true, title:{display:true,text:'積算 cm'}, grid:{display:false}}};
    note = '点線は各モデルの積算降雪。';
  } else if(tab === 'sd'){
    ds = [
      ...use.filter(id => per[id].snow_depth.some(v => v != null)).map(id => ({type:'line', label:MODELS.find(m=>m.id===id).name, data:pts(per[id].snow_depth), borderColor:mcol(id), borderWidth:1.2, pointRadius:0})),
      {type:'line', label:'予測積雪（実測補正）', data:pts(x.map((t,i) => i < now ? null : projDepth(i))), borderColor:ink, borderWidth:3, pointRadius:0},
    ];
    y = {y:{beginAtZero:true, title:{display:true,text:'積雪深 cm'}}};
    note = $('obs').value === '' ? '実測値を入力すると太線が実測基準の予測になります。' : `実測 ${$('obs').value}cm を基準にモデルの増減を適用。`;
  } else if(tab === 'tp'){
    const flat = v => x.map(t => ({x:t, y:v}));
    ds = [
      {type:'line', label:'地上気温', data:pts(C.temperature_2m), borderColor:css('--warn'), borderWidth:2, pointRadius:0},
      {type:'line', label:'850hPa 気温', data:pts(C.temperature_850hPa), borderColor:css('--accent'), borderWidth:2.5, pointRadius:0},
      {type:'line', label:'500hPa 気温', data:pts(C.temperature_500hPa), borderColor:css('--mix'), borderWidth:2, pointRadius:0, yAxisID:'y3'},
      {type:'line', label:'850hPa −6℃ (平地雪の目安)', data:flat(-6), borderColor:'#42a5f5', borderDash:[6,4], borderWidth:1, pointRadius:0},
      {type:'line', label:'850hPa −12℃ (大雪の目安)', data:flat(-12), borderColor:'#283593', borderDash:[6,4], borderWidth:1, pointRadius:0},
      {type:'line', label:'0℃高度 m', data:pts(C.freezing_level_height), borderColor:mute, borderWidth:1, pointRadius:0, yAxisID:'y2', hidden:true},
    ];
    y = {y:{title:{display:true,text:'地上・850hPa ℃'}}, y3:{position:'right', title:{display:true,text:'500hPa ℃'}, grid:{display:false}},
         y2:{position:'right', display:'auto', title:{display:true,text:'0℃高度 m'}, grid:{display:false}}};
    note = '目安: 850hPa −6℃以下で平地でも雪、−12℃以下で日本海側の大雪、500hPa −30℃以下は強い寒気、−36℃以下は非常に強い寒気。';
  } else {
    ds = [
      {type:'line', label:'風速 m/s', data:pts(C.wind_speed_10m), borderColor:css('--accent'), borderWidth:2,
        pointRadius:x.map((t,i) => i%6 === 0 ? 5 : 0), pointStyle:'triangle', pointRotation:C.wind_direction_10m.map(d => (d ?? 0)+180)},
      {type:'line', label:'最大瞬間風速 m/s', data:pts(C.wind_gusts_10m), borderColor:css('--warn'), borderWidth:1.5, pointRadius:0},
    ];
    y = {y:{beginAtZero:true, title:{display:true,text:'m/s'}}};
    note = '三角は風の吹いていく向き（6時間毎）。10m/s以上で吹雪・視程悪化に注意。';
  }
  $('chartNote').textContent = note;
  for(const k in y){ y[k].ticks = {color:mute}; y[k].grid = y[k].grid || {color:line}; y[k].title.color = mute; }
  const cfg = {data:{datasets:ds}, plugins:[nowPlugin], options:{
    responsive:true, maintainAspectRatio:false, animation:false, parsing:true, interaction:{mode:'index', intersect:false},
    scales:{x:{type:'linear', min:x[0], max:x[x.length-1], ticks:{color:mute, stepSize:6*3600e3, callback:fmtX, maxRotation:0, autoSkip:true}, grid:{color:line}}, ...y},
    plugins:{legend:{labels:{color:ink, boxWidth:14, font:{size:12}}}, tooltip:{callbacks:{title:it => { const d = new Date(it[0].parsed.x);
      return `${d.getUTCMonth()+1}/${d.getUTCDate()}(${WD[d.getUTCDay()]}) ${d.getUTCHours()}時`; }}}}}};
  if(chart) chart.destroy();
  chart = new Chart($('chart'), cfg);
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if(!b) return;
  tab = b.dataset.c; $('tabs').querySelectorAll('button').forEach(x => x.setAttribute('aria-selected', x === b)); renderChart(); });

/* ---------- 寒気マップ ---------- */
const G = {lat0:20, lat1:52.5, lon0:114, lon1:159, step:2.5};
G.nx = (G.lon1-G.lon0)/G.step+1; G.ny = (G.lat1-G.lat0)/G.step+1;
const LAYERS = {
  t850:{v:'temperature_850hPa', lo:-36, hi:24, step:3, keys:[-6,-12,-18,-24], name:'850hPa 気温', unit:'℃',
    key:'太線: −6℃(平地で雪) / −12℃(大雪) / −18℃・−24℃(非常に強い寒気)'},
  t500:{v:'temperature_500hPa', lo:-54, hi:0, step:3, keys:[-30,-36,-42], name:'500hPa 気温', unit:'℃',
    key:'太線: −30℃(強い寒気) / −36℃(大雪の目安) / −42℃(記録的寒気)'},
  z500:{v:'temperature_500hPa', lo:-54, hi:0, step:3, keys:[-30,-36], z:true, name:'500hPa 気温・高度', unit:'℃',
    key:'黒線: 500hPa高度(60m毎)、谷(トラフ)の南下は寒気の流入を示します。色: 500hPa気温'},
};
const gridCache = {};
let map = null, gLayer = null, locMarker = null, gTimes = [], gIdx = 0, playT = null, gNowIdx = 0;
const JAPAN = [[30.5, 128.5], [45.8, 146.5]];
const SNOWAREA = [[34.6, 136.0], [45.6, 145.8]]; // 降雪予報マップの表示範囲（近畿以西は対象外）
function addBase(m){ // 地理院タイル（淡色地図）。読み込めない場合は OpenStreetMap に自動で切替
  const gsi = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {maxZoom:12, maxNativeZoom:18,
    attribution:'<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>'}).addTo(m);
  let errs = 0, ok = 0;
  gsi.on('tileload', () => ok++);
  gsi.on('tileerror', () => { if(++errs >= 6 && ok === 0){ m.removeLayer(gsi);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:12,
      attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'}).addTo(m); } });
}
function initMap(){
  if(map || !window.L) return;
  map = L.map('map', {zoomSnap:0.25, minZoom:3, maxBounds:[[G.lat0-4, G.lon0-6],[G.lat1+4, G.lon1+6]]}).fitBounds(JAPAN);
  addBase(map);
  map.createPane('fill'); map.getPane('fill').style.zIndex = 350; map.getPane('fill').style.mixBlendMode = 'multiply';
  map.createPane('iso'); map.getPane('iso').style.zIndex = 450;
  map.on('click', e => {
    const v = sampleAt(e.latlng.lat, e.latlng.lng); const L0 = LAYERS[$('mlayer').value];
    const el = document.createElement('div');
    el.innerHTML = `<b>${e.latlng.lat.toFixed(2)}, ${e.latlng.lng.toFixed(2)}</b><br>${esc(L0.name)}: ${v == null ? '—' : v.toFixed(1)+L0.unit}<br>`;
    const b = document.createElement('button'); b.textContent = 'この地点の予報を表示'; b.style.cssText = 'min-height:34px;margin-top:6px;font-size:13px';
    b.onclick = () => { map.closePopup(); setLoc({name:`地図選択 ${e.latlng.lat.toFixed(2)},${e.latlng.lng.toFixed(2)}`, lat:+e.latlng.lat.toFixed(3), lon:+e.latlng.lng.toFixed(3)}); };
    el.appendChild(b); L.popup().setLatLng(e.latlng).setContent(el).openOn(map);
  });
  markLoc();
}
function markLoc(){
  if(!map) return;
  if(locMarker) locMarker.remove();
  locMarker = L.circleMarker([loc.lat, loc.lon], {radius:7, color:'#000', weight:2, fillColor:'#fff', fillOpacity:1, pane:'iso'}).addTo(map).bindTooltip(loc.name);
}
async function loadGrid(){
  initMap();
  const model = $('mmodel').value;
  const gsaved = store.get('grid', null); // 1時間以内のデータは再利用
  if(!gridCache[model] && gsaved && gsaved.model === model && gsaved.g === G.nx*G.ny && Date.now() - gsaved.at < 3600e3){
    gridCache[model] = gsaved.d; $('mstat').textContent = `格子 ${G.step}° 間隔・${G.nx*G.ny}点・時刻は日本時間`;
  }
  if(!gridCache[model]){
    $('mstat').textContent = '格子点データを取得中…';
    const pts = []; for(let j=0;j<G.ny;j++) for(let i=0;i<G.nx;i++) pts.push([G.lat0+j*G.step, G.lon0+i*G.step]);
    const chunks = []; for(let k=0;k<pts.length;k+=80) chunks.push(pts.slice(k, k+80));
    try{
      const parts = await Promise.all(chunks.map(async c => {
        const p = new URLSearchParams({latitude:c.map(q=>q[0]).join(','), longitude:c.map(q=>q[1]).join(','),
          hourly:'temperature_850hPa,temperature_500hPa,geopotential_height_500hPa', models:model, forecast_days:11, past_days:1, timezone:'Asia/Tokyo'});
        const j = await getJSON(`${API}?${p}`);
        return Array.isArray(j) ? j : [j];
      }));
      const all = parts.flat(); const t = all[0].hourly.time;
      const keep = t.map((s,i) => [s,i]).filter(([s]) => +s.slice(11,13) % 6 === 0);
      const get = (o, v) => o.hourly[v] ?? o.hourly[v+'_'+model];
      gridCache[model] = {times: keep.map(k => k[0]), vals: Object.fromEntries(['temperature_850hPa','temperature_500hPa','geopotential_height_500hPa']
        .map(v => [v, keep.map(([,i]) => all.map(o => { const a = get(o, v); return a ? a[i] : null; }))]))};
      store.set('grid', {model, g: G.nx*G.ny, at: Date.now(), d: gridCache[model]});
      $('mstat').textContent = `格子 ${G.step}° 間隔・${pts.length}点・時刻は日本時間`;
    }catch(err){ $('mstat').textContent = '格子点データの取得に失敗: ' + (err.message === 'NETWORK' ? '通信できません' : err.message); return; }
  }
  const gc = gridCache[model]; gTimes = gc.times;
  const nowS = new Date(Date.now() + 9*3600e3).toISOString().slice(0,13);
  gNowIdx = Math.max(0, gTimes.findIndex(t => t.slice(0,13) >= nowS) - 1);
  $('mslider').max = gTimes.length - 1;
  if(!loadGrid.done){ gIdx = gNowIdx; loadGrid.done = true; }
  gIdx = Math.min(gIdx, gTimes.length - 1); $('mslider').value = gIdx;
  drawGrid();
}
function field(v){
  const gc = gridCache[$('mmodel').value]; if(!gc) return null;
  return gc.vals[v][gIdx];
}
function sampleAt(lat, lon){
  const a = field(LAYERS[$('mlayer').value].v); if(!a) return null;
  const fx = (lon-G.lon0)/G.step, fy = (lat-G.lat0)/G.step;
  if(fx < 0 || fy < 0 || fx > G.nx-1 || fy > G.ny-1) return null;
  const i = Math.min(G.nx-2, Math.floor(fx)), j = Math.min(G.ny-2, Math.floor(fy)), u = fx-i, w = fy-j;
  const g = (ii,jj) => a[jj*G.nx+ii];
  return g(i,j)*(1-u)*(1-w) + g(i+1,j)*u*(1-w) + g(i,j+1)*(1-u)*w + g(i+1,j+1)*u*w;
}
function upsample(a, k){ // 双線形補間で k 倍に細分化（y は南→北）
  const nx = (G.nx-1)*k+1, ny = (G.ny-1)*k+1, out = new Float64Array(nx*ny);
  for(let y=0;y<ny;y++) for(let x=0;x<nx;x++){
    const fx = x/k, fy = y/k, i = Math.min(G.nx-2, Math.floor(fx)), j = Math.min(G.ny-2, Math.floor(fy)), u = fx-i, w = fy-j;
    const g = (ii,jj) => a[jj*G.nx+ii] ?? NaN;
    out[y*nx+x] = g(i,j)*(1-u)*(1-w) + g(i+1,j)*u*(1-w) + g(i,j+1)*(1-u)*w + g(i+1,j+1)*u*w;
  }
  return {nx, ny, out, k};
}
function toGeo(geom, U){ // d3.contours の格子座標 → 経緯度
  const s = G.step/U.k;
  const conv = c => [G.lon0 + Math.max(0, Math.min(U.nx-1, c[0]-0.5))*s, G.lat0 + Math.max(0, Math.min(U.ny-1, c[1]-0.5))*s];
  return {type:'MultiPolygon', coordinates: geom.coordinates.map(poly => poly.map(ring => ring.map(conv)))};
}
function isoLines(geom, U){ // 境界上の辺を除いた等値線
  const lines = []; const e = 0.51, on = c => c[0] <= e || c[1] <= e || c[0] >= U.nx-e || c[1] >= U.ny-e;
  const s = G.step/U.k, conv = c => [G.lat0 + (c[1]-0.5)*s, G.lon0 + (c[0]-0.5)*s];
  for(const poly of geom.coordinates) for(const ring of poly){
    let cur = [];
    for(let i=1;i<ring.length;i++){
      const a = ring[i-1], b = ring[i];
      if(on(a) && on(b)){ if(cur.length > 1) lines.push(cur); cur = []; continue; }
      if(!cur.length) cur.push(conv(a)); cur.push(conv(b));
    }
    if(cur.length > 1) lines.push(cur);
  }
  return lines;
}
function drawGrid(){
  if(!map) return;
  const L0 = LAYERS[$('mlayer').value]; const a = field(L0.v);
  if(gLayer) gLayer.remove(); gLayer = L.layerGroup().addTo(map);
  const t = gTimes[gIdx] || '';
  const dt = new Date(t.slice(0,10)+'T12:00:00Z');
  const rel = Math.round((gIdx - gNowIdx)*6);
  $('mtime').textContent = t ? `${+t.slice(5,7)}/${+t.slice(8,10)}(${WD[dt.getUTCDay()]}) ${+t.slice(11,13)}時 JST（${rel >= 0 ? '+' : ''}${rel}h）` : '—';
  const thr = d3.range(L0.lo, L0.hi + L0.step, L0.step);
  const col = v => d3.interpolateSpectral(1 - Math.max(0, Math.min(1, (v - L0.lo)/(L0.hi - L0.lo))));
  $('mleg').innerHTML = thr.slice(0,-1).map(v => `<i style="background:${col(v + L0.step/2)}"></i>`).join('');
  $('mlegl').innerHTML = `<span>${L0.lo}${L0.unit}</span><span>${(L0.lo+L0.hi)/2}</span><span>${L0.hi}${L0.unit}</span>`;
  $('mkey').textContent = L0.key;
  if(!a || a.some(v => v == null)){ $('mval').textContent = 'このモデル・時刻のデータがありません'; return; }
  const U = upsample(a, 4);
  const bands = d3.contours().size([U.nx, U.ny]).thresholds([-999, ...thr])(Array.from(U.out));
  for(const b of bands){
    if(!b.coordinates.length) continue;
    const c = b.value === -999 ? col(L0.lo - 1) : col(b.value + L0.step/2);
    L.geoJSON(toGeo(b, U), {pane:'fill', style:{stroke:false, fillColor:c, fillOpacity:0.75}, interactive:false}).addTo(gLayer);
  }
  const lab = (pts, text) => { const m = pts[Math.floor(pts.length/2)];
    L.marker(m, {icon:L.divIcon({className:'lbl', html:esc(text), iconSize:null}), interactive:false, pane:'iso'}).addTo(gLayer); };
  for(const kv of L0.keys){
    const g = d3.contours().size([U.nx, U.ny]).thresholds([kv])(Array.from(U.out))[0];
    const ls = isoLines(g, U);
    ls.forEach(p => L.polyline(p, {color: kv <= -12 || kv <= -36 ? '#1a237e' : '#0d47a1', weight: 3, pane:'iso', interactive:false}).addTo(gLayer));
    const longest = ls.sort((p,q) => q.length - p.length)[0]; if(longest) lab(longest, kv + '℃');
  }
  if(L0.z){
    const z = field('geopotential_height_500hPa');
    if(z && !z.some(v => v == null)){
      const UZ = upsample(z, 4); const zl = d3.range(4800, 6000, 60);
      for(const g of d3.contours().size([UZ.nx, UZ.ny]).thresholds(zl)(Array.from(UZ.out))){
        const ls = isoLines(g, UZ); const w = g.value % 300 === 0 ? 2 : 1;
        ls.forEach(p => L.polyline(p, {color:'#111', weight:w, opacity:.8, pane:'iso', interactive:false}).addTo(gLayer));
        const longest = ls.sort((p,q) => q.length - p.length)[0]; if(longest && g.value % 120 === 0) lab(longest, g.value + 'm');
      }
    }
  }
  const v = sampleAt(loc.lat, loc.lon);
  $('mval').textContent = v == null ? '選択地点は作図範囲外です' : `${loc.name}: ${L0.name} ${v.toFixed(1)}${L0.unit}`;
}
$('mslider').addEventListener('input', () => { gIdx = +$('mslider').value; drawGrid(); });
$('mprev').addEventListener('click', () => { gIdx = Math.max(0, gIdx-1); $('mslider').value = gIdx; drawGrid(); });
$('mnext').addEventListener('click', () => { gIdx = Math.min(gTimes.length-1, gIdx+1); $('mslider').value = gIdx; drawGrid(); });
$('mlayer').addEventListener('change', drawGrid);
$('mmodel').addEventListener('change', loadGrid);
$('mplay').addEventListener('click', () => {
  if(playT){ clearInterval(playT); playT = null; $('mplay').textContent = '再生'; return; }
  $('mplay').textContent = '停止';
  playT = setInterval(() => { gIdx = (gIdx + 1) % gTimes.length; $('mslider').value = gIdx; drawGrid(); }, 700);
});

/* ---------- 降雪予報マップ（棒グラフ） ---------- */
const SPTS = [ // 北海道・東北・関東・甲信越・北陸・東海の主要都市・豪雪地・スキー場
  ['稚内',45.415,141.673], ['名寄',44.356,142.463], ['留萌',43.941,141.637], ['羽幌',44.363,141.700], ['紋別',44.356,143.354],
  ['網走',44.020,144.273], ['北見',43.804,143.896], ['ウトロ',44.070,144.993], ['根室',43.330,145.583], ['中標津',43.555,145.009],
  ['弟子屈',43.485,144.459], ['釧路',42.985,144.381], ['旭川',43.771,142.365], ['層雲峡',43.722,142.952], ['富良野',43.342,142.383],
  ['トマム',43.064,142.636], ['帯広',42.924,143.196], ['広尾',42.286,143.312], ['浦河',42.168,142.768], ['夕張',43.057,141.974],
  ['岩見沢',43.196,141.776], ['札幌',43.062,141.354], ['小樽',43.191,140.994], ['苫小牧',42.634,141.605], ['室蘭',42.315,140.974],
  ['留寿都',42.744,140.879], ['倶知安',42.901,140.759], ['寿都',42.791,140.229], ['江差',41.869,140.127], ['函館',41.769,140.729],
  ['むつ',41.293,141.183], ['青森',40.822,140.747], ['酸ヶ湯',40.648,140.848], ['弘前',40.603,140.464], ['深浦',40.646,139.928],
  ['八戸',40.512,141.488], ['鹿角',40.216,140.788], ['能代',40.212,140.027], ['秋田',39.720,140.103], ['安比高原',40.006,140.959],
  ['田沢湖',39.700,140.731], ['雫石',39.696,140.975], ['盛岡',39.702,141.154], ['宮古',39.641,141.957], ['横手',39.311,140.553],
  ['湯沢(秋田)',39.164,140.495], ['酒田',38.914,139.836], ['新庄',38.765,140.301], ['鶴岡',38.727,139.827], ['肘折',38.597,140.164],
  ['古川',38.571,140.955], ['山形',38.240,140.363], ['仙台',38.268,140.872], ['蔵王',38.170,140.396], ['白石',38.003,140.620],
  ['米沢',37.922,140.117], ['福島',37.750,140.468], ['猪苗代',37.558,140.105], ['会津若松',37.495,139.930], ['郡山',37.400,140.360],
  ['只見',37.350,139.317], ['白河',37.126,140.211], ['いわき',37.050,140.888], ['那須',37.100,139.980], ['日光',36.750,139.599],
  ['片品',36.776,139.231], ['みなかみ',36.678,138.999], ['草津',36.621,138.596], ['宇都宮',36.555,139.883], ['水戸',36.366,140.471],
  ['前橋',36.391,139.061], ['熊谷',36.147,139.388], ['秩父',35.992,139.086], ['千葉',35.605,140.123], ['東京',35.681,139.767],
  ['八王子',35.666,139.316], ['横浜',35.444,139.638], ['箱根',35.232,139.107], ['佐渡',38.031,138.238], ['村上',38.224,139.480],
  ['新発田',37.948,139.327], ['新潟',37.916,139.036], ['長岡',37.446,138.851], ['小千谷',37.314,138.795], ['魚沼',37.229,138.958],
  ['十日町',37.128,138.756], ['津南',37.013,138.651], ['湯沢',36.936,138.811], ['上越',37.104,138.248], ['糸魚川',37.039,137.863],
  ['妙高',36.890,138.198], ['野沢温泉',36.923,138.445], ['飯山',36.851,138.366], ['志賀高原',36.718,138.493], ['長野',36.651,138.181],
  ['白馬',36.698,137.862], ['大町',36.503,137.851], ['松本',36.238,137.972], ['軽井沢',36.348,138.597], ['諏訪',36.039,138.113],
  ['開田高原',35.930,137.613], ['飯田',35.515,137.821], ['甲府',35.662,138.568], ['河口湖',35.500,138.755], ['輪島',37.390,136.899],
  ['魚津',36.827,137.409], ['富山',36.695,137.214], ['立山',36.584,137.462], ['金沢',36.561,136.656], ['小松',36.402,136.453],
  ['白川郷',36.257,136.906], ['白峰',36.170,136.623], ['高山',36.146,137.252], ['福井',36.064,136.219], ['大野',35.980,136.487],
  ['敦賀',35.645,136.056], ['郡上',35.749,136.964], ['岐阜',35.423,136.760], ['関ケ原',35.362,136.467], ['名古屋',35.181,136.906],
  ['静岡',34.975,138.383], ['伊賀',34.769,136.130], ['津',34.730,136.509],
];
const SV = ['snowfall','rain','snow_depth'];
const snowCache = {};
let smap = null, sMarks = [], S = null, sIdx = 0, sPlay = null;
async function fetchSnowModels(ids){ // 100地点ずつ、全モデルを1リクエストで取得 → {モデルID: [地点ごと {time, snowfall, rain, snow_depth}]}
  const by = Object.fromEntries(ids.map(id => [id, []])), errors = {};
  const base = {past_days:2, forecast_days:11, timezone:'Asia/Tokyo'};
  for(let k = 0; k < SPTS.length; k += 100){ // URLが長くなりすぎないよう100地点ずつ
    const c = SPTS.slice(k, k+100);
    const {data, errors: e} = await fetchModels({...base, latitude:c.map(q => q[1]).join(','), longitude:c.map(q => q[2]).join(',')}, ids, SV);
    Object.assign(errors, e);
    for(const id of ids){
      if(!by[id]) continue;
      if(data.length !== c.length || data.some(d => !d[id])){ delete by[id]; continue; } // 一部の地点で欠けたモデルは使わない
      for(const d of data){ const h = d[id].hourly; by[id].push({time:h.time, ...Object.fromEntries(SV.map(v => [v, h[v] || []]))}); }
    }
  }
  return {by, errors};
}
async function loadSnowMap(){
  initSnowMap();
  const sel = $('smodel').value;
  const saved = store.get('smap', null); // 1時間以内に取得したデータは再利用（API回数の節約）
  if(!snowCache[sel] && saved && saved.sel === sel && saved.n === SPTS.length && Date.now() - saved.at < 3600e3){
    snowCache[sel] = saved.d; $('sstat').textContent = `${saved.d.models}モデル${sel === 'avg' ? '平均' : ''}・${SPTS.length}地点・${new Date(saved.at).toLocaleTimeString('ja-JP', {hour:'2-digit', minute:'2-digit'})}取得`;
  }
  if(!snowCache[sel]){
    $('sstat').textContent = `${SPTS.length}地点の予報データを取得中…`;
    const ids = sel === 'avg' ? MODELS.map(m => m.id) : [sel];
    const {by, errors} = await fetchSnowModels(ids);
    const ok = Object.values(by);
    if(!ok.length){ const e = Object.values(errors); $('sstat').textContent = e.length ? why(e) : 'データを取得できませんでした'; return; }
    const times = ok[0][0].time;
    const pts = SPTS.map((_,k) => {
      const o = {};
      for(const v of SV) o[v] = times.map((t,i) => mean(ok.map(m => m[k][v][i])));
      o.snow_depth = o.snow_depth.map(v => v == null ? null : Math.round(v*1000)/10);
      o.snowfall = o.snowfall.map(v => v == null ? null : Math.round(v*100)/100);
      o.rain = o.rain.map(v => v == null ? null : Math.round(v*10)/10);
      return o;
    });
    snowCache[sel] = {times, pts, models: ok.length};
    store.set('smap', {sel, n: SPTS.length, at: Date.now(), d: snowCache[sel]});
    $('sstat').textContent = `${ok.length}モデル${sel === 'avg' ? '平均' : ''}・${SPTS.length}地点・時刻は日本時間`;
  }
  S = snowCache[sel];
  { const nowS = new Date(Date.now() + 9*3600e3).toISOString().slice(0,13); S.now = 0; S.times.forEach((t,i) => { if(t.slice(0,13) <= nowS) S.now = i; }); }
  const steps = Math.floor((S.times.length - 1 - S.now)/3);
  $('sslider').max = steps;
  if(!loadSnowMap.done){ sIdx = Math.min(steps, 8); loadSnowMap.done = true; } // 初期表示: 24時間後
  sIdx = Math.min(sIdx, steps); $('sslider').value = sIdx;
  S.scale = {}; drawSnow();
}
function sVal(p, i, mode){
  if(mode === 'depth') return {s: p.snow_depth[i], r: null};
  const a = mode === 'cum' ? S.now + 1 : Math.max(0, i + 1 - +mode);
  if(i < a) return {s: 0, r: 0};
  return {s: sum(p.snowfall.slice(a, i+1)), r: sum(p.rain.slice(a, i+1))};
}
function sScale(mode){ // 期間を通した最大値で棒の高さを固定（アニメーション時に比較しやすく）
  if(S.scale[mode]) return S.scale[mode];
  let mx = 0, rx = 0; // 降雪と雨は別々の目盛り
  for(let i = S.now; i < S.times.length; i += 3) for(const p of S.pts){ const v = sVal(p, i, mode); mx = Math.max(mx, v.s || 0); rx = Math.max(rx, v.r || 0); }
  return S.scale[mode] = {s: Math.max(mode === 'depth' ? 50 : 10, mx), r: Math.max(20, rx)};
}
function initSnowMap(){
  if(smap || !window.L) return;
  smap = L.map('smap', {zoomSnap:0.25, minZoom:4, maxBounds:[[30,128],[50,156]]}).fitBounds(SNOWAREA);
  addBase(smap);
  const H = 150;
  sMarks = SPTS.map((q,k) => {
    const html = `<div class="sbw"><span class="sbl"></span><div class="sbb"><div class="sbs"></div><div class="sbr"></div></div><div class="sbd"></div></div>`;
    const m = L.marker([q[1], q[2]], {icon:L.divIcon({className:'sb', html, iconSize:[40,H], iconAnchor:[20,H-4]}), title:q[0], riseOnHover:true}).addTo(smap);
    m.on('click', () => { setLoc({name:q[0], lat:q[1], lon:q[2]}); scrollTo({top:0, behavior:'smooth'}); });
    return m;
  });
  smap.on('zoomend', drawSnow);
}
function drawSnow(){
  if(!smap || !S) return;
  const mode = $('smode').value, i = S.now + sIdx*3, t = S.times[i];
  const dt = new Date(t.slice(0,10)+'T12:00:00Z'), rel = sIdx*3;
  $('stime').textContent = `${+t.slice(5,7)}/${+t.slice(8,10)}(${WD[dt.getUTCDay()]}) ${+t.slice(11,13)}時（+${rel}h）`;
  const fmt = s => `${+s.slice(5,7)}/${+s.slice(8,10)} ${+s.slice(11,13)}時`;
  $('sspan').textContent = mode === 'depth' ? 'この時刻の予想積雪深（モデル値）'
    : mode === 'cum' ? `現在（${fmt(S.times[S.now])}）からこの時刻までの合計`
    : `${fmt(S.times[Math.max(0, i - +mode)])} 〜 ${fmt(t)} の${mode}時間合計`;
  const sc = sScale(mode), mx = sc.s, px = 110/mx, rpx = 60/sc.r, showAll = smap.getZoom() >= 6;
  $('sscale').textContent = mode === 'depth' ? `棒の最大 = ${f1(mx)}cm` : `棒の最大: 雪 ${f1(mx)}cm・雨 ${f1(sc.r)}mm`;
  const vals = S.pts.map(p => sVal(p, i, mode));
  const lk = key();
  sMarks.forEach((m,k) => {
    const el = m.getElement(); if(!el) return; const v = vals[k];
    const hs = (v.s||0) >= 0.05 ? Math.max(2, v.s*px) : 0, hr = mode !== 'depth' && (v.r||0) >= 0.5 ? Math.max(2, v.r*rpx) : 0;
    const bs = el.querySelector('.sbs'), br = el.querySelector('.sbr');
    bs.style.height = hs + 'px'; bs.style.visibility = hs ? 'visible' : 'hidden';
    br.style.height = hr + 'px'; br.style.visibility = hr ? 'visible' : 'hidden';
    br.title = hr ? `雨 ${f1(v.r)}mm` : '';
    const big = (v.s||0) >= (mode === 'depth' ? 1 : 0.5);
    el.querySelector('.sbl').textContent = v.s == null ? '' : big && (showAll || v.s >= Math.max(1, mx*0.15)) ? f1(v.s) : '';
    el.querySelector('.sbw').classList.toggle('cur', SPTS[k][1].toFixed(2)+','+SPTS[k][2].toFixed(2) === lk);
    m.setZIndexOffset(Math.round((v.s||0)*10));
  });
  const rank = vals.map((v,k) => [k, v.s || 0]).filter(r => r[1] > 0).sort((a,b) => b[1]-a[1]).slice(0,5);
  $('srank').innerHTML = rank.length ? rank.map(([k,v]) => `<li data-k="${k}">${esc(SPTS[k][0])}　<b>${f1(v)}cm</b></li>`).join('') : '<li>降雪なし</li>';
}
$('srank').addEventListener('click', e => { const li = e.target.closest('li[data-k]'); if(!li) return; const q = SPTS[+li.dataset.k]; smap.setView([q[1], q[2]], 7); });
$('sslider').addEventListener('input', () => { sIdx = +$('sslider').value; drawSnow(); });
$('sprev').addEventListener('click', () => { sIdx = Math.max(0, sIdx-1); $('sslider').value = sIdx; drawSnow(); });
$('snext').addEventListener('click', () => { sIdx = Math.min(+$('sslider').max, sIdx+1); $('sslider').value = sIdx; drawSnow(); });
$('smode').addEventListener('change', drawSnow);
$('smodel').addEventListener('change', loadSnowMap);
$('splay').addEventListener('click', () => {
  if(sPlay){ clearInterval(sPlay); sPlay = null; $('splay').textContent = '再生'; return; }
  $('splay').textContent = '停止';
  sPlay = setInterval(() => { sIdx = sIdx >= +$('sslider').max ? 0 : sIdx + 1; $('sslider').value = sIdx; drawSnow(); }, 600);
});

/* 地図は画面に入ったときに読み込む（API回数の節約） */
const seen = {};
const io = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
  if(!e.isIntersecting || seen[e.target.id]) return; seen[e.target.id] = true;
  e.target.id === 'snowmap' ? loadSnowMap() : loadGrid();
}), {rootMargin:'300px'}) : null;
if(io){ io.observe($('snowmap')); io.observe($('map').closest('section')); $('map').closest('section').id = 'coldmap'; }
else { seen.snowmap = seen.coldmap = true; loadSnowMap(); loadGrid(); }

let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { map && map.invalidateSize(); smap && smap.invalidateSize(); }, 200); });
setInterval(() => { for(const k in snowCache) delete snowCache[k]; for(const k in gridCache) delete gridCache[k]; load(); if(seen.snowmap) loadSnowMap(); }, 3*60*60*1000); // 3時間ごとに自動更新（モデルの更新は6時間毎）
load();
}
