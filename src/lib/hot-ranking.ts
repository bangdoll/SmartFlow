import type { NewsItem } from '@/types';

/**
 * Ranks recent news by how "hot" a story is, instead of by time alone.
 *
 * - Items about the same story (from different outlets) are merged into one,
 *   and the number of distinct outlets becomes the main popularity signal.
 * - Items that are not about AI, and job posts, are pushed out of the top list.
 * - Items an editor tagged 今日熱門 get a boost, and so do stories about major AI players.
 * - Older stories decay, so the list stays about today.
 *
 * Pure function: no I/O, so it is cheap to run on every ISR render and easy to test.
 */

export const HOT_TAG = '今日熱門';

export type RankedNewsItem = NewsItem & {
    /** Distinct outlets that covered this story (including the item's own). */
    related_sources?: string[];
};

const AI_PATTERN = new RegExp(
    [
        '\\bAI\\b', '\\bA\\.I\\.', 'artificial intelligence', 'machine learning', '\\bLLMs?\\b',
        'openai', 'chatgpt', '\\bgpt-?\\d', 'anthropic', 'claude', 'gemini', 'deepmind', 'copilot',
        '\\bagents?\\b', 'chatbot', 'deepseek', 'mistral', '\\bllama\\b', 'nvidia', 'hugging ?face',
        'neural', 'generative', 'perplexity', 'xai\\b', 'grok',
        '人工智慧', '人工智能', '生成式', '機器學習', '大模型', '語言模型', '模型', '輝達', '算力',
        '聊天機器人',
    ].join('|'),
    'i',
);

/** Stories about the companies and products that move the AI field. */
const MAJOR_PLAYER_PATTERN = /openai|chatgpt|anthropic|claude|google|gemini|deepmind|nvidia|輝達|microsoft|微軟|copilot|meta\b|llama|xai\b|grok|deepseek|mistral|apple intelligence|amazon|aws|百度|阿里|騰訊|台積電|tsmc/i;

const JOB_POST_PATTERN = /\((?:YC\s*)?[WSF]\d{2}\)|\bis hiring\b|\bseeks? (?:a |an )?(?:founding|senior|staff)?\s*\w*\s*engineer|\bwe(?:'| a)re hiring\b|徵才|招募.*工程師|成為創始/i;

const EN_STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'its', 'has', 'have', 'will',
    'into', 'over', 'after', 'about', 'more', 'than', 'new', 'how', 'why', 'what', 'who', 'can',
    'may', 'could', 'now', 'next', 'says', 'said', 'year', 'years', 'also', 'not', 'but', 'out',
    'his', 'her', 'their', 'they', 'you', 'your', 'our', 'all', 'one', 'two', 'just', 'been',
]);

const HOURS = 3600 * 1000;

/** "Google News (經濟日報)" -> "經濟日報"; other sources unchanged. */
export function outletOf(source: string | null | undefined): string {
    const s = (source || '').trim();
    const m = s.match(/^Google News\s*\((.+)\)$/i);
    return (m ? m[1] : s).trim() || 'Unknown';
}

/** Removes the " - Outlet" suffix Google News appends to titles, and "| section" crumbs. */
export function cleanTitle(title: string | null | undefined): string {
    let t = (title || '').trim();
    t = t.replace(/\s+[-–—]\s+[^-–—]{1,40}$/u, '');
    t = t.replace(/\s*\|.*$/u, '');
    return t.trim();
}

function enTokens(text: string): Set<string> {
    const out = new Set<string>();
    for (const w of text.toLowerCase().match(/[a-z0-9][a-z0-9.+-]*/g) || []) {
        const word = w.replace(/[.+-]+$/, '');
        if (word.length >= 3 && !EN_STOPWORDS.has(word)) out.add(word);
    }
    return out;
}

function zhBigrams(text: string): Set<string> {
    const out = new Set<string>();
    const chars = Array.from(text.replace(/[^\p{Script=Han}]/gu, ''));
    for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i] + chars[i + 1]);
    return out;
}

function overlap(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0;
    let shared = 0;
    for (const x of a) if (b.has(x)) shared++;
    // Overlap coefficient: robust when one headline is much longer than the other.
    return shared / Math.min(a.size, b.size);
}

export function isAiRelated(item: Pick<NewsItem, 'title' | 'title_en' | 'tags'>): boolean {
    if (item.tags?.includes(HOT_TAG)) return true;
    return AI_PATTERN.test(`${item.title || ''} ${item.title_en || ''}`);
}

export function isJobPost(item: Pick<NewsItem, 'title' | 'title_en'>): boolean {
    return JOB_POST_PATTERN.test(`${item.title || ''} ${item.title_en || ''}`);
}

function sourceWeight(source: string, outlet: string): number {
    if (/^hacker news$/i.test(outlet)) return 1.5; // reached HN front page = already popular
    if (/techcrunch|ars technica|mit technology review|the verge|wired|reuters|bloomberg/i.test(outlet)) return 1.3;
    if (/^google news/i.test(source)) return 0.8; // local aggregator pick, weaker signal
    return 1;
}

type Prepared = {
    item: NewsItem;
    index: number;
    outlet: string;
    en: Set<string>;
    zh: Set<string>;
    ts: number;
};

/** Two headlines are the same story when their key words largely match. */
function sameStory(a: Prepared, b: Prepared): boolean {
    const en = overlap(a.en, b.en);
    if (a.en.size >= 3 && b.en.size >= 3 && en >= 0.6) return true;
    const zh = overlap(a.zh, b.zh);
    if (a.zh.size >= 4 && b.zh.size >= 4 && zh >= 0.6) return true;
    // Mixed evidence: moderately similar in both languages.
    return en >= 0.45 && zh >= 0.45;
}

export type RankOptions = {
    now?: number;
    limit?: number;
    /** Hours after which a story's score halves. */
    halfLifeHours?: number;
};

export function rankHotNews(items: NewsItem[], options: RankOptions = {}): RankedNewsItem[] {
    const now = options.now ?? Date.now();
    const limit = options.limit ?? 5;
    const halfLife = options.halfLifeHours ?? 18;

    const prepared: Prepared[] = items
        .filter(item => item && item.title)
        .map((item, index) => {
            const title = cleanTitle(item.title);
            return {
                item,
                index,
                outlet: outletOf(item.source),
                en: enTokens(item.title_en || (/[\p{Script=Han}]/u.test(title) ? '' : title)),
                zh: zhBigrams(title),
                ts: Date.parse(item.published_at) || 0,
            };
        });

    // Union-find clustering of same-story items.
    const parent = prepared.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < prepared.length; i++) {
        for (let j = i + 1; j < prepared.length; j++) {
            if (find(i) !== find(j) && sameStory(prepared[i], prepared[j])) parent[find(j)] = find(i);
        }
    }

    const clusters = new Map<number, Prepared[]>();
    for (let i = 0; i < prepared.length; i++) {
        const root = find(i);
        const list = clusters.get(root) ?? [];
        list.push(prepared[i]);
        clusters.set(root, list);
    }

    const scored = [...clusters.values()].map(members => {
        const outlets = new Map<string, number>();
        for (const m of members) outlets.set(m.outlet, sourceWeight(m.item.source || '', m.outlet));

        const curated = members.some(m => m.item.tags?.includes(HOT_TAG));
        const ai = members.some(m => isAiRelated(m.item));
        const job = members.every(m => isJobPost(m.item));
        const newest = Math.max(...members.map(m => m.ts));
        const ageHours = Math.max(0, (now - newest) / HOURS);

        let score = [...outlets.values()].reduce((a, b) => a + b, 0);
        if (curated) score += 3;
        if (members.some(m => MAJOR_PLAYER_PATTERN.test(`${m.item.title} ${m.item.title_en || ''}`))) score += 0.5;
        if (!ai) score *= 0.1;
        if (job) score *= 0.01;
        score *= Math.pow(0.5, ageHours / halfLife);

        // Representative: editor-curated first, then a non-aggregator item with a summary, then newest.
        const lead = [...members].sort((a, b) => {
            const rank = (m: Prepared) =>
                (m.item.tags?.includes(HOT_TAG) ? 4 : 0) +
                (/^google news/i.test(m.item.source || '') ? 0 : 2) +
                (m.item.summary_zh ? 1 : 0);
            return rank(b) - rank(a) || b.ts - a.ts || a.index - b.index;
        })[0];

        const related = [lead.outlet, ...[...outlets.keys()].filter(o => o !== lead.outlet)];
        return { lead, score, related, newest };
    });

    scored.sort((a, b) => b.score - a.score || b.newest - a.newest || a.lead.index - b.lead.index);

    return scored.slice(0, limit).map(({ lead, related }) => ({
        ...lead.item,
        related_sources: related,
    }));
}
