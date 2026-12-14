import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadTS } from './load-ts.mjs';

const { rankHotNews, outletOf, cleanTitle, isAiRelated, isJobPost } = loadTS('src/lib/hot-ranking.ts');
const NOW = Date.parse('2026-12-14T10:00:00Z');
const snapshot = JSON.parse(readFileSync(new URL('./fixtures/hot-ranking-2026-12-14.json', import.meta.url), 'utf8'));
const untagged = snapshot.map(item => ({ ...item, tags: null }));

const item = (id, title, source, hoursAgo, extra = {}) => ({
    id, title, source, original_url: `https://example.com/${id}`,
    published_at: new Date(NOW - hoursAgo * 3600 * 1000).toISOString(), ...extra,
});

test('outletOf unwraps Google News outlets', () => {
    assert.equal(outletOf('Google News (經濟日報)'), '經濟日報');
    assert.equal(outletOf('TechCrunch'), 'TechCrunch');
    assert.equal(outletOf(null), 'Unknown');
});

test('cleanTitle drops the outlet suffix and section crumbs', () => {
    assert.equal(cleanTitle('AI網攻來臨！ 比爾蓋茲警告 - CTWANT'), 'AI網攻來臨！ 比爾蓋茲警告');
    assert.equal(cleanTitle('蘋果新品| 全球財經| 全球 - UDN'), '蘋果新品');
});

test('AI relevance and job-post detection', () => {
    assert.equal(isAiRelated({ title: '蘋果明年新品大爆發 iPhone 18領軍', title_en: 'iPhone 18 Leads Affordable Models' }), false);
    assert.equal(isAiRelated({ title: '凱薩護士因人工智慧宣佈罷工' }), true);
    assert.equal(isAiRelated({ title: 'Taiwan said', title_en: 'Taiwan said' }), false);
    assert.equal(isJobPost({ title: 'Bild AI (YC W25) 成為創始產品工程師', title_en: 'Bild AI (YC W25) Seeks Founding Product Engineer' }), true);
});

test('same story from several outlets merges into one item and ranks first', () => {
    const items = [
        item('a', '單一來源的 AI 小新聞', 'Hacker News', 1),
        item('b', '海科館人工智慧（AI）與水下影像技術重大突破 - Yahoo新聞', 'Google News (Yahoo新聞)', 3,
            { title_en: 'Significant Breakthrough in AI and Underwater Imaging Technology at the Ocean Science Museum - Yahoo News' }),
        item('c', '海科館人工智慧（AI）與水下影像技術重大突破- 政府消息新聞 - PChome Online 新聞', 'Google News (PChome Online 新聞)', 4,
            { title_en: 'Significant Breakthrough in AI and Underwater Imaging Technology at the Ocean Science Museum', summary_zh: '摘要' }),
        item('d', 'AI underwater imaging breakthrough at ocean museum', 'TechCrunch', 5,
            { title_en: 'AI underwater imaging breakthrough at Ocean Science Museum' }),
    ];
    const ranked = rankHotNews(items, { now: NOW, limit: 5 });
    assert.equal(ranked.length, 2);
    assert.equal(ranked[0].id, 'd', 'non-aggregator item leads the merged story');
    assert.deepEqual(new Set(ranked[0].related_sources), new Set(['TechCrunch', 'Yahoo新聞', 'PChome Online 新聞']));
    assert.equal(ranked[1].id, 'a');
});

test('non-AI and job posts drop out of the real snapshot top 5', () => {
    const top = rankHotNews(untagged, { now: NOW, limit: 5 });
    assert.equal(top.length, 5);
    const ids = top.map(r => r.id);
    for (const off of ['JzJIY5_f', '3oUxfGqz', 'C19MqtGH', 'xOPStsk8', 'vMKXgS-C', 'LPmVzWuw', 'J1dHtB0q', 'Dc8invTa']) {
        assert.ok(!ids.includes(off), `${off} should not be in the top 5`);
    }
    assert.ok(top.every(r => isAiRelated(r)));
});

test('duplicates never appear twice in the top list', () => {
    const top = rankHotNews(untagged, { now: NOW, limit: 30 });
    const ids = top.map(r => r.id);
    assert.ok(!(ids.includes('R8hD5psi') && ids.includes('NXu57-NL')), 'CTWANT duplicates merged');
    assert.ok(!(ids.includes('4rVN1emt') && ids.includes('l5TZbSA-')), 'ocean museum duplicates merged');
});

test('editor-picked 今日熱門 items rise to the top', () => {
    const top = rankHotNews(snapshot, { now: NOW, limit: 5 });
    assert.ok(top.filter(r => r.tags?.includes('今日熱門')).length >= 4);
});

test('older stories decay below fresh ones with equal coverage', () => {
    const ranked = rankHotNews([
        item('old', 'OpenAI 發表新模型', 'TechCrunch', 40),
        item('new', 'Anthropic 發表新功能', 'TechCrunch', 2),
    ], { now: NOW, limit: 2 });
    assert.deepEqual(ranked.map(r => r.id), ['new', 'old']);
});

test('empty input is safe', () => {
    assert.deepEqual(rankHotNews([], { now: NOW }), []);
});
