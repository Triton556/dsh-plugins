// dsh-browser-bridge - web indicator under the composer.
//
// Shows whether the browser bridge is reachable and which tab DSH currently
// holds. It polls the host route /dsh-browser-bridge/status every 10 seconds,
// only while the page is visible, and refreshes once when the page becomes
// visible again. No other work happens in the page.

window.__ModuleLoader__.load({
  id: 'dsh-browser-bridge',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const STATUS_URL = '/dsh-browser-bridge/status';
    const POLL_MS = 10000;
    const NS = 'dsh-browser-bridge';

    const DICTS = {
      en: {
        label: 'Browser',
        offline: 'extension offline',
        error: 'bridge error',
        ready: 'ready',
        controls: 'AI controls',
        claimed: 'claimed',
        tooltipOffline: 'DSH Browser Bridge: no native host is listening. Load or enable the extension in chrome://extensions.',
        tooltipReady: 'DSH Browser Bridge is connected; no tab is held.',
        tooltipActive: 'DeepSeek Harness is controlling a browser tab (debugger attached).',
        tooltipClaimed: 'DeepSeek Harness claimed a browser tab; the debugger is idle.',
        untitled: 'untitled tab',
      },
      ru: {
        label: 'Браузер',
        offline: 'расширение не подключено',
        error: 'ошибка моста',
        ready: 'готов',
        controls: 'ИИ управляет',
        claimed: 'захвачена',
        tooltipOffline: 'DSH Browser Bridge: нативный хост не отвечает. Загрузите или включите расширение в chrome://extensions.',
        tooltipReady: 'DSH Browser Bridge подключён; вкладки не захвачены.',
        tooltipActive: 'DeepSeek Harness управляет вкладкой браузера (отладчик подключён).',
        tooltipClaimed: 'DeepSeek Harness захватил вкладку; отладчик сейчас не подключён.',
        untitled: 'вкладка без названия',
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
            .then((value) => { if (alive) setStatus(value); })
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

    function BridgeIndicator() {
      const status = useBridgeStatus();
      // Route missing (bundle without the host route) or first load: stay silent.
      if (!status || status.state === 'unavailable') return null;
      const t = translator.t;
      const tabs = Array.isArray(status.tabs) ? status.tabs : [];
      const active = tabs.find((tab) => tab.attached);
      const claimed = tabs.find((tab) => tab.claimed);
      let color = 'var(--dsw-alias-state-idle-primary)';
      let text;
      let tooltip;
      if (status.state === 'missing') {
        text = t('offline');
        tooltip = t('tooltipOffline');
      } else if (status.state !== 'connected') {
        color = 'var(--dsw-alias-state-error-primary)';
        text = t('error');
        tooltip = t('error') + (status.error ? ': ' + status.error : '');
      } else if (active) {
        color = 'var(--dsw-alias-state-warn-primary)';
        text = t('controls') + ': ' + (active.title || t('untitled'));
        tooltip = t('tooltipActive');
      } else if (claimed) {
        color = 'var(--dsw-alias-state-success-primary)';
        text = t('claimed') + ': ' + (claimed.title || t('untitled'));
        tooltip = t('tooltipClaimed');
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
      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, maxWidth: 320 } }, text));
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
      },
    };
  },
});
