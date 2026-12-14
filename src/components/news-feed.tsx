'use client';

import { NewsItem } from '@/types';
import { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Calendar, Tag, ExternalLink, X, Share2, ArrowUpRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useLanguage } from './language-context';
import { preprocessMarkdown } from '@/lib/markdown';
import { FeedSubscribeCard } from './feed-subscribe-card';
import { useBatchTranslation } from '@/hooks/use-batch-translation';
import { Skeleton } from './ui/skeleton';
import { getNewsPath } from '@/lib/news-url';

interface NewsFeedProps {
    initialItems?: NewsItem[];
    mode?: 'default' | 'focus';
    initialTag?: string;
}

export function NewsFeed({ initialItems = [], mode = 'default', initialTag }: NewsFeedProps) {
    const { t, language } = useLanguage();
    const router = useRouter(); // Inject router
    const [selectedTag, setSelectedTag] = useState<string | null>(initialTag || null);

    // Sync state if prop changes
    useEffect(() => {
        if (initialTag) setSelectedTag(initialTag);
    }, [initialTag]);

    // Store all items in state to allow prepending new ones on refresh
    const [feedItems, setFeedItems] = useState<NewsItem[]>(initialItems);

    const [loadedItems, setLoadedItems] = useState<NewsItem[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [hasMore, setHasMore] = useState(true);
    const [sortBy, setSortBy] = useState<'latest' | 'popular'>('latest');


    // Pull to Refresh State
    const [isPulling, setIsPulling] = useState(false);
    const [startY, setStartY] = useState(0);
    const [currentY, setCurrentY] = useState(0);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const pullThreshold = 100; // Pixels to pull to trigger refresh
    const observerRef = useRef<IntersectionObserver | null>(null);

    useEffect(() => {
        setFeedItems(initialItems);
    }, [initialItems]);

    const handleRefresh = useCallback(async () => {
        setIsRefreshing(true);
        try {
            setToast({ message: t('feed.toast.checking'), type: 'info' });

            // Refresh only reads the public feed. Scraping and LLM work stays
            // behind the protected maintenance endpoint instead of being
            // triggerable by every visitor.
            const res = await fetch('/api/news?limit=3&offset=0');
            if (res.ok) {
                const newItems: NewsItem[] = await res.json();

                setFeedItems(prev => {
                    const existingIds = new Set(prev.map(i => i.id));
                    const uniqueNewItems = newItems.filter(i => !existingIds.has(i.id));

                    if (uniqueNewItems.length > 0) {
                        setToast({ message: t('feed.toast.updated').replace('{count}', uniqueNewItems.length.toString()), type: 'success' });
                        return [...uniqueNewItems, ...prev];
                    }

                    setToast({ message: t('feed.toast.latest'), type: 'info' });
                    return prev;
                });
            }
        } catch (error) {
            console.error('Refresh failed:', error);
            setToast({ message: t('feed.toast.error'), type: 'info' });
        } finally {
            setTimeout(() => setIsRefreshing(false), 500);
        }
    }, [t]);

    // Touch Event Handlers for Pull to Refresh (Disable in Focus Mode? Maybe redundant if list is short)
    useEffect(() => {
        if (mode === 'focus') return; // Disable P2R in focus mode

        const handleTouchStart = (e: TouchEvent) => {
            if (window.scrollY === 0) {
                setStartY(e.touches[0].clientY);
                setIsPulling(true);
            }
        };

        const handleTouchMove = (e: TouchEvent) => {
            if (!isPulling) return;
            const y = e.touches[0].clientY;
            const diff = y - startY;
            if (diff > 0 && window.scrollY === 0) {
                // Prevent default pull-to-refresh on some browsers if we want custom
                // e.preventDefault(); // Optional: might block scrolling if not careful
                setCurrentY(diff);
            } else {
                setIsPulling(false);
                setCurrentY(0);
            }
        };

        const handleTouchEnd = async () => {
            if (isPulling && currentY > pullThreshold && !isRefreshing) {
                await handleRefresh();
            }
            setIsPulling(false);
            setCurrentY(0);
        };

        // Only attach if on mobile/touch device
        document.addEventListener('touchstart', handleTouchStart);
        document.addEventListener('touchmove', handleTouchMove);
        document.addEventListener('touchend', handleTouchEnd);

        return () => {
            document.removeEventListener('touchstart', handleTouchStart);
            document.removeEventListener('touchmove', handleTouchMove);
            document.removeEventListener('touchend', handleTouchEnd);
        };
    }, [isPulling, startY, currentY, isRefreshing, mode, handleRefresh]);

    // Toast State
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' } | null>(null);

    useEffect(() => {
        if (toast) {
            const timer = setTimeout(() => setToast(null), 3000);
            return () => clearTimeout(timer);
        }
    }, [toast]);

    // Combine initial and loaded items
    const combined = useMemo(() => {
        const baseItems = sortBy === 'popular' ? [] : feedItems;
        const allItems = [...baseItems, ...loadedItems];
        const unique = new Map();
        allItems.forEach(item => {
            if (!unique.has(item.id)) {
                unique.set(item.id, item);
            }
        });
        // Focus mode keeps the server's popularity order; other modes show newest first.
        if (mode === 'focus') return Array.from(unique.values());
        return Array.from(unique.values()).sort((a, b) =>
            new Date(b.published_at).getTime() - new Date(a.published_at).getTime()
        );
    }, [feedItems, loadedItems, sortBy, mode]);

    // Apply Batch Translation
    const translatedCombined = useBatchTranslation(combined);

    // Filter logic
    const displayItems = useMemo(() => {
        let result = translatedCombined;

        if (mode === 'focus') return result;

        // Filter by Tag
        if (selectedTag) {
            const normalizedTag = selectedTag.trim().toLowerCase();
            result = result.filter(item =>
                item.tags?.some(t => t.trim().toLowerCase() === normalizedTag)
            );
        }

        // Sort
        if (sortBy === 'popular') {
            result = [...result].sort((a, b) => (b.click_count || 0) - (a.click_count || 0));
        } else {
            result = [...result].sort((a, b) =>
                new Date(b.published_at).getTime() - new Date(a.published_at).getTime()
            );
        }

        return result;
    }, [translatedCombined, selectedTag, sortBy, mode]);

    const loadMoreStateRef = useRef({
        isLoading: false,
        selectedTag: null as string | null,
        displayCount: 0,
    });
    loadMoreStateRef.current = {
        ...loadMoreStateRef.current,
        selectedTag,
        displayCount: displayItems.length,
    };

    const loadMore = useCallback(async (reset = false) => {
        const state = loadMoreStateRef.current;
        if (state.isLoading) return;
        loadMoreStateRef.current = { ...state, isLoading: true };
        setIsLoading(true);

        try {
            const currentCount = reset ? 0 : loadMoreStateRef.current.displayCount;
            const params = new URLSearchParams({
                offset: currentCount.toString(),
                limit: '10',
            });

            if (loadMoreStateRef.current.selectedTag) {
                params.append('tag', loadMoreStateRef.current.selectedTag);
            }
            // if (sortBy === 'popular') {
            //     params.append('sort', 'popular');
            // }

            const res = await fetch(`/api/news?${params.toString()}`);
            if (!res.ok) throw new Error('Failed to load news');

            const newItems: NewsItem[] = await res.json();

            if (newItems.length < 10) {
                setHasMore(false);
            } else {
                setHasMore(true);
            }

            if (reset) {
                setLoadedItems(newItems);
            } else {
                // We need to be careful not to add duplicates if they are already in feedItems
                setLoadedItems(prev => [...prev, ...newItems]);
            }
        } catch (error) {
            console.error('Error loading news:', error);
        } finally {
            loadMoreStateRef.current = { ...loadMoreStateRef.current, isLoading: false };
            setIsLoading(false);
        }
    }, []);

    // Reset loaded items when tag or sort changes
    useEffect(() => {
        if (mode === 'focus') return; // No sorting in focus mode
        setLoadedItems([]);
        setHasMore(true);
        // Reload for a new sort order, or when a tag has no server-rendered
        // initial page. Tag pages already include the first 10 items, so
        // fetching offset 0 here would duplicate the same request on mount.
        if (sortBy === 'popular' || (selectedTag && initialItems.length === 0)) {
            void loadMore(true);
        }
    }, [selectedTag, sortBy, mode, loadMore, initialItems.length]);

    // Simplified tag handling - now handled by Link navigation
    // const handleTagClick... removed

    const clearFilter = () => {
        if (initialTag) {
            router.push('/');
        } else {
            setSelectedTag(null);
        }
    };

    // State for read status
    const [readItems, setReadItems] = useState<Set<string>>(new Set());

    useEffect(() => {
        // Load read items from localStorage
        const stored = localStorage.getItem('read_news');
        if (stored) {
            setReadItems(new Set(JSON.parse(stored)));
        }
    }, []);

    const markAsRead = (id?: string) => {
        if (!id) return;
        const newSet = new Set(readItems);
        newSet.add(id);
        setReadItems(newSet);
        localStorage.setItem('read_news', JSON.stringify(Array.from(newSet)));
    };

    const handleNewsClick = async (id?: string) => {
        if (!id) return;
        markAsRead(id); // Mark as read
        try {
            await fetch('/api/news/click', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id }),
            });
        } catch (e) {
            console.error('Failed to track click', e);
        }
    };

    const handleShare = (item: NewsItem, platform: 'copy' | 'twitter' | 'facebook') => {
        const shareUrl = `${window.location.origin}${getNewsPath(item.id)}`;
        const text = `[新趨勢] ${item.title}`;

        if (platform === 'copy') {
            const copyText = `${text} ${shareUrl}`;
            navigator.clipboard.writeText(copyText);
            setToast({ message: t('feed.toast.linkCopied'), type: 'success' });
        } else if (platform === 'twitter') {
            window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(shareUrl)}`, '_blank');
        } else if (platform === 'facebook') {
            window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`, '_blank');
        }
    };

    // Simplified click handler with HARD NAVIGATION
    const handleCardClick = (item: NewsItem) => {
        handleNewsClick(item.id);
        // FORCE BROWSER NAVIGATION: Use Short ID (8 chars) per user request
        window.location.href = getNewsPath(item.id);
    };

    return (
        <div className="space-y-6 relative">
            {/* Pull to Refresh Indicator - Hidden in Focus Mode */}
            {
                mode === 'default' && (
                    <div
                        className="fixed top-20 left-1/2 -translate-x-1/2 z-40 transition-all duration-300 pointer-events-none"
                        style={{
                            opacity: (currentY > 0 || isRefreshing) ? 1 : 0,
                            transform: `translateX(-50%) translateY(${isRefreshing ? 20 : Math.min(currentY * 0.5, 50)}px)`
                        }}
                    >
                        <div className="bg-white dark:bg-gray-800 text-blue-600 rounded-full p-2 shadow-lg border border-gray-100 dark:border-gray-700">
                            <div className={`w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full ${isRefreshing ? 'animate-spin' : ''}`}
                                style={{ transform: !isRefreshing ? `rotate(${currentY * 3}deg)` : undefined }}
                            />
                        </div>
                    </div>
                )
            }

            {/* Toast Notification */}
            <div
                className={`fixed top-24 left-1/2 -translate-x-1/2 z-50 transition-all duration-300 ${toast ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-4 pointer-events-none'}`}
            >
                <div className={`px-4 py-2 rounded-full shadow-lg text-sm font-medium text-white ${toast?.type === 'success' ? 'bg-green-500' : 'bg-gray-800/90 backdrop-blur-md'}`}>
                    {toast?.message}
                </div>
            </div>

            {/* 控制列：篩選與排序 - HIDDEN IN FOCUS MODE */}
            {
                mode === 'default' && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        {selectedTag ? (
                            <div className="p-2 px-4 bg-blue-50/50 dark:bg-blue-900/10 rounded-full border border-blue-100 dark:border-blue-900/30 backdrop-blur-sm flex items-center gap-3">
                                <span className="text-sm text-gray-600 dark:text-gray-400">篩選:</span>
                                <span className="font-bold text-blue-600 dark:text-blue-400">#{selectedTag}</span>
                                <button
                                    onClick={clearFilter}
                                    className="p-1 hover:bg-red-100 dark:hover:bg-red-900/30 text-gray-400 hover:text-red-500 rounded-full transition-colors"
                                >
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        ) : (
                            <div className="text-sm text-gray-500 dark:text-gray-400">
                                {t('home.showLatest')}
                            </div>
                        )}

                        {/* 排序切換 */}
                        <div className="flex items-center gap-2 bg-gray-100 dark:bg-gray-800 p-1 rounded-lg">
                            <button
                                onClick={() => setSortBy('latest')}
                                className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${sortBy === 'latest'
                                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                                    }`}
                            >
                                {t('home.sortLatest')}
                            </button>
                            {/* Sort by Popular temporarily disabled
                            <button
                                onClick={() => setSortBy('popular')}
                                className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all ${sortBy === 'popular'
                                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                                    }`}
                            >
                                🔥 {t('home.sortPopular')}
                            </button>
                            */}
                        </div>
                    </div>
                )
            }

            {/* 新聞列表標題 - MODIFIED FOR FOCUS MODE */}
            <div className="mb-4 flex items-center gap-2">
                <div className="h-1 w-1 rounded-full bg-blue-500" />
                <h2 className="text-xl font-bold text-gray-800 dark:text-gray-200">
                    {mode === 'focus' ? t('feed.focusTitle') || '今日最重要的 5 則 AI 新聞' : t('home.latest')}
                </h2>
                {mode === 'focus' && (
                    <span className="text-sm text-gray-500 ml-2">
                        {t('feed.focusSubtitle') || '已依重要性排序，看完就好。'}
                    </span>
                )}
            </div>

            {/* 新聞列表 */}
            {
                displayItems.length > 0 ? (
                    <>
                        <div className="space-y-6">
                            {displayItems.map((item, index) => {
                                // Direct Language (No 'en' fallback, avoids flash but requires suppression)
                                const showEn = language === 'en';
                                const hasEn = !!item.title_en;

                                // Hydration Mismatch Specifics:
                                // Server renders 'en' format. Client (zh) renders 'zh' format.
                                // We MUST use suppressHydrationWarning on elements that differ.

                                const date = new Date(item.published_at).toLocaleDateString(language === 'en' ? 'en-US' : 'zh-TW', {
                                    year: 'numeric',
                                    month: 'long',
                                    day: 'numeric',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                    timeZone: 'Asia/Taipei',
                                });

                                const isRead = item.id ? readItems.has(item.id) : false;

                                // Display Logic: Handle 'Translating' state via Text, not Structure to avoid Hydration Mismatch
                                let displayTitle = item.title;
                                let displaySummary = item.summary_zh;
                                let isTranslating = false;

                                if (showEn) {
                                    if (hasEn) {
                                        displayTitle = item.title_en!;
                                        displaySummary = item.summary_en;
                                    } else {
                                        isTranslating = true;
                                    }
                                }

                                // Render strictly same structure to allow suppressHydrationWarning to work
                                return (
                                    <div key={item.id || item.original_url}>
                                        <article
                                            onClick={() => handleCardClick(item)}
                                            className={`relative backdrop-blur-sm border rounded-xl p-6 transition-all duration-300 shadow-sm group cursor-pointer ${isTranslating ? 'animate-pulse' : ''} ${isRead
                                                ? 'bg-gray-50/40 dark:bg-gray-900/40 border-gray-200/50 dark:border-gray-800/30 opacity-80 hover:opacity-100'
                                                : 'bg-white/60 dark:bg-gray-900/60 border-white/50 dark:border-gray-800/50 hover:shadow-lg hover:scale-[1.01]'
                                                }`}
                                        >
                                            {/* --- ROBUST JS NAVIGATION --- */}
                                            {/* The entire card is clickable via onClick, avoiding HTML nesting issues */}

                                            {/* Header Row */}
                                            <div className="flex items-center justify-between mb-2">
                                                <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                                                    <span className="font-semibold text-blue-600 dark:text-blue-400">{item.source}</span>
                                                    {item.related_sources && item.related_sources.length > 1 && (
                                                        <span
                                                            className="rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700 dark:bg-orange-900/40 dark:text-orange-300"
                                                            title={item.related_sources.join('、')}
                                                        >
                                                            {showEn ? `${item.related_sources.length} outlets` : `${item.related_sources.length} 家報導`}
                                                        </span>
                                                    )}
                                                    <span>•</span>
                                                    <span className="flex items-center gap-1" suppressHydrationWarning>
                                                        <Calendar className="w-3 h-3" />
                                                        {date}
                                                    </span>
                                                </div>
                                                <div className="flex items-center gap-3">
                                                    {item.click_count && item.click_count > 0 && (
                                                        <div className="flex items-center gap-1 text-xs font-medium text-orange-500 bg-orange-50 dark:bg-orange-900/20 px-2 py-1 rounded-full">
                                                            🔥 {item.click_count}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>

                                            {/* Title - EXTERNAL LINK (Stops Propagation) */}
                                            <h2 className={`text-xl font-bold mb-3 leading-tight transition-colors ${isRead ? 'text-gray-600 dark:text-gray-400' : 'text-gray-900 dark:text-white'}`}>
                                                {isTranslating ? (
                                                    <Skeleton className="h-7 w-3/4 my-1" />
                                                ) : (
                                                    <a
                                                        href={item.original_url}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        onClick={(e) => {
                                                            e.stopPropagation(); // CRITICAL: Stop bubble so card click doesn't trigger
                                                            handleNewsClick(item.id);
                                                        }}
                                                        className="hover:text-blue-600 dark:hover:text-blue-400 inline-flex items-center gap-2 group-hover:underline decoration-blue-500/30 underline-offset-4 cursor-pointer"
                                                        suppressHydrationWarning
                                                    >
                                                        {displayTitle}
                                                        <ExternalLink className="w-4 h-4 text-gray-400 flex-shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" />
                                                    </a>
                                                )}
                                            </h2>

                                            {/* Summary - Regular Div (Clicks bubble to Card) */}
                                            {/* Summary - Regular Div with Hard Navigation */}
                                            {isTranslating ? (
                                                <div className="space-y-2 mb-4">
                                                    <Skeleton className="h-4 w-full" />
                                                    <Skeleton className="h-4 w-5/6" />
                                                    <Skeleton className="h-4 w-4/6" />
                                                </div>
                                            ) : displaySummary ? (
                                                <div
                                                    className="mb-4 cursor-pointer"
                                                    onClick={() => {
                                                        // Hard Navigation to bypass any Router/State issues
                                                        // If in focus mode, we might want to pass 'is last' context in query?
                                                        // For now, standard nav.
                                                        window.location.href = getNewsPath(item.id);
                                                    }}
                                                    suppressHydrationWarning
                                                >
                                                    <div className={`text-gray-600 dark:text-gray-300 leading-relaxed prose prose-sm dark:prose-invert max-w-none prose-table:border-collapse prose-th:bg-blue-50 dark:prose-th:bg-blue-900/30 prose-th:p-2 prose-td:p-2 prose-th:text-left prose-table:w-full prose-table:text-sm ${isRead ? 'text-gray-500 dark:text-gray-500' : ''} group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors`}>
                                                        <ReactMarkdown
                                                            remarkPlugins={[remarkGfm]}
                                                            allowedElements={['p', 'span', 'strong', 'em', 'br', 'code', 'ul', 'ol', 'li', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td']}
                                                            unwrapDisallowed={true}
                                                        >
                                                            {preprocessMarkdown(displaySummary)}
                                                        </ReactMarkdown>
                                                    </div>
                                                </div>
                                            ) : null}

                                            {/* Footer Actions - Responsive Layout */}
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mt-auto">
                                                {/* Tags Section */}
                                                <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                                                    {item.tags?.map((tag) => (
                                                        <a
                                                            key={tag}
                                                            href={`/tags/${encodeURIComponent(tag)}`}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                            }}
                                                            className={`
                                                            inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer relative z-10
                                                            ${selectedTag === tag
                                                                    ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                                                                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-gray-700'
                                                                }
                                                        `}
                                                        >
                                                            <Tag className="w-3 h-3" />
                                                            {tag}
                                                        </a>
                                                    ))}
                                                </div>

                                                {/* Actions Group (Read More + Share) */}
                                                <div className="flex items-center justify-end gap-3 w-full sm:w-auto">
                                                    {/* Explicit Read More Button (Internal) */}
                                                    <button
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            handleNewsClick(item.id);
                                                            // Short ID Hard Nav
                                                            window.location.href = getNewsPath(item.id);
                                                        }}
                                                        className="flex items-center gap-1 text-sm font-semibold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 transition-colors z-10 relative cursor-pointer whitespace-nowrap"
                                                        suppressHydrationWarning
                                                    >
                                                        {t('news.readMore') || 'Read Analysis'} <ArrowUpRight className="w-4 h-4" />
                                                    </button>

                                                    {/* Share Buttons & Actions */}
                                                    <div className="flex items-center gap-3">
                                                        <button
                                                            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400 rounded-full text-xs font-medium hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors z-10 relative cursor-pointer whitespace-nowrap"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                handleNewsClick(item.id);
                                                                // Short ID Hard Nav
                                                                window.location.href = getNewsPath(item.id);
                                                            }}
                                                            suppressHydrationWarning
                                                        >
                                                            <span className="text-lg">🤖</span>
                                                            {t('feed.aiGuide')}
                                                        </button>

                                                        <div className="flex items-center gap-1">
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleShare(item, 'copy');
                                                                }}
                                                                className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors z-10 relative cursor-pointer"
                                                                title="複製連結"
                                                            >
                                                                <Share2 className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleShare(item, 'twitter');
                                                                }}
                                                                className="p-2 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full text-gray-400 hover:text-black dark:hover:text-white transition-colors z-10 relative cursor-pointer"
                                                                title="分享到 X"
                                                            >
                                                                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                                                                    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"></path>
                                                                </svg>
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        </article>

                                        {/* --- INJECT SUBSCRIBE CARD AFTER 2ND ITEM (Index 1) --- */}
                                        {index === 1 && !selectedTag && <FeedSubscribeCard />}
                                    </div>
                                );
                            })}
                        </div>

                        {/* Infinite Scroll Sentinel - HIDDEN IN FOCUS MODE */}
                        {mode === 'default' && (
                            <div
                                ref={(node) => {
                                    observerRef.current?.disconnect();
                                    observerRef.current = null;
                                    if (!node || isLoading || !hasMore) return;

                                    observerRef.current = new IntersectionObserver((entries) => {
                                        if (entries[0]?.isIntersecting) {
                                            observerRef.current?.disconnect();
                                            void loadMore(false);
                                        }
                                    }, { threshold: 0.1, rootMargin: '100px' });
                                    observerRef.current.observe(node);
                                }}
                                className="mt-8 text-center py-8"
                            >
                                {isLoading ? (
                                    <div className="space-y-6">
                                        {[1, 2].map((i) => (
                                            <div key={i} className="bg-white/40 dark:bg-gray-900/40 border border-gray-100 dark:border-gray-800 rounded-xl p-6 animate-pulse">
                                                <div className="flex gap-2 mb-4">
                                                    <Skeleton className="h-4 w-16" />
                                                    <Skeleton className="h-4 w-24" />
                                                </div>
                                                <Skeleton className="h-7 w-3/4 mb-3" />
                                                <div className="space-y-2">
                                                    <Skeleton className="h-4 w-full" />
                                                    <Skeleton className="h-4 w-5/6" />
                                                </div>
                                            </div>
                                        ))}
                                        <div className="flex items-center justify-center gap-2 text-gray-500 dark:text-gray-400 pt-4">
                                            <div className="w-5 h-5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                                            <span className="text-sm font-medium">{t('home.loading')}...</span>
                                        </div>
                                    </div>
                                ) : hasMore ? (
                                    <span className="text-gray-400 text-sm">{t('feed.pullToLoad')}</span>
                                ) : (
                                    <p className="text-gray-500 dark:text-gray-400 text-sm">
                                        {t('home.noMore')}
                                    </p>
                                )}
                            </div>
                        )}
                    </>
                ) : (
                    <div className="text-center py-12 text-gray-500 bg-white/30 dark:bg-gray-900/30 rounded-xl border border-dashed border-gray-300 dark:border-gray-700">
                        {isLoading ? (
                            t('home.loading')
                        ) : selectedTag
                            ? t('feed.noResults').replace('{tag}', selectedTag)
                            : t('feed.empty')
                        }
                    </div>
                )
            }
        </div >
    );
}
