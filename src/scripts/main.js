import Lenis from 'lenis';
import { currentUser, connect, directoryDb } from '../lib/session.js';
import { PAGE_SIZE, matchesQuery, orderedTags, searchKey, discoveryParams, discoveryUrl } from '../lib/discovery.js';
import {
  normalizePortfolioUrl,
  sanitizeBookmarks,
  sanitizePortfolio,
  toSafeCount,
  urlToDocumentKey,
  urlToKey,
} from '../lib/utils.js';
import {
  createMshotsScreenshotUrl,
  createPreviewAttemptGate,
  installPreviewRecovery,
} from '../lib/previewRecovery.js';
import { enhanceDiscoveryMenus } from '../lib/discoveryMenus.js';

const FALLBACK_SCREENSHOT = `${import.meta.env.BASE_URL}portfolio-placeholder.svg`;
const PORTFOLIO_DATA_TIMEOUT_MS = 30_000;
const PORTFOLIO_DATA_RETRY_DELAYS_MS = [1_000, 3_000];
const PORTFOLIO_DATA_BACKGROUND_RETRY_MS = 30_000;
const DEFAULT_AVATAR =
  'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" fill="%239CA3AF" viewBox="0 0 24 24"><path d="M12 2a5 5 0 1 0 5 5 5 5 0 0 0-5-5zm0 8a3 3 0 1 1 3-3 3 3 0 0 1-3 3zm9 11v-1a7 7 0 0 0-7-7h-4a7 7 0 0 0-7 7v1h2v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1z"/></svg>';
// Keep private URLs in memory only. Remove legacy persistent copies on upgrade.
try {
  for (const key of Object.keys(localStorage)) {
    if (key === 'pu_user' || key.startsWith('pu_bookmarks_')) localStorage.removeItem(key);
  }
} catch { /* Browsing is available when storage is disabled. */ }
let sessionUser = null;
let savedUrls = [];
const getStoredUser = () => sessionUser;
const readStoredBookmarks = uid => sessionUser?.uid === uid ? savedUrls : [];
const writeStoredBookmarks = (uid, urls) => {
  if (sessionUser?.uid === uid) savedUrls = sanitizeBookmarks(urls);
};

const createToastIcon = (kind) => {
  const wrapper = document.createElement('div');
  wrapper.className =
    'shrink-0 bg-white/5 p-1.5 rounded-full border border-white/10 shadow-inner';
  wrapper.innerHTML = kind === 'heart'
    ? '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="#f43f5e" stroke="#f43f5e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>'
    : kind === 'error'
      ? '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fb7185" stroke-width="3" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>'
      : '<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  return wrapper;
};

window.showToast = (message, icon = 'check') => {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className =
    'flex items-center gap-3 px-4 py-3 rounded-2xl bg-white/[0.08] backdrop-blur-xl border border-white/20 text-white shadow-[0_8px_30px_rgba(0,0,0,0.4)] transform translate-y-10 opacity-0 transition-all duration-500 ease-out pointer-events-auto';
  toast.setAttribute('role', icon === 'error' ? 'alert' : 'status');

  const text = document.createElement('p');
  text.className = 'text-sm font-semibold tracking-wide drop-shadow-md pr-2';
  text.textContent = String(message);

  toast.append(createToastIcon(icon), text);
  container.replaceChildren(toast);

  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-10', 'opacity-0');
    toast.classList.add('translate-y-0', 'opacity-100');
  });

  setTimeout(() => {
    toast.classList.remove('translate-y-0', 'opacity-100');
    toast.classList.add('translate-y-10', 'opacity-0');
    setTimeout(() => toast.remove(), 500);
  }, 3000);
};

const initializeApp = () => {
  const gridContainer = document.getElementById('portfolioGrid');
  if (!gridContainer) return;

  const cardTemplate = document.getElementById('portfolioCardTemplate');
  const pager = document.getElementById('directoryPager');
  const previousPage = document.getElementById('previousPage');
  const nextPage = document.getElementById('nextPage');
  const pageNumber = document.getElementById('pageNumber');
  const emptyState = document.getElementById('emptyState');
  const resultStatus = document.getElementById('resultStatus');
  const resultCount = document.getElementById('resultCount');
  const discoveryDock = document.getElementById('discoveryDock');
  const searchInput = document.getElementById('searchInput');
  const searchShells = Array.from(document.querySelectorAll('[data-search-shell]'));
  const searchClearButtons = Array.from(document.querySelectorAll('[data-search-clear]'));
  const roleFilterSelect = document.getElementById('roleFilterSelect');
  const sortSelect = document.getElementById('sortSelect');
  const hireFilterButton = document.getElementById('hireFilterBtn');
  const savedFilterButton = document.getElementById('savedFilterBtn');
  const clearFilterButtons = Array.from(document.querySelectorAll('[data-clear-filters]'));
  const topNavBar = document.getElementById('topNavBar');
  const scrollToTopButton = document.getElementById('scrollToTopBtn');
  const loginButton = document.getElementById('loginBtn');
  const userProfile = document.getElementById('userProfile');
  const userAvatar = document.getElementById('userAvatar');
  const userName = document.getElementById('userName');
  const logoutButton = document.getElementById('logoutBtn');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const discoveryMenuController = enhanceDiscoveryMenus();

  const disposeImage = new WeakMap();
  const itemElements = new Map();
  const pendingBookmarkUrls = new Set();
  let totalsReady = false;
  let allPortfolios = [];
  let filteredItems = [];
  let roleFilter = 'all';
  let onlyHire = false;
  let onlySaved = false;
  let sortMode = 'curated';
  let searchQuery = '';
  let page = 1;
  let cachedGlobalLikes = {};
  let searchTimer = 0;
  let authGeneration = 0;
  let bookmarkMutationVersion = 0;
  let portfolioDataLoaded = false;
  let portfolioLoadPromise = null;
  let portfolioRetryTimer = 0;
  let portfolioRetryRound = 0;
  let portfolioFailureNotified = false;
  const requestMshotsRetryAttempt = createPreviewAttemptGate({
    concurrency: 4,
    maxQueued: 48,
    maxTotal: Number.POSITIVE_INFINITY,
  });
  const requestSecondaryPreviewAttempt = createPreviewAttemptGate({
    concurrency: 2,
    maxQueued: 8,
    maxTotal: 16,
  });

  let initialWrappers = Array.from(
    gridContainer.querySelectorAll(':scope > .portfolio-wrapper')
  );

  const installImageFallback = (image, portfolioUrl) => {
    if (
      !(image instanceof HTMLImageElement)
      || image.dataset.previewRecoveryReady === 'true'
    ) {
      return;
    }

    disposeImage.set(image, installPreviewRecovery(image, {
      portfolioUrl,
      fallbackSrc: FALLBACK_SCREENSHOT,
      requestMshotsRetryAttempt,
      requestSecondaryAttempt: requestSecondaryPreviewAttempt,
    }));
  };

  for (const wrapper of initialWrappers) {
    const url = normalizePortfolioUrl(wrapper.dataset.url);
    if (!url || itemElements.has(url)) {
      wrapper.remove();
      continue;
    }
    wrapper.dataset.url = url;
    installImageFallback(wrapper.querySelector('.portfolio-image'), url);
    itemElements.set(url, wrapper);
  }

  const extractInitialPortfolios = () =>
    Array.from(itemElements.values())
      .map((wrapper, index) => sanitizePortfolio({
        name: wrapper.querySelector('.portfolio-name')?.textContent || wrapper.dataset.name,
        url: wrapper.dataset.url,
        screenshot: wrapper.querySelector('.portfolio-image')?.getAttribute('src'),
        summary: wrapper.querySelector('.mobile-summary')?.textContent || '',
        role: wrapper.querySelector('.role-text')?.textContent || wrapper.dataset.role,
        tech_stack: (wrapper.dataset.tech || '').split(',').filter(Boolean),
        available_for_hire: wrapper.dataset.hire === 'true',
        baseLikes: wrapper.querySelector('.like-count')?.textContent,
        views: wrapper.querySelector('.view-count')?.textContent,
        portfolio_score: wrapper.dataset.score,
      }, index))
      .filter(Boolean);

  const fallbackPortfolios = extractInitialPortfolios();
  initialWrappers = [];
  allPortfolios = fallbackPortfolios;
  filteredItems = [...allPortfolios];

  const sanitizePortfolioList = (records) => {
    const portfoliosByUrl = new Map();

    for (let index = 0; index < records.length; index += 1) {
      const portfolio = sanitizePortfolio(records[index], index);
      if (!portfolio) continue;

      const existing = portfoliosByUrl.get(portfolio.url);
      if (!existing) {
        portfoliosByUrl.set(portfolio.url, portfolio);
        continue;
      }

      existing.summary ||= portfolio.summary;
      existing.role ||= portfolio.role;
      existing.screenshot ||= portfolio.screenshot;
      existing.available_for_hire ||= portfolio.available_for_hire;
      existing.views = Math.max(existing.views, portfolio.views);
      existing.portfolioScore = Math.max(existing.portfolioScore, portfolio.portfolioScore);
      existing.tech_stack = [...new Set([...existing.tech_stack, ...portfolio.tech_stack])].slice(0, 12);
    }

    return Array.from(portfoliosByUrl.values());
  };

  const setElementText = (root, selector, value) => {
    const element = root.querySelector(selector);
    if (element) element.textContent = String(value);
  };

  const createSummaryId = (url) => {
    let hash = 2166136261;
    for (const character of url) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return `portfolio-summary-${(hash >>> 0).toString(36)}`;
  };

  const createPortfolioElement = (portfolio) => {
    if (!(cardTemplate instanceof HTMLTemplateElement)) return null;
    const wrapper = cardTemplate.content.firstElementChild?.cloneNode(true);
    if (!(wrapper instanceof HTMLElement)) return null;

    wrapper.dataset.index = String(portfolio.index);
    wrapper.dataset.name = portfolio.name.toLowerCase();
    wrapper.dataset.url = portfolio.url;
    wrapper.dataset.role = portfolio.role.toLowerCase();
    wrapper.dataset.tech = portfolio.tech_stack.join(',').toLowerCase();
    wrapper.dataset.hire = portfolio.available_for_hire ? 'true' : 'false';
    wrapper.dataset.score = String(portfolio.portfolioScore);

    const link = wrapper.querySelector('.portfolio-link');
    if (link instanceof HTMLAnchorElement) {
      link.href = portfolio.url;
      link.setAttribute('aria-label', `Open ${portfolio.name}'s portfolio`);
      const summaryId = createSummaryId(portfolio.url);
      const accessibleSummary = wrapper.querySelector('.sr-summary');
      if (accessibleSummary instanceof HTMLElement) accessibleSummary.id = summaryId;
      if (portfolio.summary) link.setAttribute('aria-describedby', summaryId);
      else link.removeAttribute('aria-describedby');
    }

    const image = wrapper.querySelector('.portfolio-image');
    if (image instanceof HTMLImageElement) {
      image.src = portfolio.screenshot
        || createMshotsScreenshotUrl(portfolio.url);
      image.alt = `Screenshot of ${portfolio.name}'s portfolio`;
      installImageFallback(image, portfolio.url);
    }

    setElementText(wrapper, '.portfolio-name', portfolio.name);
    setElementText(wrapper, '.view-count', portfolio.views);
    const viewsContainer = wrapper.querySelector('.view-count')?.parentElement;
    if (viewsContainer) viewsContainer.title = `${portfolio.views} signed-in visits · updated daily`;

    const hireBadge = wrapper.querySelector('.hire-badge-container');
    if (hireBadge instanceof HTMLElement) hireBadge.hidden = !portfolio.available_for_hire;

    setElementText(wrapper, '.role-text', portfolio.role || new URL(portfolio.url).hostname);

    const mobileSummary = wrapper.querySelector('.mobile-summary');
    if (mobileSummary instanceof HTMLElement) {
      mobileSummary.hidden = !portfolio.summary;
      mobileSummary.textContent = portfolio.summary;
    }

    const tooltip = wrapper.querySelector('.card-tooltip');
    if (tooltip instanceof HTMLElement) tooltip.hidden = !portfolio.summary;
    setElementText(wrapper, '.tooltip-summary', portfolio.summary);
    setElementText(wrapper, '.sr-summary', portfolio.summary);

    const techStack = wrapper.querySelector('.tech-stack');
    if (techStack && !portfolio.tech_stack.length) {
      techStack.textContent = 'Stack not listed';
      techStack.classList.add('text-xs', 'text-gray-400');
      wrapper.querySelector('.expand-tags')?.remove();
    }

    const bookmarkButton = wrapper.querySelector('.bookmark-btn');
    if (bookmarkButton instanceof HTMLButtonElement) {
      bookmarkButton.dataset.url = portfolio.url;
      bookmarkButton.setAttribute('aria-label', `Save ${portfolio.name}'s portfolio`);
      bookmarkButton.setAttribute('aria-pressed', 'false');
    }
    setElementText(wrapper, '.like-count', portfolio.baseLikes);

    return wrapper;
  };

  const likeKeyPromises = new Map();
  const getLikeKey = (url) => {
    const normalized = normalizePortfolioUrl(url);
    if (!normalized) return Promise.reject(new TypeError('Invalid portfolio URL.'));
    if (!likeKeyPromises.has(normalized)) {
      likeKeyPromises.set(normalized, urlToDocumentKey(normalized));
    }
    return likeKeyPromises.get(normalized);
  };

  const getLegacyLikeKeys = (url) => {
    const normalized = normalizePortfolioUrl(url);
    if (!normalized) return [];
    const parsed = new URL(normalized);
    const variants = new Set([normalized]);
    const hostnames = new Set([
      parsed.hostname,
      parsed.hostname.startsWith('www.')
        ? parsed.hostname.slice(4)
        : `www.${parsed.hostname}`,
    ]);
    for (const protocol of ['https:', 'http:']) {
      for (const hostname of hostnames) {
        const variant = new URL(normalized);
        variant.protocol = protocol;
        variant.hostname = hostname;
        variants.add(variant.toString());
        if (variant.pathname === '/') {
          variants.add(variant.toString().replace(`${variant.origin}/`, variant.origin));
        }
      }
    }
    return [...variants].map((variant) =>
      btoa(encodeURIComponent(variant))
        .replace(/\//g, '_')
        .replace(/\+/g, '-')
        .replace(/=/g, '')
    );
  };

  const readGlobalLikeCount = (likes, url, hashedKey) => {
    if (likes[hashedKey] !== undefined) return toSafeCount(likes[hashedKey]);
    return [...new Set(getLegacyLikeKeys(url))].reduce(
      (total, key) => total + toSafeCount(likes[key]),
      0,
    );
  };

  const applyLikesToPortfolios = async (portfolios, likes = null) => {
    const keyedPortfolios = await Promise.all(portfolios.map(async (portfolio) => {
      try {
        return [portfolio, await getLikeKey(portfolio.url)];
      } catch {
        return [portfolio, null];
      }
    }));
    const source = likes ?? cachedGlobalLikes;
    for (const [portfolio, key] of keyedPortfolios) {
      const persistedCount = key
        ? readGlobalLikeCount(source, portfolio.url, key)
        : 0;
      portfolio.baseLikes = persistedCount;
    }
  };

  const applyGlobalLikesToButtons = async (root = gridContainer) => {
    const buttons = root instanceof Element
      ? root.querySelectorAll('.bookmark-btn')
      : [];

    for (const button of buttons) {
      const url = normalizePortfolioUrl(button.dataset.url);
      const countElement = button.querySelector('.like-count');
      if (!url || !countElement) continue;
      if (!totalsReady) {
        countElement.textContent = '–';
        updateBookmarkButtonLabel(button);
        continue;
      }

      try {
        const count = Math.max(
          0,
          readGlobalLikeCount(
            cachedGlobalLikes,
            url,
            await getLikeKey(url),
          ),
        );
        countElement.textContent = String(count);
      } catch {
        countElement.textContent = '0';
      }
      updateBookmarkButtonLabel(button);
    }
  };

  const updateBookmarkButtonLabel = (button, isLiked = null) => {
    if (!(button instanceof HTMLButtonElement)) return;
    const liked = typeof isLiked === 'boolean'
      ? isLiked
      : button.getAttribute('aria-pressed') === 'true';
    const name = button.closest('.portfolio-wrapper')
      ?.querySelector('.portfolio-name')?.textContent?.trim() || 'this portfolio';
    const count = toSafeCount(button.querySelector('.like-count')?.textContent);
    const action = liked
      ? `Remove ${name} from Saved`
      : `Save ${name}’s portfolio`;
    button.setAttribute(
      'aria-label',
      !totalsReady ? action + '. Daily save total unavailable.' : `${action}. ${count} ${count === 1 ? 'save' : 'saves'} at the last daily update.`,
    );
  };

  const setBookmarkButtonState = (button, isLiked, pending = false) => {
    if (!(button instanceof HTMLButtonElement)) return;
    const icon = button.querySelector('.heart-icon');
    button.setAttribute('aria-pressed', String(isLiked));
    button.setAttribute('aria-busy', String(pending));
    button.classList.toggle('border-red-500/30', isLiked);
    button.classList.toggle('bg-red-500/10', isLiked);
    button.classList.toggle('text-red-400', isLiked);
    button.toggleAttribute('disabled', pending);
    if (icon) {
      icon.setAttribute('fill', isLiked ? 'currentColor' : 'none');
      icon.classList.toggle('text-red-500', isLiked);
    }
    updateBookmarkButtonLabel(button, isLiked);
  };

  const updateBookmarkButtons = (root = gridContainer) => {
    const user = getStoredUser();
    const bookmarks = user ? readStoredBookmarks(user.uid) : [];
    const buttons = root instanceof Element
      ? root.querySelectorAll('.bookmark-btn')
      : [];

    for (const button of buttons) {
      const url = normalizePortfolioUrl(button.dataset.url);
      const isLiked = Boolean(url && bookmarks.includes(url));
      setBookmarkButtonState(
        button,
        isLiked,
        Boolean(url && pendingBookmarkUrls.has(url)),
      );
    }
  };

  const updateBookmarkButtonsForUrl = (url, isLiked, pending = false) => {
    for (const button of gridContainer.querySelectorAll('.bookmark-btn')) {
      if (normalizePortfolioUrl(button.dataset.url) !== url) continue;
      setBookmarkButtonState(button, isLiked, pending);
    }
  };

  const updateResultStatus = () => {
    const hasActiveFilters =
      Boolean(searchQuery)
      || roleFilter !== 'all'
      || onlyHire
      || onlySaved
      || sortMode !== 'curated';
    const qualifier = hasActiveFilters ? ' matching your filters' : '';
    if (resultStatus) {
      resultStatus.textContent =
        `${filteredItems.length} portfolio${filteredItems.length === 1 ? '' : 's'}${qualifier}.`;
    }
    if (resultCount) {
      resultCount.textContent = filteredItems.length.toLocaleString('en-US');
      resultCount.closest('.discovery-dock__result')?.setAttribute(
        'aria-label',
        `${filteredItems.length.toLocaleString('en-US')} portfolios available`,
      );
    }
    for (const button of clearFilterButtons) {
      if (button instanceof HTMLButtonElement) button.hidden = !hasActiveFilters;
    }
  };

  const updateTags = (wrapper, portfolio) => {
    const stack = wrapper.querySelector('.tech-stack');
    if (!stack || !portfolio.tech_stack.length) return;
    const tags = orderedTags(portfolio.tech_stack, searchQuery);
    if (stack.dataset.query === searchQuery) return;
    stack.dataset.query = searchQuery;
    const expanded = wrapper.querySelector('.expand-tags');
    const template = stack.querySelector('.tech-pill');
    if (!template) return;
    stack.replaceChildren(...tags.map((text, index) => {
      const pill = template.cloneNode(false);
      pill.textContent = text;
      pill.hidden = index >= 3;
      return pill;
    }));
    if (expanded) {
      expanded.hidden = tags.length <= 3;
      expanded.setAttribute('aria-expanded', 'false');
      expanded.textContent = '+' + (tags.length - 3) + ' more';
      expanded.setAttribute('aria-label', 'Show all technologies for ' + portfolio.name);
    }
  };

  const renderGrid = () => {
    const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE));
    page = Math.min(page, totalPages);
    const itemsToShow = filteredItems.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const visible = new Set(itemsToShow.map(item => item.url));
    for (const [url, wrapper] of itemElements) {
      if (visible.has(url)) continue;
      disposeImage.get(wrapper.querySelector('.portfolio-image'))?.();
      wrapper.remove();
      itemElements.delete(url);
    }
    const focused = gridContainer.contains(document.activeElement) ? document.activeElement : null;
    for (const [index, portfolio] of itemsToShow.entries()) {
      let wrapper = itemElements.get(portfolio.url);
      if (!wrapper) {
        wrapper = createPortfolioElement(portfolio);
        if (!wrapper) continue;
        itemElements.set(portfolio.url, wrapper);
      }
      updateTags(wrapper, portfolio);
      const current = gridContainer.children[index];
      if (current !== wrapper) gridContainer.insertBefore(wrapper, current || null);
    }
    if (focused?.isConnected && focused !== document.activeElement) focused.focus({ preventScroll: true });
    updateBookmarkButtons();
    void applyGlobalLikesToButtons();
    updateResultStatus();
    gridContainer.setAttribute('aria-busy', 'false');
    emptyState?.classList.toggle('hidden', filteredItems.length > 0);
    pager.hidden = totalPages < 2;
    previousPage.disabled = page <= 1;
    nextPage.disabled = page >= totalPages;
    pageNumber.textContent = 'Page ' + page + ' of ' + totalPages;
  };

  function saveDiscovery(method = 'pushState') {
    const next = discoveryUrl(location.href, {
      query: searchInput.value, role: roleFilter, sort: sortMode, hire: onlyHire, page: onlySaved ? 1 : page,
    });
    if (next.href !== location.href) history[method](null, '', next);
  }

  const matchesRoleFilter = (portfolio) => {
    if (roleFilter === 'all') return true;
    const role = portfolio.role.toLowerCase();
    const tech = portfolio.tech_stack.join(' ').toLowerCase();
    const normalizedRole = role.replace(/[\s/-]/g, '');
    const roleChecks = {
      fullstack: () => normalizedRole.includes('fullstack'),
      frontend: () => normalizedRole.includes('frontend'),
      backend: () => normalizedRole.includes('backend'),
      ai: () =>
        /\b(ai|ml|machine learning|artificial intelligence|data scientist|data science)\b/.test(`${role} ${tech}`),
      mobile: () =>
        /\b(mobile|android|ios|flutter|react native)\b/.test(`${role} ${tech}`),
      devops: () =>
        /\b(devops|cloud|site reliability|sre|platform engineer|kubernetes)\b/.test(`${role} ${tech}`),
      designer: () =>
        /\b(design|designer|creative|ui\/ux|ux\/ui)\b/.test(role),
    };
    if (roleFilter === 'other') {
      return !Object.values(roleChecks).some((check) => check());
    }
    return roleChecks[roleFilter]?.() ?? true;
  };

  const applyFilters = ({ resetPage = false } = {}) => {
    if (resetPage) page = 1;

    const user = getStoredUser();
    const bookmarks = new Set(user ? readStoredBookmarks(user.uid) : []);
    const query = searchQuery;

    filteredItems = allPortfolios.filter((portfolio) => {
      return (
        matchesQuery(portfolio, query)
        && matchesRoleFilter(portfolio)
        && (!onlyHire || portfolio.available_for_hire)
        && (!onlySaved || bookmarks.has(portfolio.url))
      );
    });

    filteredItems.sort((a, b) => {
      if (sortMode === 'score') {
        return b.portfolioScore - a.portfolioScore || a.index - b.index;
      }
      if (sortMode === 'likes') {
        return b.baseLikes - a.baseLikes || a.index - b.index;
      }
      if (sortMode === 'views') {
        return b.views - a.views || a.index - b.index;
      }
      return a.index - b.index;
    });

    renderGrid();
    if (resetPage) saveDiscovery();
  };

  const animateHeart = (url, isLiked) => {
    for (const button of gridContainer.querySelectorAll('.bookmark-btn')) {
      if (normalizePortfolioUrl(button.dataset.url) !== url) continue;
      const icon = button.querySelector('.heart-icon');
      if (!icon) continue;
      for (const animation of icon.getAnimations?.() || []) animation.cancel();
      icon.classList.remove('heart-animated', 'heart-unlike-animated');
      requestAnimationFrame(() => {
        icon.classList.add(isLiked ? 'heart-animated' : 'heart-unlike-animated');
      });
      if (isLiked) window.triggerSpark?.(button);
    }
  };

  const refreshBookmarksFromServer = async (uid, generation = authGeneration) => {
    const versionAtStart = bookmarkMutationVersion;
    try {
      const bookmarks = await (await directoryDb()).fetchUserBookmarks(uid);
      const sameUser = getStoredUser()?.uid === uid;
      if (
        generation === authGeneration
        && sameUser
        && versionAtStart === bookmarkMutationVersion
      ) {
        writeStoredBookmarks(uid, bookmarks);
        updateBookmarkButtons();
        if (onlySaved) applyFilters();
      }
    } catch (error) {
      console.warn('Using cached bookmarks because the server read failed.', error);
    }
  };

  const toggleBookmark = async (sourceButton, rawUrl) => {
    const user = getStoredUser();
    if (!user) {
      window.openLoginModal?.();
      return;
    }

    const url = normalizePortfolioUrl(rawUrl);
    if (!url || pendingBookmarkUrls.has(url)) return;

    const generation = authGeneration;
    const before = readStoredBookmarks(user.uid);
    const shouldLike = !before.includes(url);
    const optimistic = shouldLike
      ? [...before, url]
      : before.filter((bookmark) => bookmark !== url);
    let nextFocusUrl = null;
    const restoreFilterFocus =
      onlySaved
      && !shouldLike
      && document.activeElement === sourceButton;
    if (restoreFilterFocus) {
      const visibleButtons = Array.from(
        gridContainer.querySelectorAll('.bookmark-btn'),
      ).filter((button) => button instanceof HTMLButtonElement);
      const currentIndex = visibleButtons.indexOf(sourceButton);
      const orderedCandidates = [
        ...visibleButtons.slice(currentIndex + 1),
        ...visibleButtons.slice(0, Math.max(0, currentIndex)),
      ];
      const candidate = orderedCandidates.find((button) => {
        const candidateUrl = normalizePortfolioUrl(button.dataset.url);
        return candidateUrl && optimistic.includes(candidateUrl);
      });
      nextFocusUrl = candidate
        ? normalizePortfolioUrl(candidate.dataset.url)
        : null;
    }

    bookmarkMutationVersion += 1;
    writeStoredBookmarks(user.uid, optimistic);
    pendingBookmarkUrls.add(url);
    updateBookmarkButtonsForUrl(url, shouldLike, true);
    animateHeart(url, shouldLike);
    window.playPopSound?.(shouldLike ? 1 : 0.8);
    if (shouldLike && navigator.vibrate) navigator.vibrate(28);
    if (onlySaved) {
      applyFilters();
      if (restoreFilterFocus) {
        requestAnimationFrame(() => {
          const nextButton = Array.from(
            gridContainer.querySelectorAll('.bookmark-btn'),
          ).find((button) =>
            normalizePortfolioUrl(button.dataset.url) === nextFocusUrl
          );
          if (nextButton instanceof HTMLButtonElement) nextButton.focus();
          else if (savedFilterButton instanceof HTMLButtonElement) savedFilterButton.focus();
        });
      }
    }

    try {
      const db = await directoryDb();
      if (generation !== authGeneration) return;
      await db.toggleLikeInFirestore(user.uid, url, shouldLike);
      if (generation !== authGeneration) return;
      window.showToast?.(
        shouldLike ? 'Portfolio saved.' : 'Bookmark removed.',
        shouldLike ? 'heart' : 'check'
      );
    } catch (error) {
      if (generation !== authGeneration) return;
      console.error('Bookmark update failed:', error);
      const current = readStoredBookmarks(user.uid);
      const rolledBack = shouldLike
        ? current.filter((bookmark) => bookmark !== url)
        : [...new Set([...current, url])];
      bookmarkMutationVersion += 1;
      writeStoredBookmarks(user.uid, rolledBack);
      window.showToast?.('Could not save that change. Please try again.', 'error');
      if (onlySaved) applyFilters();
    } finally {
      if (generation === authGeneration) {
        pendingBookmarkUrls.delete(url);
        const isLiked = readStoredBookmarks(user.uid).includes(url);
        updateBookmarkButtonsForUrl(url, isLiked, false);
        if (pendingBookmarkUrls.size === 0) void refreshBookmarksFromServer(user.uid);
      }
    }
  };

  const recordPortfolioView = async (rawUrl) => {
    if (!currentUser()) return;
    const url = normalizePortfolioUrl(rawUrl);
    if (!url) return;

    let key;
    try {
      key = `pu_viewed_${urlToKey(url)}`;
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, 'pending');
    } catch {
      key = null;
    }

    try {
      await (await directoryDb()).incrementPortfolioView(url);
      if (key) sessionStorage.setItem(key, '1');
    } catch (error) {
      if (key) sessionStorage.removeItem(key);
      console.warn('View counter update failed:', error);
    }
  };

  window.incrementPortfolioView = (url) => {
    void recordPortfolioView(url);
  };

  gridContainer.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const expand = target?.closest('.expand-tags');
    if (expand) {
      const wrapper = expand.closest('.portfolio-wrapper');
      const pills = wrapper.querySelectorAll('.tech-pill');
      const open = expand.getAttribute('aria-expanded') !== 'true';
      pills.forEach((pill, i) => { pill.hidden = i >= 3 && !open; });
      expand.setAttribute('aria-expanded', String(open));
      expand.setAttribute('aria-label', (open ? 'Show fewer technologies for ' : 'Show all technologies for ') +
        wrapper.querySelector('.portfolio-name').textContent.trim());
      expand.textContent = open ? 'Show less' : '+' + (pills.length - 3) + ' more';
      return;
    }
    const bookmarkButton = target?.closest('.bookmark-btn');
    if (bookmarkButton instanceof HTMLButtonElement) {
      event.preventDefault();
      event.stopPropagation();
      void toggleBookmark(bookmarkButton, bookmarkButton.dataset.url);
      return;
    }

    const link = target?.closest('.portfolio-link');
    if (link instanceof HTMLAnchorElement) {
      void recordPortfolioView(link.href);
    }
  });

  if (!reducedMotion.matches) {
    gridContainer.addEventListener('pointermove', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const card = target?.closest('.border-glow-card[data-glow="dynamic"]');
      if (!(card instanceof HTMLElement)) return;

      const rect = card.getBoundingClientRect();
      const halfWidth = rect.width / 2;
      const halfHeight = rect.height / 2;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const dx = x - halfWidth;
      const dy = y - halfHeight;
      const kx = dx === 0 ? Infinity : halfWidth / Math.abs(dx);
      const ky = dy === 0 ? Infinity : halfHeight / Math.abs(dy);
      const edge = Math.min(Math.max(1 / Math.min(kx, ky), 0), 1);
      let angle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx) * (180 / Math.PI) + 90;
      if (angle < 0) angle += 360;
      card.style.setProperty('--edge-proximity', (edge * 100).toFixed(3));
      card.style.setProperty('--cursor-angle', `${angle.toFixed(3)}deg`);
    }, { passive: true });
  }

  const syncSearchUi = (value, { searching = false } = {}) => {
    const normalizedValue = typeof value === 'string' ? value : '';
    const hasValue = normalizedValue.length > 0;
    if (searchInput instanceof HTMLInputElement && searchInput.value !== normalizedValue) {
      searchInput.value = normalizedValue;
    }
    for (const shell of searchShells) {
      if (!(shell instanceof HTMLElement)) continue;
      shell.dataset.hasValue = String(hasValue);
      shell.dataset.searching = String(searching);
    }
    for (const button of searchClearButtons) {
      if (!(button instanceof HTMLButtonElement)) continue;
      button.hidden = !hasValue;
      button.disabled = !hasValue;
      button.tabIndex = hasValue ? 0 : -1;
      button.setAttribute('aria-hidden', String(!hasValue));
    }
  };

  const commitSearch = (value) => {
    searchQuery = searchKey(value);
    syncSearchUi(value, { searching: false });
    applyFilters({ resetPage: true });
  };

  const clearSearch = ({ focusInput = null, apply = true } = {}) => {
    window.clearTimeout(searchTimer);
    searchTimer = 0;
    searchQuery = '';
    syncSearchUi('', { searching: false });
    if (apply) applyFilters({ resetPage: true });
    if (focusInput instanceof HTMLInputElement) focusInput.focus();
  };

  const handleSearch = (event) => {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;

    syncSearchUi(input.value, { searching: true });
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      searchTimer = 0;
      commitSearch(input.value);
    }, 125);
  };

  searchInput?.addEventListener('input', handleSearch);

  for (const button of searchClearButtons) {
    button.addEventListener('click', () => {
      const input = button.closest('[data-search-shell]')?.querySelector('input[type="search"]');
      clearSearch({
        focusInput: input instanceof HTMLInputElement ? input : null,
      });
    });
  }

  if (searchInput instanceof HTMLInputElement) {
    searchInput.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (searchInput.value) clearSearch({ focusInput: searchInput });
      else searchInput.blur();
    });
  }

  document.addEventListener('keydown', event => {
    if (
      event.key !== '/'
      || event.defaultPrevented
      || event.metaKey
      || event.ctrlKey
      || event.altKey
      || document.querySelector('[role="dialog"][aria-hidden="false"]')
    ) return;
    const target = event.target;
    if (
      target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable)
    ) return;
    if (!(searchInput instanceof HTMLInputElement) || searchInput.offsetParent === null) return;
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  });

  syncSearchUi('');

  roleFilterSelect?.addEventListener('change', (event) => {
    if (!(event.currentTarget instanceof HTMLSelectElement)) return;
    roleFilter = event.currentTarget.value || 'all';
    applyFilters({ resetPage: true });
  });

  sortSelect?.addEventListener('change', (event) => {
    if (!(event.currentTarget instanceof HTMLSelectElement)) return;
    sortMode = event.currentTarget.value || 'curated';
    applyFilters({ resetPage: true });
    if (sortMode === 'likes') {
      if (!totalsReady) window.showToast?.('Daily totals unavailable. Showing the default order for now.');
      void rankBySaves();
    }
  });

  hireFilterButton?.addEventListener('click', () => {
    onlyHire = !onlyHire;
    hireFilterButton.setAttribute('aria-pressed', String(onlyHire));
    applyFilters({ resetPage: true });
  });

  savedFilterButton?.addEventListener('click', () => {
    if (!getStoredUser()) {
      window.openLoginModal?.();
      return;
    }
    onlySaved = !onlySaved;
    savedFilterButton.setAttribute('aria-pressed', String(onlySaved));
    applyFilters({ resetPage: true });
  });

  const resetDiscovery = () => {
    clearSearch({ apply: false });
    roleFilter = 'all';
    onlyHire = false;
    onlySaved = false;
    sortMode = 'curated';
    if (roleFilterSelect instanceof HTMLSelectElement) roleFilterSelect.value = roleFilter;
    if (sortSelect instanceof HTMLSelectElement) sortSelect.value = sortMode;
    discoveryMenuController.syncAll();
    hireFilterButton?.setAttribute('aria-pressed', 'false');
    savedFilterButton?.setAttribute('aria-pressed', 'false');
    applyFilters({ resetPage: true });
  };

  for (const button of clearFilterButtons) {
    button.addEventListener('click', resetDiscovery);
  }

  const restoreDiscovery = () => {
    clearTimeout(searchTimer);
    const params = discoveryParams(location.href);
    syncSearchUi(params.query);
    searchQuery = searchKey(params.query);
    roleFilterSelect.value = params.role;
    sortSelect.value = params.sort;
    roleFilter = roleFilterSelect.value || 'all';
    sortMode = sortSelect.value || 'curated';
    roleFilterSelect.value = roleFilter;
    sortSelect.value = sortMode;
    discoveryMenuController.syncAll();
    onlyHire = params.hire;
    onlySaved = false;
    hireFilterButton.setAttribute('aria-pressed', String(onlyHire));
    savedFilterButton.setAttribute('aria-pressed', 'false');
    page = params.page;
    applyFilters();
    if (sortMode === 'likes') void rankBySaves();
  };
  window.addEventListener('popstate', restoreDiscovery);
  const goToPage = (direction) => {
    page += direction;
    renderGrid();
    if (!onlySaved) saveDiscovery();
    const first = gridContainer.querySelector('.portfolio-link');
    first?.focus({ preventScroll: true });
    gridContainer.scrollIntoView({ block: 'start', behavior: 'instant' });
  };
  previousPage.addEventListener('click', () => goToPage(-1));
  nextPage.addEventListener('click', () => goToPage(1));

  const initializeScroll = () => {
    let lenis = null;
    let lastScrollTop = window.scrollY;

    const updateNavbar = (scrollTop, direction) => {
      if (!topNavBar) return;
      const keepVisible =
        topNavBar.matches(':focus-within')
        || Boolean(document.querySelector('[role="dialog"][aria-hidden="false"]'));
      const shouldHide = !keepVisible && direction > 0 && scrollTop > 72;
      topNavBar.style.transform = shouldHide
        ? 'translate3d(0, calc(-100% - 1.5rem), 0)'
        : 'translate3d(0, 0, 0)';
      topNavBar.style.opacity = shouldHide ? '0' : '1';
    };

    if (!reducedMotion.matches) {
      try {
        lenis = new Lenis({
          autoRaf: true,
          duration: 1.2,
          easing: (time) => Math.min(1, 1.001 - Math.pow(2, -10 * time)),
        });
        lenis.on('scroll', ({ direction, scroll }) => updateNavbar(scroll, direction));
      } catch (error) {
        console.warn('Smooth scrolling is unavailable; using native scrolling.', error);
      }
    }

    if (!lenis) {
      window.addEventListener('scroll', () => {
        const nextScrollTop = window.scrollY;
        updateNavbar(nextScrollTop, nextScrollTop > lastScrollTop ? 1 : -1);
        lastScrollTop = Math.max(0, nextScrollTop);
      }, { passive: true });
    }

    scrollToTopButton?.addEventListener('click', () => {
      if (lenis) lenis.scrollTo(0);
      else window.scrollTo({ top: 0, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    });
    topNavBar?.addEventListener('focusin', () => updateNavbar(window.scrollY, -1));
  };

  initializeScroll();

  const updateAuthUI = (user) => {
    const activeElement = document.activeElement;
    const focusLogoutAfterUpdate = Boolean(user && activeElement === loginButton);
    const focusLoginAfterUpdate = Boolean(
      !user
      && activeElement instanceof Node
      && userProfile?.contains(activeElement),
    );

    if (user) {
      loginButton?.classList.add('hidden');
      userProfile?.classList.remove('hidden');
      userProfile?.classList.add('flex');
      if (userAvatar instanceof HTMLImageElement) {
        userAvatar.hidden = false;
        userAvatar.src = user.photoURL || DEFAULT_AVATAR;
        userAvatar.alt = `${user.displayName || 'User'}'s avatar`;
      }
      if (userName) userName.textContent = user.displayName || 'User';
    } else {
      loginButton?.classList.remove('hidden');
      userProfile?.classList.add('hidden');
      userProfile?.classList.remove('flex');
      if (userAvatar instanceof HTMLImageElement) {
        userAvatar.removeAttribute('src');
        userAvatar.alt = 'User avatar';
      }
      if (userName) userName.textContent = '';
    }

    if (focusLogoutAfterUpdate || focusLoginAfterUpdate) {
      requestAnimationFrame(() => {
        const target = focusLogoutAfterUpdate ? logoutButton : loginButton;
        if (target instanceof HTMLElement && target.offsetParent !== null) target.focus();
      });
    }
  };

  userAvatar?.addEventListener('error', () => {
    if (!(userAvatar instanceof HTMLImageElement)) return;
    if (userAvatar.getAttribute('src') === DEFAULT_AVATAR) {
      userAvatar.hidden = true;
      return;
    }
    userAvatar.src = DEFAULT_AVATAR;
  });

  const handleAccount = (user) => {
    const generation = ++authGeneration;
    const changed = sessionUser?.uid !== user?.uid;
    sessionUser = user;
    if (changed) {
      savedUrls = [];
      pendingBookmarkUrls.clear();
      if (onlySaved) {
        onlySaved = false;
        savedFilterButton?.setAttribute('aria-pressed', 'false');
        applyFilters({ resetPage: true });
      }
    }
    updateAuthUI(user);
    updateBookmarkButtons();
    if (user) void refreshBookmarksFromServer(user.uid, generation);
    window.dispatchEvent(new Event('auth-changed'));
  };

  logoutButton?.addEventListener('click', async (event) => {
    event.stopPropagation();
    try {
      const service = await connect();
      if (service) await service.signOut(service.auth);
    } catch (error) {
      console.error('Logout failed:', error);
      window.showToast?.('Could not log out. Please try again.', 'error');
    }
  });

  // Re-read private state when returning from another tab. No private data on disk.
  window.addEventListener('focus', () => {
    if (sessionUser && !pendingBookmarkUrls.size) void refreshBookmarksFromServer(sessionUser.uid);
  });

  const loadGlobalLikes = async () => {
    try {
      cachedGlobalLikes = await (await directoryDb()).fetchGlobalLikes();
      totalsReady = true;
      await applyGlobalLikesToButtons();
      if (sortMode === 'likes') await rankBySaves();
    } catch {
      window.showToast?.('Daily save totals are currently unavailable.', 'error');
    }
  };

  async function rankBySaves() {
    const records = allPortfolios;
    if (!totalsReady) return;
    await applyLikesToPortfolios(records);
    if (sortMode === 'likes' && records === allPortfolios) applyFilters();
  }

  const fetchPortfolioRecords = async () => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(
      () => controller.abort(),
      PORTFOLIO_DATA_TIMEOUT_MS,
    );
    try {
      const response = await fetch(`${import.meta.env.BASE_URL}portfolios.json`, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Portfolio data request failed with HTTP ${response.status}.`);
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.toLowerCase().includes('application/json')) {
        throw new TypeError('Portfolio data response was not JSON.');
      }
      const records = await response.json();
      if (!Array.isArray(records)) throw new TypeError('Portfolio data must be an array.');
      return records;
    } finally {
      window.clearTimeout(timeoutId);
    }
  };

  const schedulePortfolioRetry = () => {
    if (portfolioDataLoaded || portfolioRetryTimer) return;
    const delay = Math.min(
      5 * 60_000,
      PORTFOLIO_DATA_BACKGROUND_RETRY_MS * (2 ** Math.min(portfolioRetryRound, 4)),
    );
    portfolioRetryTimer = window.setTimeout(() => {
      portfolioRetryTimer = 0;
      portfolioRetryRound += 1;
      void loadPortfolioData({ notifyOnFailure: false });
    }, delay);
  };

  const loadPortfolioData = async ({ notifyOnFailure = true } = {}) => {
    if (portfolioDataLoaded) return true;
    if (portfolioLoadPromise) return portfolioLoadPromise;

    portfolioLoadPromise = (async () => {
      let lastError = new Error('Portfolio data could not be loaded.');

      for (let attempt = 0; attempt <= PORTFOLIO_DATA_RETRY_DELAYS_MS.length; attempt += 1) {
        if (attempt > 0) {
          await new Promise((resolve) => {
            window.setTimeout(resolve, PORTFOLIO_DATA_RETRY_DELAYS_MS[attempt - 1]);
          });
        }

        try {
          const records = await fetchPortfolioRecords();
          const sanitized = sanitizePortfolioList(records);
          if (sanitized.length === 0) throw new TypeError('No valid portfolios were found.');

          allPortfolios = sanitized;
          portfolioDataLoaded = true;
          portfolioRetryRound = 0;
          if (portfolioRetryTimer) {
            window.clearTimeout(portfolioRetryTimer);
            portfolioRetryTimer = 0;
          }
          page = onlySaved ? page : discoveryParams(location.href).page;
          applyFilters();
          if (sortMode === 'likes') void rankBySaves();
          if (portfolioFailureNotified) {
            window.showToast?.('All portfolios are available again.');
          }
          portfolioFailureNotified = false;
          return true;
        } catch (error) {
          lastError = error instanceof Error ? error : new Error(String(error));
          if (!navigator.onLine) break;
        }
      }

      console.error('Portfolio data failed to load:', lastError);
      if (!portfolioFailureNotified) {
        allPortfolios = fallbackPortfolios;
        applyFilters();
        if (notifyOnFailure) {
          window.showToast?.(
            'Some portfolios could not be loaded. Showing the available cards while reconnecting.',
            'error',
          );
        }
        portfolioFailureNotified = true;
      }
      schedulePortfolioRetry();
      return false;
    })();

    try {
      return await portfolioLoadPromise;
    } finally {
      portfolioLoadPromise = null;
    }
  };

  const updateTooltipPlacement = (wrapper) => {
    if (!(wrapper instanceof HTMLElement)) return;
    const tooltip = wrapper.querySelector('.card-tooltip');
    if (!(tooltip instanceof HTMLElement) || tooltip.hidden) return;

    tooltip.dataset.placement = 'top';
    tooltip.style.setProperty('--tooltip-shift', '0px');
    tooltip.style.setProperty('--tooltip-y-shift', '0px');
    const cardRect = wrapper.getBoundingClientRect();
    const tooltipHeight = tooltip.offsetHeight;
    const tooltipWidth = tooltip.offsetWidth;
    const navBottom = topNavBar?.getBoundingClientRect().bottom || 0;
    const dockRect = discoveryDock?.getBoundingClientRect();
    const dockBottom = dockRect && dockRect.bottom > 0 && dockRect.top < window.innerHeight
      ? dockRect.bottom
      : 0;
    const spaceAbove = cardRect.top - Math.max(navBottom, dockBottom, 0);
    const spaceBelow = window.innerHeight - cardRect.bottom;
    if (spaceAbove < tooltipHeight + 18 && spaceBelow > tooltipHeight + 18) {
      tooltip.dataset.placement = 'bottom';
    }

    if (tooltip.dataset.placement === 'top') {
      const obstructionBottom = Math.max(navBottom, dockBottom, 0);
      const idealTooltipTop = cardRect.top - tooltipHeight - 12;
      const minimumTooltipTop = obstructionBottom + 12;
      const downwardShift = Math.max(0, minimumTooltipTop - idealTooltipTop);
      tooltip.style.setProperty('--tooltip-y-shift', `${downwardShift}px`);
    }

    const idealLeft = cardRect.left + (cardRect.width - tooltipWidth) / 2;
    const clampedLeft = Math.min(
      window.innerWidth - tooltipWidth - 12,
      Math.max(12, idealLeft),
    );
    tooltip.style.setProperty('--tooltip-shift', `${clampedLeft - idealLeft}px`);
  };

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || document.querySelector('[role="dialog"][aria-hidden="false"],[data-open="true"]')) return;
    const cards = gridContainer.querySelectorAll('.portfolio-wrapper:hover, .portfolio-wrapper:focus-within');
    let dismissed = false;
    for (const card of cards) {
      const brief = card.querySelector('.summary-brief');
      if (!card.dataset.dismissed && brief?.getClientRects().length
          && getComputedStyle(brief).visibility === 'visible') {
        card.dataset.dismissed = 'true';
        dismissed = true;
      }
    }
    if (dismissed) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  for (const type of ['pointerout', 'focusout']) {
    gridContainer.addEventListener(type, event => {
      const card = event.target.closest('.portfolio-wrapper');
      if (!card?.dataset.dismissed || card.contains(event.relatedTarget)) return;
      // Moving the mouse away must not reopen a keyboard-focused summary.
      // Wait until both hover and keyboard focus have left this card.
      requestAnimationFrame(() => {
        if (!card.matches(':hover, :focus-within')) delete card.dataset.dismissed;
      });
    });
  }

  gridContainer.addEventListener('pointerover', (event) => {
    if (event.pointerType && event.pointerType !== 'mouse') return;
    const target = event.target instanceof Element ? event.target : null;
    const wrapper = target?.closest('.portfolio-wrapper');
    if (wrapper) updateTooltipPlacement(wrapper);
  }, { passive: true });

  gridContainer.addEventListener('focusin', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const wrapper = target?.closest('.portfolio-wrapper');
    if (wrapper) updateTooltipPlacement(wrapper);
  });

  window.addEventListener('online', () => {
    if (portfolioDataLoaded) return;
    if (portfolioRetryTimer) {
      window.clearTimeout(portfolioRetryTimer);
      portfolioRetryTimer = 0;
    }
    void loadPortfolioData({ notifyOnFailure: false });
  });

  restoreDiscovery();
  void loadPortfolioData();
  const startAccounts = async () => {
    const service = await connect();
    if (!service) return;
    service.onAuthStateChanged(service.auth, handleAccount);
    void loadGlobalLikes();
  };
  if ('requestIdleCallback' in window) window.requestIdleCallback(startAccounts, { timeout: 1500 });
  else window.setTimeout(startAccounts, 250);
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeApp, { once: true });
} else {
  initializeApp();
}
