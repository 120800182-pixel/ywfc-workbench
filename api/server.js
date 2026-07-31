/**
 * 义乌房产创作工作台 - 轻量后端 API
 * 提供爆款视频榜 / 房产热点新闻 / 义乌房源数据 / 全网热榜聚合
 * 数据源：今日头条热榜、36氪 RSS、RSSHub（财新网、财联社）
 */
const express = require('express');
const cors = require('cors');
const http = require('http');
const https = require('https');

const app = express();
const PORT = process.env.PORT || 3001;
const CACHE_TTL = 10 * 60 * 1000; // 缓存 10 分钟
const FETCH_TIMEOUT = 8000;

// ===== 内存缓存 =====
const cache = new Map();
function getCache(key){
  const v = cache.get(key);
  if(v && Date.now() - v.t < CACHE_TTL) return v.d;
  return null;
}
function setCache(key, data){
  cache.set(key, {d:data, t:Date.now()});
}

// ===== 通用抓取工具 =====
function fetch(url, options = {}){
  return new Promise((resolve, reject)=>{
    const lib = url.startsWith('https') ? https : http;
    const req = lib.request(url, {
      method: options.method || 'GET',
      headers: options.headers || {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json,text/html,application/xml,*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9'
      },
      timeout: FETCH_TIMEOUT
    }, res=>{
      let data = '';
      // 自动处理 gzip 不支持，直接读取
      res.on('data', chunk => data += chunk);
      res.on('end', ()=>{
        resolve({status: res.statusCode, headers: res.headers, body: data});
      });
    });
    req.on('error', reject);
    req.on('timeout', ()=>{ req.destroy(); reject(new Error('timeout')); });
    req.end();
  });
}

// 简易 HTML 转义还原
function unescape(s){
  if(!s) return '';
  return s.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>')
          .replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&nbsp;/g,' ');
}

// 简易 HTML 标签剥离
function stripHtml(s){
  if(!s) return '';
  return unescape(s).replace(/<[^>]+>/g,'').replace(/\s+/g,' ').trim();
}

// 解析 XML RSS（简易版，避免外部依赖）
function parseRSS(xml){
  const items = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while((m = itemRegex.exec(xml)) !== null){
    const block = m[1];
    const get = tag => {
      const r = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(block);
      return r ? r[1].trim() : '';
    };
    const title = stripHtml(get('title'));
    const link = get('link').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/,'$1').trim();
    const desc = stripHtml(get('description')).slice(0,200);
    const pubDate = get('pubDate');
    const author = stripHtml(get('author') || get('dc:creator'));
    // 提取图片
    let img = '';
    const enc = /<enclosure[^>]+url=["']([^"']+)["']/.exec(block);
    if(enc) img = enc[1];
    if(!img){
      const contentImg = /<media:content[^>]+url=["']([^"']+)["']/.exec(block);
      if(contentImg) img = contentImg[1];
    }
    if(!img){
      const descImg = /<img[^>]+src=["']([^"']+)["']/.exec(get('description'));
      if(descImg) img = descImg[1];
    }
    if(title) items.push({title, link, desc, pubDate, author, img});
  }
  return items;
}

// ===== 数据源 1：今日头条热榜（含视频）=====
async function fetchToutiaoHot(){
  const r = await fetch('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc');
  if(r.status !== 200) throw new Error('toutiao status '+r.status);
  const json = JSON.parse(r.body);
  return (json.data || []).map(x => ({
    title: x.Title,
    hot: x.HotValue,
    img: x.Image || '',
    url: x.Url || ('https://www.toutiao.com/trending/'+x.ClusterIdStr+'/'),
    label: x.Label || '',
    query: x.QueryWord || x.Title
  }));
}

// ===== 数据源 2：36氪 RSS（科技/财经/房产新闻）=====
async function fetch36kr(){
  const r = await fetch('https://36kr.com/feed');
  if(r.status !== 200) throw new Error('36kr status '+r.status);
  return parseRSS(r.body).slice(0, 30).map(it => ({
    title: it.title,
    desc: it.desc,
    link: it.link,
    img: it.img,
    pubDate: it.pubDate,
    source: '36氪'
  }));
}

// ===== 数据源 3：RSSHub 财新网（房产/财经深度）=====
async function fetchCaixin(){
  const r = await fetch('https://rsshub.rssforever.com/caixin/latest');
  if(r.status !== 200) throw new Error('caixin status '+r.status);
  return parseRSS(r.body).slice(0, 20).map(it => ({
    title: it.title,
    desc: it.desc,
    link: it.link,
    img: it.img,
    pubDate: it.pubDate,
    source: '财新网'
  }));
}

// ===== 数据源 4：RSSHub 财联社电报（实时财经快讯）=====
async function fetchCLS(){
  const r = await fetch('https://rsshub.rssforever.com/cls/telegraph');
  if(r.status !== 200) throw new Error('cls status '+r.status);
  return parseRSS(r.body).slice(0, 30).map(it => ({
    title: it.title,
    desc: it.desc,
    link: it.link,
    img: it.img,
    pubDate: it.pubDate,
    source: '财联社'
  }));
}

// ===== 过滤房产相关 =====
const HOUSE_KEYWORDS = ['房产','房子','楼房','楼盘','别墅','公寓','出租','买卖','房价','房价','地产','房地产','住建','城建','楼盘','住宅','商品房','商铺','厂房','写字楼','装修','物业','刚需','改善','棚改','拆迁','安置房','土地出让','土拍','成交','挂牌','库存','去化','按揭','房贷','利率','首付','限购','限贷','调控','楼面价','公摊','学区房','二手房','新房','租房','租金','义乌','浙中','金义'];
function filterHouse(items){
  return items.filter(it => {
    const t = (it.title + it.desc).toLowerCase();
    return HOUSE_KEYWORDS.some(k => t.includes(k.toLowerCase()));
  });
}

// ===== 过滤视频相关（爆款视频榜）=====
function filterVideo(items){
  // 头条热榜中带"视频""播放""秒拍""V"等标签或长标题的视为视频
  return items.filter(it => {
    if(it.label && /视频|直播|秒拍|Vlog|vlog/.test(it.label)) return true;
    return false;
  });
}

// ============================================================
// API 路由
// ============================================================

// 健康检查
app.get('/api/health', (req, res)=>{
  res.json({ok:true, ts:Date.now(), cache_size:cache.size, uptime:process.uptime()});
});

// 1. 爆款视频榜（头条热榜 + 视频筛选 + 全部热门）
app.get('/api/hot-videos', async (req, res)=>{
  try{
    const cacheKey = 'hot-videos';
    let data = getCache(cacheKey);
    if(!data){
      const all = await fetchToutiaoHot();
      // 全部热榜都可作为选题参考，标记是否为视频类
      data = {
        total: all.length,
        video_list: all.filter(x => x.label && /视频|直播|Vlog|vlog/.test(x.label)),
        hot_list: all.slice(0, 20),
        updated: Date.now()
      };
      setCache(cacheKey, data);
    }
    res.json({code:0, data});
  }catch(e){
    console.error('[hot-videos]', e.message);
    res.status(500).json({code:-1, msg:'抓取失败: '+e.message});
  }
});

// 2. 房产热点新闻（36氪 + 财新 + 财联社，过滤房产关键词）
app.get('/api/house-news', async (req, res)=>{
  try{
    const cacheKey = 'house-news';
    let data = getCache(cacheKey);
    if(!data){
      const [kr, cx, cls] = await Promise.allSettled([fetch36kr(), fetchCaixin(), fetchCLS()]);
      const all = [];
      if(kr.status==='fulfilled') all.push(...kr.value);
      if(cx.status==='fulfilled') all.push(...cx.value);
      if(cls.status==='fulfilled') all.push(...cls.value);
      // 房产关键词过滤 + 去重
      const seen = new Set();
      let filtered = filterHouse(all).filter(x=>{
        if(seen.has(x.title)) return false;
        seen.add(x.title); return true;
      });
      // 如果过滤后太少，补充全部
      if(filtered.length < 8) filtered = all.filter(x=>!seen.has(x.title)).slice(0,15).concat(filtered);
      data = {
        total: filtered.length,
        list: filtered.slice(0, 30),
        sources: {kr36: kr.status, caixin: cx.status, cls: cls.status},
        updated: Date.now()
      };
      setCache(cacheKey, data);
    }
    res.json({code:0, data});
  }catch(e){
    console.error('[house-news]', e.message);
    res.status(500).json({code:-1, msg:'抓取失败: '+e.message});
  }
});

// 3. 义乌房源数据（头条搜索「义乌房产」相关热榜 + 房产新闻中义乌相关）
app.get('/api/yiwu-houses', async (req, res)=>{
  try{
    const cacheKey = 'yiwu-houses';
    let data = getCache(cacheKey);
    if(!data){
      const [hot, kr] = await Promise.allSettled([fetchToutiaoHot(), fetch36kr()]);
      const yiwuItems = [];
      const yiwuRegex = /义乌|浙中|金义|金华|东阳|永康|浦江|磐安|武义/;
      if(hot.status==='fulfilled'){
        yiwuItems.push(...hot.value.filter(x => yiwuRegex.test(x.title)).map(x=>({
          title: x.title,
          desc: '热度: '+x.hot,
          link: x.url,
          img: x.img,
          source: '头条热榜',
          hot: x.hot,
          type: '热点'
        })));
      }
      if(kr.status==='fulfilled'){
        yiwuItems.push(...kr.value.filter(x => yiwuRegex.test(x.title+x.desc)).map(x=>({
          title: x.title,
          desc: x.desc,
          link: x.link,
          img: x.img,
          source: '36氪',
          pubDate: x.pubDate,
          type: '资讯'
        })));
      }
      // 如果义乌相关太少，补充浙江省/房产类热点作为选题参考
      let fallback = [];
      if(yiwuItems.length < 5){
        const houseRegex = /房产|楼房|楼盘|别墅|公寓|出租|房价|地产|房地产|住建|住宅|商品房|商铺|厂房|写字楼|装修|物业|刚需|改善|棚改|拆迁|安置房|土拍|按揭|房贷|利率|首付|限购|学区房|二手房|新房|租房|租金/;
        if(hot.status==='fulfilled'){
          fallback.push(...hot.value.filter(x => houseRegex.test(x.title)).slice(0,8).map(x=>({
            title: x.title,
            desc: '热度: '+x.hot+'（房产相关热点，可作义乌选题参考）',
            link: x.url,
            img: x.img,
            source: '头条热榜',
            hot: x.hot,
            type: '房产热点'
          })));
        }
      }
      data = {
        total: yiwuItems.length + fallback.length,
        list: yiwuItems.concat(fallback).slice(0, 30),
        yiwu_count: yiwuItems.length,
        fallback_count: fallback.length,
        notice: '当前展示义乌/浙中房产相关热点资讯。如需完整房源列表（在售/出租），建议后续对接贝壳/链家开放API或人工录入。',
        updated: Date.now()
      };
      setCache(cacheKey, data);
    }
    res.json({code:0, data});
  }catch(e){
    console.error('[yiwu-houses]', e.message);
    res.status(500).json({code:-1, msg:'抓取失败: '+e.message});
  }
});

// 4. 全网热榜聚合（头条热榜 + 36氪 + 财联社）
app.get('/api/all-hot', async (req, res)=>{
  try{
    const cacheKey = 'all-hot';
    let data = getCache(cacheKey);
    if(!data){
      const [hot, kr, cls] = await Promise.allSettled([fetchToutiaoHot(), fetch36kr(), fetchCLS()]);
      const toutiao = hot.status==='fulfilled' ? hot.value.slice(0,20).map(x=>({
        title:x.title, hot:x.hot, img:x.img, link:x.url, source:'头条热榜', rank_type:'热搜'
      })) : [];
      const kr36 = kr.status==='fulfilled' ? kr.value.slice(0,15).map(x=>({
        title:x.title, desc:x.desc, img:x.img, link:x.link, source:'36氪', pubDate:x.pubDate, rank_type:'科技'
      })) : [];
      const clsList = cls.status==='fulfilled' ? cls.value.slice(0,15).map(x=>({
        title:x.title, desc:x.desc, link:x.link, source:'财联社', pubDate:x.pubDate, rank_type:'财经'
      })) : [];
      data = {
        toutiao, kr36, cls: clsList,
        total: toutiao.length + kr36.length + clsList.length,
        updated: Date.now()
      };
      setCache(cacheKey, data);
    }
    res.json({code:0, data});
  }catch(e){
    console.error('[all-hot]', e.message);
    res.status(500).json({code:-1, msg:'抓取失败: '+e.message});
  }
});

// 静态文件托管（前端 PWA）
const path = require('path');
const PUBLIC_DIR = path.join(__dirname, 'public');
app.use(express.static(PUBLIC_DIR, {maxAge: '1h'}));

app.get('*', (req, res)=>{
  res.sendFile('index.html', {root: PUBLIC_DIR});
});

app.listen(PORT, ()=>{
  console.log(`[YWFC API] running on port ${PORT}`);
  console.log(`[YWFC API] Health: http://localhost:${PORT}/api/health`);
});
