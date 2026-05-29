/**
 * update-news.js
 * Fetches Chinese AI news RSS feeds and generates data.json.
 * Designed to run as a GitHub Actions daily cron job.
 *
 * Output: ../data.json  { updateTime, news: [...] }
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

// ========== Configuration ==========

const RSS_FEEDS = [
  { url: 'https://www.jiqizhixin.com/rss', source: '机器之心', strictFilter: false },
  { url: 'https://www.qbitai.com/feed', source: '量子位', strictFilter: false },
  { url: 'https://36kr.com/feed', source: '36氪', strictFilter: true },
  { url: 'https://www.huxiu.com/rss/0.xml', source: '虎嗅', strictFilter: true },
  { url: 'https://www.leiphone.com/feed/', source: '雷锋网', strictFilter: true },
  { url: 'https://sspai.com/feed', source: '少数派', strictFilter: true },
  { url: 'https://www.infoq.cn/feed', source: 'InfoQ', strictFilter: true },
  { url: 'https://www.tmtpost.com/rss.xml', source: '钛媒体', strictFilter: true }
];

const RSS2JSON_BASE = 'https://api.rss2json.com/v1/api.json';
const OUTPUT_PATH = path.join(__dirname, '..', 'data.json');
const REQUEST_TIMEOUT = 30000; // 30 seconds per feed
const FETCH_DELAY = 2000;      // 2 seconds between requests (rate limiting)

// ========== AI Keywords for content filtering ==========

const AI_KEYWORDS = [
  'ai', '人工智能', 'a.i.',
  '大模型', '大语言模型', '语言模型', 'llm',
  'gpt', 'chatgpt', 'claude', 'gemini', 'deepseek', '深度求索',
  '通义千问', '文心一言', 'kimi', '月之暗面', '智谱', 'chatglm',
  '百川', '零一万物', 'llama', 'mistral', 'midjourney',
  'stable diffusion', 'dall-e', 'dalle', 'sora', 'openai', 'anthropic',
  'deepmind', '英伟达', 'nvidia', 'hugging face', 'huggingface',
  '深度学习', '机器学习', '神经网络', 'transformer', 'diffusion',
  '训练', '推理', '微调', '预训练', '算力', 'gpu', 'ai芯片',
  '多模态', 'token', '上下文窗口', '长文本',
  'agent', '智能体', 'aigc', '生成式', '生成式ai', 'prompt', '提示词',
  'copilot', 'ai编程', 'ai搜索', 'ai手机', 'ai pc', 'aipc',
  '自动驾驶', '具身智能', '人形机器人', 'ai眼镜', 'ai耳机',
  '强化学习', 'rlhf', '对齐', 'rag', '向量数据库',
  'embedding', '自然语言处理', 'nlp', '计算机视觉',
  'sft', 'dpo', 'moe', '知识蒸馏',
  '文生图', '文生视频', '视频生成', '代码生成', '开源模型',
  'ai融资', 'ai创业', 'ai公司', 'ai算力',
  '幻觉', '涌现', 'agi', '超级智能',
  'alphafold', '蛋白质预测', 'ai for science', 'ai4s',
  '语音识别', '语音合成', 'tts', '机器翻译',
  '图像生成', '图像识别', '目标检测', '语义分割',
  '注意力机制', '自注意力',
  '卷积神经网络', 'cnn', '循环神经网络', 'rnn',
  '生成对抗网络', 'gan', '变分自编码器', 'vae',
  'langchain', 'llamaindex', 'autogpt',
  'cursor', 'windsurf', 'devin', 'ai程序员',
  '字节', '豆包', '可灵',
  '百度', '文心', '阿里', '腾讯', '华为', '盘古', '讯飞', '星火',
  '机器人', '算法', '模型'
];

// ========== Utilities ==========

/** HTTP GET request returning parsed JSON */
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { timeout: REQUEST_TIMEOUT }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('JSON parse error: ' + e.message));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
  });
}

/** Sleep for ms milliseconds */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Strip HTML tags from a string */
function stripHtml(html) {
  if (!html) return '';
  return html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ').trim();
}

/** Check if an article is AI-related based on title/summary keywords */
function isAIArticle(title, summary) {
  const text = ((title || '') + ' ' + (summary || '')).toLowerCase();
  // Title must contain at least 1 AI keyword
  const titleText = (title || '').toLowerCase();
  const titleMatch = AI_KEYWORDS.some(kw => titleText.includes(kw.toLowerCase()));
  if (titleMatch) return true;
  // If title has no match, summary must contain at least 2 AI keywords
  const summaryText = (summary || '').toLowerCase();
  let summaryCount = 0;
  for (const kw of AI_KEYWORDS) {
    if (summaryText.includes(kw.toLowerCase())) {
      summaryCount++;
      if (summaryCount >= 2) return true;
    }
  }
  return false;
}

/** Extract image URL from RSS item - enhanced version */
function extractImage(item) {
  // 1. Check thumbnail
  if (item.thumbnail && item.thumbnail.trim()) {
    const thumb = item.thumbnail.trim();
    if (thumb.length > 20 && !/^data:/.test(thumb)) return thumb;
  }

  // 2. Check enclosure (media:content) - specifically image types
  if (item.enclosure) {
    if (item.enclosure.link && item.enclosure.link.trim()) {
      const link = item.enclosure.link.trim();
      if (link.length > 20) return link;
    }
    if (item.enclosure.type && item.enclosure.type.startsWith('image/') && item.enclosure.link) {
      return item.enclosure.link.trim();
    }
  }

  // 3. Search description/content for img tags
  const desc = [
    item.description || '',
    item.content || '',
    item['content:encoded'] || ''
  ].join(' ');

  // Multiple regex patterns to catch various formats
  const patterns = [
    /<img[^>]+src=["']([^"']+)["']/i,
    /<img[^>]+src=([^\s>]+)/i,
    /src=["']([^"']+\.(?:jpg|jpeg|png|webp|gif|svg))["']/i,
    /https?:\/\/[^\s"'<>]+\.(?:jpg|jpeg|png|webp|gif)/i
  ];

  for (const pattern of patterns) {
    const match = desc.match(pattern);
    if (match && match[1]) {
      let url = match[1].trim();
      // Skip tiny tracker pixels and icons
      if (url.length < 20) continue;
      if (/1x1|pixel|tracker|spacer|icon.*(?:16|24)x(?:16|24)/i.test(url)) continue;
      // URL decode if needed
      try { url = decodeURIComponent(url); } catch (e) { /* keep original */ }
      return url;
    }
  }

  return '';
}

/** Format a date to YYYY-MM-DD */
function formatDate(dateStr) {
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
    return d.toISOString().slice(0, 10);
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

/** Estimate reading time */
function estimateReadingTime(text) {
  if (!text) return 1;
  const chineseChars = (text.match(/[一-鿿]/g) || []).length;
  const words = text.split(/\s+/).length;
  const minutes = Math.ceil((chineseChars / 400) + (words / 200));
  return Math.max(1, Math.min(minutes, 15));
}

/** Classify article by AI-related keywords */
function classifyArticle(title, summary) {
  const text = ((title || '') + ' ' + (summary || '')).toLowerCase();

  const researchKw = [
    'research', 'study', 'paper', 'model', 'training', 'dataset',
    'neural', 'algorithm', 'benchmark', 'architecture', 'transformer', 'diffusion',
    'llm', 'gpt', 'claude', 'gemini', 'deepmind', 'openai', 'researcher',
    '研究', '论文', '模型', '训练', '算法', '架构', '实验', '开源', '代码', '推理',
    '深度学习', '神经网络', '机器学习', '自然语言', '计算机视觉',
    'rag', 'embedding', '微调', 'rlhf', 'dpo', 'sft', 'moe',
    'token', '参数', '预训练', '涌现', '幻觉',
    '强化学习', '注意力', 'generative', 'gan', 'cnn', 'rnn',
    '基准', '评估', '数据集', '评测', '跑分'
  ];

  const productKw = [
    'launch', 'release', 'product', 'app', 'feature', 'update',
    'tool', 'platform', 'announce', 'introducing', 'new', 'copilot',
    '发布', '推出', '上线', '产品', '功能', '应用', '更新', '版本', '新品',
    '手机', '芯片', '硬件', '机器人', '穿戴', '眼镜', '耳机',
    'cursor', 'devin', 'windsurf', '编程助手',
    'ai搜索', 'ai手机', 'ai pc', 'aipc',
    'midjourney', 'sora', 'dall-e', '文生图', '文生视频',
    '豆包', '可灵', 'kimi', '通义千问'
  ];

  const industryKw = [
    'funding', 'startup', 'company', 'billion', 'million',
    'market', 'invest', 'acquisition', 'valuation', 'stock', 'revenue',
    '融资', '公司', '投资', '市值', '上市', '收购', '行业', '市场', '产业',
    '合作', '政策', '监管', '财报', '裁员', '扩张',
    'ai芯片', 'ai算力', 'ai公司', 'ai融资', 'ai创业',
    '英伟达', 'nvidia', '字节', '华为', '阿里', '腾讯', '百度'
  ];

  let scores = { research: 0, products: 0, industry: 0 };

  researchKw.forEach(k => { if (text.includes(k)) scores.research++; });
  productKw.forEach(k => { if (text.includes(k)) scores.products++; });
  industryKw.forEach(k => { if (text.includes(k)) scores.industry++; });

  const max = Math.max(scores.research, scores.products, scores.industry);
  if (max === 0) return 'research';
  if (scores.research >= scores.products && scores.research >= scores.industry) return 'research';
  if (scores.products >= scores.research && scores.products >= scores.industry) return 'products';
  return 'industry';
}

// ========== Main ==========

async function fetchFeed(feedConfig) {
  const url = RSS2JSON_BASE + '?rss_url=' + encodeURIComponent(feedConfig.url);
  try {
    console.log('  Fetching: ' + feedConfig.source + ' (' + feedConfig.url + ')');
    const data = await fetchJson(url);
    if (data.status !== 'ok') {
      console.warn('  [WARN] ' + feedConfig.source + ': RSS parse error - ' + (data.message || 'unknown'));
      return [];
    }

    let items = (data.items || []).map(item => ({
      title: stripHtml(item.title || '无标题'),
      summary: stripHtml(item.description || item.content || ''),
      link: item.link || '#',
      pubDate: formatDate(item.pubDate),
      image: extractImage(item),
      source: feedConfig.source,
      category: classifyArticle(
        stripHtml(item.title || ''),
        stripHtml(item.description || item.content || '')
      ),
      readingTime: estimateReadingTime(
        stripHtml(item.description || item.content || '') +
        stripHtml(item.title || '')
      )
    }));

    // Apply AI content filter for sources that are not AI-dedicated
    if (feedConfig.strictFilter) {
      const before = items.length;
      items = items.filter(item => isAIArticle(item.title, item.summary));
      const filtered = before - items.length;
      if (filtered > 0) {
        console.log('  [FILTER] ' + feedConfig.source + ': removed ' + filtered + ' non-AI articles, kept ' + items.length);
      }
    }

    console.log('  [OK] ' + feedConfig.source + ': ' + items.length + ' articles');
    return items;
  } catch (e) {
    console.warn('  [FAIL] ' + feedConfig.source + ': ' + e.message);
    return [];
  }
}

async function main() {
  console.log('=== AI News Updater ===');
  console.log('Time: ' + new Date().toISOString());
  console.log('Feeds: ' + RSS_FEEDS.length + ' sources\n');

  // Fetch feeds sequentially with delays to respect rate limits
  const allItems = [];
  for (let i = 0; i < RSS_FEEDS.length; i++) {
    const items = await fetchFeed(RSS_FEEDS[i]);
    allItems.push(...items);
    // Add delay between requests (skip last)
    if (i < RSS_FEEDS.length - 1) {
      await sleep(FETCH_DELAY);
    }
  }

  console.log('\nTotal fetched: ' + allItems.length + ' articles (before dedup)');

  // Deduplicate by link
  const seen = new Set();
  const unique = allItems.filter(item => {
    if (seen.has(item.link)) return false;
    seen.add(item.link);
    return true;
  });

  console.log('After dedup: ' + unique.length + ' articles');

  // Sort by date descending
  unique.sort((a, b) => {
    if (a.pubDate > b.pubDate) return -1;
    if (a.pubDate < b.pubDate) return 1;
    return 0;
  });

  // Generate update time in Beijing time
  const now = new Date();
  const beijingTime = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const updateTime = beijingTime.toISOString().replace('T', ' ').slice(0, 19);

  const output = {
    updateTime: updateTime,
    news: unique
  };

  // Write data.json
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf-8');
  console.log('\n=== Done ===');
  console.log('Total: ' + unique.length + ' articles');
  console.log('Output: ' + OUTPUT_PATH);

  // Source breakdown
  const breakdown = {};
  unique.forEach(item => {
    breakdown[item.source] = (breakdown[item.source] || 0) + 1;
  });
  console.log('Breakdown:', JSON.stringify(breakdown));

  // Category breakdown
  const catBreakdown = {};
  unique.forEach(item => {
    catBreakdown[item.category] = (catBreakdown[item.category] || 0) + 1;
  });
  console.log('Categories:', JSON.stringify(catBreakdown));
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
