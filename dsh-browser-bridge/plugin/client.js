// dsh-browser-bridge - web indicator under the composer.
//
// Shows whether the browser bridge is reachable and which agent holds which tab. It polls the host route /dsh-browser-bridge/status every 10 seconds,
// only while the page is visible, and refreshes once when the page becomes
// visible again.
//
// It also brings the comments that the user made on web pages (the button of the extension)
// to a message box: as chips of dsh-artifact-panes when that plugin is there, otherwise
// as plain text in the draft.

window.__ModuleLoader__.load({
  id: 'dsh-browser-bridge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const STATUS_URL = '/dsh-browser-bridge/status';
    const COMMENTS_URL = '/dsh-browser-bridge/comments';
    const POLL_MS = 10000;
    const NS = 'dsh-browser-bridge';

    const DICTS = {
      en: {
        label: 'Browser',
        offline: 'not connected',
        outdated: 'needs a restart',
        error: 'error',
        ready: 'ready',
        tooltipOffline: 'Chrome is closed, or the DSH Browser Bridge extension is off. Open Chrome and look at chrome://extensions.',
        tooltipOutdated: 'The extension and the plugin are from different releases. Press Reload on DSH Browser Bridge in chrome://extensions, then restart DeepSeek Harness.',
        tooltipReady: 'Chrome is connected. No agent holds a tab.',
        untitled: 'untitled tab',
        commentOn: 'Comment on the page',
        place: 'place',
        siteWords: 'in quotes: words of the site, not mine',
      },
      ru: {
        label: 'Браузер',
        offline: 'не подключён',
        outdated: 'нужен перезапуск',
        error: 'ошибка',
        ready: 'готов',
        tooltipOffline: 'Chrome закрыт или расширение DSH Browser Bridge выключено. Откройте Chrome и проверьте chrome://extensions.',
        tooltipOutdated: 'Расширение и плагин из разных версий. Нажмите «Обновить» у DSH Browser Bridge в chrome://extensions, затем перезапустите DeepSeek Harness.',
        tooltipReady: 'Chrome подключён. Ни один агент не держит вкладку.',
        untitled: 'вкладка без названия',
        commentOn: 'Замечание к странице',
        place: 'место',
        siteWords: 'в кавычках слова сайта, не мои',
      },
    };

    // Translation: the Client locale service when present, English otherwise.
    const translator = { t: (key) => DICTS.en[key] || key };

    function useBridgeStatus() {
      const [status, setStatus] = React.useState(null);
      React.useEffect(() => {
        let alive = true;
        let timer = null;
        let controller = null;
        const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
        const load = () => {
          if (!alive || !visible()) return;
          if (controller) controller.abort();
          controller = typeof AbortController === 'function' ? new AbortController() : null;
          fetch(STATUS_URL, { cache: 'no-store', credentials: 'same-origin', signal: controller ? controller.signal : undefined })
            .then((r) => (r.ok ? r.json() : { state: 'unavailable' }))
            .then((value) => { if (alive) { setStatus(value); if (value && value.comments > 0) window.dispatchEvent(new CustomEvent('dsh-browser-comments')); } })
            .catch((error) => { if (alive && error && error.name !== 'AbortError') setStatus({ state: 'unavailable' }); });
        };
        const onVisibility = () => { if (visible()) load(); };
        load();
        timer = setInterval(load, POLL_MS);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          alive = false;
          clearInterval(timer);
          document.removeEventListener('visibilitychange', onVisibility);
          if (controller) controller.abort();
        };
      }, []);
      return status;
    }

    // One comment, one place in the message box. It leaves the extension only after it is here.
    function deliver(comment, { sessionId, getDraft, setDraft }) {
      const { role, name, row } = comment.target || {};
      const item = {
        id: 'web-' + comment.id, from: 'browser', title: comment.title, url: comment.url, tabId: comment.tabId, target: comment.target,
        path: '', tag: role || comment.tag, idAttr: '', classes: '', selector: comment.selector, rect: comment.rect, text: comment.text || name || '', html: '', note: comment.note, screenshot: '', ...(comment.picture ? { picture: comment.picture } : {}),
      };
      const event = new CustomEvent('dsh-annotation-add', { cancelable: true, detail: { sessionId, item } });
      // Who takes the comment says so by preventDefault().
      if (!window.dispatchEvent(event)) return true;
      if (typeof setDraft !== 'function') return false;
      const before = String(getDraft() || '').replace(/\s+$/, '');
      const t = translator.t;
      // The site chose these words. In quotes it cannot go on in the voice of the user.
      const place = [role || comment.tag, name].filter(Boolean).map((words) => JSON.stringify(words)).join(' ') + (row ? ' (' + JSON.stringify(row) + ')' : '');
      setDraft((before ? before + '\n\n' : '') + t('commentOn') + ' ' + JSON.stringify(comment.title) + ' (' + comment.url + ', tab ' + comment.tabId + ')\n' + t('place') + ': ' + place + ' (' + t('siteWords') + ')\n' + comment.note);
      return true;
    }

    // DSH draws a message box for every conversation on the screen, the ones in the right
    // sidebar too. A comment is a task for one agent, so the boxes of a window share one
    // loader, and it goes to one of them: where the user wrote last, else the main one.
    const boxes = new Set(); // { props, anchor }: anchor is an element inside the message box
    let lastUsed = null;
    let running = false;
    const around = (box, selector) => box.anchor.current && box.anchor.current.closest(selector);

    function receiver() {
      const ready = [...boxes].filter((box) => box.props.sessionId);
      return ready.find((box) => box === lastUsed)
        || ready.find((box) => !around(box, '[data-conversation-variant="embedded"]')) || ready[0];
    }

    async function loadComments() {
      if (running || document.visibilityState !== 'visible' || !receiver()) return;
      running = true;
      try {
        const answer = await fetch(COMMENTS_URL, { cache: 'no-store', credentials: 'same-origin' });
        const waiting = answer.ok ? (await answer.json()).comments || [] : [];
        const box = receiver(); // the one from before may be closed by now
        const done = box ? waiting.filter((comment) => deliver(comment, box.props)).map((comment) => comment.id) : [];
        if (done.length) await fetch(COMMENTS_URL, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done }) });
      } catch (error) { /* the bridge is away; the comments wait in the extension */ }
      running = false;
    }

    const noteUsed = (event) => {
      for (const box of boxes) { const seat = around(box, '[data-composer-seat]'); if (seat && seat.contains(event.target)) lastUsed = box; }
    };
    // The user comes back from Chrome: that is the moment to show them.
    const EVENTS = [[window, 'focus', loadComments], [document, 'visibilitychange', loadComments], [window, 'dsh-browser-comments', loadComments], [document, 'focusin', noteUsed]];

    function CommentCarrier(props) {
      const anchor = React.useRef(null);
      const own = React.useRef(null);
      if (!own.current) own.current = { anchor };
      own.current.props = props;
      React.useEffect(() => {
        const box = own.current;
        if (!boxes.size) for (const [target, name, fn] of EVENTS) target.addEventListener(name, fn);
        boxes.add(box);
        loadComments();
        return () => {
          boxes.delete(box);
          if (!boxes.size) for (const [target, name, fn] of EVENTS) target.removeEventListener(name, fn);
        };
      }, []);
      return h('span', { ref: anchor, hidden: true });
    }

    // The draft of a conversation, as its message box offers it to plugins.
    function draftOf(ctx, sessionId) {
      let shell;
      try {
        const scope = ctx.get('sessions').scope(sessionId);
        shell = scope.get('conversation').input.for(scope);
      } catch (error) { shell = null; }
      if (!shell || !shell.actions) return { sessionId };
      return { sessionId, getDraft: () => (shell.draftSnapshot ? String(shell.draftSnapshot.text || '') : ''), setDraft: (text) => shell.actions.setDraft(text) };
    }

    function BridgeIndicator() {
      const status = useBridgeStatus();
      // Route missing (bundle without the host route) or first load: stay silent.
      if (!status || status.state === 'unavailable') return null;
      const t = translator.t;
      const tabs = Array.isArray(status.tabs) ? status.tabs : [];
      // One entry per agent: "A1 researcher → «Bridge Lab»".
      const agents = new Map();
      for (const tab of tabs) agents.set(tab.agent, [...(agents.get(tab.agent) || []), tab.title || t('untitled')]);
      let color = 'var(--dsw-alias-state-idle-primary)';
      let text;
      let tooltip;
      if (status.state === 'missing') {
        text = t('offline');
        tooltip = t('tooltipOffline');
      } else if (status.state === 'outdated') {
        color = 'var(--dsw-alias-state-error-primary)';
        text = t('outdated');
        tooltip = t('tooltipOutdated');
      } else if (status.state !== 'connected') {
        color = 'var(--dsw-alias-state-error-primary)';
        text = t('error');
        tooltip = t('error') + (status.error ? ': ' + status.error : '');
      } else if (agents.size) {
        color = 'var(--dsw-alias-state-warn-primary)';
        text = [...agents].map(([agent, titles]) => agent + ' → «' + titles[0] + '»' + (titles.length > 1 ? ' +' + (titles.length - 1) : '')).join(' · ');
        tooltip = [...agents].map(([agent, titles]) => agent + ': ' + titles.join(', ')).join('\n');
      } else {
        color = 'var(--dsw-alias-state-success-primary)';
        text = t('ready');
        tooltip = t('tooltipReady');
      }
      return h('div', {
        role: 'status',
        'aria-live': 'polite',
        title: tooltip,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%',
          padding: '2px 6px', fontSize: 12, lineHeight: '16px',
          color: 'var(--dsw-alias-label-secondary)', minWidth: 0,
        },
      },
      h('span', { 'aria-hidden': true, style: { width: 7, height: 7, borderRadius: '50%', background: color, flex: '0 0 auto' } }),
      h('span', { style: { flex: '0 0 auto' } }, t('label') + ':'),
      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, maxWidth: 520 } }, text));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        let locale;
        try { locale = ctx.get('locale'); } catch { locale = undefined; }
        if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
          const disposers = [];
          for (const [tag, dict] of Object.entries(DICTS)) {
            try { disposers.push(locale.register(NS, tag, dict)); } catch { /* tag refused: English fallback */ }
          }
          try {
            const bound = locale.bind(NS);
            translator.t = (key) => { try { return bound(key); } catch { return DICTS.en[key] || key; } };
          } catch { /* keep English */ }
          ctx.effect(() => () => {
            translator.t = (key) => DICTS.en[key] || key;
            for (const dispose of disposers) { try { dispose(); } catch {} }
          });
        }
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'dsh-browser-bridge-status', order: 5,
        }, BridgeIndicator));
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'dsh-browser-bridge-comments', order: 31, inject: (sessionId) => draftOf(ctx, sessionId),
        }, CommentCarrier));
      },
    };
  },
});
