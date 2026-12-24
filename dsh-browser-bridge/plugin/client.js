// dsh-browser-bridge - web indicator under the composer.
//
// Shows whether the browser bridge is reachable and which agent holds which tab. It polls the host route /dsh-browser-bridge/status every 10 seconds,
// only while the page is visible, and refreshes once when the page becomes
// visible again.
//
// It also brings the comments that the user made on web pages (the button of the extension)
// to the message box: as chips of dsh-artifact-panes when that plugin is there, otherwise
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
      const place = [role || comment.tag, name && JSON.stringify(name), row && '(' + row + ')'].filter(Boolean).join(' ');
      const item = {
        id: 'web-' + comment.id, from: 'browser', title: comment.title, url: comment.url, tabId: comment.tabId, target: comment.target,
        path: '', tag: role || comment.tag, idAttr: '', classes: '', selector: comment.selector, rect: comment.rect, text: comment.text || name || '', html: '', note: comment.note, screenshot: '',
      };
      const event = new CustomEvent('dsh-annotation-add', { cancelable: true, detail: { sessionId, item } });
      // Who takes the comment says so by preventDefault().
      if (!window.dispatchEvent(event)) return true;
      if (typeof setDraft !== 'function') return false;
      const before = String(getDraft() || '').replace(/\s+$/, '');
      const t = translator.t;
      setDraft((before ? before + '\n\n' : '') + t('commentOn') + ' «' + comment.title + '» (' + comment.url + ', tab ' + comment.tabId + ')\n' + t('place') + ': ' + place + '\n' + comment.note);
      return true;
    }

    function CommentCarrier(props) {
      const box = React.useRef(props);
      box.current = props;
      React.useEffect(() => {
        let alive = true;
        let running = false;
        const load = async () => {
          if (!alive || running || document.visibilityState !== 'visible' || !box.current.sessionId) return;
          running = true;
          try {
            const answer = await fetch(COMMENTS_URL, { cache: 'no-store', credentials: 'same-origin' });
            const waiting = answer.ok ? (await answer.json()).comments || [] : [];
            const done = alive ? waiting.filter((comment) => deliver(comment, box.current)).map((comment) => comment.id) : [];
            if (done.length) await fetch(COMMENTS_URL, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ done }) });
          } catch (error) { /* the bridge is away; the comments wait in the extension */ }
          running = false;
        };
        // The user comes back from Chrome: that is the moment to show them.
        const events = [[window, 'focus'], [document, 'visibilitychange'], [window, 'dsh-browser-comments']];
        for (const [target, name] of events) target.addEventListener(name, load);
        load();
        return () => { alive = false; for (const [target, name] of events) target.removeEventListener(name, load); };
      }, []);
      return null;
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
